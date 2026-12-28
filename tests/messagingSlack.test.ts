// @vitest-environment jsdom
// @vitest-environment-options { "url": "https://app.slack.com/client/T0LOFT/C0GENERAL" }
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { slackPage } from '../src/preload/messaging/slack';
import { PageError, type JobContext } from '../src/preload/messaging/page';

const ME = 'U0MYSELF', GAIL = 'D0GAILBORG', SELF = 'D0MYSELF00', GENERAL = 'C0GENERAL', TEAM = 'C0LUNCHERS';
const HOME = `/client/T0LOFT/${GENERAL}`, KEY = 'xoxc-secret';
const person = (id: string, name: string, real_name: string, display_name = '') => ({ id, name, real_name, profile: { display_name } });
const PEOPLE = [
  person(ME, 'keith', 'Keith V'), person('U0GAIL', 'gail.b', 'Gail Borg'), person('U0ROB', 'rob', 'Robert Zahra', 'Bobby'),
  person('U0ANN', 'ann', 'Ann Vella', 'ann'), person('U0LONG', 'max', 'Max', 'Max Power'), person('U0EMOJI', 'joe', 'Joe Camilleri', '🎉'), person('U0BARE', 'bare', ''),
];
const im = (id: string, user: string, more: object = {}) => ({ id, user, is_im: true, is_user_deleted: false, ...more });
const CHATS = [
  // Measured: Slack calls these channels too, with the same kind of key.
  { id: TEAM, name: 'mpdm-x--y-1', is_channel: true, is_mpim: true, is_member: true, members: [ME, 'U0GAIL', 'U0ROB'] },
  { id: GENERAL, name: 'general', is_channel: true, is_member: true, is_archived: false },
  im(GAIL, 'U0GAIL'), im(SELF, ME),
];
/** Chats nobody can write in, or not this user. */
const CLOSED = [
  im('D0CLOSED00', 'U0GONE', { is_user_deleted: true }), { id: 'C0OLDSTUFF', name: 'old', is_channel: true, is_member: true, is_archived: true },
  { id: 'C0OTHERS00', name: 'others', is_channel: true, is_member: false },
];

interface Asked { method: string; args: Record<string, string>; url: string; init: RequestInit }
type Answer = { status?: number; json?: unknown } | 'dead' | 'silent';
const ok = (more: object = {}): Answer => ({ json: { ok: true, ...more } });
const no = (error: string, status = 200): Answer => ({ status, json: { ok: false, error } });

/** Time passes only by sleeping, for the page and for the clock it reads. */
let clock = 0;

/** The server's side, as documented and as measured on the live one. */
function fakeSlack(chats: { id: string }[] = CHATS, people = PEOPLE) {
  const server = {
    asked: [] as Asked[],
    saved: [] as { channel: string; client_msg_id: string }[],
    chats: (a: Asked): Answer => { void a; return ok({ channels: chats, response_metadata: { next_cursor: '' } }); },
    people: (a: Asked): Answer => ok({ users: people.filter((p) => a.args.users.split(',').includes(p.id)) }),
    info: (a: Asked): Answer => { const channel = chats.find((c) => c.id === a.args.channel); return channel ? ok({ channel }) : no('channel_not_found'); },
    /** What becomes of a message. The default is a good day. */
    post: (a: Asked): Answer => { server.keep(a); return ok({ ts: '1.2', channel: a.args.channel }); },
    look: (a: Asked): Answer => ok({ messages: server.saved.filter((m) => m.channel === a.args.channel) }),
    keep: (a: Asked): void => { server.saved.push(a.args as never); },
    of: (method: string) => server.asked.filter((a) => a.method === method),
    posts: () => server.of('chat.postMessage'),
    looks: () => server.of('conversations.history'),
  };
  const fetch = (url: string, init: RequestInit): Promise<unknown> => {
    const [, method] = /^\/api\/([a-zA-Z.]+)\?slack_route=T0LOFT$/.exec(url) ?? [];
    const a: Asked = { method, args: Object.fromEntries((init.body as FormData).entries()) as Record<string, string>, url, init };
    server.asked.push(a);
    const answers: Record<string, (a: Asked) => Answer> = {
      'users.conversations': server.chats, 'users.info': server.people, 'conversations.info': server.info,
      'chat.postMessage': server.post, 'conversations.history': server.look,
    };
    const answer = answers[method](a);
    if (answer === 'dead') return Promise.reject(new TypeError('Failed to fetch'));
    if (answer === 'silent') return new Promise((_, fail) => { init.signal!.addEventListener('abort', () => fail(new Error('aborted'))); });
    return Promise.resolve({ status: answer.status ?? 200, json: () => ('json' in answer ? Promise.resolve(answer.json) : Promise.reject(new Error('no body'))) });
  };
  Object.assign(window, { fetch });
  signIn();
  return server;
}
const signIn = (): void => localStorage.setItem('localConfig_v2', JSON.stringify({ teams: { T0LOFT: { token: KEY, user_id: ME } } }));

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
const page = () => slackPage(document, window);
const errorOf = async (work: Promise<unknown>): Promise<string> =>
  work.then(() => 'none', (e: unknown) => { if (e instanceof PageError) return e.code; throw e; });

