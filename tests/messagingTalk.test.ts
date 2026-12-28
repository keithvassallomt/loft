// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { talkPage } from '../src/preload/messaging/talk';
import { PageError, type JobContext } from '../src/preload/messaging/page';

const NOTE = 'note1234', GAIL = 'gail1234', TEAM = 'team1234';
const room = (token: string, type: number, displayName: string, more: object = {}) =>
  ({ token, type, displayName, name: '', readOnly: 0, permissions: 254, attributes: 0, objectType: '', isArchived: false, ...more });
const ROOMS = [room(NOTE, 6, 'Note to self'), room(GAIL, 1, 'Gail Borg', { name: 'gail' }), room(TEAM, 2, 'Team')];

interface Asked { method: string; path: string; query: URLSearchParams; headers: Record<string, string>; body?: { message: string; referenceId: string }; signal: AbortSignal }
type Reply = { status: number; data?: unknown } | 'dead' | 'silent';

/** Time passes only by sleeping, for the page and for the clock it reads. */
let clock = 0;

/** The server's side, as documented and as measured on a live one. */
function fakeTalk(rooms: object[] = ROOMS, webroot = '') {
  const server = {
    asked: [] as Asked[],
    saved: [] as { token: string; message: string; referenceId: string }[],
    rooms: (): Reply => ({ status: 200, data: rooms }),
    /** What becomes of a message. The default is a good day. */
    post: (a: Asked): Reply => { server.keep(a); return { status: 201, data: { id: server.saved.length } }; },
    look: (a: Asked): Reply => {
      const token = a.path.split('/').pop();
      const mine = server.saved.filter((m) => m.token === token);
      return mine.length ? { status: 200, data: mine } : { status: 304 };
    },
    keep: (a: Asked): void => { server.saved.push({ token: a.path.split('/').pop()!, ...a.body! }); },
    posts: () => server.asked.filter((a) => a.method === 'POST'),
    looks: () => server.asked.filter((a) => a.method === 'GET' && a.path.startsWith('/v1/chat/')),
  };
  const fetch = (url: string, init: RequestInit): Promise<unknown> => {
    const base = `${webroot}/ocs/v2.php/apps/spreed/api`;
    expect(url.startsWith(base)).toBe(true);
    const at = new URL(url.slice(base.length), 'http://x');
    const a: Asked = {
      method: init.method!, path: at.pathname, query: at.searchParams, headers: init.headers as Record<string, string>,
      body: init.body ? JSON.parse(init.body as string) : undefined, signal: init.signal!,
    };
    server.asked.push(a);
    const reply = a.method === 'POST' ? server.post(a) : a.path === '/v4/room' ? server.rooms() : server.look(a);
    if (reply === 'dead') return Promise.reject(new TypeError('Failed to fetch'));
    if (reply === 'silent') return new Promise((_, no) => { a.signal.addEventListener('abort', () => no(new Error('aborted'))); });
    return Promise.resolve({ status: reply.status, json: () => ('data' in reply ? Promise.resolve({ ocs: { data: reply.data } }) : Promise.reject(new Error('no body'))) });
  };
  Object.assign(window, { fetch, OC: { webroot } });
  document.body.id = 'body-user';
  return server;
}

/** `finish` does what the bridge does once a job is answered. */
function context(over: { check?: () => void; budget?: number; onSleep?: (slept: number) => void } = {}) {
  let slept = 0;
  const tidies: Parameters<JobContext['afterwards']>[0][] = [];
  const sleep = async (ms: number): Promise<void> => {
    slept += ms; clock += ms;
    over.onSleep?.(slept);
    for (let i = 0; i < 8; i++) await Promise.resolve();
  };
  const timeLeft = (): number => (over.budget ?? 27_500) - slept;
  const check = over.check ?? ((): void => { if (timeLeft() <= 0) throw new PageError('Timeout', 'time'); });
  const ctx: JobContext = { sleep, check, timeLeft, clearToSend: async () => {}, afterwards: (t) => { tidies.push(t); } };
  return { ctx, slept: () => slept, finish: async () => { for (const t of tidies) await t({ sleep, check: () => {} }); } };
}
const page = () => talkPage(document, window);
const errorOf = async (work: Promise<unknown>): Promise<string> =>
  work.then(() => 'none', (e: unknown) => { if (e instanceof PageError) return e.code; throw e; });

