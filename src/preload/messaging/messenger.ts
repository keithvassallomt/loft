import type { ChatEntry, ChatList } from '../../shared/messagingWire';
import { messengerThreadId } from '../conversation/adapters';
import { reactProp } from '../conversation/whatsappJid';
import { caretToEnd, paste, settles, takeBack, DRAFT_SETTLE_MS, EDIT_MS, POLL_MS, type Win } from './box';
import { lastCheck, waitUntilConnected } from './connection';
import { lexicalEditor, readLexical, sameWords } from './lexical';
import { PageError, type JobContext, type MessagingPage } from './page';

/**
 * Finding a chat, writing in it and sending on Messenger, in a page nobody can see.
 *
 * Messenger keeps its chats in a small database inside the page, and its own modules can be asked
 * for by name, so nothing is read off the screen: the drawn list only ever holds the thirty or so
 * rows around where it is scrolled to. Measured on 2026-12-27 (notes and probes in
 * dev_local/connected_apps_spike).
 *
 * The database starts nearly empty and fills in pages, newest chats first. For the first seconds
 * after a page load it also holds encrypted chats that have no people in them yet.
 *
 * Writing and sending go through the message box, as a user would:
 *
 *  - The components around the box name the chat it writes to, which is what proves whose it is.
 *  - An empty box has a button that sends a Like where Send would be. The two differ in the name of
 *    their component, which no language changes.
 *  - A chat can have no message box at all, for instance when the other person has to sign in to
 *    Messenger first. The database doesn't say so, so only opening the chat tells.
 *  - Messenger saves a half-written text when the chat changes, but takes over a second to put it
 *    back in the box. A waiting reply is lost, so a chat that has one is never left.
 *  - The words of a message in an encrypted chat are scrambled in the database. What identifies the
 *    message we sent is that this page made it: it starts out as "sending", which a message that
 *    arrives from the user's phone never does.
 */

/** How far back to look. Loading everything could take minutes, at over a second a page. */
const FAR_ENOUGH_MS = 365 * 24 * 60 * 60 * 1000;
const LOAD_MS = 10_000;
/** For the people in a chat to turn up after the chat itself. */
const NAMES_MS = 3_000;
/** Answer with what there is rather than run out of time. */
const SPARE_MS = 1_500;
/** For a chat to appear after it is asked for. It took about half a second in the trials. */
const OPEN_MS = 8_000;
/** For Messenger to save, forget or put back a half-written text. The first two took 0.1 s. */
const DRAFT_MS = 2_000;

/** The main list. Message requests, Marketplace and archived chats sit under other parents. */
const MAIN_LIST = '0';
const PERSON_TYPES: readonly unknown[] = ['1', '15'];
/** Open groups, and encrypted ones. What is left out: Meta AI, folders, communities. */
const GROUP_TYPES: readonly unknown[] = ['2', '16'];
const INBOX = '/messages/';
/**
 * Where writing has been proven on the live service, and what comes before the key in the address:
 * encrypted chats with one person, and unencrypted groups. The other two kinds may behave
 * differently, so they are refused until they are tried.
 */
const PROVEN_TYPES: Readonly<Record<string, string | undefined>> = { 15: 'e2ee/t/', 2: 't/' };
const BOX = '[role="main"] [contenteditable="true"][data-lexical-editor="true"]';

/** How far a message got (LSMessageSendStatus). */
const SENDING = '1';
const SERVER_HAS_IT = '2';
const GAVE_UP: readonly string[] = ['4', '5'];

type Row = Record<string, unknown>;
interface Store {
  tables: Record<string, unknown>;
  runInTransaction(work: (tables: unknown) => Promise<unknown>, mode: 'readwrite', a: undefined, b: undefined, name: string): Promise<unknown>;
}
interface ReQL { fromTableAscending(table: unknown): unknown; toArrayAsync(query: unknown): Promise<Row[]> }
interface I64 { to_string(value: unknown): string; zero: unknown }
type MessengerWindow = Win & { require?: (name: string) => unknown };

