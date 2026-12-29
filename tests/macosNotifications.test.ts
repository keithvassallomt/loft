import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { EventEmitter } from 'node:events';
import type { NativeImage, Notification as ElectronNotification } from 'electron';
import { createNotifications, type NotificationsDeps } from '../src/main/notifications';
import { createAutostart, type LoginItems } from '../src/main/platform/macos/autostart';
import { createFocus, EVERY_MS, type FocusModule } from '../src/main/platform/macos/focus';
import { AGAIN_MS, createToasts, LATE_MS } from '../src/main/platform/macos/toasts';

const message = {
  service: 'whatsapp-2', appName: 'Work', appIcon: '/icons/whatsapp.png', summary: 'Ann', body: 'hi',
};

class Fake extends EventEmitter {
  static sent: Fake[] = [];
  static history: Fake[] = [];
  static isSupported = vi.fn(() => true);
  static getHistory = vi.fn(async () => Fake.history);
  static remove = vi.fn();
  show = vi.fn();
  close = vi.fn();
  readonly id: string;
  constructor(readonly options: Record<string, unknown> & { id: string }) {
    super();
    this.id = options.id;
    Fake.sent.push(this);
  }
}
/** The path stands in for the picture. A `.webp` is one that Electron can't read. */
const picture = (path: string) => ({ path, isEmpty: () => path.endsWith('.webp') }) as unknown as NativeImage;
const make = () => createToasts(Fake as unknown as typeof ElectronNotification, picture);

beforeEach(() => {
  Fake.sent = [];
  Fake.history = [];
  Fake.isSupported.mockClear();
  Fake.getHistory.mockClear();
  Fake.remove.mockClear();
});

describe('a Mac notification', () => {
  it('names the account, makes no sound and is grouped with its own kind', async () => {
    await make().notify({ ...message, imagePath: '/avatars/ann' });
    expect(Fake.sent[0].options).toMatchObject({
      title: 'Ann', subtitle: 'Work', body: 'hi', groupId: 'whatsapp-2', silent: true, icon: { path: '/avatars/ann' },
    });
    expect(Fake.sent[0].show).toHaveBeenCalled();
  });

  it('says the account only once when there is no sender', async () => {
    await make().notify({ ...message, summary: 'Work' });
    expect(Fake.sent[0].options).not.toHaveProperty('subtitle');
  });

  it('shows the service when there is no picture of the sender, or none Electron can read', async () => {
    const toasts = make();
    await toasts.notify(message);
    await toasts.notify({ ...message, imagePath: '/avatars/ann.webp' });
    for (const { options } of Fake.sent) expect(options.icon).toMatchObject({ path: message.appIcon });
  });

  it('does not make macOS ask the user anything before there is a service', async () => {
    const toasts = make();
    toasts.onOldClick(() => {});
    toasts.startedBy('slack/1');
    expect(Fake.isSupported).not.toHaveBeenCalled();
    expect(Fake.getHistory).not.toHaveBeenCalled();
    await toasts.begin();
    await toasts.begin();
    expect(Fake.isSupported).toHaveBeenCalledTimes(1);
    expect(Fake.getHistory).toHaveBeenCalledTimes(1);
  });
});

describe('clicks on Mac notifications', () => {
  it('reach Loft from a notification that took the place of another, whichever of the two reports it', async () => {
    const toasts = make();
    const clicked = vi.fn();
    toasts.onActionDefault(clicked);
    const first = await toasts.notify(message);
    const second = await toasts.notify({ ...message, call: { urgent: true }, replaces: first });
    expect(second).toBe(first);
    expect(Fake.sent[1].id).toBe(Fake.sent[0].id);
    Fake.sent[0].emit('click', {});
    Fake.sent[1].emit('click', {});
    expect(clicked.mock.calls).toEqual([[first]]);
  });

  it('take down the oldest ones, which Loft no longer knows how to open', async () => {
    const toasts = make();
    for (let i = 0; i < 201; i++) await toasts.notify(message);
    expect(Fake.sent[0].close).toHaveBeenCalled();
    expect(Fake.sent[1].close).not.toHaveBeenCalled();
  });

  it('open the service when the notification is from before Loft was started', async () => {
    const toasts = make();
    const open = vi.fn();
    const clicked = vi.fn();
    toasts.onActionDefault(clicked);
    toasts.onOldClick(open);
    await toasts.notify(message);
    // What macOS still has includes the one that Loft has just sent.
    Fake.history = [new Fake({ id: 'slack/1' }), new Fake({ id: Fake.sent[0].id })];
    await toasts.begin();
    Fake.history[0].emit('click', {});
    Fake.history[1].emit('click', {});
    expect(open.mock.calls).toEqual([['slack']]);
    expect(clicked).toHaveBeenCalledTimes(1);
  });

  it('wait for Loft to be ready when one of them is what started it', () => {
    const toasts = make();
    const open = vi.fn();
    toasts.startedBy('whatsapp-2/abc');
    toasts.onOldClick(open);
    expect(open.mock.calls).toEqual([['whatsapp-2']]);
  });
});

