// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { LIST_FRESH_MS, telegramPage } from '../src/preload/messaging/telegram';
import { PageError, type JobContext, type MessagingPage } from '../src/preload/messaging/page';

const ME = '100', GAIL = '200', BOB = '300', TEAM = '-400', NEWS = '-500';
const person = (id: string, title: string, more: object = {}) => ({ id, type: 'chatTypePrivate', title, accessHash: `h${id}`, ...more });
const PEOPLE = [person(GAIL, 'Gail Borg'), person(BOB, 'Bob')];

interface Message { id: number; chatId: string; content: { text: { text: string } } }
interface SendArgs { chat: { id: string; accessHash?: string }; text: string; lastMessageId?: number; localMessage?: Message }
type Handler = (args: Record<string, unknown>) => unknown;
const NEVER = Symbol('no answer');

/** Time passes only by sleeping, for the page and for the clock it reads. */
let clock = 0;
let built: FakeWorker[] = [];
class FakeWorker extends EventTarget {
  posted: { name: string; args: unknown[]; messageId?: string }[] = [];
  answer: (name: string, args: Record<string, unknown>) => unknown = () => NEVER;
  constructor(readonly url: string) { super(); built.push(this); }
  postMessage(data: { payloads: { type: string; name: string; args: unknown[]; messageId?: string }[] }): void {
    for (const p of data.payloads) {
      expect(p.type).toBe('callMethod');
      this.posted.push({ name: p.name, args: p.args, messageId: p.messageId });
      const response = this.answer(p.name, p.args[0] as Record<string, unknown>);
      if (response === NEVER || !p.messageId) continue;
      const error = response instanceof Error ? { error: { message: response.message } } : { response };
      void Promise.resolve().then(() => this.say({ type: 'methodResponse', messageId: p.messageId, ...error }));
    }
  }
  say(...payloads: object[]): void { this.dispatchEvent(new window.MessageEvent('message', { data: { payloads } })); }
  tell(...updates: object[]): void { this.say({ type: 'updates', updates }); }
  calls(name: string): Record<string, unknown>[] { return this.posted.filter((p) => p.name === name).map((p) => p.args[0] as Record<string, unknown>); }
}

/** Telegram as measured on the live one: a page that starts a worker, and a worker that does the work. */
function fakeTelegram(chats: object[] = PEOPLE, over: { page?: MessagingPage; signedIn?: boolean; connected?: boolean } = {}) {
  const page = over.page ?? telegramPage(document, window);
  const worker = new (window as unknown as { Worker: new (url: string) => FakeWorker }).Worker('api.js');
  let made = 0;
  const tg = {
    page, worker,
    /** Local messages the chat shows, until the server numbers them or they are taken away. */
    shown: [] as Message[],
    sent: [] as SendArgs[],
    /** What the server does with a message. The default is a good day. */
    server: (m: Message): void => {
      worker.tell({ '@type': 'updateMessageSendSucceeded', chatId: m.chatId, localId: m.id, message: { ...m, id: 4321 } });
    },
    on: {
      fetchChats: () => ({ chats, orderedPinnedIds: [], lastMessageByChatId: { [GAIL]: 77 }, isLastPage: true }),
      sendMessageLocal: (a) => {
        const { chat, text } = a as unknown as SendArgs;
        const m = { id: 77 + ++made / 1000, chatId: chat.id, content: { text: { text } } };
        tg.shown.push(m);
        return m;
      },
      sendMessage: (a) => {
        const args = a as unknown as SendArgs;
        tg.sent.push(args);
        void Promise.resolve().then(() => tg.server(args.localMessage!));
        return NEVER;
      },
    } as Record<string, Handler>,
  };
  worker.answer = (name, args) => tg.on[name]?.(args) ?? undefined;
  worker.addEventListener('message', (e) => {
    for (const p of (e as MessageEvent).data.payloads) for (const u of p.updates ?? []) {
      if (u['@type'] === 'deleteMessages') tg.shown = tg.shown.filter((m) => !(m.chatId === u.chatId && u.ids.includes(m.id)));
    }
  });
  if (over.signedIn !== false) {
    document.body.innerHTML = '<div id="LeftColumn"></div>';
    worker.tell(
      { '@type': 'updateAuthorizationState', authorizationState: 'authorizationStateReady' },
      { '@type': 'updateConnectionState', connectionState: over.connected === false ? 'connectionStateConnecting' : 'connectionStateReady' },
      { '@type': 'updateCurrentUser', currentUser: { id: ME, accessHash: 'mine' } },
    );
  }
  return tg;
}
const connection = (state: string) => ({ '@type': 'updateConnectionState', connectionState: `connectionState${state}` });

