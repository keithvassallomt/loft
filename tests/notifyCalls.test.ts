import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { BREAK_MS, createCallTracker, PAIR_MS, SILENT_MS } from '../src/preload/notify/calls';
import type { OverrideNotice } from '../src/preload/notify/override';
import { startNotifyBridge } from '../src/preload/notify/bridge';
import { ASK_EVERY_MS } from '../src/preload/notify/talkCalls';
import { LONGEST_RING_MS } from '../src/shared/ringing';

(globalThis as any).Event = (globalThis as any).Event || class { constructor(public type: string) {} };

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

let lastId = 0;
const notice = (over: Partial<OverrideNotice> = {}): OverrideNotice =>
  ({ title: 'Ann', body: '', icon: '', tag: '', notifyId: ++lastId, epoch: 'e', ...over });

function track(kind: string) {
  const started = vi.fn();
  const ended = vi.fn();
  const calls = createCallTracker(kind, {
    started, ended, now: () => Date.now(), setTimer: (fn, ms) => setTimeout(fn, ms), clearTimer: (t) => clearTimeout(t as never),
  });
  return { calls, started, ended };
}

describe('telling calls apart', () => {
  it.each([
    ['whatsapp', { requireInteraction: true }],
    ['slack', { tag: 'huddle_C1_1' }],
    ['telegram', { tag: 'call_123' }],
  ])('knows one in %s by the notification itself', (kind, marks) => {
    const { calls, started } = track(kind);
    expect(calls.notice(notice())).toBe(false);
    const call = notice(marks);
    expect(calls.notice(call)).toBe(true);
    expect(started.mock.calls).toEqual([[call]]);
  });

  it.each(['messenger', 'element'])('knows one in %s by its ringtone, whichever comes first', (kind) => {
    const first = track(kind);
    const a = notice();
    expect(first.calls.notice(a)).toBe(false);
    vi.advanceTimersByTime(250);
    first.calls.ringtone();
    expect(first.started.mock.calls).toEqual([[a]]);

    const second = track(kind);
    second.calls.ringtone();
    vi.advanceTimersByTime(450);
    const b = notice();
    expect(second.calls.notice(b)).toBe(true);
    expect(second.started.mock.calls).toEqual([[b]]);
  });

  it('leaves messages alone that have nothing to do with the ringtone', () => {
    const { calls, started } = track('messenger');
    calls.notice(notice());
    vi.advanceTimersByTime(PAIR_MS + 1);
    calls.ringtone();
    vi.advanceTimersByTime(PAIR_MS + 1);
    calls.notice(notice());
    expect(started).not.toHaveBeenCalled();
  });

  it('takes a message that arrives while it rings for a message', () => {
    const { calls, started } = track('messenger');
    calls.ringtone();
    calls.notice(notice());
    expect(calls.notice(notice())).toBe(false);
    expect(started).toHaveBeenCalledTimes(1);
  });

  it('does not take the tone of an outgoing call for a call in a service that marks its own', () => {
    const { calls, started } = track('whatsapp');
    calls.ringtone();
    calls.notice(notice());
    expect(started).not.toHaveBeenCalled();
  });
});

describe('the end of a call', () => {
  it('is when the ringtone stops, and not when the page closes its notification', () => {
    const { calls, ended } = track('whatsapp');
    const call = notice({ requireInteraction: true });
    calls.notice(call);
    const stop = calls.ringtone();
    calls.closed(call.notifyId);
    vi.advanceTimersByTime(60_000);
    expect(ended).not.toHaveBeenCalled();
    stop();
    vi.advanceTimersByTime(BREAK_MS);
    expect(ended.mock.calls).toEqual([[call]]);
    expect(calls.isRinging(call)).toBe(false);
    expect(calls.isCall(call)).toBe(true);
  });

  it('is not a short break between two rounds of the ringtone', () => {
    const { calls, ended } = track('slack');
    calls.notice(notice({ tag: 'huddle_1' }));
    calls.ringtone()();
    vi.advanceTimersByTime(BREAK_MS - 1);
    const stop = calls.ringtone();
    vi.advanceTimersByTime(BREAK_MS * 2);
    expect(ended).not.toHaveBeenCalled();
    stop();
    vi.advanceTimersByTime(BREAK_MS);
    expect(ended).toHaveBeenCalledTimes(1);
  });

  it('is up to the page when the service makes no sound, and comes by itself in the end', () => {
    const { calls, ended } = track('whatsapp');
    const closed = notice({ requireInteraction: true });
    calls.notice(closed);
    calls.closed(closed.notifyId);
    expect(ended).toHaveBeenCalledTimes(1);
    calls.notice(notice({ requireInteraction: true }));
    vi.advanceTimersByTime(SILENT_MS);
    expect(ended).toHaveBeenCalledTimes(2);
  });

  it('comes by itself when a ringtone never stops', () => {
    const { calls, ended } = track('telegram');
    calls.notice(notice({ tag: 'call_1' }));
    calls.ringtone();
    vi.advanceTimersByTime(LONGEST_RING_MS - 1);
    expect(ended).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(ended).toHaveBeenCalledTimes(1);
  });

  it('of the first call is where a second one is announced, which keeps the ringtone', () => {
    const { calls, ended } = track('whatsapp');
    const [one, two] = [notice({ requireInteraction: true }), notice({ requireInteraction: true })];
    calls.notice(one);
    const stop = calls.ringtone();
    vi.advanceTimersByTime(20_000);
    calls.notice(two);
    expect(ended.mock.calls).toEqual([[one]]);
    stop();
    vi.advanceTimersByTime(BREAK_MS);
    expect(ended.mock.calls).toEqual([[one], [two]]);
  });
});