beforeEach(() => {
  clock = 1_000_000;
  vi.spyOn(Date, 'now').mockImplementation(() => clock);
  vi.spyOn(console, 'error').mockImplementation(() => {});
  document.body.innerHTML = '';
  document.body.id = '';
});
afterEach(() => {
  vi.restoreAllMocks();
  for (const k of ['fetch', 'OC', 'OCA']) delete (window as unknown as Record<string, unknown>)[k];
});

describe('list', () => {
  it('lists chats, says who is behind one with a single person, and leaves out what is not a chat', async () => {
    const server = fakeTalk([
      ...ROOMS,
      room('pub12345', 3, ' Open house '),
      room('code1234', 1, 'Bob', { name: '0f8fad5b-d9cb-469f-a165-70867728950e' }),
      room('same1234', 1, 'carol', { name: 'carol' }),
      room('news1234', 4, 'Talk updates', { readOnly: 1 }),
      room('gone1234', 5, 'Dave', { readOnly: 1 }),
      room('arch1234', 2, 'Old team', { isArchived: true }),
      room('part1234', 2, 'Room 1', { objectType: 'room' }),
      room('call1234', 2, '+356 1234', { objectType: 'phone_temporary' }),
      // A message here goes to every subscriber.
      room('chan1234', 2, 'Announcements', { attributes: 8 | 16 }),
      room('none1234', 2, ''),
    ]);
    expect(await page().list(context().ctx)).toEqual({
      complete: true,
      chats: [
        { key: NOTE, title: 'Note to self', type: 'person' },
        { key: GAIL, title: 'Gail Borg', type: 'person', detail: 'gail' },
        { key: TEAM, title: 'Team', type: 'group' },
        { key: 'pub12345', title: 'Open house', type: 'group' },
        { key: 'code1234', title: 'Bob', type: 'person' },
        { key: 'same1234', title: 'carol', type: 'person' },
      ],
    });
    expect(server.asked).toHaveLength(1);
    expect(Object.fromEntries(server.asked[0].query)).toEqual({ noStatusUpdate: '1', includeLastMessage: '0' });
    expect(server.asked[0].headers).toMatchObject({ 'OCS-APIRequest': 'true', Accept: 'application/json' });
  });

  it('finds a server that lives in a folder', async () => {
    fakeTalk(ROOMS, '/cloud');
    expect((await page().list(context().ctx)).chats).toHaveLength(3);
  });

  it('tells signed out from still starting, before and after the page has loaded', async () => {
    const server = fakeTalk();
    document.body.id = 'body-login';
    let c = context();
    expect(await errorOf(page().list(c.ctx))).toBe('NotSignedIn');
    expect([c.slept(), server.asked.length]).toEqual([0, 0]);
    document.body.id = '';
    history.replaceState(null, '', '/index.php/apps/spreed/');
    c = context({ onSleep: (slept) => { if (slept === 3_000) document.body.id = 'body-user'; } });
    expect((await page().list(c.ctx)).complete).toBe(true);
    expect(c.slept()).toBeGreaterThanOrEqual(3_000);
    server.rooms = () => ({ status: 401, data: [] });
    expect(await errorOf(page().list(context().ctx))).toBe('NotSignedIn');
  });

  it("is signed out on another site's sign-in page, unless that is only passing through", async () => {
    fakeTalk();
    document.body.id = '';
    history.replaceState(null, '', '/realms/work/login');
    let c = context();
    expect(await errorOf(page().list(c.ctx))).toBe('NotSignedIn');
    expect(c.slept()).toBeLessThan(5_000);
    c = context({ onSleep: (slept) => { if (slept === 2_000) { history.replaceState(null, '', '/apps/spreed/'); document.body.id = 'body-user'; } } });
    expect((await page().list(c.ctx)).complete).toBe(true);
    // Talk's own address, with an error from the web server in place of the page.
    document.body.id = '';
    expect(await errorOf(page().list(context().ctx))).toBe('Timeout');
  });

  it('waits for the server to come back, but not for ever, and does not pester it', async () => {
    const server = fakeTalk();
    server.rooms = () => 'dead';
    let c = context();
    expect(await errorOf(page().list(c.ctx))).toBe('Failed');
    expect(c.slept()).toBeLessThan(14_000);
    expect(server.asked.length).toBeLessThan(14);
    server.rooms = () => 'silent';
    c = context();
    expect(await errorOf(page().list(c.ctx))).toBe('Failed');
    expect(c.slept()).toBeLessThan(14_000);
    c = context({ onSleep: (slept) => { if (slept > 4_000) server.rooms = () => ({ status: 200, data: ROOMS }); } });
    server.rooms = () => 'dead';
    expect((await page().list(c.ctx)).chats).toHaveLength(3);
    for (const reply of [{ status: 503, data: [] }, { status: 200 }, { status: 200, data: {} }]) {
      server.rooms = () => reply;
      expect(await errorOf(page().list(context().ctx))).toBe('Failed');
    }
  });

  it('asks nothing while the computer is offline', async () => {
    const server = fakeTalk();
    vi.spyOn(window.navigator, 'onLine', 'get').mockReturnValue(false);
    expect(await errorOf(page().list(context().ctx))).toBe('Failed');
    expect(server.asked).toEqual([]);
  });
});