/** What Messenger's own code offers, once it has loaded. */
interface Messenger { me: string; store: Store; reql: ReQL; i64: I64 }

function moduleOf<T>(win: MessengerWindow, name: string): T | null {
  try { return (win.require?.(name) as T | undefined) ?? null; } catch { return null; } // not loaded yet
}

async function waitUntilReady(doc: Document, win: MessengerWindow, ctx: JobContext): Promise<Messenger> {
  let store: Store | null = null;
  let asked = false;
  for (;;) {
    const id = moduleOf<{ USER_ID?: unknown }>(win, 'CurrentUserInitialData')?.USER_ID;
    const me = typeof id === 'string' && /^[1-9]\d*$/.test(id) ? id : null;
    // Facebook gives nobody the id 0. Its page for a known browser has no password box, only "Continue".
    if (id === '0' || (!me && doc.querySelector('input[name="pass"]'))) {
      throw new PageError('NotSignedIn', 'Messenger is waiting for you to sign in.');
    }
    const reql = moduleOf<ReQL>(win, 'ReQL');
    const i64 = moduleOf<I64>(win, 'I64');
    const opening = asked ? null : moduleOf<{ LSDatabaseSingleton?: Promise<Store> }>(win, 'LSDatabaseSingleton')?.LSDatabaseSingleton;
    if (opening) {
      asked = true;
      Promise.resolve(opening).then((db) => { store = db; }, (err: unknown) => {
        console.error('Loft messaging: Messenger could not open its chats:', err);
      });
    }
    if (me && reql && i64 && store) return { me, store, reql, i64 };
    ctx.check();
    await ctx.sleep(POLL_MS);
  }
}

const rowsOf = (m: Messenger, table: string): Promise<Row[]> =>
  m.reql.toArrayAsync(m.reql.fromTableAscending(m.store.tables[table]));

/** Ids and times are pairs of 32-bit halves. Their text form is what the page's links use. */
const id = (m: Messenger, value: unknown): string => (Array.isArray(value) ? m.i64.to_string(value) : String(value ?? ''));
const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

/** How much of the main list is loaded. Undefined while Messenger is still starting. */
async function mainRange(m: Messenger): Promise<Row | undefined> {
  return (await rowsOf(m, 'threads_ranges_v2__generated')).find((r) => id(m, r.parentThreadKey) === MAIN_LIST);
}

/** A nickname is what Messenger shows, and the real name is what people may ask for. Keep both. */
const personTitle = (name: string, nickname: string): string =>
  nickname && nickname !== name ? `${nickname} (${name})` : name;

/**
 * The chats loaded so far, latest first. `unnamed` has the keys of those whose people haven't all
 * arrived: they are left out, because a chat must never be offered under half a name.
 */