/** `finish` does what the bridge does once a job is answered. */
function context(over: { check?: () => void; budget?: number; onSleep?: (slept: number) => void } = {}) {
  let slept = 0;
  const tidies: Parameters<JobContext['afterwards']>[0][] = [];
  const sleep = async (ms: number): Promise<void> => {
    slept += ms; clock += ms;
    over.onSleep?.(slept);
    for (let i = 0; i < 4; i++) await Promise.resolve();
  };
  const timeLeft = (): number => (over.budget ?? 27_500) - slept;
  const check = over.check ?? ((): void => { if (timeLeft() <= 0) throw new PageError('Timeout', 'time'); });
  const ctx: JobContext = { sleep, check, timeLeft, clearToSend: async () => {}, afterwards: (t) => { tidies.push(t); } };
  return { ctx, slept: () => slept, finish: async () => { for (const t of tidies) await t({ sleep, check: () => {} }); } };
}
const errorOf = async (work: Promise<unknown>): Promise<string> =>
  work.then(() => 'none', (e: unknown) => { if (e instanceof PageError) return e.code; throw e; });

let log: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  clock = 1_000_000;
  built = [];
  vi.spyOn(Date, 'now').mockImplementation(() => clock);
  document.body.innerHTML = '';
  window.location.hash = '';
  log = vi.spyOn(console, 'error').mockImplementation(() => {});
  Object.assign(window, { Worker: FakeWorker });
});
afterEach(() => { vi.restoreAllMocks(); delete (window as unknown as Record<string, unknown>).Worker; });