describe('a call on a Mac', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });
  const call = { ...message, call: { urgent: true } };
  const sent = (): string[] => Fake.sent.map((n) => n.id);

  it('is sent again as the same notification until the ringing is over', async () => {
    const toasts = make();
    const id = await toasts.notify(call);
    await vi.advanceTimersByTimeAsync(3 * AGAIN_MS);
    expect(Fake.sent).toHaveLength(4);
    expect(new Set(sent()).size).toBe(1);
    toasts.close(id);
    expect(Fake.sent.at(-1)!.close).toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(3 * AGAIN_MS);
    expect(Fake.sent).toHaveLength(4);
  });

  it('is gone for good when it ends, also when its picture was not ready yet', async () => {
    const toasts = make();
    toasts.close(await toasts.notify(call));
    await vi.advanceTimersByTimeAsync(LATE_MS);
    expect(Fake.remove.mock.calls).toEqual([[Fake.sent[0].id]]);
  });

  it.each(['click', 'close'])('is not sent again after the user is done with it (%s)', async (event) => {
    const toasts = make();
    await toasts.notify(call);
    // macOS reports that only for one with a button.
    expect(Fake.sent[0].options).toHaveProperty('closeButtonText');
    await vi.advanceTimersByTimeAsync(AGAIN_MS);
    Fake.sent[0].emit(event, {}); // any of them can be the one to say so
    await vi.advanceTimersByTimeAsync(3 * AGAIN_MS);
    expect(Fake.sent).toHaveLength(2);
  });

  it('takes the place of the message that turned out to be a call', async () => {
    const toasts = make();
    const first = await toasts.notify(message);
    await vi.advanceTimersByTimeAsync(3 * AGAIN_MS);
    expect(Fake.sent).toHaveLength(1);
    expect(Fake.sent[0].options).not.toHaveProperty('closeButtonText');
    await toasts.notify({ ...call, replaces: first });
    await vi.advanceTimersByTimeAsync(AGAIN_MS);
    expect(Fake.sent).toHaveLength(3);
    expect(new Set(sent()).size).toBe(1);
  });
});