async function readChats(m: Messenger): Promise<{ chats: ChatEntry[]; unnamed: string[]; writable: Map<string, string> }> {
  const [threads, participants, contacts] = await Promise.all(
    ['threads', 'participants', 'contacts'].map((table) => rowsOf(m, table)),
  );
  const contactOf = new Map(contacts.map((c) => [id(m, c.id), c]));
  const peopleIn = new Map<string, Row[]>();
  for (const p of participants) {
    const key = id(m, p.threadKey);
    const people = peopleIn.get(key);
    if (people) people.push(p); else peopleIn.set(key, [p]);
  }
  const unnamed: string[] = [];
  /** The address of each chat that can be written in. */
  const writable = new Map<string, string>();
  const found: { at: number; chat: ChatEntry }[] = [];
  for (const thread of threads) {
    const type = id(m, thread.threadType);
    const isPerson = PERSON_TYPES.includes(type);
    if (!isPerson && !GROUP_TYPES.includes(type)) continue;
    // Not isHidden: Messenger sets that on every encrypted chat, including the ones it shows.
    if (thread.folderName !== 'inbox' || id(m, thread.parentThreadKey) !== MAIN_LIST) continue;
    const at = Number(id(m, thread.lastActivityTimestampMs));
    // A placeholder for a chat that was never used. Messenger doesn't show it either.
    if (!(at > 0)) continue;
    const key = id(m, thread.threadKey);
    const people = peopleIn.get(key) ?? [];
    if (people.length === 0) { unnamed.push(key); continue; }
    // A group the user has left, or one that everybody else has.
    if (!people.some((p) => id(m, p.contactId) === m.me)) continue;
    const others = people.filter((p) => id(m, p.contactId) !== m.me);
    if (others.length === 0) continue;

    const contact = (p: Row): Row | undefined => contactOf.get(id(m, p.contactId));
    let chat: ChatEntry;
    if (isPerson) {
      const name = text(contact(others[0])?.name);
      const username = text(contact(others[0])?.username);
      const title = name && personTitle(name, text(others[0].nickname));
      chat = { key, title, type: 'person', ...(username ? { detail: username } : {}) };
    } else {
      const firsts = others.map((p) => text(contact(p)?.firstName) || text(contact(p)?.name));
      const title = text(thread.threadName) || (firsts.every(Boolean) ? firsts.join(', ') : '');
      chat = { key, title, type: 'group', detail: `${people.length} members` };
    }
    if (chat.title === '') { unnamed.push(key); continue; }
    const place = PROVEN_TYPES[type];
    if (place) writable.set(key, `${INBOX}${place}${key}/`);
    found.push({ at, chat });
  }
  return { chats: found.sort((a, b) => b.at - a.at).map((f) => f.chat), unnamed, writable };
}

/**
 * Load older chats, a page at a time, as scrolling down the list does. It stays loaded until the
 * page is, so only the first search after a start has to wait for it. Stops early once `enough`
 * says so. Resolves to true only when Messenger says there is nothing older.
 */
async function loadMainList(
  m: Messenger, win: MessengerWindow, ctx: JobContext, enough: () => Promise<boolean> = async () => false,
): Promise<boolean> {
  const more = moduleOf<(tables: unknown, parent: unknown) => Promise<unknown>>(win, 'loadMoreLSThreads');
  const stopAt = Math.max(ctx.timeLeft() - LOAD_MS, SPARE_MS);
  while (ctx.timeLeft() > stopAt) {
    if (await enough()) return false;
    const range = await mainRange(m);
    if (range && range.isLoadingBefore === false) {
      if (range.hasMoreBefore === false) return true;
      if (Number(id(m, range.minLastActivityTimestampMs)) < Date.now() - FAR_ENOUGH_MS) return false;
      if (typeof more !== 'function') return false;
      try {
        await m.store.runInTransaction((tables) => more(tables, m.i64.zero), 'readwrite', undefined, undefined, 'loft');
      } catch (err) {
        console.error('Loft messaging: Messenger could not load older chats:', err);
        return false;
      }
    }
    await ctx.sleep(POLL_MS);
  }
  return false;
}

// --- The message box ----------------------------------------------------------------------

interface Fiber {
  type?: unknown; stateNode?: unknown; memoizedProps?: Record<string, unknown> | null;
  child?: Fiber | null; sibling?: Fiber | null; return?: Fiber | null;
}

/**
 * React's record of an element. Messenger leaves no pointer to it on the element itself, only one
 * to the whole tree on the element the page is drawn in, so walk down from there.
 */
function fiberOf(el: Element): Fiber | null {
  let mount: Element | null = el;
  let root: unknown;
  for (; mount && !root; mount = mount.parentElement) root = reactProp(mount, '__reactContainer');
  const stack: (Fiber | null | undefined)[] = [(root as { stateNode?: { current?: Fiber } } | undefined)?.stateNode?.current];
  while (stack.length > 0) {
    const fiber = stack.pop();
    if (!fiber) continue;
    if (fiber.stateNode === el) return fiber;
    stack.push(fiber.sibling);
    const node = fiber.stateNode as Partial<Element> | null | undefined;
    const elsewhere = node?.nodeType === 1 && typeof node.contains === 'function' && !node.contains(el);
    if (!elsewhere) stack.push(fiber.child);
  }
  return null;
}

