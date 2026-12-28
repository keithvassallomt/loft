// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { boxRoom, elementPage } from '../src/preload/messaging/element';
import { PageError, type JobContext } from '../src/preload/messaging/page';

const GAIL = '!gail:example.org', TEAM = '!team:example.org', ME = '@me:example.org';

type Listener = (event: unknown, status: unknown) => void;
class FakeEvent {
  listeners: Listener[] = [];
  constructor(readonly txnId: string, public status: string) {}
  getTxnId(): string { return this.txnId; }
  on(_name: string, fn: Listener): void { this.listeners.push(fn); }
  become(status: string): void { this.status = status; for (const fn of this.listeners) fn(this, status); }
}
interface FakeRoom {
  id: string; name: string; members?: string[]; size?: number; named?: boolean;
  membership?: string; type?: string; maySend?: boolean;
}
const others = (r: FakeRoom): string[] => r.members ?? ['@gail:example.org'];

/** Element as measured on the live one: the client on the window, and one composer per open room. */
function fakeElement(rooms: FakeRoom[], opts: { direct?: unknown; sync?: string; ready?: boolean; sliding?: unknown } = {}) {
  const pending = new Map<string, FakeEvent[]>(rooms.map((r) => [r.id, []]));
  const el = {
    sync: opts.sync ?? 'SYNCING', ready: opts.ready ?? true,
    sent: [] as { room: string; thread: unknown; content: Record<string, unknown> }[],
    pending: (id: string) => pending.get(id)!,
    /** What becomes of a message. The default is what the server does on a good day. */
    server: (event: FakeEvent): Promise<{ event_id?: unknown }> => {
      event.become('encrypting'); event.become('sending'); event.become('sent');
      return Promise.resolve({ event_id: '$abc' });
    },
    cancellable: true,
  };
  const client = {
    getUserId: () => ME,
    isInitialSyncComplete: () => el.ready,
    getSyncState: () => el.sync,
    getVisibleRooms: () => rooms.map((r) => ({
      roomId: r.id, name: r.name,
      getMyMembership: () => r.membership ?? 'join',
      getType: () => r.type,
      maySendMessage: () => r.maySend ?? true,
      getJoinedMemberCount: () => r.size ?? others(r).length + 1,
      getInvitedMemberCount: () => 0,
      getPendingEvents: () => pending.get(r.id)!,
      getMembers: () => [ME, ...others(r)].map((userId) => ({ userId })),
      currentState: { getStateEvents: () => (r.named ? {} : null) },
    })),
    getAccountData: () => ({ getContent: () => opts.direct ?? { '@gail:example.org': [GAIL] } }),
    sendMessage: vi.fn((room: string, thread: null, content: Record<string, unknown>, txnId: string) => {
      const list = pending.get(room)!;
      const event = new FakeEvent(txnId, 'sending');
      const blocked = list.some((e) => e.status === 'not_sent');
      list.push(event);
      if (blocked) { event.status = 'not_sent'; return Promise.reject(new Error('Event blocked by other events not yet sent')); }
      el.sent.push({ room, thread, content });
      return el.server(event).then(
        (res) => { list.splice(list.indexOf(event), 1); return res; },
        (err: unknown) => { event.become('not_sent'); throw err; },
      );
    }),
    cancelPendingEvent: vi.fn((event: FakeEvent) => {
      if (!el.cancellable || !['queued', 'not_sent', 'encrypting'].includes(event.status)) throw new Error('cannot cancel');
      event.become('cancelled');
      for (const list of pending.values()) if (list.includes(event)) list.splice(list.indexOf(event), 1);
    }),
  };
  Object.assign(window, {
    mxMatrixClientPeg: { get: () => client },
    mxSettingsStore: { getValue: () => opts.sliding ?? false },
  });
  return { el, client };
}