describe('list', () => {
  it('lists people and groups, names the chat with yourself, and leaves out what is not a chat', async () => {
    const tg = fakeTelegram([
      person(GAIL, ' Gail Borg ', { usernames: [{ username: 'old', isActive: false }, { username: 'gail', isActive: true }] }),
      person(ME, 'Me Myself', { usernames: [{ username: 'me', isActive: true }] }),
      { id: TEAM, type: 'chatTypeSuperGroup', title: 'Team', membersCount: 8 },
      { id: '-401', type: 'chatTypeBasicGroup', title: 'Just me', membersCount: 1 },
      // A message here goes to every subscriber.
      { id: NEWS, type: 'chatTypeChannel', title: 'News', membersCount: 9000 },
      { id: '-501', type: 'chatTypeSuperGroup', title: 'Letters to News', isMonoforum: true },
      // What is left of a group that grew into a bigger one.
      { id: '-402', type: 'chatTypeBasicGroup', title: 'Team', membersCount: 8, migratedTo: { chatId: TEAM } },
      person('201', ''),
    ]);
    expect(await tg.page.list(context().ctx)).toEqual({
      complete: true,
      chats: [
        { key: GAIL, title: 'Gail Borg', type: 'person', detail: '@gail' },
        { key: ME, title: 'Saved Messages', type: 'person' },
        { key: TEAM, title: 'Team', type: 'group', detail: '8 members' },
        { key: '-401', title: 'Just me', type: 'group' },
      ],
    });
  });

  it('offers Saved Messages even when Telegram does not list it', async () => {
    const { chats } = await fakeTelegram().page.list(context().ctx);
    expect(chats.at(-1)).toEqual({ key: ME, title: 'Saved Messages', type: 'person' });
  });

  it('reads on to the last page, from where the one before ended', async () => {
    const tg = fakeTelegram();
    const pages = [
      { chats: [person(GAIL, 'Gail')], orderedPinnedIds: [], nextOffsetId: 9, nextOffsetPeerId: GAIL, nextOffsetDate: 5 },
      { chats: [person(BOB, 'Bob')], isLastPage: true },
    ];
    tg.on.fetchChats = () => pages.shift();
    const { chats, complete } = await tg.page.list(context().ctx);
    expect(complete).toBe(true);
    expect(chats.map((c) => c.key)).toEqual([GAIL, BOB, ME]);
    expect(tg.worker.calls('fetchChats')).toEqual([
      { limit: 100, archived: false, withPinned: true },
      { limit: 100, archived: false, withPinned: false, offsetPeer: { id: GAIL, accessHash: `h${GAIL}` }, offsetId: 9, offsetDate: 5 },
    ]);
  });

  it('claims a complete list only when it is one', async () => {
    const gail = { chats: [person(GAIL, 'Gail')], orderedPinnedIds: [] };
    const next = { nextOffsetId: 9, nextOffsetPeerId: GAIL, nextOffsetDate: 5 };
    const cases: Record<string, unknown[]> = {
      'the pinned chats did not arrive': [{ chats: gail.chats, isLastPage: true }],
      'no way to ask for more': [gail],
      'the next page starts at a chat we have not seen': [{ ...gail, ...next, nextOffsetPeerId: '999' }],
      'the same page again': [{ ...gail, ...next }, { ...gail, ...next }, { chats: [], isLastPage: true }],
      'the second page never came': [{ ...gail, ...next }, undefined],
      'the second page failed': [{ ...gail, ...next }, new Error('FLOOD')],
    };
    for (const [why, pages] of Object.entries(cases)) {
      const tg = fakeTelegram();
      tg.on.fetchChats = () => pages.shift();
      const { chats, complete } = await tg.page.list(context().ctx);
      expect(complete, why).toBe(false);
      expect(chats[0].key, why).toBe(GAIL);
    }
  });

  it('gives up on a list that does not come, without using up all the time', async () => {
    const tg = fakeTelegram();
    for (const answer of [undefined, NEVER, new Error('FLOOD')]) {
      tg.on.fetchChats = () => answer;
      const c = context();
      expect(await errorOf(tg.page.list(c.ctx))).toBe('Failed');
      expect(c.slept()).toBeLessThan(11_000);
    }
  });

  it('asks again only when what it knows is old, or lacks the chat', async () => {
    const tg = fakeTelegram();
    const asked = (): number => tg.worker.calls('fetchChats').length;
    await tg.page.list(context().ctx);
    await tg.page.list(context().ctx);
    expect(asked()).toBe(1);
    clock += LIST_FRESH_MS + 1;
    await tg.page.send(GAIL, 'hi', context().ctx);
    expect(asked()).toBe(1);
    expect(await errorOf(tg.page.send('999', 'hi', context().ctx))).toBe('NotFound');
    expect(asked()).toBe(2);
    clock += LIST_FRESH_MS + 1;
    await tg.page.list(context().ctx);
    expect(asked()).toBe(3);
  });

  it("never answers with another account's chats", async () => {
    const tg = fakeTelegram();
    await tg.page.list(context().ctx);
    tg.worker.tell({ '@type': 'updateCurrentUser', currentUser: { id: '101' } });
    tg.on.fetchChats = () => ({ chats: [person('700', 'Someone')], orderedPinnedIds: [], isLastPage: true });
    expect((await tg.page.list(context().ctx)).chats.map((c) => c.key)).toEqual(['700', '101']);
  });

  it('tells signed out and locked apart from still starting', async () => {
    const tg = fakeTelegram(PEOPLE, { signedIn: false });
    tg.worker.tell({ '@type': 'updateAuthorizationState', authorizationState: 'authorizationStateWaitQrCode' });
    let c = context();
    expect(await errorOf(tg.page.list(c.ctx))).toBe('NotSignedIn');
    expect(c.slept()).toBe(0);
    // Locked: the worker runs, and the page shows no chats.
    const locked = fakeTelegram();
    document.body.innerHTML = '';
    c = context();
    expect(await errorOf(locked.page.list(c.ctx))).toBe('NotSignedIn');
    expect(c.slept()).toBeLessThan(2_000);
    expect(locked.worker.posted).toEqual([]);
  });

  it('waits for a page that is still starting, but not for ever', async () => {
    const tg = fakeTelegram(PEOPLE, { signedIn: false });
    const steps: Record<number, () => void> = {
      3_000: () => tg.worker.tell({ '@type': 'updateAuthorizationState', authorizationState: 'authorizationStateReady' }),
      5_000: () => tg.worker.tell({ '@type': 'updateCurrentUser', currentUser: { id: ME } }),
      // Drawn a moment later, which must not pass for a locked page.
      6_000: () => { document.body.innerHTML = '<div id="LeftColumn"></div>'; },
    };
    expect((await tg.page.list(context({ onSleep: (slept) => steps[slept]?.() }).ctx)).complete).toBe(true);
    document.body.innerHTML = '';
    const c = context();
    expect(await errorOf(fakeTelegram(PEOPLE, { signedIn: false }).page.list(c.ctx))).toBe('NotSignedIn');
    expect(c.slept()).toBeGreaterThan(9_000);
    expect(c.slept()).toBeLessThan(11_000);
  });

  it('listens to the worker that signed in, and not to the ones that draw stickers', async () => {
    const tg = fakeTelegram();
    const stickers = new (window as unknown as { Worker: new (url: string) => FakeWorker }).Worker('stickers.js');
    stickers.tell({ '@type': 'updateCurrentUser', currentUser: { id: '666' } });
    stickers.say({ type: 'methodResponse', messageId: 'other' }, { type: 'odd' });
    stickers.dispatchEvent(new window.MessageEvent('message', { data: 'plain' }));
    expect((await tg.page.list(context().ctx)).chats.at(-1)!.key).toBe(ME);
    expect(stickers.posted).toEqual([]);
    expect(built).toHaveLength(2);
  });
});