/** What `pick` finds on the nearest component around an element, within `depth` of them. */
function around<T>(el: Element, depth: number, pick: (fiber: Fiber) => T | null | undefined): T | null {
  let fiber: Fiber | null | undefined = fiberOf(el);
  for (let i = 0; fiber && i < depth; i++, fiber = fiber.return) {
    const value = pick(fiber);
    if (value !== null && value !== undefined) return value;
  }
  return null;
}

/** Which chat an element belongs to. Null when its components don't say. */
const threadAround = (m: Messenger, el: Element): string | null => around(el, 60, ({ memoizedProps: p }) => {
  const key = (p?.thread as { threadKey?: unknown } | null | undefined)?.threadKey ?? p?.threadKey;
  return Array.isArray(key) ? id(m, key) : null;
});

/** The page's one message box, or null when there is none or no telling which it is. */
function findBox(doc: Document): HTMLElement | null {
  const boxes = doc.querySelectorAll<HTMLElement>(BOX);
  return boxes.length === 1 ? boxes[0] : null;
}

const isSendButton = (button: Element): boolean => around(button, 20, (fiber) => {
  const type = fiber.type as { displayName?: unknown; name?: unknown } | null | undefined;
  return /\bMWV2ComposerSendButton\b/.test(String(type?.displayName ?? type?.name ?? '')) || null;
}) === true;

const sendButtons = (area: Element | null): HTMLElement[] =>
  [...(area?.querySelectorAll<HTMLElement>('[role="button"], button') ?? [])].filter(isSendButton);

/** The one Send button that belongs to this box, or null when that isn't certain. */
function sendButton(box: Element): HTMLElement | null {
  const found = sendButtons(box.closest('[role="region"]'));
  return found.length === 1 && found[0].getAttribute('aria-disabled') !== 'true' ? found[0] : null;
}

/** The value a component around the box shares with everything in it, found by one of its names. */
const sharedAround = (box: Element, name: string): Record<string, unknown> | null =>
  around(box, 250, ({ memoizedProps: p }) => {
    const value = p?.value;
    return value && typeof value === 'object' && name in value ? value as Record<string, unknown> : null;
  });

/**
 * Is there a reply or a file waiting to go, or an old message being edited? Null when the page
 * won't say. Writing over an edit would change a message that was sent long ago.
 */
function hasMoreThanText(box: Element): boolean | null {
  const reply = sharedAround(box, 'setReply');
  const edit = sharedAround(box, 'setEditMessageData');
  if (!reply || !edit) return null;
  // With no text to send, only a file brings out the Send button.
  return !!reply.reply || !!edit.editMessageData || (readLexical(box) === '' && sendButtons(box.closest('[role="region"]')).length > 0);
}

/** The half-written text Messenger has saved for a chat, or null when it won't say. */
function savedDraft(win: MessengerWindow, key: string): string | null {
  const drafts = moduleOf<{ getDraftMessageTexts?: () => Map<string, unknown> }>(win, 'MWPComposerDraftMessages');
  try {
    const texts = drafts?.getDraftMessageTexts?.();
    return texts ? String(texts.get(key) ?? '') : null;
  } catch {
    return null;
  }
}

function goTo(win: MessengerWindow, path: string): void {
  type Router = { get_THIS_IS_NOT_WHAT_YOU_WANT?: () => { dispatcher?: { go?: (path: string, options: object) => void } } };
  const dispatcher = moduleOf<Router>(win, 'currentCometRouterInstance')?.get_THIS_IS_NOT_WHAT_YOU_WANT?.()?.dispatcher;
  if (typeof dispatcher?.go !== 'function') throw new PageError('Failed', "Loft couldn't open that chat.");
  dispatcher.go(path, {});
}

// --- Sending ------------------------------------------------------------------------------

/** See IsConnected. Messenger's own check, which can lag a few seconds behind. */
function isOnline(win: MessengerWindow): boolean | null {
  if (win.navigator.onLine === false) return false;
  try {
    const online = moduleOf<{ isOnline?: () => unknown }>(win, 'NetworkStatus')?.isOnline?.();
    return typeof online === 'boolean' ? online : null;
  } catch {
    return null;
  }
}

