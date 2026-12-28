import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { NotifyParams, NotificationServer } from '../src/main/notifications/types';
import type { NotificationsDeps } from '../src/main/notifications';

// startNotifications talks to the real session bus (connectNotificationServer)
// and shells out to gsettings (watchSystemDnd) — neither is available/desired
// in a test run, so both are replaced with in-memory fakes. Everything else
// (the gate wiring, pending-map click routing, DND push plumbing) is real.
const connectNotificationServerMock = vi.fn();
vi.mock('../src/main/platform/linux/notifications/dbus', () => ({
  connectNotificationServer: (...args: unknown[]) => connectNotificationServerMock(...args),
}));

const watchSystemDndMock = vi.fn();
vi.mock('../src/main/platform/linux/notifications/systemDnd', () => ({
  watchSystemDnd: (...args: unknown[]) => watchSystemDndMock(...args),
}));

import { startNotifications } from '../src/main/platform/linux/notifications';

function makeFakeServer(): NotificationServer & { notifyCalls: NotifyParams[]; closed: number[]; fireAction(id: number): void } {
  const notifyCalls: NotifyParams[] = [];
  let actionCb: ((id: number) => void) | undefined;
  let nextId = 1;
  const closed: number[] = [];
  return {
    notifyCalls,
    closed,
    async notify(p: NotifyParams) {
      notifyCalls.push(p);
      return p.replaces ?? nextId++;
    },
    close: (id) => { closed.push(id); },
    onActionDefault(cb: (id: number) => void) {
      actionCb = cb;
    },
    fireAction(id: number) {
      actionCb?.(id);
    },
  };
}

function makeDeps(): NotificationsDeps & {
  pushDndCalls: Array<[string, boolean]>;
  pushHiddenCalls: Array<[string, boolean]>;
  focusCalls: string[];
  navigateCalls: Array<[string, string]>;
  clickCalls: Array<[string, number, string]>;
} {
  const pushDndCalls: Array<[string, boolean]> = [];
  const pushHiddenCalls: Array<[string, boolean]> = [];
  const focusCalls: string[] = [];
  const navigateCalls: Array<[string, string]> = [];
  const clickCalls: Array<[string, number, string]> = [];
  return {
    displayName: (id) => id,
    serviceIconPath: (id) => `/icons/${id}.png`,
    sessionFetch: async () => ({ ok: true, status: 200, arrayBuffer: async () => new ArrayBuffer(0) }),
    focusService: (id) => focusCalls.push(id),
    navigate: (id, url) => navigateCalls.push([id, url]),
    click: (id, notifyId, epoch) => clickCalls.push([id, notifyId, epoch]),
    pushDnd: (id, v) => pushDndCalls.push([id, v]),
    pushHidden: (id, hidden) => pushHiddenCalls.push([id, hidden]),
    pushDndCalls,
    pushHiddenCalls,
    focusCalls,
    navigateCalls,
    clickCalls,
  };
}

beforeEach(() => {
  connectNotificationServerMock.mockReset();
  watchSystemDndMock.mockReset().mockReturnValue({ current: () => false, known: () => true, stop: () => {} });
});