/** Time passes only by sleeping. `finish` does what the bridge does once a job is answered. */
function context(over: { check?: () => void; budget?: number; onSleep?: (slept: number) => void } = {}) {
  let slept = 0;
  const tidies: Parameters<JobContext['afterwards']>[0][] = [];
  // A real turn of the event loop, because the client answers through promises.
  const sleep = async (ms: number): Promise<void> => { slept += ms; over.onSleep?.(slept); await Promise.resolve(); await Promise.resolve(); };
  const ctx: JobContext = {
    sleep, check: over.check ?? (() => {}), timeLeft: () => (over.budget ?? 27_500) - slept, clearToSend: async () => {}, afterwards: (t) => { tidies.push(t); },
  };
  return { ctx, slept: () => slept, finish: async () => { for (const t of tidies) await t({ sleep, check: () => {} }); } };
}
const page = () => elementPage(document, window);
const errorOf = async (work: Promise<unknown>): Promise<string> =>
  work.then(() => 'none', (e: unknown) => { if (e instanceof PageError) return e.code; throw e; });

let log: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  document.body.innerHTML = '';
  window.location.hash = '';
  log = vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.stubGlobal('DataTransfer', class { d: Record<string, string> = {}; setData(k: string, v: string) { this.d[k] = v; } getData(k: string) { return this.d[k]; } });
  vi.stubGlobal('ClipboardEvent', class extends Event {
    clipboardData: unknown;
    constructor(t: string, i: EventInit & { clipboardData?: unknown }) { super(t, i); this.clipboardData = i.clipboardData; }
  });
  Object.assign(window, { DataTransfer: globalThis.DataTransfer, ClipboardEvent: globalThis.ClipboardEvent });
});
afterEach(() => { log.mockRestore(); for (const k of ['mxMatrixClientPeg', 'mxSettingsStore']) delete (window as unknown as Record<string, unknown>)[k]; });

describe('list', () => {
  it('lists joined rooms, says who is behind a direct chat, and leaves out what is not a chat', async () => {
    fakeElement([
      { id: GAIL, name: 'Gail Borg' },
      { id: TEAM, name: ' Team ', size: 8, named: true },
      { id: '!space:x', name: 'Work', type: 'm.space' },
      { id: '!invite:x', name: 'Stranger', membership: 'invite' },
      // Sending here would reach nobody, and "sent" would sound as though it had.
      { id: '!gone:x', name: 'Empty room (was Gail)', members: [] },
      { id: '!notes:x', name: 'Notes', members: [], named: true },
    ]);
    expect(await page().list(context().ctx)).toEqual({
      complete: true,
      chats: [
        { key: GAIL, title: 'Gail Borg', type: 'person', detail: 'gail on example.org' },
        { key: TEAM, title: 'Team', type: 'group', detail: '8 members' },
        { key: '!notes:x', title: 'Notes', type: 'group' },
      ],
    });
  });

  it('claims a complete list only when Element proves it loads every room', async () => {
    for (const sliding of [true, 'maybe', null]) {
      fakeElement([{ id: GAIL, name: 'Gail' }], { sliding });
      if (sliding === null) delete (window as unknown as Record<string, unknown>).mxSettingsStore;
      expect((await page().list(context().ctx)).complete).toBe(false);
    }
  });

  it('waits for the first sync, tells signed out apart, and copes with odd account data', async () => {
    const { el } = fakeElement([{ id: GAIL, name: 'Gail' }], { ready: false, direct: { '@gail:example.org': 'odd' } });
    const c = context({ onSleep: (slept) => { if (slept > 1_000) el.ready = true; } });
    expect((await page().list(c.ctx)).chats).toEqual([{ key: GAIL, title: 'Gail', type: 'group', detail: '2 members' }]);
    // The same page shows while Element confirms a sign-in that did work.
    el.ready = false;
    document.body.innerHTML = '<div class="mx_AuthPage"></div>';
    let checks = 0;
    const check = (): void => { if (++checks > 3) throw new PageError('Timeout', 'time'); };
    expect(await errorOf(page().list(context({ check }).ctx))).toBe('Timeout');
    // The server ended the session, and Element keeps its data and its client for the next one.
    localStorage.setItem('mx_soft_logout', 'true');
    expect(await errorOf(page().list(context().ctx))).toBe('NotSignedIn');
    localStorage.clear();
    Object.assign(window, { mxMatrixClientPeg: { get: () => null } });
    expect(await errorOf(page().list(context().ctx))).toBe('NotSignedIn');
  });
});