describe('send', () => {
  const send = (tg: ReturnType<typeof fakeTelegram>, key: string, text: string, c = context()) => tg.page.send(key, text, c.ctx);

  it('hands Telegram the exact words, once, and touches nothing on the page', async () => {
    const tg = fakeTelegram();
    window.location.hash = `#${BOB}`;
    const before = document.body.innerHTML;
    const text = 'Running *late*\n- milk\n\nsorry 🎉 @bob';
    await send(tg, GAIL, text);
    expect(tg.sent).toEqual([{ chat: PEOPLE[0], text, lastMessageId: 77, localMessage: { id: 77.001, chatId: GAIL, content: { text: { text } } } }]);
    expect([window.location.hash, document.body.innerHTML]).toEqual([`#${BOB}`, before]);
    expect(tg.page.sendTouchesPage).toBe(false);
  });

  it('sends only once Loft has cleared it to', async () => {
    const tg = fakeTelegram();
    const c = context();
    c.ctx.clearToSend = async () => { expect(tg.sent).toHaveLength(0); throw new PageError('Timeout', 'no'); };
    expect(await errorOf(send(tg, GAIL, 'hi', c))).toBe('Timeout');
    expect([...tg.sent, ...tg.shown]).toHaveLength(0);
    c.ctx.clearToSend = async () => { expect(tg.sent).toHaveLength(0); };
    await send(tg, GAIL, 'hi', c);
    expect(tg.sent).toHaveLength(1);
  });

  it('sends the same words twice when asked twice', async () => {
    const tg = fakeTelegram();
    await send(tg, GAIL, 'yes'); await send(tg, GAIL, 'yes');
    expect(new Set(tg.sent.map((s) => s.localMessage!.id)).size).toBe(2);
  });

  it('writes in Saved Messages', async () => {
    const tg = fakeTelegram();
    await send(tg, ME, 'hi');
    expect(tg.sent[0].chat).toMatchObject({ id: ME, accessHash: 'mine' });
  });

  it('refuses keys that are no chat, and chats it must not or cannot write in', async () => {
    const forum = person('201', 'Topics', { isForum: true });
    const topics = { id: '-502', type: 'chatTypeSuperGroup', title: 'Topics', isForum: true }, moved = { id: '-402', type: 'chatTypeBasicGroup', title: 'Moved', migratedTo: {} };
    const tg = fakeTelegram([...PEOPLE, forum, person('777000', 'Telegram'), topics, moved, { id: NEWS, type: 'chatTypeChannel', title: 'News' }]);
    for (const key of ['', 'gail', '@gail', '0', '-0', '2 00', '#200', '200_1', '9'.repeat(20), '999', NEWS, moved.id]) expect(await errorOf(send(tg, key, 'hi')), key).toBe('NotFound');
    // Known to be no key before Telegram has even started.
    const c = context();
    expect(await errorOf(send(fakeTelegram([], { signedIn: false }), 'gail', 'hi', c))).toBe('NotFound');
    expect(c.slept()).toBe(0);
    for (const key of [topics.id, '201', '777000']) expect(await errorOf(send(tg, key, 'hi')), key).toBe('Failed');
    // Not in the list, but the list isn't all of them.
    tg.on.fetchChats = () => ({ chats: PEOPLE, isLastPage: true });
    clock += LIST_FRESH_MS + 1;
    expect(await errorOf(send(tg, '999', 'hi'))).toBe('Failed');
    expect([tg.sent, tg.shown]).toEqual([[], []]);
  });

  it('sends to groups, asking first how the user posts in the big ones', async () => {
    const group = { id: '-401', type: 'chatTypeBasicGroup', title: 'Lunch', membersCount: 3 };
    const team = { id: TEAM, type: 'chatTypeSuperGroup', title: 'Team', accessHash: 'team' };
    const tg = fakeTelegram([...PEOPLE, group, team]);
    await send(tg, group.id, 'hi');
    expect(tg.worker.calls('fetchFullChat')).toEqual([]);
    for (const sendAsId of [undefined, ME]) {
      tg.on.fetchFullChat = () => ({ fullInfo: { sendAsId } });
      await send(tg, TEAM, '@gail hi');
    }
    expect(tg.worker.calls('fetchFullChat')).toEqual([team, team]);
    expect(tg.sent.map((s) => [s.chat, s.text])).toEqual([[group, 'hi'], [team, '@gail hi'], [team, '@gail hi']]);
  });

  it('waits out the pause Telegram takes when asked too often', async () => {
    const tg = fakeTelegram([...PEOPLE, { id: TEAM, type: 'chatTypeSuperGroup', title: 'Team' }]);
    tg.on.fetchFullChat = () => NEVER;
    await send(tg, TEAM, 'hi', context({ onSleep: (slept) => {
      if (slept === 10_000) tg.worker.say({ type: 'methodResponse', messageId: tg.worker.posted.at(-1)!.messageId, response: { fullInfo: {} } });
    } }));
    expect(tg.sent).toHaveLength(1);
  });

  it('never shows a group who the user is when they post under another name', async () => {
    const team = { id: TEAM, type: 'chatTypeSuperGroup', title: 'Team' };
    const tg = fakeTelegram([...PEOPLE, team, { ...team, id: '-503', adminRights: { anonymous: true } }]);
    tg.on.fetchFullChat = () => ({ fullInfo: {} });
    expect(await errorOf(send(tg, '-503', 'hi'))).toBe('Failed');
    for (const answer of [{ fullInfo: { sendAsId: TEAM } }, { fullInfo: { sendAsId: '-100777' } }, undefined, {}, NEVER, new Error('no')]) {
      tg.on.fetchFullChat = () => answer;
      expect(await errorOf(send(tg, TEAM, 'hi'))).toBe('Failed');
    }
    expect([tg.sent, tg.shown]).toEqual([[], []]);
  });

  it('refuses while Telegram is not connected, and waits for one that is connecting', async () => {
    const tg = fakeTelegram(PEOPLE, { connected: false });
    expect(await errorOf(send(tg, GAIL, 'hi'))).toBe('Failed');
    expect([tg.sent, tg.shown]).toEqual([[], []]);
    await send(tg, GAIL, 'hi', context({ onSleep: (slept) => { if (slept === 2_000) tg.worker.tell(connection('Ready')); } }));
    expect(tg.sent).toHaveLength(1);
    vi.spyOn(window.navigator, 'onLine', 'get').mockReturnValue(false);
    expect(await errorOf(send(tg, GAIL, 'hi'))).toBe('Failed');
    expect(tg.sent).toHaveLength(1);
  });

  it('would rather not begin with too little time left, and then shows nothing in the chat', async () => {
    const tg = fakeTelegram();
    await tg.page.list(context().ctx);
    expect(await errorOf(send(tg, GAIL, 'hi', context({ budget: 2_999 })))).toBe('Timeout');
    expect(tg.worker.calls('sendMessageLocal')).toEqual([]);
    expect(tg.sent).toEqual([]);
  });

  it('takes the message out of the chat again when it cannot go after all', async () => {
    const tg = fakeTelegram();
    const local = tg.on.sendMessageLocal;
    // The connection went between the last two looks.
    tg.on.sendMessageLocal = (a) => { tg.worker.tell(connection('Connecting')); return local(a); };
    expect(await errorOf(send(tg, GAIL, 'hi'))).toBe('Failed');
    tg.worker.tell(connection('Ready'));
    // Telegram made something else of it.
    tg.on.sendMessageLocal = (a) => { const m = local(a) as Message; m.content.text.text = 'HI'; return m; };
    expect(await errorOf(send(tg, GAIL, 'hi'))).toBe('Failed');
    expect([tg.sent, tg.shown]).toEqual([[], []]);
    for (const answer of [undefined, {}, new Error('no'), { id: '77.001', chatId: GAIL, content: { text: { text: 'hi' } } }]) {
      tg.on.sendMessageLocal = () => answer;
      expect(await errorOf(send(tg, GAIL, 'hi'))).toBe('Failed');
    }
    expect(tg.sent).toEqual([]);
  });

  it('says nothing went, and leaves nothing behind, when the server refused it', async () => {
    const tg = fakeTelegram();
    for (const error of ['CHAT_WRITE_FORBIDDEN', 'MESSAGE_TOO_LONG', 'USER_IS_BLOCKED', 'SLOWMODE_WAIT_30', 'ALLOW_PAYMENT_REQUIRED_10']) {
      tg.server = (m) => tg.worker.tell({ '@type': 'updateMessageSendFailed', chatId: m.chatId, localId: m.id, error });
      expect(await errorOf(send(tg, GAIL, 'hi'))).toBe('Failed');
      expect(tg.shown).toEqual([]);
    }
    expect(tg.sent).toHaveLength(5);
  });

  it("won't promise anything once the server may have it, and leaves the message for the user to see", async () => {
    const tg = fakeTelegram();
    const failed = (m: Message, error?: unknown) => ({ '@type': 'updateMessageSendFailed', chatId: m.chatId, localId: m.id, error });
    const cases: Record<string, (m: Message) => void> = {
      vague: (m) => tg.worker.tell(failed(m, 'Request was unsuccessful 5 time(s)')),
      'one word': (m) => tg.worker.tell(failed(m, 'Timeout')),
      'no reason': (m) => tg.worker.tell(failed(m)),
      // Repeated after the reconnect, and refused only because the first one arrived.
      reconnected: (m) => tg.worker.tell(connection('Connecting'), connection('Ready'), failed(m, 'RANDOM_ID_DUPLICATE')),
      silence: () => {},
    };
    for (const [why, server] of Object.entries(cases)) {
      tg.server = server;
      tg.shown = [];
      expect(await errorOf(send(tg, GAIL, 'hi')), why).toBe('Unconfirmed');
      expect(tg.shown, why).toHaveLength(1);
    }
    expect(tg.sent).toHaveLength(Object.keys(cases).length);
  });

  it("believes only a number from the server, on this very message", async () => {
    const tg = fakeTelegram();
    const ok = (m: Message, over: object) => ({ '@type': 'updateMessageSendSucceeded', chatId: m.chatId, localId: m.id, message: { id: 4321 }, ...over });
    for (const over of [{ localId: 5 }, { chatId: BOB }, { message: undefined }, { message: { id: 77.001 } }, { message: { id: '4321' } }, { message: { id: 0 } }]) {
      tg.server = (m) => tg.worker.tell(ok(m, over));
      expect(await errorOf(send(tg, GAIL, 'hi')), JSON.stringify(over)).toBe('Unconfirmed');
    }
    // Another worker saying so is not Telegram saying so.
    const other = new (window as unknown as { Worker: new (url: string) => FakeWorker }).Worker('x.js');
    tg.server = (m) => other.tell(ok(m, {}));
    expect(await errorOf(send(tg, GAIL, 'hi'))).toBe('Unconfirmed');
  });

  it('stops waiting when Telegram starts a new worker, and then talks to that one', async () => {
    const tg = fakeTelegram();
    tg.on.fetchChats = () => { again = fakeTelegram(PEOPLE, { page: tg.page }); return NEVER; };
    let again: ReturnType<typeof fakeTelegram> | undefined;
    const c = context();
    expect(await errorOf(send(tg, GAIL, 'hi', c))).toBe('Failed');
    expect(c.slept()).toBeLessThan(1_000);
    await send(again!, GAIL, 'hi');
    expect([tg.sent.length, again!.sent.length]).toEqual([0, 1]);
    // It may be somebody else who signed in this time, so wait to hear who.
    const third = fakeTelegram(PEOPLE, { page: tg.page, signedIn: false });
    third.worker.tell({ '@type': 'updateAuthorizationState', authorizationState: 'authorizationStateReady' }, connection('Ready'));
    expect(await errorOf(send(third, GAIL, 'hi'))).toBe('Timeout');
    expect(third.worker.posted).toEqual([]);
  });

  it('says so when Telegram has not started', async () => {
    const page = telegramPage(document, window);
    expect(await errorOf(page.send(GAIL, 'hi', context().ctx))).toBe('NotSignedIn');
  });
});