let logged: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  clock = 1_000_000;
  vi.spyOn(Date, 'now').mockImplementation(() => clock);
  logged = vi.spyOn(console, 'error').mockImplementation(() => {});
  document.body.innerHTML = '';
  localStorage.clear();
  history.replaceState({ id: 'home' }, '', HOME);
});
afterEach(() => {
  // The key signs in as the user, so it may never end up in a log.
  expect(JSON.stringify(logged.mock.calls)).not.toContain(KEY);
  vi.restoreAllMocks();
  for (const k of ['fetch', 'rspackChunkGantryV2']) delete (window as unknown as Record<string, unknown>)[k];
});

describe('list', () => {
  it('lists people first, then channels, then chats with a few people', async () => {
    const server = fakeSlack();
    expect(await page().list(context().ctx)).toEqual({
      complete: true,
      chats: [
        { key: GAIL, title: 'Gail Borg', type: 'person', detail: 'gail.b' },
        { key: SELF, title: 'Keith V (you)', type: 'person' },
        { key: GENERAL, title: 'general', type: 'group' },
        { key: TEAM, title: 'Gail Borg, Bobby (Robert Zahra)', type: 'group' },
      ],
    });
    expect(server.asked.map((a) => a.method)).toEqual(['users.conversations', 'users.info']);
    expect(server.asked[0].args).toEqual({ token: KEY, types: 'public_channel,private_channel,mpim,im', exclude_archived: 'true', limit: '200' });
    expect(server.asked[0].init).toMatchObject({ method: 'POST', credentials: 'include' });
    // Each person once, whatever number of chats they are in.
    expect(server.asked[1].args.users.split(',').sort()).toEqual(['U0GAIL', ME, 'U0ROB']);
  });

  it('calls people what the user would, by the name they chose or their own', async () => {
    fakeSlack(['U0ROB', 'U0ANN', 'U0LONG', 'U0EMOJI', 'U0BARE'].map((u, i) => im(`D0000000${i}`, u)));
    const { chats } = await page().list(context().ctx);
    expect(chats.map((c) => c.title)).toEqual(['Bobby (Robert Zahra)', 'Ann Vella', 'Max Power', 'Joe Camilleri', 'bare']);
    // Never the same word twice.
    expect(chats.map((c) => c.detail)).toEqual(['rob', 'ann', 'max', 'joe', undefined]);
  });

  it('leaves out closed accounts, and says so when it could not name everybody', async () => {
    fakeSlack([...CHATS, im('D0CLOSED00', 'U0GONE', { is_user_deleted: true })]);
    let list = await page().list(context().ctx);
    expect([list.chats.length, list.complete]).toEqual([4, true]);
    for (const chat of [im('D0STRANGER', 'U0WHO'), { id: 'G0STRANGER', is_mpim: true, members: [ME, 'U0GAIL', 'U0WHO'] }, { id: 'G0NOBODY00', is_mpim: true }]) {
      fakeSlack([...CHATS, chat]);
      list = await page().list(context().ctx);
      expect([list.chats.length, list.complete], chat.id).toEqual([4, false]);
    }
  });

  it('reads on until the last page, but not for ever', async () => {
    const server = fakeSlack();
    server.chats = (a) => ok({ channels: [CHATS[a.args.cursor ? 3 : 2]], response_metadata: { next_cursor: a.args.cursor ? '' : 'more' } });
    let list = await page().list(context().ctx);
    expect(list).toMatchObject({ complete: true, chats: [{ key: GAIL }, { key: SELF }] });
    server.chats = () => ok({ channels: CHATS, response_metadata: { next_cursor: 'more' } });
    server.asked.length = 0;
    list = await page().list(context().ctx);
    expect([list.chats.length, list.complete, server.of('users.conversations').length]).toEqual([4, false, 10]);
  });

  it('asks about many people a few at a time', async () => {
    const many = Array.from({ length: 120 }, (_, i) => person(`U${1000 + i}`, `n${i}`, `Name ${i}`));
    const server = fakeSlack(many.map((p, i) => im(`D${10_000_000 + i}`, p.id)), many);
    const list = await page().list(context().ctx);
    expect([list.chats.length, list.complete]).toEqual([120, true]);
    expect(server.of('users.info').map((a) => a.args.users.split(',').length)).toEqual([50, 50, 20]);
  });

  it('tells signed out from still starting', async () => {
    const server = fakeSlack();
    history.replaceState(null, '', '/workspace-signin');
    let c = context();
    expect(await errorOf(page().list(c.ctx))).toBe('NotSignedIn');
    expect([c.slept(), server.asked.length]).toEqual([0, 0]);
    // The address names no workspace yet, then one whose key isn't there yet.
    history.replaceState(null, '', '/client/');
    localStorage.clear();
    c = context({ onSleep: (slept) => { if (slept === 1_000) history.replaceState(null, '', HOME); if (slept === 2_000) localStorage.setItem('localConfig_v2', JSON.stringify({ teams: { T0LOFT: { token: KEY } } })); if (slept === 3_000) signIn(); } });
    expect((await page().list(c.ctx)).complete).toBe(true);
    expect(c.slept()).toBeGreaterThanOrEqual(3_000);
    for (const error of ['invalid_auth', 'not_authed', 'token_revoked', 'token_expired', 'account_inactive']) {
      server.chats = () => no(error);
      expect(await errorOf(page().list(context().ctx)), error).toBe('NotSignedIn');
    }
  });

  it('is signed out on any address but the app', async () => {
    fakeSlack();
    const elsewhere = { location: { host: 'loft.slack.com', pathname: HOME }, localStorage };
    expect(await errorOf(slackPage(document, elsewhere as unknown as Window).list(context().ctx))).toBe('NotSignedIn');
  });

  it('waits for the server to come back, but not for ever, and does not pester it', async () => {
    const server = fakeSlack();
    const good = server.chats;
    for (const answer of ['dead', 'silent'] as const) {
      server.chats = () => answer;
      server.asked.length = 0;
      const c = context();
      expect(await errorOf(page().list(c.ctx))).toBe('Failed');
      expect(c.slept()).toBeLessThan(14_000);
      expect(server.asked.length).toBeLessThan(14);
    }
    server.chats = () => 'dead';
    expect((await page().list(context({ onSleep: (slept) => { if (slept > 4_000) server.chats = good; } }).ctx)).chats).toHaveLength(4);
    for (const answer of [no('ratelimited', 429), { status: 429 }, { status: 503 }, ok(), ok({ channels: {} })]) {
      server.chats = () => answer;
      expect(await errorOf(page().list(context().ctx))).toBe('Failed');
    }
    server.chats = good;
    for (const answer of [no('ratelimited'), ok()]) {
      server.people = () => answer;
      expect(await errorOf(page().list(context().ctx))).toBe('Failed');
    }
  });

  it('asks nothing while the computer is offline', async () => {
    const server = fakeSlack();
    vi.spyOn(window.navigator, 'onLine', 'get').mockReturnValue(false);
    expect(await errorOf(page().list(context().ctx))).toBe('Failed');
    expect(server.asked).toEqual([]);
  });
});