/** Is the connection that messages go through up? This one drops as soon as the socket does. */
async function isLinked(m: Messenger): Promise<boolean | null> {
  if (!m.store.tables.connectivity_status) return null;
  const state = id(m, (await rowsOf(m, 'connectivity_status'))[0]?.internetConnectionState);
  return state === '1' ? true : state === '0' ? false : null;
}

const messageId = (row: Row): string => text(row.offlineThreadingId) || text(row.messageId);

async function messagesIn(m: Messenger, key: string): Promise<Row[]> {
  return (await rowsOf(m, 'messages')).filter((row) => id(m, row.threadKey) === key);
}

/** How far Messenger's clock may be from the computer's. */
const CLOCK_SLACK_MS = 60_000;
/** Until our message is seen on its way, look more often: that stage lasts as long as a round trip. */
const QUICK_MS = 20;

/**
 * Wait for Messenger's server to take the message. Called once send has been pressed, so it ends
 * in success or in `Unconfirmed`, and leaves the page alone either way.
 */
async function waitUntilAccepted(m: Messenger, key: string, before: ReadonlySet<string>, ctx: JobContext): Promise<void> {
  const since = Date.now() - CLOCK_SLACK_MS;
  const statusOf = (row: Row): string => id(m, row.sendStatusV2 ?? row.sendStatus);
  const sentAt = (row: Row): number => Number(id(m, row.timestampMs));
  /** The message this page made, from the moment it is seen on its way. Nothing else counts. */
  let ours: string | undefined;
  for (;;) {
    const rows = await messagesIn(m, key);
    // The time rules out an old message that got stuck, in a chat that is still loading its past.
    // The first one is ours, in case the user adds a message of their own right after it.
    ours ??= rows
      .filter((row) => statusOf(row) === SENDING && id(m, row.senderId) === m.me && !before.has(messageId(row)) && sentAt(row) >= since)
      .sort((a, b) => sentAt(a) - sentAt(b)).map(messageId)[0];
    const mine = ours === undefined ? undefined : rows.find((row) => messageId(row) === ours);
    const status = mine && statusOf(mine);
    if (status === SERVER_HAS_IT) return;
    if (status !== undefined && GAVE_UP.includes(status)) {
      throw new PageError('Unconfirmed', 'Messenger marked the message as not sent.');
    }
    if (ctx.timeLeft() <= 0) {
      throw new PageError('Unconfirmed', mine
        ? 'The message is in the chat, but Messenger has not sent it yet.'
        : "Loft pressed send, but didn't see the message on its way.");
    }
    await ctx.sleep(ours === undefined ? QUICK_MS : POLL_MS);
  }
}