describe('send', () => {
  const send = (key: string, text: string, c = context()) => page().send(key, text, c.ctx);

  it('hands Element the exact words, mentions nobody, and never opens the room', async () => {
    const { el } = fakeElement([{ id: GAIL, name: 'Gail' }]);
    window.location.hash = '#/room/!other:x';
    await send(GAIL, 'Running *late*\n\nsorry 🎉 @bob');
    expect(el.sent).toEqual([{ room: GAIL, thread: null, content: { msgtype: 'm.text', body: 'Running *late*\n\nsorry 🎉 @bob', 'm.mentions': {} } }]);
    expect(window.location.hash).toBe('#/room/!other:x');
    expect(page().sendTouchesPage).toBe(false);
  });

  it('sends only once Loft has cleared it to', async () => {
    const { el } = fakeElement([{ id: GAIL, name: 'Gail' }]);
    const c = context();
    c.ctx.clearToSend = async () => { expect(el.sent).toHaveLength(0); throw new PageError('Timeout', 'no'); };
    expect(await errorOf(send(GAIL, 'hi', c))).toBe('Timeout');
    expect(el.sent).toHaveLength(0);
    c.ctx.clearToSend = async () => { expect(el.sent).toHaveLength(0); };
    await send(GAIL, 'hi', c);
    expect(el.sent).toHaveLength(1);
  });

  it('gives every message an id of its own', async () => {
    const { client } = fakeElement([{ id: GAIL, name: 'Gail' }]);
    await send(GAIL, 'yes'); await send(GAIL, 'yes');
    const ids = client.sendMessage.mock.calls.map((c) => c[3]);
    expect(new Set(ids).size).toBe(2);
  });

  it('refuses rooms it does not know, cannot write in, or may not have loaded', async () => {
    const { el } = fakeElement([{ id: GAIL, name: 'Gail' }, { id: TEAM, name: 'News', maySend: false }, { id: '!s:x', name: 'Space', type: 'm.space' }]);
    for (const key of ['', 'gail', '#gail:example.org', '@gail:example.org', '!a b', '!nope:x', '!s:x']) expect(await errorOf(send(key, 'hi'))).toBe('NotFound');
    expect(await errorOf(send(TEAM, 'hi'))).toBe('Failed');
    Object.assign(window, { mxSettingsStore: { getValue: () => true } });
    expect(await errorOf(send('!nope:x', 'hi'))).toBe('Failed');
    expect(el.sent).toEqual([]);
  });

  it('refuses while Element is not connected, and waits for one that is connecting', async () => {
    const { el } = fakeElement([{ id: GAIL, name: 'Gail' }], { sync: 'RECONNECTING' });
    expect(await errorOf(send(GAIL, 'hi'))).toBe('Failed');
    expect(el.sent).toEqual([]);
    await send(GAIL, 'hi', context({ onSleep: (slept) => { if (slept > 2_000) el.sync = 'SYNCING'; } }));
    expect(el.sent).toHaveLength(1);
  });

  it('refuses when an earlier message is stuck, instead of joining the queue behind it', async () => {
    const { el, client } = fakeElement([{ id: GAIL, name: 'Gail' }]);
    el.pending(GAIL).push(new FakeEvent('old', 'not_sent'));
    expect(await errorOf(send(GAIL, 'hi'))).toBe('Failed');
    expect(client.sendMessage).not.toHaveBeenCalled();
    expect(el.pending(GAIL).map((e) => e.txnId)).toEqual(['old']);
  });

  it('would rather not begin with too little time left', async () => {
    const { el } = fakeElement([{ id: GAIL, name: 'Gail' }]);
    expect(await errorOf(send(GAIL, 'hi', context({ budget: 2_999 })))).toBe('Timeout');
    expect(el.sent).toEqual([]);
  });

  it('says nothing went, and leaves nothing behind, when the message never left', async () => {
    const { el } = fakeElement([{ id: GAIL, name: 'Gail' }]);
    // Encryption refused: somebody's identity changed, say.
    el.server = async (event) => { event.become('encrypting'); throw new Error('identity changed'); };
    expect(await errorOf(send(GAIL, 'hi'))).toBe('Failed');
    expect(el.pending(GAIL)).toEqual([]);
    // Element parked it behind one that failed a moment ago.
    el.server = async () => { throw new Error('unused'); };
    const getter = el.pending(GAIL);
    const stuck = new FakeEvent('old', 'sending');
    getter.push(stuck);
    const c = context();
    const realTimeLeft = c.ctx.timeLeft;
    c.ctx.timeLeft = () => { stuck.status = 'not_sent'; return realTimeLeft(); };
    expect(await errorOf(send(GAIL, 'hi', c))).toBe('Failed');
    expect(getter.map((e) => e.txnId)).toEqual(['old']);
  });

  it('says nothing went when the server refused it', async () => {
    const { el } = fakeElement([{ id: GAIL, name: 'Gail' }]);
    for (const httpStatus of [403, 413, 429]) {
      el.server = async (event) => { event.become('encrypting'); event.become('sending'); throw Object.assign(new Error('no'), { httpStatus }); };
      expect(await errorOf(send(GAIL, 'hi'))).toBe('Failed');
      expect(el.pending(GAIL)).toEqual([]);
    }
  });

  it("won't promise anything once the server may have it, and leaves the message for the user to see", async () => {
    const { el, client } = fakeElement([{ id: GAIL, name: 'Gail' }]);
    for (const error of [new TypeError('Failed to fetch'), Object.assign(new Error('x'), { httpStatus: 502 }), Object.assign(new Error('x'), { httpStatus: 408 })]) {
      el.pending(GAIL).length = 0;
      el.server = async (event) => { event.become('encrypting'); event.become('sending'); throw error; };
      expect(await errorOf(send(GAIL, 'hi'))).toBe('Unconfirmed');
      expect(el.pending(GAIL).map((e) => e.status)).toEqual(['not_sent']);
    }
    expect(client.cancelPendingEvent).not.toHaveBeenCalled();
  });

  it('is unconfirmed without an id from the server, whatever else came back', async () => {
    const { el } = fakeElement([{ id: GAIL, name: 'Gail' }]);
    for (const answer of [{}, { event_id: 5 }, { event_id: '~local' }]) {
      el.server = async (event) => { event.become('sending'); return answer; };
      expect(await errorOf(send(GAIL, 'hi'))).toBe('Unconfirmed');
    }
  });

  it('cancels what is still on this computer when the time is up, and only that', async () => {
    const { el, client } = fakeElement([{ id: GAIL, name: 'Gail' }]);
    const hang = (last: string) => (event: FakeEvent): Promise<never> => { event.become(last); return new Promise(() => {}); };
    for (const last of ['encrypting', 'queued']) {
      el.server = hang(last);
      expect(await errorOf(send(GAIL, 'hi'))).toBe('Timeout');
      expect(el.pending(GAIL)).toEqual([]);
    }
    el.server = hang('sending');
    expect(await errorOf(send(GAIL, 'hi'))).toBe('Unconfirmed');
    el.pending(GAIL).length = 0;
    // The cancel didn't take, so it may go after all.
    el.server = hang('encrypting');
    el.cancellable = false;
    expect(await errorOf(send(GAIL, 'hi'))).toBe('Unconfirmed');
    // Nor did this one, and Element said nothing about it.
    el.pending(GAIL).length = 0;
    client.cancelPendingEvent.mockImplementationOnce(() => {});
    expect(await errorOf(send(GAIL, 'hi'))).toBe('Unconfirmed');
  });
});