describe('send', () => {
  const send = (key: string, text: string, c = context()) => page().send(key, text, c.ctx);
  const elementsOf = (a: Asked) => JSON.parse(a.args.blocks)[0].elements[0].elements;

  it('sends only once Loft has cleared it to', async () => {
    const server = fakeSlack();
    const c = context();
    c.ctx.clearToSend = async () => { expect(server.posts()).toHaveLength(0); throw new PageError('Timeout', 'no'); };
    expect(await errorOf(send(GAIL, 'hi', c))).toBe('Timeout');
    expect(server.posts()).toHaveLength(0);
    c.ctx.clearToSend = async () => { expect(server.posts()).toHaveLength(0); };
    await send(GAIL, 'hi', c);
    expect(server.posts()).toHaveLength(1);
  });

  it('hands the server the exact words, once, and touches nothing on the page', async () => {
    const server = fakeSlack();
    document.body.innerHTML = '<p>as it was</p>';
    const text = '/me is *late*\n- milk\n\n:smile: 🎉 @here <!here> &amp;';
    await send(GAIL, text);
    expect(server.posts()).toHaveLength(1);
    const { args } = server.posts()[0];
    expect(Object.keys(args).sort()).toEqual(['blocks', 'channel', 'client_msg_id', 'text', 'token']);
    expect(args).toMatchObject({ channel: GAIL, client_msg_id: expect.stringMatching(/^[0-9a-f-]{36}$/) });
    expect(JSON.parse(args.blocks)).toEqual([{ type: 'rich_text', elements: [{ type: 'rich_text_section', elements: [{ type: 'text', text }] }] }]);
    // Unescaped, this one would call everybody.
    expect(args.text).toBe('/me is *late*\n- milk\n\n:smile: 🎉 @here &lt;!here&gt; &amp;amp;');
    expect(server.looks()).toEqual([]);
    expect(document.body.innerHTML).toBe('<p>as it was</p>');
    expect([location.pathname, page().sendTouchesPage]).toEqual([HOME, false]);
  });

  it('marks links as links, without the sentence around them', async () => {
    const server = fakeSlack();
    const t = (text: string) => ({ type: 'text', text }), l = (url: string) => ({ type: 'link', url });
    const cases: [string, object[]][] = [
      ['See https://a.example/x?y=1&z=2.', [t('See '), l('https://a.example/x?y=1&z=2'), t('.')]],
      ['https://a.example/', [l('https://a.example/')]],
      ['(https://a.example/b), "http://c.example"!', [t('('), l('https://a.example/b'), t('), "'), l('http://c.example'), t('"!')]],
      ['https://a.example/Foo_(bar) and https://a.example/1\nhttps://a.example/2', [l('https://a.example/Foo_(bar)'), t(' and '), l('https://a.example/1'), t('\n'), l('https://a.example/2')]],
      ['https:// and https://... are none', [t('https:// and https://... are none')]],
    ];
    for (const [text, elements] of cases) {
      await send(GAIL, text);
      expect(elementsOf(server.posts().at(-1)!), text).toEqual(elements);
      expect(elements.map((e) => (e as { text?: string; url?: string }).text ?? (e as { url: string }).url).join('')).toBe(text);
    }
  });

  it('gives every message an id of its own', async () => {
    const server = fakeSlack();
    await send(GAIL, 'yes'); await send(GAIL, 'yes');
    expect(new Set(server.saved.map((m) => m.client_msg_id)).size).toBe(2);
  });

  it('refuses keys that are not chats, and people instead of chats', async () => {
    const server = fakeSlack();
    const c = context();
    for (const key of ['', 'general', '#general', 'U0GAILBORG', 'd0gailborg', 'D0GAIL', 'D0GAILBORG"]', '@gail']) expect(await errorOf(send(key, 'hi', c)), key).toBe('NotFound');
    expect([c.slept(), server.asked.length]).toEqual([0, 0]);
    expect(await errorOf(send('D0NOBODY00', 'hi'))).toBe('NotFound');
    expect(server.posts()).toEqual([]);
  });

  it('sends to channels and chats with a few people the same way, and calls nobody', async () => {
    const server = fakeSlack([...CHATS, { id: 'G0OLDCHAT0', is_mpim: true }]);
    for (const key of [GENERAL, TEAM, 'G0OLDCHAT0']) {
      await send(key, '@channel <!channel> hi');
      const { args } = server.posts().at(-1)!;
      expect(args).toMatchObject({ channel: key, text: '@channel &lt;!channel&gt; hi' });
      expect(elementsOf(server.posts().at(-1)!)).toEqual([{ type: 'text', text: '@channel <!channel> hi' }]);
    }
    expect(server.posts()).toHaveLength(3);
  });

  it('reports a channel where the user may not post, without looking for the message', async () => {
    const server = fakeSlack();
    for (const error of ['restricted_action', 'restricted_action_read_only_channel', 'not_in_channel', 'is_archived']) {
      server.post = () => no(error);
      expect(await errorOf(send(GENERAL, 'hi')), error).toBe('Failed');
    }
    expect(server.looks()).toEqual([]);
  });

  it('refuses closed accounts, archived channels and channels the user is not in', async () => {
    const server = fakeSlack([...CHATS, ...CLOSED]);
    for (const { id } of CLOSED) expect(await errorOf(send(id, 'hi')), id).toBe('Failed');
    for (const answer of [no('missing_scope'), ok(), ok({ channel: im('D0ANOTHER0', 'U0ANN') })]) {
      server.info = () => answer;
      expect(await errorOf(send(GAIL, 'hi'))).toBe('Failed');
    }
    expect(server.posts()).toEqual([]);
  });

  it('would rather not begin with too little time left, or once offline', async () => {
    const server = fakeSlack();
    expect(await errorOf(send(GAIL, 'hi', context({ budget: 3_000 })))).toBe('Timeout');
    vi.spyOn(window.navigator, 'onLine', 'get').mockReturnValueOnce(true).mockReturnValue(false);
    expect(await errorOf(send(GAIL, 'hi'))).toBe('Failed');
    expect(server.posts()).toEqual([]);
  });

  it('says nothing went when the server turned the message away', async () => {
    const server = fakeSlack();
    for (const answer of [no('restricted_action'), no('ratelimited', 429), { status: 429 }, no('msg_blocks_too_long')]) {
      server.post = () => answer;
      expect(await errorOf(send(GAIL, 'hi'))).toBe('Failed');
    }
    server.post = () => no('token_revoked');
    expect(await errorOf(send(GAIL, 'hi'))).toBe('NotSignedIn');
    expect([server.posts().length, server.looks().length]).toEqual([5, 0]);
  });

  it('looks the message up when the answer got lost, and believes what it finds', async () => {
    const server = fakeSlack();
    const lost: Record<string, Answer> = {
      'connection cut': 'dead', 'no answer': 'silent', gateway: { status: 502 }, 'error afterwards': no('internal_error'),
      'worse error': no('fatal_error'), 'in trouble': no('service_unavailable', 503), 'cut short': no('request_timeout'), 'no number': ok(), 'no reason': { json: { ok: false } },
    };
    for (const [why, answer] of Object.entries(lost)) {
      server.post = (a) => { server.keep(a); return answer; };
      expect(await errorOf(send(GAIL, 'hi')), why).toBe('none');
    }
    expect(server.saved).toHaveLength(9);
    expect(server.looks()).toHaveLength(9);
  });

  it('waits for a slow server to finish saving, and for the connection to come back', async () => {
    const server = fakeSlack();
    server.post = () => 'dead';
    const look = server.look;
    let looks = 0;
    server.look = (a) => { looks += 1; if (looks < 4) return 'dead'; if (looks === 5) server.keep(server.posts()[0]); return look(a); };
    await send(GAIL, 'hi');
    expect(looks).toBe(5);
    expect(server.posts()).toHaveLength(1);
  });

  it("won't promise anything when it can't find out, and sends once whatever happens", async () => {
    const server = fakeSlack();
    const theirs = ok({ messages: [{ client_msg_id: 'somebody else' }, {}] });
    for (const answer of ['dead', 'silent', no('internal_error'), { status: 500 }, ok()] as Answer[]) for (const look of [theirs, 'dead', 'silent', no('ratelimited'), { status: 500 }] as Answer[]) {
      server.asked.length = 0;
      server.post = () => answer;
      server.look = () => look;
      const c = context();
      expect(await errorOf(send(GAIL, 'hi', c))).toBe('Unconfirmed');
      expect(server.posts()).toHaveLength(1);
      expect(c.slept()).toBeLessThanOrEqual(27_500 + 50);
      // Given up on, so it mustn't leave later.
      expect(server.posts()[0].init.signal!.aborted).toBe(true);
      if (look === theirs) expect(server.looks().length).toBe(answer === 'silent' ? 2 : 3);
    }
  });

  it('gives no other error than that once the message is out', async () => {
    const server = fakeSlack();
    server.post = () => 'silent';
    const check = (): void => { if (server.posts().length) throw new PageError('Timeout', 'time'); };
    expect(await errorOf(send(GAIL, 'hi', context({ check })))).toBe('Unconfirmed');
  });
});