describe('a Focus on a Mac', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  function setup() {
    const state: { on: boolean | null } = { on: null };
    const module: FocusModule = { read: vi.fn(async () => state.on), ask: vi.fn() };
    const load = vi.fn((): FocusModule | undefined => module);
    const focus = createFocus({
      load, setTimer: (fn, ms) => setTimeout(fn, ms), clearTimer: (t) => clearTimeout(t as NodeJS.Timeout),
    });
    const changes = vi.fn();
    focus.onChange(changes);
    return { state, module, load, focus, changes };
  }

  it('is noticed soon, once per change', async () => {
    const { state, focus, changes } = setup();
    focus.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(focus.known()).toBe(false);
    for (const on of [false, true, true, false]) {
      state.on = on;
      await vi.advanceTimersByTimeAsync(EVERY_MS);
      expect([focus.on(), focus.known()]).toEqual([on, true]);
    }
    expect(changes.mock.calls).toEqual([[true], [false]]);
  });

  it('counts as over when the user takes the permission away', async () => {
    const { state, focus, changes } = setup();
    state.on = true;
    focus.start();
    await vi.advanceTimersByTimeAsync(0);
    state.on = null;
    await vi.advanceTimersByTimeAsync(EVERY_MS);
    expect([focus.on(), focus.known()]).toEqual([false, false]);
    expect(changes.mock.calls).toEqual([[true], [false]]);
  });

  it('is looked at only between the start and the end', async () => {
    const { module, load, focus } = setup();
    expect(load).not.toHaveBeenCalled();
    focus.start();
    focus.start();
    await vi.advanceTimersByTimeAsync(0);
    focus.stop();
    await vi.advanceTimersByTimeAsync(EVERY_MS * 3);
    expect(module.read).toHaveBeenCalledTimes(1);
  });

  it('needs the user, who is asked until they have let Loft know', async () => {
    // The module asks only once, but not before notifications are allowed, and that can take a while.
    const { state, module, focus } = setup();
    focus.start();
    await vi.advanceTimersByTimeAsync(EVERY_MS);
    expect(module.ask).toHaveBeenCalledTimes(2);
    state.on = false;
    await vi.advanceTimersByTimeAsync(EVERY_MS * 3);
    expect(module.ask).toHaveBeenCalledTimes(2);
    focus.stop();
  });

  it('goes unnoticed in a Loft without the module, and nothing else goes wrong', async () => {
    const { load, focus } = setup();
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
    load.mockImplementation(() => { throw new Error('not found'); });
    focus.start();
    expect(quiet).toHaveBeenCalled();
    expect([focus.on(), focus.known()]).toEqual([false, false]);
    quiet.mockRestore();
  });

  it('keeps the services quiet and leaves their notifications to macOS', async () => {
    const { state, focus } = setup();
    const toasts = make();
    const pushDnd = vi.fn();
    const n = await createNotifications({
      displayName: (id: string) => id, serviceIconPath: () => '/icon.png', focusService: vi.fn(), navigate: vi.fn(),
      click: vi.fn(), pushDnd, pushHidden: vi.fn(), sessionFetch: vi.fn(),
    } as NotificationsDeps, {
      connect: async () => toasts,
      watchSystemDnd: (cb) => { focus.onChange(cb); return { current: focus.on, known: focus.known, stop: focus.stop }; },
      systemHoldsBack: true,
      begin: () => focus.start(),
    });
    state.on = true;
    n.registerService('slack');
    await vi.advanceTimersByTimeAsync(0);
    expect(pushDnd).toHaveBeenLastCalledWith('slack', true);
    await n.handle('slack', { title: 'Ann', body: 'is calling', notifyId: 1, epoch: 'e', call: true });
    expect(Fake.sent).toHaveLength(1);
    // Loft's own Do Not Disturb still takes a ringing call down; a Focus that comes on doesn't.
    state.on = false;
    await vi.advanceTimersByTimeAsync(EVERY_MS);
    state.on = true;
    await vi.advanceTimersByTimeAsync(EVERY_MS);
    const ringing = Fake.sent.length;
    expect(ringing).toBeGreaterThan(0);
    n.setServiceDnd('slack', true);
    expect(Fake.sent.at(-1)!.close).toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(AGAIN_MS);
    expect(Fake.sent).toHaveLength(ringing);
    n.close();
  });
});

describe('start at login on a Mac', () => {
  function mac(status: ReturnType<LoginItems['getLoginItemSettings']>['status'], isPackaged = true) {
    const state = { status };
    const set = vi.fn((s: { openAtLogin: boolean }) => { state.status = s.openAtLogin ? 'enabled' : 'not-registered'; });
    const autostart = createAutostart({ isPackaged, getLoginItemSettings: () => ({ ...state }), setLoginItemSettings: set });
    return { state, set, autostart };
  }

  it('is switched on and off', async () => {
    const { set, autostart } = mac('not-found');
    await autostart.sync(true, true);
    expect(autostart.isEnabled()).toBe(true);
    await autostart.sync(false, true);
    expect(autostart.isEnabled()).toBe(false);
    await autostart.sync(false, true);
    expect(set).toHaveBeenCalledTimes(2);
  });

  it('respects a user who switched it off in System Settings, and notices when they allow it again', async () => {
    const { state, set, autostart } = mac('requires-approval');
    await autostart.recheck();
    await autostart.sync(true, true);
    expect(set).not.toHaveBeenCalled();
    expect(autostart.isEnabled()).toBe(false);
    expect(autostart.fix()).toBe('macos');
    expect(await autostart.recheck()).toBe(false);
    state.status = 'enabled';
    expect(await autostart.recheck()).toBe(true);
  });

  it('stays off when the user has taken Loft off the list, until they ask for it in Loft again', async () => {
    const { state, set, autostart } = mac('not-registered');
    await autostart.sync(true, true);
    state.status = 'not-found'; // what macOS says after that, and also when Loft was never on it
    await autostart.sync(true, false); // Loft starts, and finds itself missing
    expect(autostart.isEnabled()).toBe(false);
    expect(set).toHaveBeenCalledTimes(1);
    await autostart.sync(true, true);
    expect(autostart.isEnabled()).toBe(true);
    // Taking itself off needs no asking.
    await autostart.sync(false, false);
    expect(autostart.isEnabled()).toBe(false);
  });

  it('is left alone by a development run', async () => {
    const { set, autostart } = mac('not-registered', false);
    await autostart.sync(true, true);
    expect(set).not.toHaveBeenCalled();
  });
});