describe('compose', () => {
  /** A composer for the room in the address, replaced whenever that changes, with Element's saved drafts. */
  function composer(rooms: string[], drafts: Record<string, string> = {}, opts: { mangle?: (t: string) => string; owner?: string } = {}) {
    const state = { text: '', open: '' as string, pasted: 0 };
    const draw = (): void => {
      const id = /^#\/room\/(.+)$/.exec(window.location.hash)?.[1] ?? '';
      if (state.open) drafts[state.open] = state.text;
      state.open = rooms.includes(id) ? id : '';
      document.body.innerHTML = state.open ? '<div class="mx_MessageComposer"><div contenteditable="true" tabindex="0"></div></div>' : '';
      const box = document.querySelector('[contenteditable]');
      if (!box) return;
      state.text = drafts[state.open] ?? '';
      const model = { get parts() { return state.text ? [{ text: state.text }] : []; } };
      Object.assign(box, { __reactFiber$x: { memoizedProps: { model }, return: { memoizedProps: { room: { roomId: opts.owner ?? state.open } } } } });
      let selected = false;
      document.execCommand = ((command: string) => { if (command === 'selectAll') selected = true; else if (command === 'delete' && selected) state.text = ''; return true; }) as typeof document.execCommand;
      box.addEventListener('paste', (e) => {
        state.pasted += 1;
        state.text += (opts.mangle ?? ((t) => t))((e as unknown as { clipboardData: { getData(k: string): string } }).clipboardData.getData('text/plain'));
      });
    };
    // jsdom tells the page about a new address a moment later, as a browser does.
    const step = (): void => { if (window.location.hash !== `#/room/${state.open}`) draw(); };
    return { state, drafts, step, draw };
  }
  const compose = (key: string, text: string, c: ReturnType<typeof context>) => page().compose(key, text, c.ctx);

  it('opens the room, writes the text and stays there', async () => {
    fakeElement([{ id: GAIL, name: 'Gail' }]);
    const box = composer([GAIL]);
    const c = context({ onSleep: box.step });
    await compose(GAIL, 'Running late\n\nsorry 🎉', c);
    await c.finish();
    expect(box.state).toMatchObject({ open: GAIL, text: 'Running late\n\nsorry 🎉', pasted: 1 });
    expect(boxRoom(document.querySelector('[contenteditable]')!)).toBe(GAIL);
  });

  it("refuses over the user's draft or reply, untouched, and stays to show it", async () => {
    fakeElement([{ id: GAIL, name: 'Gail' }]);
    const box = composer([GAIL], { [GAIL]: 'half a tho' });
    let c = context({ onSleep: box.step });
    expect(await errorOf(compose(GAIL, 'hi', c))).toBe('DraftInTheWay');
    await c.finish();
    expect(box.state).toMatchObject({ open: GAIL, text: 'half a tho', pasted: 0 });
    // A reply with nothing written yet, in a room that wasn't open.
    box.state.text = '';
    window.location.hash = '#/home';
    box.draw();
    c = context({ onSleep: () => {
      box.step();
      if (box.state.open && !document.querySelector('.mx_ReplyPreview')) document.body.insertAdjacentHTML('beforeend', '<div class="mx_ReplyPreview"></div>');
    } });
    expect(await errorOf(compose(GAIL, 'hi', c))).toBe('DraftInTheWay');
    await c.finish();
    expect(window.location.hash).toBe(`#/room/${GAIL}`);
    expect(box.state.pasted).toBe(0);
  });

  it('takes its text back and returns to where the user was when it cannot finish', async () => {
    fakeElement([{ id: GAIL, name: 'Gail' }, { id: TEAM, name: 'Team', named: true }]);
    const box = composer([GAIL, TEAM], { [TEAM]: 'to the team' }, { mangle: (t) => t.toUpperCase() });
    window.location.hash = `#/room/${TEAM}`;
    box.draw();
    const c = context({ onSleep: box.step });
    expect(await errorOf(compose(GAIL, 'hello', c))).toBe('Failed');
    expect(box.state.text).toBe('');
    await c.finish();
    box.step();
    expect(box.state).toMatchObject({ open: TEAM, text: 'to the team' });
    expect(box.drafts[GAIL]).toBe('');
  });

  it('never types into the box of another room, or behind an open window', async () => {
    fakeElement([{ id: GAIL, name: 'Gail' }]);
    const box = composer([GAIL], {}, { owner: TEAM });
    expect(await errorOf(compose(GAIL, 'hi', context({ onSleep: box.step })))).toBe('Failed');
    expect(box.state.pasted).toBe(0);
    window.location.hash = '#/home';
    document.body.innerHTML = '<div class="mx_Dialog"></div>';
    expect(await errorOf(compose(GAIL, 'hi', context()))).toBe('Busy');
    expect(window.location.hash).toBe('#/home');
  });
});