/** A page with just enough in it to ring. */
function page(kind: string, extra: Record<string, unknown> = {}) {
  class Media {
    muted = false; loop = false; paused = true; ended = false; srcObject = null; src = ''; tagName = 'AUDIO';
    heard = 0;
    refuses?: Error;
    on: Record<string, Set<() => void>> = {};
    addEventListener(ev: string, cb: () => void) { (this.on[ev] ??= new Set()).add(cb); }
    removeEventListener(ev: string, cb: () => void) { this.on[ev]?.delete(cb); }
    play() { if (!this.muted) this.heard++; this.paused = false; return this.refuses ? Promise.reject(this.refuses) : Promise.resolve(); }
    pause() { this.paused = true; for (const cb of [...this.on.pause ?? []]) cb(); }
  }
  class Orig { static permission = 'granted'; }
  const win: any = {
    Notification: Orig, ServiceWorkerRegistration: class { showNotification() {} }, HTMLMediaElement: Media,
    AbortController, location: { href: 'https://example.test/' }, addEventListener: () => {}, ...extra,
  };
  const doc: any = { body: null, dispatchEvent: () => {}, querySelector: () => null, querySelectorAll: () => [] };
  const on: Record<string, (e: unknown, ...a: unknown[]) => void> = {};
  const send = vi.fn();
  startNotifyBridge(kind, { ipc: { send, on: (ch, cb) => { on[ch] = cb; } }, win, doc });
  on['service:visibility']({}, true);
  send.mockClear();
  const sound = (over: object) => Object.assign(new Media(), over);
  /** What Loft was told: [title, is it a call], or 'over'. */
  const told = () => send.mock.calls.filter(([ch]) => /notify|call-ended/.test(ch))
    .map(([ch, p]) => (ch === 'service:notify' ? [p.title, p.call === true] : 'over'));
  return { win, doc, on, sound, told, send };
}
const settle = (ms = 0) => vi.advanceTimersByTimeAsync(ms);

describe('calls, as the page tells Loft', () => {
  it('has one from Messenger, whose other notifications come from the chat list', async () => {
    const { win, sound, told } = page('messenger');
    new win.Notification('Bob wrote', {});
    await settle(PAIR_MS + 1);
    const ring = sound({ loop: true });
    ring.play();
    const n = new win.Notification('Incoming video chat', {});
    await settle(8_000);
    n.close();
    await settle(5_000);
    expect(told()).toEqual([['Incoming video chat', true]]);
    ring.pause();
    await settle(BREAK_MS);
    expect(told()).toEqual([['Incoming video chat', true], 'over']);
  });

  it('has a call from Element first as a message, and then as what it is', async () => {
    const { win, told } = page('element', {
      AudioBufferSourceNode: class { loop = false; buffer = { duration: 2 }; start() {} addEventListener() {} disconnect() {} },
    });
    const n = new win.Notification('Room', {});
    await settle(200);
    const ring = new win.AudioBufferSourceNode();
    ring.loop = true;
    ring.start();
    await settle();
    expect(told()).toEqual([['Room', false], ['Room', true]]);
    expect(n).toBeDefined();
  });

  it('says so when a new page takes over, since the old one can no longer be answered', () => {
    const send = vi.fn();
    const { win, doc } = page('slack');
    startNotifyBridge('slack', { ipc: { send, on: () => {} }, win, doc });
    expect(send.mock.calls).toEqual([['service:call-ended']]);
  });

  describe('from Talk', () => {
    const talk = (states: number[], features = ['call-notification-state-api'], type = 'call') => {
      const asked: string[] = [];
      const p = page('talk', {
        OC: { webroot: '/cloud', getCapabilities: () => ({ spreed: { features } }) },
        fetch: async (url: string) => {
          asked.push(url);
          if (url.includes('/notifications/')) return { status: 200, json: async () => ({ ocs: { data: { object_type: type, object_id: 'room1' } } }) };
          return { status: states.length > 1 ? states.shift() : states[0], json: async () => null };
        },
      });
      return { ...p, asked };
    };

    it('lasts for as long as the server says', async () => {
      const { win, told, asked } = talk([200, 503, 200, 201]);
      new win.Notification('Ann would like to talk with you', { tag: '4711' });
      await settle();
      expect(told()).toEqual([['Ann would like to talk with you', false], ['Ann would like to talk with you', true]]);
      await settle(ASK_EVERY_MS * 2);
      expect(told()).toHaveLength(2);
      await settle(ASK_EVERY_MS);
      expect(told()[2]).toBe('over');
      expect(asked.slice(0, 2)).toEqual([
        '/cloud/ocs/v2.php/apps/notifications/api/v2/notifications/4711',
        '/cloud/ocs/v2.php/apps/spreed/api/v4/call/room1/notification-state',
      ]);
      const before = asked.length;
      await settle(60_000);
      expect(asked).toHaveLength(before);
    });

    it('is not every notification', async () => {
      const { win, told, asked } = talk([200], undefined, 'chat');
      new win.Notification('Ann', { tag: '4711' });
      new win.Notification('Ann', { tag: 'x' });
      await settle(10_000);
      expect(told()).toEqual([['Ann', false], ['Ann', false]]);
      expect(asked).toHaveLength(1);
    });

    it('ends after a while on a server that cannot say', async () => {
      const { win, told, asked } = talk([404], []);
      new win.Notification('Ann', { tag: '4711' });
      await settle(SILENT_MS - 1);
      expect(told()).toHaveLength(2);
      await settle(1);
      expect(told()[2]).toBe('over');
      expect(asked).toHaveLength(1);
    });
  });
});