describe('startNotifications', () => {
  it('close() stops the system-DND watcher', async () => {
    // Regression: the GNOME backend spawns `gsettings monitor` as a child process, and
    // watchSystemDnd returns the stopper that kills it — but nothing ever called it, so
    // every run leaked the child. Under Flatpak the leaked child keeps bwrap alive, so
    // the app's flatpak instance never exits; GNOME then treats Loft as still running and
    // ACTIVATES it instead of launching, and clicking the icon does nothing at all.
    const stop = vi.fn();
    watchSystemDndMock.mockReturnValue({ current: () => false, known: () => true, stop });
    connectNotificationServerMock.mockResolvedValue(makeFakeServer());

    const n = await startNotifications(makeDeps());
    expect(stop).not.toHaveBeenCalled();
    n.close();
    expect(stop).toHaveBeenCalledTimes(1);
  });

  it('close() is idempotent and survives a watcher that never started', async () => {
    // watchSystemDnd is wrapped in try/catch (a missing gsettings must not kill startup),
    // so `watcher` can legitimately be undefined. close() must not throw on that path, and
    // must not double-kill on the normal one — both shutdown routes can fire.
    const stop = vi.fn();
    watchSystemDndMock.mockImplementation(() => { throw new Error('gsettings missing'); });
    connectNotificationServerMock.mockResolvedValue(makeFakeServer());
    const failed = await startNotifications(makeDeps());
    expect(() => { failed.close(); failed.close(); }).not.toThrow();

    watchSystemDndMock.mockReset().mockReturnValue({ current: () => false, known: () => true, stop });
    connectNotificationServerMock.mockResolvedValue(makeFakeServer());
    const ok = await startNotifications(makeDeps());
    ok.close();
    ok.close();
    expect(stop).toHaveBeenCalledTimes(1);
  });

  it('suppresses handle() when the gate says no (per-service DND)', async () => {
    const server = makeFakeServer();
    connectNotificationServerMock.mockResolvedValue(server);
    const deps = makeDeps();
    const n = await startNotifications(deps);

    n.setServiceDnd('slack', true);
    await n.handle('slack', { title: 'Ann', body: 'hi' });

    expect(server.notifyCalls).toHaveLength(0);
  });

  it('delivers a notification and routes a click back through pending', async () => {
    const server = makeFakeServer();
    connectNotificationServerMock.mockResolvedValue(server);
    const deps = makeDeps();
    const n = await startNotifications(deps);

    await n.handle('messenger', { title: 'Ann', body: 'hi', href: '/t/123' });

    expect(server.notifyCalls).toEqual([
      { service: 'messenger', appName: 'messenger', appIcon: '/icons/messenger.png', summary: 'Ann', body: 'hi', imagePath: undefined },
    ]);

    server.fireAction(1); // the id returned by the fake server's first notify()
    expect(deps.focusCalls).toEqual(['messenger']);
    expect(deps.navigateCalls).toEqual([['messenger', '/t/123']]);
  });

  it('ignores action callbacks for ids it never sent (parity with sent_ids filtering)', async () => {
    const server = makeFakeServer();
    connectNotificationServerMock.mockResolvedValue(server);
    const deps = makeDeps();
    await startNotifications(deps);

    server.fireAction(999);
    expect(deps.focusCalls).toEqual([]);
  });

  it('setServiceDnd pushes the recomputed effectiveDnd for that service only', async () => {
    connectNotificationServerMock.mockResolvedValue(makeFakeServer());
    const deps = makeDeps();
    const n = await startNotifications(deps);

    n.registerService('whatsapp'); // makes 'whatsapp' a known id without touching its dnd
    n.setServiceDnd('slack', true);

    expect(deps.pushDndCalls).toContainEqual(['slack', true]);
    expect(deps.pushDndCalls.filter(([id]) => id === 'whatsapp')).toEqual([['whatsapp', false]]);
  });

  it('setGlobalDnd pushes effectiveDnd(true) to every known id', async () => {
    connectNotificationServerMock.mockResolvedValue(makeFakeServer());
    const deps = makeDeps();
    const n = await startNotifications(deps);

    n.registerService('whatsapp');
    n.registerService('slack');
    n.setGlobalDnd(true);

    expect(deps.pushDndCalls).toContainEqual(['whatsapp', true]);
    expect(deps.pushDndCalls).toContainEqual(['slack', true]);
  });

  it('pushes hidden=true unless the service is both focused and visible', async () => {
    connectNotificationServerMock.mockResolvedValue(makeFakeServer());
    const deps = makeDeps();
    const n = await startNotifications(deps);

    n.setVisible('slack', true);
    n.setFocused('slack', false);
    expect(deps.pushHiddenCalls.at(-1)).toEqual(['slack', true]); // visible but not focused → hidden

    n.setFocused('slack', true);
    expect(deps.pushHiddenCalls.at(-1)).toEqual(['slack', false]); // focused + visible → not hidden
  });

  it('setActive feeds recomputeHidden, not just the gate (mechanism 2)', async () => {
    // Regression: setActive must update BOTH gate.setActive (delivery gating, mechanism 1,
    // covered by notificationGate.test.ts) AND the local `active` map that recomputeHidden
    // reads (mechanism 2, which drives pushHidden -> the preload's document.hidden override
    // -> whether the web app fires its own new Notification()). A prior draft of this commit
    // called gate.setActive(id, v) but omitted active.set(id, v), so recomputeHidden kept
    // reading `active.get(id) ?? true` forever and a background tab's web app never stopped
    // suppressing its own notifications. No gate test can catch that, since gate.shouldNotify
    // reads a different map entirely.
    connectNotificationServerMock.mockResolvedValue(makeFakeServer());
    const deps = makeDeps();
    const n = await startNotifications(deps);

    n.setVisible('slack', true);
    n.setFocused('slack', true);
    expect(deps.pushHiddenCalls.at(-1)).toEqual(['slack', false]); // focused + visible, active defaults true

    n.setActive('slack', false);
    expect(deps.pushHiddenCalls.at(-1)).toEqual(['slack', true]); // looking at a different tab → hidden

    n.setActive('slack', true);
    expect(deps.pushHiddenCalls.at(-1)).toEqual(['slack', false]); // back to the active tab → not hidden

    // A service that setActive() is never called for at all must behave exactly as before
    // this feature existed: active defaults to true, so focused + visible alone is enough.
    n.setVisible('whatsapp', true);
    n.setFocused('whatsapp', true);
    expect(deps.pushHiddenCalls.at(-1)).toEqual(['whatsapp', false]);
  });

  it('degrades without throwing when the notification server is unreachable', async () => {
    connectNotificationServerMock.mockRejectedValue(new Error('no bus'));
    const deps = makeDeps();
    const n = await startNotifications(deps);

    await expect(n.handle('slack', { title: 'Ann', body: 'hi' })).resolves.toBeUndefined();
  });

  it('swallows+logs notify() failures in handle() without rejecting', async () => {
    const server = makeFakeServer();
    server.notify = vi.fn().mockRejectedValue(new Error('D-Bus hiccup'));
    connectNotificationServerMock.mockResolvedValue(server);
    const deps = makeDeps();
    const n = await startNotifications(deps);

    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const result = await n.handle('slack', { title: 'Ann', body: 'hi' });

    expect(result).toBeUndefined();
    expect(consoleSpy).toHaveBeenCalledWith('notify failed:', expect.any(Error));
    consoleSpy.mockRestore();
  });

  it('routes a click to the page handler when the notification carries a notifyId', async () => {
    const server = makeFakeServer();
    connectNotificationServerMock.mockResolvedValue(server);
    const deps = makeDeps();
    const n = await startNotifications(deps);
    n.registerService('slack');
    await n.handle('slack', { title: 'Ann', body: 'hi', notifyId: 7, epoch: 'e1' });

    server.fireAction(1);
    expect(deps.focusCalls).toEqual(['slack']);
    expect(deps.clickCalls).toEqual([['slack', 7, 'e1']]);
    expect(deps.navigateCalls).toEqual([]);
  });

  it('still navigates by href when there is no notifyId (Messenger/Telegram)', async () => {
    const server = makeFakeServer();
    connectNotificationServerMock.mockResolvedValue(server);
    const deps = makeDeps();
    const n = await startNotifications(deps);
    n.registerService('messenger');
    await n.handle('messenger', { title: 'Ann', body: 'hi', href: '/t/123' });

    server.fireAction(1);
    expect(deps.navigateCalls).toEqual([['messenger', '/t/123']]);
    expect(deps.clickCalls).toEqual([]);
  });

  it('prefers the notifyId when both are somehow present', async () => {
    const server = makeFakeServer();
    connectNotificationServerMock.mockResolvedValue(server);
    const deps = makeDeps();
    const n = await startNotifications(deps);
    n.registerService('slack');
    await n.handle('slack', { title: 'Ann', body: 'hi', href: '/x', notifyId: 3, epoch: 'e1' });

    server.fireAction(1);
    expect(deps.clickCalls).toEqual([['slack', 3, 'e1']]);
    expect(deps.navigateCalls).toEqual([]);
  });

  it('focuses only when the notification carries neither a notifyId nor an href', async () => {
    const server = makeFakeServer();
    connectNotificationServerMock.mockResolvedValue(server);
    const deps = makeDeps();
    const n = await startNotifications(deps);
    n.registerService('slack');
    await n.handle('slack', { title: 'Ann', body: 'hi' });

    server.fireAction(1);
    expect(deps.focusCalls).toEqual(['slack']);
    expect(deps.clickCalls).toEqual([]);
    expect(deps.navigateCalls).toEqual([]);
  });
});