describe('compose', () => {
  type Op = { insert: string | object; attributes?: object };
  interface Options {
    drafts?: Record<string, Op[]>; files?: string[]; lags?: boolean; mangle?: (ops: Op[]) => Op[]; stuck?: boolean;
    thread?: boolean; noEditor?: boolean; noState?: boolean; noStore?: boolean; noAction?: boolean;
  }
  const EMOJI: Record<string, string> = { '🎉': ':tada:', '👋🏽': ':wave::skin-tone-4:', '🇲🇹': ':flag-mt:', '1️⃣': ':one:', ':smile:': ':smile:' };
  const curly = (text: string): string => text.replace(/(^|\s)'/g, '$1\u2018').replace(/'/g, '\u2019').replace(/(^|\s)"/g, '$1\u201C').replace(/"/g, '\u201D');
  /** What Slack's editor makes of a text. */
  const opsOf = (text: string): Op[] => curly(`${text}\n`).split(/(🎉|👋🏽|🇲🇹|1️⃣|:smile:)/u).filter(Boolean).map((part) => ({ insert: EMOJI[part] ? { slackemoji: { text: EMOJI[part] } } : part }));
  const EMPTY: Op[] = [{ insert: '\n' }];

  /** The page: one box for the chat on show, and React's record of what is beside it. */
  function screen(opts: Options = {}) {
    const drafts: Record<string, Op[]> = { ...opts.drafts };
    const state = { shown: '', opened: [] as string[], writes: [] as string[], blurred: false };
    const textOf = (id: string): string => (drafts[id] ?? EMPTY).map((o) => (typeof o.insert === 'string' ? o.insert : (o.insert as { slackemoji?: { text: string } }).slackemoji?.text ?? '?')).join('');
    const quill = (id: string) => ({
      getContents: () => ({ ops: drafts[id] ?? EMPTY }),
      setText: (text: string, source: string) => { expect(source).toBe('user'); state.writes.push(text); drafts[id] = [{ insert: `${text}\n` }]; const mine = drafts[id];
        // Measured: the pictures come a moment later.
        queueMicrotask(() => { if (drafts[id] === mine) drafts[id] = (opts.mangle ?? ((x) => x))(opsOf(text)); }); },
    });
    const show = (id: string): void => {
      state.shown = id;
      const contexts = ['Channel', ...(opts.thread ? ['Thread'] : [])];
      document.querySelector('main')!.innerHTML = contexts.map((c) => `<div data-qa="message_input" data-view-context="${c}" data-channel-id="${id}"><div class="ql-editor" tabindex="0"></div></div>`).join('');
      if (!opts.noEditor) for (const box of document.querySelectorAll('[data-qa="message_input"]')) Object.assign(box, { __quill: box.getAttribute('data-view-context') === 'Channel' ? quill(id) : { getContents: () => ({ ops: opsOf('a reply') }) } });
    };
    const navigate = ({ channelId: id }: { channelId: string }): void => {
      state.opened.push(id);
      // Measured: with nothing to draw for, Slack stays put while a box has the caret.
      state.blurred = document.activeElement === document.body;
      // Measured: from some screens the address says only "dms", and not whose.
      history.pushState({ id: `place ${state.opened.length}` }, '', '/client/T0LOFT/dms');
      if (!opts.stuck && state.blurred) show(id);
    };
    const action = Object.assign((args: { channelId: string }) => ({ run: () => navigate(args) }), { meta: { name: 'navigateToChannel' } });
    const loading = { get x(): unknown { throw new ReferenceError('still loading'); } };
    const modules = { a: { exports: loading }, b: undefined, c: { exports: { d: () => {}, e: null, f: Object.assign(() => {}, { meta: { name: 'navigateToThread' } }) } }, g: { exports: { A: action } } };
    const loaded = new Set<string>();
    // Slack's loader takes a part once, and does nothing for one it has.
    Object.assign(window, { rspackChunkGantryV2: { push: ([[name], , use]: [string[], object, (r: object) => void]) => { if (!loaded.has(name)) { loaded.add(name); use(opts.noAction ? { c: {} } : { c: modules }); } } } });
    const storeWith = (has: object) => ({ getState: () => has, dispatch: (a: { run(): void }) => { if (!('channels' in has)) throw new Error('wrong store'); a.run(); } });
    const input = (viewContext: string) => ({ memoizedProps: { get channelId() { return state.shown; }, viewContext, get hasNothingToSend() { return viewContext === 'Channel' && (!!opts.lags || (!opts.files?.includes(state.shown) && textOf(state.shown) === '\n')); } } });
    const tree = (hasStore: boolean) => ({ memoizedProps: { store: storeWith({ bootData: {} }) }, child: { memoizedProps: { store: hasStore ? storeWith({ bootData: {}, channels: {} }) : 'x' }, sibling: { ...input('Thread'), sibling: opts.noState ? undefined : input('Channel') } } });
    document.body.innerHTML = '<div id="root"><main></main></div>';
    // React keeps a second, older tree. Only `stateNode.current` leads to the right one.
    Object.assign(document.querySelector('#root')!, { __reactContainer$x: { stateNode: { current: tree(!opts.noStore) }, child: { memoizedProps: { hasNothingToSend: false, channelId: GAIL, viewContext: 'Channel' } } } });
    show(GENERAL);
    const editor = () => document.querySelector<HTMLElement>('[data-view-context="Channel"] .ql-editor')!;
    const back = vi.spyOn(history, 'back').mockImplementation(() => {
      history.replaceState({ id: 'home' }, '', HOME);
      if (document.activeElement === document.body) show(GENERAL);
    }).mockClear();
    // Missing here. What it selects doesn't matter to Slack's editor.
    Object.assign(document, { execCommand: () => true });
    editor().focus();
    return { state, drafts, textOf, show, editor, back };
  }
  const compose = (key: string, text: string, c = context()) => page().compose(key, text, c.ctx);

  it('opens the chat, writes the exact words and stays there, sending nothing', async () => {
    const server = fakeSlack();
    const s = screen({ drafts: { [GENERAL]: opsOf('to everybody') } });
    const c = context();
    const text = '- milk\n\n*eggs* 🎉🎉 👋🏽 🇲🇹 1️⃣ :smile: ❤ <b> &amp;';
    await compose(GAIL, text, c);
    await c.finish();
    expect(s.state).toMatchObject({ shown: GAIL, opened: [GAIL], writes: [text] });
    expect(s.textOf(GENERAL)).toBe('to everybody\n');
    expect(document.activeElement).toBe(s.editor());
    expect(s.back).not.toHaveBeenCalled();
    expect(server.posts()).toEqual([]);
  });

  it('writes in channels and in chats with a few people too', async () => {
    fakeSlack();
    const s = screen();
    const same = page();
    await same.compose(TEAM, 'hi all', context().ctx);
    await same.compose(GENERAL, 'hi everybody', context().ctx);
    expect(s.state).toMatchObject({ shown: GENERAL, opened: [TEAM, GENERAL], writes: ['hi all', 'hi everybody'] });
  });

  it('takes a text back that would call people, but not one that names a channel', async () => {
    const server = fakeSlack();
    const calling = (id: string) => (ops: Op[]): Op[] => ops.flatMap((op) => String(op.insert).split(/([@#]\S+)/).filter(Boolean)
      .map((insert) => (/^[@#]/.test(insert) ? { insert, attributes: { slackmention: { id, label: insert } } } : { insert })));
    for (const [text, id, code] of [['tea @here now', 'BKhere', 'UnsafeText'], ['tea @gail now', 'U0GAIL', 'UnsafeText'], ['tea #general now', GENERAL, 'none']]) {
      history.replaceState({ id: 'home' }, '', HOME);
      const s = screen({ mangle: calling(id) });
      const c = context();
      expect(await errorOf(compose(TEAM, text, c)), text).toBe(code);
      await c.finish();
      expect([s.textOf(TEAM), s.state.shown], text).toEqual(code === 'none' ? [`${text}\n`, TEAM] : ['\n', GENERAL]);
    }
    expect(server.posts()).toEqual([]);
  });

  it('gives Slack longer to call people when there is an "@"', async () => {
    fakeSlack();
    const s = screen();
    let writtenAt = 0;
    const c = context({ onSleep: (slept) => {
      if (!s.state.writes.length) return;
      writtenAt ||= slept;
      if (slept - writtenAt >= 700 && s.textOf(TEAM) !== '\n') s.drafts[TEAM] = [{ insert: '@here', attributes: { slackmention: { id: 'BKhere' } } }, { insert: '\n' }];
    } });
    expect(await errorOf(compose(TEAM, '@here', c))).toBe('UnsafeText');
    expect(s.textOf(TEAM)).toBe('\n');
  });

  it('lets Slack make quotes curly, and takes them back like that', async () => {
    fakeSlack();
    const s = screen();
    await compose(GAIL, `don't "quote" 'it' \u201Cso\u201D`);
    expect(s.textOf(GAIL)).toBe('don\u2019t \u201Cquote\u201D \u2018it\u2019 \u201Cso\u201D\n');
    history.replaceState({ id: 'home' }, '', HOME);
    const t = screen();
    let typed = false;
    const c = context({
      onSleep: () => { if (!typed && t.textOf(GAIL) === 'don\u2019t\n') { t.drafts[GAIL] = opsOf("don't and me"); typed = true; } },
      check: () => { if (typed) throw new PageError('Busy', 'user'); },
    });
    expect(await errorOf(compose(GAIL, "don't", c))).toBe('Busy');
    expect(t.textOf(GAIL)).toBe(' and me\n');
  });

  it('opens nothing when the chat is there already, thread or no thread, whatever the address', async () => {
    fakeSlack();
    for (const thread of [false, true]) {
      const s = screen({ thread });
      s.show(GAIL);
      const c = context();
      await compose(GAIL, 'hi', c);
      await c.finish();
      expect(s.state).toMatchObject({ shown: GAIL, opened: [], writes: ['hi'] });
    }
  });

  it('opens chats time after time, though the loader answers once', async () => {
    fakeSlack([...CHATS, im('D0ANNVELLA', 'U0ANN')]);
    const s = screen();
    const same = page();
    for (const key of [GAIL, 'D0ANNVELLA', SELF]) await same.compose(key, 'hi', context().ctx);
    expect(s.state).toMatchObject({ opened: [GAIL, 'D0ANNVELLA', SELF], shown: SELF });
  });

  it('never leaves a command in the box, but lets a slash further on be', async () => {
    const server = fakeSlack();
    const s = screen();
    expect(await errorOf(compose(GAIL, '/shrug hi'))).toBe('UnsafeText');
    expect([server.asked.length, s.state.opened.length]).toEqual([0, 0]);
    await compose(GAIL, 'and/or');
    expect(s.textOf(GAIL)).toBe('and/or\n');
  });

  it('refuses chats it may not write in before it opens anything', async () => {
    fakeSlack([...CHATS, ...CLOSED]);
    const s = screen();
    for (const [key, code] of [...CLOSED.map(({ id }) => [id, 'Failed']), ['D0NOBODY00', 'NotFound'], ['nope', 'NotFound']]) expect(await errorOf(compose(key, 'hi')), key).toBe(code);
    expect(s.state.opened).toEqual([]);
  });

  it("refuses over the user's draft or file, untouched, and stays to show it", async () => {
    fakeSlack();
    const waiting: Options[] = [
      { drafts: { [GAIL]: opsOf('half a tho') } }, { drafts: { [GAIL]: [{ insert: { slackmention: {} } }, { insert: '\n' }] } },
      { drafts: { [GAIL]: opsOf('\n') } }, { files: [GAIL] },
      // React hasn't heard yet. What is no text and no emoji counts too.
      { drafts: { [GAIL]: opsOf('half') }, lags: true }, { drafts: { [GAIL]: [{ insert: { slackmention: {} } }, { insert: '\n' }] }, lags: true },
    ];
    for (const opts of waiting) {
      history.replaceState(null, '', HOME);
      const s = screen(opts);
      const c = context();
      expect(await errorOf(compose(GAIL, 'hi', c)), JSON.stringify(opts)).toBe('DraftInTheWay');
      await c.finish();
      expect(s.state).toMatchObject({ shown: GAIL, writes: [] });
      expect(s.back).not.toHaveBeenCalled();
    }
  });

  it('waits for a saved draft that shows up after its box does', async () => {
    fakeSlack();
    const s = screen();
    const c = context({ onSleep: () => { if (s.state.shown === GAIL) s.drafts[GAIL] ??= opsOf('half'); } });
    expect(await errorOf(compose(GAIL, 'hi', c))).toBe('DraftInTheWay');
    expect(s.textOf(GAIL)).toBe('half\n');
  });

  it("doesn't throw away an edit in another chat, or write under a window", async () => {
    fakeSlack();
    for (const html of ['<div data-qa="message_editor"></div>', '<div class="ReactModal__Overlay"></div>']) {
      const s = screen();
      document.body.insertAdjacentHTML('beforeend', html);
      const c = context();
      expect(await errorOf(compose(GAIL, 'hi', c)), html).toBe('Busy');
      await c.finish();
      expect(s.state).toMatchObject({ opened: [], writes: [] });
      expect(s.back).not.toHaveBeenCalled();
    }
    // A menu left open, and an edit in this very chat.
    const s = screen();
    s.show(GAIL);
    document.body.insertAdjacentHTML('beforeend', '<div class="ReactModal__Overlay c-popover"></div><div data-qa="message_editor"></div>');
    await compose(GAIL, 'hi');
    expect(s.textOf(GAIL)).toBe('hi\n');
  });

  it('takes the text back when Slack changed it, and goes back where the user was', async () => {
    fakeSlack();
    const changes: ((ops: Op[]) => Op[])[] = [
      () => [{ insert: 'other\n' }], () => opsOf('hi 🎉!'), () => opsOf('hi '), () => [{ insert: 'hi ' }, { insert: { mention: {} } }, { insert: '\n' }],
      () => [{ insert: { slackemoji: { text: ':h:' } } }, { insert: 'i 🎉\n' }],
      () => [...opsOf('hi 🎉'), { insert: { slackmention: {} } }], () => [{ insert: 'hi ' }],
      () => [{ insert: 'hi ' }, { insert: '?' }, { insert: '\n' }],
    ];
    for (const change of changes) {
      history.replaceState(null, '', HOME);
      const s = screen({ mangle: (ops) => (ops.length === 1 && ops[0].insert === '\n' ? ops : change(ops)) });
      const c = context();
      expect(await errorOf(compose(GAIL, 'hi 🎉', c)), String(change)).toBe('Failed');
      expect(s.textOf(GAIL)).toBe('\n');
      await c.finish();
      expect(s.back).toHaveBeenCalledTimes(1);
      expect(s.state.shown).toBe(GENERAL);
    }
  });

  it('goes back only from where it went itself, waits until it has, and leaves the page to the user', async () => {
    fakeSlack();
    const other = (ops: Op[]): Op[] => (ops.length === 1 && ops[0].insert === '\n' ? ops : opsOf('other'));
    // It was there already.
    let s = screen({ mangle: other });
    s.show(GAIL);
    let c = context();
    expect(await errorOf(compose(GAIL, 'hi', c))).toBe('Failed');
    await c.finish();
    expect(s.back).not.toHaveBeenCalled();
    // Slack takes a while to leave.
    s = screen({ mangle: other });
    s.back.mockImplementation(() => { history.replaceState({ id: 'home' }, '', HOME); });
    c = context({ onSleep: (slept) => { if (slept > 1_500 && s.back.mock.calls.length) s.show(GENERAL); } });
    expect(await errorOf(compose(GAIL, 'hi', c))).toBe('Failed');
    await c.finish();
    expect(s.state.shown).toBe(GENERAL);
    expect(c.slept()).toBeGreaterThan(1_500);
    // The user has touched the page by now.
    history.replaceState({ id: 'home' }, '', HOME);
    s = screen({ mangle: other });
    const tidies: Parameters<JobContext['afterwards']>[0][] = [];
    c = context();
    expect(await errorOf(compose(GAIL, 'hi', { ...c, ctx: { ...c.ctx, afterwards: (t) => { tidies.push(t); } } }))).toBe('Failed');
    await expect(tidies[0]({ sleep: c.ctx.sleep, check: () => { throw new PageError('Busy', 'user'); } })).rejects.toThrow('user');
    expect(s.back).not.toHaveBeenCalled();
  });

  it("takes back only its own when the user starts typing, and doesn't leave", async () => {
    fakeSlack();
    let typed = false;
    const s = screen();
    const c = context({
      onSleep: () => { if (!typed && s.state.writes.length && s.textOf(GAIL) === 'hi :tada:\n') { s.drafts[GAIL] = opsOf('hi 🎉 and me'); typed = true; } },
      check: () => { if (typed) throw new PageError('Busy', 'user'); },
    });
    expect(await errorOf(compose(GAIL, 'hi 🎉', c))).toBe('Busy');
    await c.finish();
    expect(s.textOf(GAIL)).toBe(' and me\n');
    expect(s.back).not.toHaveBeenCalled();
  });

  it('notices when the text goes, or the user moves on', async () => {
    fakeSlack();
    let s = screen();
    let c = context({ onSleep: () => { if (s.state.writes.length) delete s.drafts[GAIL]; } });
    expect(await errorOf(compose(GAIL, 'hi', c))).toBe('Failed');
    history.replaceState(null, '', HOME);
    s = screen();
    c = context({ onSleep: () => { if (s.state.writes.length === 1) { history.replaceState(null, '', HOME); s.show(GENERAL); } } });
    expect(await errorOf(compose(GAIL, 'hi', c))).toBe('Failed');
    await c.finish();
    expect([s.state.shown, s.back.mock.calls.length, s.textOf(GAIL)]).toEqual([GENERAL, 0, '\n']);
  });

  it('gives up in time when the page has changed', async () => {
    fakeSlack();
    for (const opts of [{ stuck: true }, { noEditor: true }, { noState: true }, { noStore: true }, { noAction: true }] as Options[]) {
      history.replaceState(null, '', HOME);
      const s = screen(opts);
      const c = context();
      if (opts.noEditor) await expect(compose(GAIL, 'hi', c)).rejects.toThrow('without a message box');
      else expect(await errorOf(compose(GAIL, 'hi', c)), JSON.stringify(opts)).toBe('Failed');
      expect(c.slept()).toBeLessThan(14_000);
      expect(s.state.writes).toEqual([]);
    }
    screen();
    document.querySelector('#root')!.remove();
    const c = context();
    expect(await errorOf(compose(GAIL, 'hi', c))).toBe('Failed');
    expect(c.slept()).toBeLessThan(14_000);
  });
});