describe('send', () => {
  const send = (key: string, text: string, c = context()) => page().send(key, text, c.ctx);

  it('sends only once Loft has cleared it to', async () => {
    const server = fakeTalk();
    const c = context();
    c.ctx.clearToSend = async () => { expect(server.posts()).toHaveLength(0); throw new PageError('Timeout', 'no'); };
    expect(await errorOf(send(GAIL, 'hi', c))).toBe('Timeout');
    expect(server.posts()).toHaveLength(0);
    c.ctx.clearToSend = async () => { expect(server.posts()).toHaveLength(0); };
    await send(GAIL, 'hi', c);
    expect(server.posts()).toHaveLength(1);
  });

  it('hands the server the exact words, once, and touches nothing on the page', async () => {
    const server = fakeTalk();
    document.body.innerHTML = '<p>as it was</p>';
    const text = 'Running *late*\n- milk\n\nsorry 🎉 <b> &amp;';
    await send(GAIL, text);
    expect(server.posts()).toHaveLength(1);
    expect(server.posts()[0]).toMatchObject({ path: `/v1/chat/${GAIL}`, body: { message: text, referenceId: expect.stringMatching(/^[0-9a-f]{64}$/) } });
    expect(server.posts()[0].headers).toMatchObject({ 'Content-Type': 'application/json', 'OCS-APIRequest': 'true' });
    expect(Object.keys(server.posts()[0].body!)).toEqual(['message', 'referenceId']);
    expect(server.looks()).toEqual([]);
    expect(document.body.innerHTML).toBe('<p>as it was</p>');
    expect(page().sendTouchesPage).toBe(false);
  });

  it('gives every message a tag of its own', async () => {
    const server = fakeTalk();
    await send(GAIL, 'yes'); await send(GAIL, 'yes');
    expect(new Set(server.saved.map((m) => m.referenceId)).size).toBe(2);
  });

  it('never asks the server about a chat that is not in the list', async () => {
    const server = fakeTalk([...ROOMS, room('arch1234', 2, 'Old', { isArchived: true }), room('chan1234', 2, 'News', { attributes: 8 })]);
    const c = context();
    for (const key of ['', 'abc', 'Gail1234', '../room', 'gail1234/x', 'a'.repeat(31)]) expect(await errorOf(send(key, 'hi', c)), key).toBe('NotFound');
    expect([c.slept(), server.asked.length]).toEqual([0, 0]);
    for (const key of ['nope1234', 'arch1234', 'chan1234']) expect(await errorOf(send(key, 'hi')), key).toBe('NotFound');
    expect(new Set(server.asked.map((a) => a.path))).toEqual(new Set(['/v4/room']));
  });

  it('refuses chats the user cannot write in', async () => {
    const server = fakeTalk([room('read1234', 2, 'Locked', { readOnly: 1 }), room('mute1234', 2, 'Muted', { permissions: 126 }), { token: 'oldd1234', type: 2, displayName: 'Old server' }]);
    expect(await errorOf(send('read1234', 'hi'))).toBe('Failed');
    expect(await errorOf(send('mute1234', 'hi'))).toBe('Failed');
    expect(server.posts()).toEqual([]);
    await send('oldd1234', 'hi');
    expect(server.posts()).toHaveLength(1);
  });

  it('would rather not begin with too little time left, or once offline', async () => {
    const server = fakeTalk();
    expect(await errorOf(send(GAIL, 'hi', context({ budget: 3_000 })))).toBe('Timeout');
    const online = vi.spyOn(window.navigator, 'onLine', 'get').mockReturnValueOnce(true).mockReturnValue(false);
    expect(await errorOf(send(GAIL, 'hi'))).toBe('Failed');
    online.mockRestore();
    expect(server.posts()).toEqual([]);
  });

  it('says nothing went when the server turned the message away', async () => {
    const server = fakeTalk();
    for (const status of [403, 404, 412, 413, 429]) {
      server.post = () => ({ status, data: { error: 'message' } });
      expect(await errorOf(send(GAIL, 'hi')), String(status)).toBe('Failed');
    }
    server.post = () => ({ status: 401 });
    expect(await errorOf(send(GAIL, 'hi'))).toBe('NotSignedIn');
    expect([server.posts().length, server.looks().length]).toEqual([6, 0]);
  });

  it('looks the message up when the answer got lost, and believes what it finds', async () => {
    const server = fakeTalk();
    const lost: Record<string, Reply> = {
      'connection cut': 'dead', 'no answer': 'silent', gateway: { status: 502 }, 'error afterwards': { status: 400, data: { error: 'message' } },
      'answer cut short': { status: 201 }, 'no number': { status: 201, data: { id: 'x' } },
    };
    for (const [why, reply] of Object.entries(lost)) {
      server.post = (a) => { server.keep(a); return reply; };
      expect(await errorOf(send(GAIL, 'hi')), why).toBe('none');
    }
    expect(server.saved).toHaveLength(6);
    // Only looking: it must not mark the chat as read.
    expect(Object.fromEntries(server.looks()[0].query)).toMatchObject({ lookIntoFuture: '0', setReadMarker: '0', markNotificationsAsRead: '0', noStatusUpdate: '1' });
  });

  it('waits for a slow server to finish saving, and for the connection to come back', async () => {
    const server = fakeTalk();
    server.post = () => 'dead';
    const look = server.look;
    let looks = 0;
    server.look = (a) => { looks += 1; if (looks < 4) return 'dead'; if (looks === 5) server.keep(server.posts()[0]); return look(a); };
    await send(GAIL, 'hi');
    expect(looks).toBe(5);
    expect(server.posts()).toHaveLength(1);
  });

  it('says nothing went when the server is done with it and does not have it', async () => {
    const server = fakeTalk();
    server.saved.push({ token: GAIL, message: 'hi', referenceId: 'somebody else' });
    server.post = () => ({ status: 400, data: { error: 'message' } });
    expect(await errorOf(send(GAIL, 'hi'))).toBe('Failed');
    server.saved.length = 0; // A chat with nothing in it answers in another way.
    expect(await errorOf(send(GAIL, 'hi'))).toBe('Failed');
    // It passed the message on, and only the other server knows what became of it.
    const far = fakeTalk([room(GAIL, 1, 'Gail', { remoteServer: 'https://far.example' })]);
    far.post = () => ({ status: 400, data: {} });
    expect(await errorOf(send(GAIL, 'hi'))).toBe('Unconfirmed');
  });

  it("won't promise anything when it can't find out, and sends once whatever happens", async () => {
    const server = fakeTalk();
    for (const reply of ['dead', 'silent', { status: 500, data: { id: 5 } }, { status: 201 }, { status: 201, data: { id: 0 } }] as Reply[]) for (const look of [() => ({ status: 304 }), () => 'dead', () => 'silent', () => ({ status: 500 })] as (() => Reply)[]) {
      server.asked.length = 0;
      server.post = () => reply;
      server.look = look;
      const c = context();
      expect(await errorOf(send(GAIL, 'hi', c))).toBe('Unconfirmed');
      expect(server.posts()).toHaveLength(1);
      expect(c.slept()).toBeLessThanOrEqual(27_500 + 50);
      // Given up on, so it mustn't leave later.
      expect(server.posts()[0].signal.aborted).toBe(true);
    }
  });

  it('takes three looks for a message that is not there, and no more', async () => {
    const server = fakeTalk();
    server.post = () => 'dead';
    const c = context();
    expect(await errorOf(send(GAIL, 'hi', c))).toBe('Unconfirmed');
    expect(server.looks()).toHaveLength(3);
    expect(c.slept()).toBeLessThan(3_000);
  });

  it('gives no other error than that once the message is out', async () => {
    const server = fakeTalk();
    server.post = () => 'silent';
    const check = (): void => { if (server.posts().length) throw new PageError('Timeout', 'time'); };
    expect(await errorOf(send(GAIL, 'hi', context({ check })))).toBe('Unconfirmed');
  });
});