describe('incoming calls', () => {
  const call = { title: 'Ann', body: 'is calling', notifyId: 5, epoch: 'e', call: true };
  const start = async () => {
    const server = makeFakeServer();
    connectNotificationServerMock.mockResolvedValue(server);
    const deps = makeDeps();
    return { server, deps, n: await startNotifications(deps) };
  };

  it('stay up until they stop ringing', async () => {
    const { server, n } = await start();
    await n.handle('slack', call);
    expect(server.notifyCalls[0]).toMatchObject({ summary: 'Ann', call: { urgent: true } });
    n.callEnded('whatsapp', { notifyId: 5, epoch: 'e' });
    n.callEnded('slack', { notifyId: 5, epoch: 'earlier page' });
    expect(server.closed).toEqual([]);
    n.callEnded('slack', { notifyId: 5, epoch: 'e' });
    n.callEnded('slack', { notifyId: 5, epoch: 'e' });
    expect(server.closed).toEqual([1]);
  });

  it('take the place of the same notification from before it rang', async () => {
    const { server, n } = await start();
    const { call: _, ...message } = call;
    await n.handle('element', { ...message, notifyId: 4 });
    // Not waited for: the ringtone can start while the first one is still on its way.
    void n.handle('element', message);
    await n.handle('element', call);
    expect(server.notifyCalls.map((p) => [p.replaces, !!p.call])).toEqual([[undefined, false], [undefined, false], [2, true]]);
  });

  it('are not shown when they stopped before they got that far', async () => {
    const { server, deps, n } = await start();
    let picture = (): void => {};
    deps.sessionFetch = () => new Promise((r) => { picture = () => r({ ok: false, status: 404, arrayBuffer: async () => new ArrayBuffer(0) }); });
    const shown = n.handle('messenger', { ...call, icon: 'https://x.test/a.png' });
    await Promise.resolve();
    n.callEnded('messenger', { notifyId: 5, epoch: 'e' });
    picture();
    await shown;
    expect(server.notifyCalls).toEqual([]);
  });

  it('are taken down by Do Not Disturb, a click, a new page, and at the latest after two minutes', async () => {
    vi.useFakeTimers();
    try {
      const { server, deps, n } = await start();
      const ring = (notifyId: number) => n.handle('slack', { ...call, notifyId });
      await ring(1);
      n.setServiceDnd('whatsapp', true);
      expect(server.closed).toEqual([]);
      n.setServiceDnd('slack', true);
      expect(server.closed).toEqual([1]);
      await ring(2);
      expect(server.notifyCalls).toHaveLength(1); // still on Do Not Disturb
      n.setServiceDnd('slack', false);
      await ring(3);
      n.setGlobalDnd(true);
      n.setGlobalDnd(false);
      await ring(4);
      server.fireAction(3);
      expect(deps.clickCalls).toEqual([['slack', 4, 'e']]);
      await ring(5);
      n.callEnded('slack');
      await ring(6);
      vi.advanceTimersByTime(119_999);
      expect(server.closed).toEqual([1, 2, 3, 4]);
      vi.advanceTimersByTime(1);
      expect(server.closed).toEqual([1, 2, 3, 4, 5]);
    } finally {
      vi.useRealTimers();
    }
  });
});