describe('compose', () => {
  type Node = { type: string; text?: string; attrs?: object; content?: Node[] };
  const doc = (text: string): Node => ({
    type: 'doc',
    content: text.split('\n').map((line) => ({ type: 'paragraph', ...(line ? { content: [{ type: 'text', text: line }] } : {}) })),
  });

  /** The chat list, and a message box for the chat in the address with Telegram's saved drafts. */
  function screen(rows: string[], drafts: Record<string, Node> = {}, opts: { mangle?: (t: string) => string; header?: string; bar?: boolean; stuck?: boolean; slow?: boolean } = {}) {
    let late: (() => void) | null = null;
    const state = { open: '', pasted: 0, at: (id: string): Node => drafts[id] ?? doc('') };
    const text = (id: string): string => (state.at(id).content ?? []).map((p) => (p.content ?? []).map((n) => n.text ?? '?').join('')).join('\n');
    const go = (id: string): void => {
      window.location.hash = `#${id}`;
      if (opts.stuck) return;
      state.open = id;
      document.querySelector('#MiddleColumn')!.innerHTML = `
        <div class="MiddleHeader"><div class="Transition_slide-active"><div data-peer-id="${opts.header ?? id}"></div></div></div>
        <div class="Transition_slide"><div id="editable-message-text" contenteditable="true"></div></div>
        <div class="Transition_slide-active">${opts.bar ? '<div class="ComposerEmbeddedMessage"></div>' : ''}<div id="editable-message-text" contenteditable="true" tabindex="0"></div></div>`;
      const box = document.querySelector('.Transition_slide-active #editable-message-text')!;
      Object.assign(box, { editor: {
        getJSON: () => state.at(id),
        commands: { clearContent: () => { drafts[id] = doc(''); return true; } },
        view: { pasteText: (t: string) => {
          state.pasted += 1;
          const put = (): void => { drafts[id] = doc(text(id) + (opts.mangle ?? ((x) => x))(t)); };
          if (opts.slow) late = put; else put();
          return true;
        } },
      } });
    };
    document.execCommand = (() => true) as typeof document.execCommand;
    document.body.innerHTML = `<div id="LeftColumn">${rows.map((id) => `<a href="#${id}"><span>row</span></a>`).join('')}</div><div id="MiddleColumn"></div>`;
    for (const a of document.querySelectorAll('a')) a.addEventListener('click', (e) => { e.preventDefault(); go(a.getAttribute('href')!.slice(1)); });
    return { state, text, go, settle: () => { late?.(); late = null; } };
  }
  const compose = (tg: ReturnType<typeof fakeTelegram>, key: string, text: string, c = context()) => tg.page.compose(key, text, c.ctx);

  it('opens the chat, writes the exact words and stays there, sending nothing', async () => {
    const tg = fakeTelegram();
    const s = screen([GAIL, BOB]);
    s.go(BOB);
    const c = context();
    await compose(tg, GAIL, '- milk\n\n*eggs* 🎉', c);
    await c.finish();
    expect(s.state).toMatchObject({ open: GAIL, pasted: 1 });
    expect(s.text(GAIL)).toBe('- milk\n\n*eggs* 🎉');
    expect(document.activeElement?.id).toBe('editable-message-text');
    expect(tg.worker.posted.map((p) => p.name)).toEqual(['fetchChats']);
  });

  it("refuses over the user's draft, untouched, and stays to show it", async () => {
    const tg = fakeTelegram();
    const sticker: Node = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'customEmoji', attrs: {} }] }] };
    for (const draft of [doc('half a tho'), doc('\n'), sticker]) {
      const s = screen([GAIL, BOB], { [GAIL]: draft });
      s.go(BOB);
      const c = context();
      expect(await errorOf(compose(tg, GAIL, 'hi', c))).toBe('DraftInTheWay');
      await c.finish();
      expect(s.state).toMatchObject({ open: GAIL, pasted: 0 });
      expect(s.state.at(GAIL)).toBe(draft);
    }
    // A reply with nothing written yet.
    const s = screen([GAIL, BOB], {}, { bar: true });
    s.go(BOB);
    const c = context();
    expect(await errorOf(compose(tg, GAIL, 'hi', c))).toBe('DraftInTheWay');
    await c.finish();
    expect(s.state).toMatchObject({ open: GAIL, pasted: 0 });
  });

  it('takes its text back and returns to where the user was when it cannot finish', async () => {
    const tg = fakeTelegram();
    const s = screen([GAIL, BOB], { [BOB]: doc('to bob') }, { mangle: (t) => t.toUpperCase() });
    s.go(BOB);
    const c = context();
    expect(await errorOf(compose(tg, GAIL, 'hello', c))).toBe('Failed');
    expect(s.text(GAIL)).toBe('');
    await c.finish();
    expect(s.state).toMatchObject({ open: BOB, pasted: 1 });
    expect(s.text(BOB)).toBe('to bob');
  });

  it("stays where it is when the user has begun to write there", async () => {
    const tg = fakeTelegram();
    const s = screen([GAIL, BOB], {}, { mangle: (t) => t.toUpperCase() });
    s.go(BOB);
    const c = context();
    expect(await errorOf(compose(tg, GAIL, 'hello', c))).toBe('Failed');
    (document.querySelector('.Transition_slide-active #editable-message-text') as unknown as { editor: { view: { pasteText(t: string): void } } }).editor.view.pasteText('mine');
    await c.finish();
    expect(s.state.open).toBe(GAIL);
    expect(s.text(GAIL)).toBe('MINE');
  });

  it('never types into the box of another chat, or behind an open window', async () => {
    const tg = fakeTelegram();
    for (const opts of [{ header: BOB }, { stuck: true }]) {
      const s = screen([GAIL], {}, opts);
      expect(await errorOf(compose(tg, GAIL, 'hi'))).toBe('Failed');
      expect(s.state.pasted).toBe(0);
    }
    const s = screen([GAIL, BOB]);
    s.go(BOB);
    document.body.insertAdjacentHTML('beforeend', '<div class="Modal open"></div>');
    expect(await errorOf(compose(tg, GAIL, 'hi'))).toBe('Busy');
    expect(s.state).toMatchObject({ open: BOB, pasted: 0 });
  });

  it('takes its text back when the user goes elsewhere meanwhile, and follows them nowhere', async () => {
    const tg = fakeTelegram();
    const s = screen([GAIL, BOB], {}, { slow: true });
    const c = context({ onSleep: () => { if (s.state.pasted && s.state.open === GAIL) { s.settle(); s.go(BOB); } } });
    expect(await errorOf(compose(tg, GAIL, 'hello', c))).toBe('Failed');
    await c.finish();
    expect(s.state).toMatchObject({ open: BOB, pasted: 1 });
    expect([s.text(GAIL), s.text(BOB)]).toEqual(['', '']);
  });

  it("does not take a chat's comments for the chat", async () => {
    const tg = fakeTelegram();
    const s = screen([]);
    s.go(GAIL);
    window.location.hash = `#${GAIL}_55`;
    expect(await errorOf(compose(tg, GAIL, 'hi'))).toBe('Failed');
    expect(s.state.pasted).toBe(0);
  });

  it('gives up on a chat with no row, and on a box it cannot read', async () => {
    const tg = fakeTelegram();
    screen([BOB]);
    const c = context();
    expect(await errorOf(compose(tg, GAIL, 'hi', c))).toBe('Failed');
    expect(c.slept()).toBeLessThan(10_000);
    const s = screen([GAIL]);
    s.go(GAIL);
    delete (document.querySelector('.Transition_slide-active #editable-message-text') as unknown as { editor?: unknown }).editor;
    expect(await errorOf(compose(tg, GAIL, 'hi'))).toBe('Failed');
  });
});