describe('compose', () => {
  /** The page: one box for the chat in the address, which follows Talk's store of drafts. */
  function screen(opts: { open?: string; drafts?: Record<string, string>; mangle?: (t: string) => string; extra?: string; stuck?: boolean; closed?: boolean; blank?: boolean } = {}) {
    const drafts: Record<string, string> = { ...opts.drafts };
    const state = { token: '', writes: 0, pushed: [] as unknown[], route: { name: 'root', fullPath: '/apps/spreed', params: {}, query: {} } as { name: string; fullPath: string; params: { token?: string }; query: { threadId?: string } } };
    const box = (): HTMLElement | null => document.querySelector('.rich-contenteditable__input');
    const show = (): void => { const b = box(); if (b && !opts.blank) b.innerHTML = (drafts[state.token] ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/\n/g, '<br>'); };
    const go = (path: string): void => {
      state.pushed.push(path);
      const [, token, thread] = /^\/call\/([^?]+)(?:\?threadId=(\d+))?/.exec(path) ?? [];
      state.route = token ? { name: 'conversation', fullPath: path, params: { token }, query: thread ? { threadId: thread } : {} } : { name: 'root', fullPath: path, params: {}, query: {} };
      if (opts.stuck) return;
      state.token = token ?? '';
      document.querySelector('main')!.innerHTML = token
        ? `<div class="new-message-form">${opts.extra ?? ''}<div class="rich-contenteditable__input" tabindex="0" contenteditable="${opts.closed ? 'false' : 'plaintext-only'}"></div></div>` : '';
      show();
    };
    const store = {
      getChatInput: (t: string) => drafts[t] ?? '',
      setChatInput: (d: { token: string; text: string }) => { state.writes += 1; drafts[d.token] = (opts.mangle ?? ((x) => x))(d.text).trim(); show(); },
      removeChatInput: (t: string) => { delete drafts[t]; show(); },
    };
    const instance = {
      $router: {
        currentRoute: { get value() { return state.route; } },
        push: (to: string | { name: string; params: { token: string } }) => { go(typeof to === 'string' ? to : `/call/${to.params.token}`); return Promise.resolve(); },
      },
      $pinia: { _s: new Map<string, unknown>([['chatExtras', store], ['token', { get token() { return state.token; } }]]) },
    };
    Object.assign(window, { OCA: { Talk: { instance } } });
    document.body.innerHTML = '<div id="app"><main></main></div>';
    if (opts.open) { go(opts.open); state.pushed = []; }
    return { state, drafts, box, go, instance };
  }
  const compose = (key: string, text: string, c = context()) => page().compose(key, text, c.ctx);

  it('opens the chat, writes the exact words and stays there, sending nothing', async () => {
    const server = fakeTalk();
    const s = screen({ open: `/call/${TEAM}`, drafts: { [TEAM]: 'to the team' } });
    const c = context();
    await compose(GAIL, '- milk\n\n*eggs* 🎉 <b> &amp;', c);
    await c.finish();
    expect(s.drafts).toEqual({ [TEAM]: 'to the team', [GAIL]: '- milk\n\n*eggs* 🎉 <b> &amp;' });
    expect(s.state).toMatchObject({ token: GAIL, pushed: [`/call/${GAIL}`] });
    expect(document.activeElement).toBe(s.box());
    expect(server.posts()).toEqual([]);
  });

  it('opens nothing when the chat is there already, but leaves a thread for the chat itself', async () => {
    fakeTalk();
    let s = screen({ open: `/call/${GAIL}` });
    await compose(GAIL, ' hi ');
    expect(s.state.pushed).toEqual([]);
    expect(s.drafts[GAIL]).toBe('hi');
    s = screen({ open: `/call/${GAIL}?threadId=5` });
    await compose(GAIL, 'hi');
    expect(s.state.pushed).toEqual([`/call/${GAIL}`]);
  });

  it('never opens a chat that would join a call', async () => {
    fakeTalk([room('voic1234', 2, 'Lounge', { attributes: 1 })]);
    const s = screen();
    expect(await errorOf(compose('voic1234', 'hi'))).toBe('Failed');
    expect(s.state.pushed).toEqual([]);
  });

  it("refuses over the user's draft, reply or file, untouched, and stays to show it", async () => {
    fakeTalk();
    let s = screen({ open: `/call/${TEAM}`, drafts: { [GAIL]: 'half a tho' } });
    let c = context();
    expect(await errorOf(compose(GAIL, 'hi', c))).toBe('DraftInTheWay');
    await c.finish();
    expect(s.drafts).toEqual({ [GAIL]: 'half a tho' });
    expect(s.state.token).toBe(GAIL);
    for (const extra of ['<div class="new-message-form__quote"></div>', '<div class="new-message-form__hint new-message-form__hint--scheduled"></div>', '<div class="new-message-form__thread-title"></div>', '<div class="upload-editor"></div>']) {
      s = screen({ extra });
      c = context();
      expect(await errorOf(compose(GAIL, 'hi', c)), extra).toBe('DraftInTheWay');
      await c.finish();
      expect(s.state).toMatchObject({ token: GAIL, writes: 0 });
    }
    // Saved, but not on show yet.
    s = screen({ drafts: { [GAIL]: 'half' }, blank: true });
    expect(await errorOf(compose(GAIL, 'hi'))).toBe('DraftInTheWay');
    expect(s.drafts).toEqual({ [GAIL]: 'half' });
    // Typed a moment ago, so not in the store yet. Then a mention, which isn't text.
    for (const html of ['half', '<span>@bob</span>']) {
      s = screen({ open: `/call/${GAIL}` });
      s.box()!.innerHTML = html;
      expect(await errorOf(compose(GAIL, 'hi'))).toBe('DraftInTheWay');
      expect([s.drafts, s.box()!.innerHTML]).toEqual([{}, html]);
    }
  });

  it("doesn't hang up a call, drop a file or stop a recording in another chat", async () => {
    fakeTalk();
    for (const html of ['<div class="in-call"></div>', '<div class="new-message-form"><div class="upload-editor"></div></div>', '<div class="audio-recorder"><div class="recording-indicator"></div></div>', '<div class="modal-mask"></div>']) {
      const s = screen();
      document.body.insertAdjacentHTML('beforeend', html);
      const c = context();
      expect(await errorOf(compose(GAIL, 'hi', c)), html).toBe('Busy');
      await c.finish();
      expect(s.state.pushed).toEqual([]);
    }
    // A window Talk keeps around closed, and a call in this very chat.
    const s = screen({ open: `/call/${GAIL}` });
    document.body.insertAdjacentHTML('beforeend', '<div class="modal-mask" style="display: none"></div><div class="in-call"></div>');
    await compose(GAIL, 'hi');
    expect(s.drafts[GAIL]).toBe('hi');
  });

  it('takes its text back and returns to where the user was when it cannot finish', async () => {
    fakeTalk();
    for (const opts of [{ mangle: (t: string) => t.toUpperCase() }, { blank: true }]) {
      const s = screen({ open: `/call/${TEAM}`, drafts: { [TEAM]: 'to the team' }, ...opts });
      const c = context();
      expect(await errorOf(compose(GAIL, 'hello', c))).toBe('Failed');
      expect(s.drafts).toEqual({ [TEAM]: 'to the team' });
      await c.finish();
      expect(s.state.route.fullPath).toBe(`/call/${TEAM}`);
    }
  });

  it('leaves what the user added, and stays with them', async () => {
    fakeTalk();
    const s = screen({ blank: true });
    const c = context({ onSleep: () => { if (s.drafts[GAIL] === 'hello') s.drafts[GAIL] = 'hello and mine'; } });
    expect(await errorOf(compose(GAIL, 'hello', c))).toBe('Failed');
    expect(s.drafts[GAIL]).toBe('and mine');
    await c.finish();
    expect(s.state.token).toBe(GAIL);
  });

  it('does not follow the user to another chat', async () => {
    fakeTalk();
    const s = screen({ open: '/apps/spreed', blank: true });
    const c = context({ onSleep: () => { if (s.drafts[GAIL]) s.go(`/call/${TEAM}`); } });
    expect(await errorOf(compose(GAIL, 'hello', c))).toBe('Failed');
    await c.finish();
    expect(s.drafts).toEqual({});
    expect(s.state.token).toBe(TEAM);
  });

  it('notices when the user changes chat at the last moment, before or after writing', async () => {
    fakeTalk();
    let s = screen();
    // Not at once: the box has to be found first.
    let c = context({ onSleep: (slept) => { if (slept > 100 && s.state.token === GAIL) s.go(`/call/${TEAM}`); } });
    expect(await errorOf(compose(GAIL, 'hello', c))).toBe('Failed');
    expect(s.state.writes).toBe(0);
    s = screen({ blank: true });
    c = context({ onSleep: () => {
      if (!s.drafts[GAIL]) return;
      s.box()!.innerHTML = 'hello';
      s.state.route = { ...s.state.route, params: { token: TEAM } };
    } });
    expect(await errorOf(compose(GAIL, 'hello', c))).toBe('Failed');
    expect(s.drafts).toEqual({});
  });

  it('gives up on a chat that does not open, and on a Talk it does not know', async () => {
    fakeTalk();
    for (const opts of [{ stuck: true }, { closed: true }]) {
      const s = screen(opts);
      const c = context();
      expect(await errorOf(compose(GAIL, 'hi', c))).toBe('Failed');
      expect(c.slept()).toBeLessThan(10_000);
      expect(s.drafts).toEqual({});
    }
    const s = screen();
    s.instance.$pinia._s.delete('chatExtras');
    expect(await errorOf(compose(GAIL, 'hi'))).toBe('Failed');
    delete (window as unknown as { OCA?: unknown }).OCA;
    expect(await errorOf(compose(GAIL, 'hi'))).toBe('Failed');
  });

  it('never writes while the page shows one chat and the box belongs to another', async () => {
    fakeTalk();
    for (const [shown, box] of [[GAIL, TEAM], [TEAM, GAIL]]) {
      const s = screen({ open: `/call/${shown}` });
      s.state.token = box;
      s.instance.$router.push = () => new Promise(() => {});
      expect(await errorOf(compose(GAIL, 'hi'))).toBe('Failed');
      expect(s.state.writes).toBe(0);
    }
  });
});