export function messengerPage(doc: Document, plainWindow: Window): MessagingPage {
  const win = plainWindow as MessengerWindow;
  /** Chats already waited for that never got a name. Waiting again would only slow every search. */
  const nameless = new Set<string>();

  const inTheWay = (): PageError =>
    new PageError('DraftInTheWay', 'There is already something unsent in that chat.');
  const unfinished = (): PageError => new PageError('Busy', 'There is something unfinished in the open chat.');
  const openKey = (): string | null => messengerThreadId(win.location.pathname);

  /** The address of the chat with this key, if it can be written in. Opens nothing. */
  const chatFor = async (key: string, ctx: JobContext): Promise<{ m: Messenger; path: string }> => {
    // Before waiting for the page: a key Messenger could never have will not turn up.
    if (!/^[1-9]\d{0,18}$/.test(key)) throw new PageError('NotFound', 'That is not a Messenger chat.');
    const m = await waitUntilReady(doc, win, ctx);
    let seen = await readChats(m);
    const isThere = (): boolean => seen.chats.some((c) => c.key === key);
    const wholeList = await loadMainList(m, win, ctx, async () => {
      ctx.check();
      seen = await readChats(m);
      return isThere();
    });
    if (!isThere()) seen = await readChats(m);
    if (!isThere()) {
      throw wholeList && !seen.unnamed.includes(key)
        ? new PageError('NotFound', 'Messenger has no chat with that key.')
        : new PageError('Failed', 'Messenger may not have loaded that chat yet.');
    }
    const path = seen.writable.get(key);
    if (!path) throw new PageError('Failed', "Loft can't write in this kind of Messenger chat yet.");
    return { m, path };
  };

  /** The box of this chat, if it is the one on the page. */
  const boxFor = (m: Messenger, key: string): HTMLElement | null => {
    const box = findBox(doc);
    return box && threadAround(m, box) === key ? box : null;
  };

  /** Wait until nothing would be lost by leaving the chat that is open, or refuse. */
  const readyToLeave = async (ctx: Pick<JobContext, 'sleep' | 'check'>): Promise<void> => {
    const at = openKey();
    if (at === null) return;
    for (let waited = 0; ; waited += POLL_MS) {
      const box = findBox(doc);
      if (!box) {
        // Some chats have no message box. A voice message being recorded has a Send button.
        if (doc.querySelector(BOX) || sendButtons(doc.querySelector('[role="main"]')).length > 0) throw unfinished();
        return;
      }
      const held = readLexical(box);
      if (held === null || hasMoreThanText(box) !== false) throw unfinished();
      if (held === '' || sameWords(savedDraft(win, at), held)) return;
      if (waited >= DRAFT_MS) throw unfinished();
      await ctx.sleep(POLL_MS);
      ctx.check();
    }
  };

  /** The box of this chat, opening the chat first if it isn't open already. */
  const openBox = async (m: Messenger, key: string, path: string, ctx: JobContext): Promise<HTMLElement> => {
    const already = boxFor(m, key);
    if (already) return already;
    await readyToLeave(ctx);
    if (openKey() !== key) goTo(win, path);
    for (let waited = 0; waited < OPEN_MS; waited += POLL_MS) {
      await ctx.sleep(POLL_MS);
      ctx.check();
      const box = boxFor(m, key);
      if (box) return box;
    }
    throw new PageError('Failed', "Messenger doesn't let you write in that chat right now.");
  };

  /**
   * How to get back to what is open now, for once the job is over. Only ever leaves the chat once
   * our own text is gone, from the box and from what Messenger saved: it would be back next time.
   */
  const wayBack = (key: string): Parameters<JobContext['afterwards']>[0] => {
    const { pathname } = win.location;
    const to = pathname.startsWith(INBOX) ? pathname : INBOX;
    return async (ctx) => {
      ctx.check();
      if (openKey() !== key || messengerThreadId(to) === key) return;
      const isClean = (): boolean => {
        const box = findBox(doc);
        return !savedDraft(win, key) && (box ? readLexical(box) === '' && hasMoreThanText(box) === false : !doc.querySelector(BOX));
      };
      for (let waited = 0; !isClean(); waited += POLL_MS) {
        if (waited >= DRAFT_MS) return;
        await ctx.sleep(POLL_MS);
        ctx.check();
      }
      goTo(win, to);
      const back = messengerThreadId(to);
      if (back === null) return;
      // Long enough to draw it, and to put back the text the user had there, while the job still
      // keeps frames coming.
      for (let waited = 0; waited < DRAFT_MS; waited += POLL_MS) {
        await ctx.sleep(POLL_MS);
        ctx.check();
        const box = findBox(doc);
        if (box && openKey() === back && sameWords(readLexical(box), savedDraft(win, back) ?? '')) return;
      }
    };
  };

  /** The page may have moved on while we waited, and the box with it. */
  const stillOurs = (m: Messenger, box: HTMLElement, key: string, expected: string): void => {
    if (boxFor(m, key) !== box || openKey() !== key) throw new PageError('Failed', 'Messenger switched to another chat.');
    if (readLexical(box) !== expected) throw new PageError('Failed', 'The text in the box changed.');
    if (hasMoreThanText(box) !== false) throw inTheWay();
  };

  /**
   * Put `text` in the chat's empty box, then run `then` with it there. Any failure up to the end
   * of `then` takes the text out again, except `Unconfirmed`, after which nothing is touched.
   */
  const write = async (
    { m, path }: { m: Messenger; path: string }, key: string, words: string, ctx: JobContext, then: (box: HTMLElement) => Promise<void> | void,
  ): Promise<void> => {
    const box = await openBox(m, key, path, ctx);
    await ctx.sleep(DRAFT_SETTLE_MS);
    ctx.check();
    const before = readLexical(box);
    const more = hasMoreThanText(box);
    // The saved text counts as well: Messenger is slow to put it back in the box.
    const saved = savedDraft(win, key);
    if (before === null || more === null || saved === null) {
      throw new PageError('Failed', "Loft couldn't read the message box.");
    }
    if (before !== '' || more || saved !== '') throw inTheWay();
    try {
      paste(box, words, win);
      if (!(await settles(box, words, lexicalEditor, ctx.sleep))) {
        ctx.check();
        throw new PageError('Failed', 'Messenger changed the text.');
      }
      ctx.check();
      stillOurs(m, box, key, words);
      await then(box);
    } catch (err) {
      if (!(err instanceof PageError && err.code === 'Unconfirmed')) await takeBack(box, words, lexicalEditor, win, ctx.sleep);
      throw err;
    }
  };

  return {
    sendTouchesPage: true,

    async list(ctx): Promise<ChatList> {
      const m = await waitUntilReady(doc, win, ctx);
      const wholeList = await loadMainList(m, win, ctx);
      const stopAt = Math.max(ctx.timeLeft() - NAMES_MS, SPARE_MS);
      let seen = await readChats(m);
      while (seen.unnamed.some((key) => !nameless.has(key)) && ctx.timeLeft() > stopAt) {
        await ctx.sleep(POLL_MS);
        seen = await readChats(m);
      }
      for (const key of seen.unnamed) nameless.add(key);
      return { chats: seen.chats, complete: wholeList && seen.unnamed.length === 0 };
    },

    async compose(key, words, ctx) {
      const chat = await chatFor(key, ctx);
      // It would sit in front of what we are about to write.
      if (doc.querySelector('[role="dialog"]')) throw new PageError('Busy', 'There is a window open in Messenger.');
      const back = wayBack(key);
      try {
        await write(chat, key, words, ctx, (box) => caretToEnd(box, win));
      } catch (err) {
        // The user is about to be shown what is in the way, so stay on it.
        if (!(err instanceof PageError && err.code === 'DraftInTheWay')) ctx.afterwards(back);
        throw err;
      }
    },

    async send(key, words, ctx) {
      const chat = await chatFor(key, ctx);
      const { m } = chat;
      // Before opening it. A chat that is open already is judged by its box, below.
      if (openKey() !== key && savedDraft(win, key)) throw inTheWay();
      const linked = async (): Promise<boolean | null> => (isOnline(win) === false ? false : isLinked(m));
      await waitUntilConnected('Messenger', linked, ctx);
      ctx.afterwards(wayBack(key));

      await write(chat, key, words, ctx, async (box) => {
        for (let waited = 0; !sendButton(box) && waited < EDIT_MS; waited += POLL_MS) await ctx.sleep(POLL_MS);
        const before = new Set((await messagesIn(m, key)).map(messageId));
        const connected = await linked();

        // From here to the click nothing waits, so nothing can change in between.
        lastCheck('Messenger', () => connected, ctx);
        stillOurs(m, box, key, words);
        const button = sendButton(box);
        if (!button) throw new PageError('Failed', "Loft couldn't find Messenger's send button.");
        if (threadAround(m, button) !== key) throw new PageError('Failed', 'The send button is for another chat.');

        try {
          button.click(); // One event, so one press. The only place anything is ever sent.
          await waitUntilAccepted(m, key, before, ctx);
        } catch (err) {
          if (err instanceof PageError) throw err;
          console.error('Loft messaging: lost track after pressing send:', err);
          throw new PageError('Unconfirmed', 'Loft lost track of the message. It may have gone.');
        }
      });
    },
  };
}