describe('ringtones', () => {
  it('are heard when the service is in front, also the ones that do not loop', () => {
    const slack = page('slack');
    slack.on['service:visibility']({}, false);
    const ring = slack.sound({});
    ring.play();
    expect(ring.heard).toBe(0); // a message
    slack.doc.querySelector = (q: string) => (q.includes('huddle_invite_join') ? {} : null);
    ring.play();
    expect(ring.heard).toBe(1);

    const talk = page('talk');
    talk.on['service:visibility']({}, false);
    const ding = talk.sound({ src: 'https://nc/apps/notifications/img/notification.ogg' });
    const call = talk.sound({ src: 'https://nc/apps/notifications/img/talk.ogg?v=1' });
    ding.play();
    call.play();
    expect([ding.heard, call.heard]).toEqual([0, 1]);
  });

  it.each([
    ['cannot be played leaves the call up', 'NotSupportedError', SILENT_MS],
    ['was stopped before it got to play ends it', 'AbortError', BREAK_MS],
  ])('one that %s', async (_what, name, ms) => {
    const { win, sound, told } = page('whatsapp');
    new win.Notification('Ann', { requireInteraction: true });
    sound({ loop: true, refuses: Object.assign(new Error(), { name }) }).play();
    await settle(ms - 1);
    expect(told()).toEqual([['Ann', true]]);
    await settle(1);
    expect(told()).toEqual([['Ann', true], 'over']);
  });

  it('stop when Do Not Disturb is switched on, and can be heard again the next time', async () => {
    const { on, sound } = page('whatsapp');
    const ring = sound({ loop: true });
    ring.play();
    on['service:dnd']({}, true);
    expect(ring.muted).toBe(true);
    ring.pause();
    expect(ring.muted).toBe(false);
    ring.play();
    expect(ring.heard).toBe(1);
    ring.pause();
    on['service:dnd']({}, false);
    ring.play();
    expect(ring.heard).toBe(2);
  });

  // A Focus on a Mac can let Loft through, so the call may be on screen although nothing rings.
  it('mark a call also while Do Not Disturb keeps them silent', async () => {
    const messenger = page('messenger');
    messenger.on['service:dnd']({}, true);
    const ring = messenger.sound({ loop: true });
    ring.play();
    new messenger.win.Notification('Incoming video chat', {});
    await settle(20_000);
    expect(ring.heard).toBe(0);
    expect(messenger.told()).toEqual([['Incoming video chat', true]]);
    ring.pause();
    await settle(BREAK_MS);
    expect(messenger.told()).toEqual([['Incoming video chat', true], 'over']);

    const listeners: Array<() => void> = [];
    const disconnect = vi.fn();
    const element = page('element', {
      AudioBufferSourceNode: class {
        loop = false; buffer = { duration: 2 }; disconnect = disconnect;
        start() {} addEventListener(_ev: string, cb: () => void) { listeners.push(cb); }
      },
    });
    element.on['service:dnd']({}, true);
    new element.win.Notification('Room', {});
    const tone = new element.win.AudioBufferSourceNode();
    tone.loop = true;
    tone.start();
    await settle();
    expect(disconnect).toHaveBeenCalled();
    expect(element.told()).toEqual([['Room', false], ['Room', true]]);
    for (const stopped of listeners) stopped();
    await settle(BREAK_MS);
    expect(element.told()[2]).toBe('over');
  });
});
