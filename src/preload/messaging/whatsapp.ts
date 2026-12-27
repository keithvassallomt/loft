import type { ChatEntry, ChatList } from '../../shared/messagingWire';
import { normalizeJid, reactProp } from '../conversation/whatsappJid';
import { deepestLeaf, dispatchRealClick } from '../conversation/open';
import { PageError, type JobContext, type MessagingPage } from './page';

/**
 * Finding a chat, writing in it and sending on WhatsApp Web, in a page nobody can see.
 *
 * Everything here was measured on the live page on 2026-12-27 (notes and probes in
 * dev_local/connected_apps_spike). These findings shape it:
 *
 *  - The chat list component holds every chat, drawn or not, so finding needs no scrolling.
 *  - Titles come from that data and never from a drawn row. For someone who isn't in the user's
 *    contacts, the row shows a name THEY chose, and a stranger could choose "Mum". The data has
 *    their number instead. For a group in a community, the row leads with the community's name.
 *  - The message box's own component names the chat it writes to. That, and not whatever chat the
 *    page seems to be showing, is what proves whose box it is.
 *  - A "Schedule message" button sits right beside Send, and a photo waiting to go brings a second
 *    Send button of its own while the message box stays on the page. So the button is looked for
 *    by its icon's name, which no language changes, and only inside the chat's own footer.
 *  - A message carries WhatsApp's own word on how far it got (`ack`). It shows in the chat long
 *    before the server has it, so seeing it there proves nothing.
 */

const PANE = '#pane-side';
const BOX = '#main footer [contenteditable="true"]';
const ROWS = '[role="listitem"], [role="row"]';
const SEND_ICON = /^(wds-)?ic-send(-filled)?$/;
/** WhatsApp's scale: 0 is the clock, 1 the server, 2 and up the other side, negative a failure. */
const ACK_SERVER = 1;

const POLL_MS = 50;
/** For the box to appear after a click. It took 0.3 to 0.6 seconds in the trial. */
const OPEN_MS = 8_000;
/** For WhatsApp to put back a draft it saved, once the box is there. */
const DRAFT_SETTLE_MS = 200;
/** For the editor to take in a paste, or a clear. Both took under 50 ms in the trial. */
const EDIT_MS = 1_500;
/** The editor reads the selection from the browser a moment after it changes. */
const SELECTION_MS = 40;
/** For WhatsApp to connect, after a load or a wake. Past this, better to say so than to wait. */
const CONNECT_MS = 12_000;
/** With less than this left, a press could not be confirmed in time, so there is none. */
const CONFIRM_MS = 3_000;
/** Between tries at closing a chat. The first Escape has been seen to do nothing. */
const CLOSE_MS = 400;

interface Fiber {
  key?: unknown;
  memoizedProps?: Record<string, unknown> | null;
  return?: Fiber | null;
  child?: Fiber | null;
  sibling?: Fiber | null;
}

/** The fields we read of WhatsApp's own chat object. Any of them can go missing. */
interface WaChat {
  __x_id?: { _serialized?: unknown };
  __x_formattedTitle?: unknown;
  __x_canSend?: unknown;
  __x_draftMessage?: { text?: unknown } | null;
  /** The message a reply is being written to. */
  composeQuotedMsg?: unknown;
  /** Photos or files chosen but not sent. */
  attachMediaContents?: unknown;
  msgs?: { _models?: unknown };
  __x_t?: unknown;
  __x_contact?: { __x_phoneNumber?: { _serialized?: unknown } | null } | null;
  __x_groupMetadata?: { __x_size?: unknown } | null;
  contact?: WaChat['__x_contact'];
  groupMetadata?: WaChat['__x_groupMetadata'];
}

interface WaMessage {
  __x_id?: { fromMe?: unknown; id?: unknown };
  __x_body?: unknown;
  __x_ack?: unknown;
  /** When it was written, in seconds. */
  __x_t?: unknown;
  /** Its row in WhatsApp's storage. Only a message loaded from there has one. */
  __x_rowId?: unknown;
}

const fiberOf = (el: Element | null): Fiber | undefined =>
  (el ? reactProp(el, '__reactFiber') : undefined) as Fiber | undefined;

const chatKey = (chat: WaChat | null | undefined): string | null =>
  normalizeJid(chat?.__x_id?._serialized);

/** The props of the chat list component: the first one under the pane that holds `chats`. */
function listProps(doc: Document): Record<string, unknown> | null {
  const start = fiberOf(doc.querySelector(PANE));
  // Breadth first and bounded. It sits right under the pane today, and a page that has moved
  // it should cost a bounded look rather than a walk of the whole app.
  const queue: Fiber[] = start ? [start] : [];
  for (let i = 0; i < queue.length && i < 600; i++) {
    const fiber = queue[i];
    if (Array.isArray(fiber.memoizedProps?.chats)) return fiber.memoizedProps;
    for (let c = fiber.child; c; c = c.sibling) queue.push(c);
  }
  return null;
}

const isOn = (el: Element | null): boolean =>
  el?.getAttribute('aria-pressed') === 'true' || el?.getAttribute('aria-selected') === 'true';

type State = 'ready' | 'signed-out' | 'loading';

export function pageState(doc: Document): State {
  if (listProps(doc)) return 'ready';
  if (doc.querySelector('#whatsapp-web-logged-out, [data-ref]')) return 'signed-out';
  // A filter that matches nothing takes the list away altogether.
  if (filterIsOn(doc)) return 'ready';
  return 'loading';
}

function filterIsOn(doc: Document): boolean {
  const all = doc.querySelector('#all-filter');
  return !!all && !isOn(all);
}

function describe(chat: WaChat): ChatEntry | null {
  const key = chatKey(chat);
  if (!key) return null;
  const title = typeof chat.__x_formattedTitle === 'string' ? chat.__x_formattedTitle.trim() : '';
  if (key.endsWith('@g.us')) {
    const size = (chat.__x_groupMetadata ?? chat.groupMetadata)?.__x_size;
    const detail = typeof size === 'number' && size > 1 ? { detail: `${size} members` } : {};
    return { key, title, type: 'group', ...detail };
  }
  if (!/@(lid|c\.us)$/.test(key)) return { key, title, type: 'unknown' };
  // Only the end of the number: enough to tell two people apart when it is read out.
  const number = (chat.__x_contact ?? chat.contact)?.__x_phoneNumber?._serialized;
  const digits = typeof number === 'string' ? /^(\d{6,})@/.exec(number)?.[1] : undefined;
  return { key, title, type: 'person', ...(digits ? { detail: `number ending ${digits.slice(-4)}` } : {}) };
}

/** The whole main chat list, as it stands. */
export function readChats(doc: Document): ChatList {
  const props = listProps(doc);
  const raw = (props?.chats ?? []) as WaChat[];
  return {
    // A chat with no title can't match any query, so leaving it out doesn't make the list
    // incomplete. Two groups had none in the trial.
    chats: raw.map(describe).filter((c): c is ChatEntry => !!c && c.title !== ''),
    // True only on proof. If WhatsApp renames the button or drops the flag, this turns false
    // and Ari asks the user, which is the harmless way to be wrong.
    complete: props !== null && isOn(doc.querySelector('#all-filter')) && props.isSearching === false,
  };
}

async function waitUntilReady(doc: Document, ctx: JobContext): Promise<void> {
  for (;;) {
    const state = pageState(doc);
    if (state === 'ready') return;
    if (state === 'signed-out') {
      throw new PageError('NotSignedIn', 'WhatsApp is waiting for you to link this device.');
    }
    ctx.check();
    await ctx.sleep(POLL_MS);
  }
}

// --- The message box ----------------------------------------------------------------------

const findBox = (doc: Document): HTMLElement | null => doc.querySelector<HTMLElement>(BOX);

/** The chat an element of the page belongs to: its nearest ancestor component that names one. */
function chatAround(el: Element | null): WaChat | null {
  let fiber = fiberOf(el);
  for (let i = 0; fiber && i < 60; i++, fiber = fiber.return ?? undefined) {
    const chat = fiber.memoizedProps?.chat;
    if (chat && typeof chat === 'object') return chat as WaChat;
  }
  return null;
}

/** Which chat this message box writes to. */
export const boxOwner = (box: Element): string | null => chatKey(chatAround(box));

/** The chat on the page, or null when none is open. Not every chat has a message box. */
const openChat = (doc: Document): WaChat | null => chatAround(doc.querySelector('#main header'));

interface LexicalNode { __type?: string; __text?: unknown; __first?: unknown; __next?: unknown; __children?: unknown }
interface LexicalBox { __lexicalEditor?: { getEditorState(): { _nodeMap: Map<string, LexicalNode> } } }

/**
 * What the box holds, exactly. Read from the editor's own state, because `innerText` adds line
 * breaks of its own to a message of several lines. Null when it can't be read, which callers
 * treat as "don't touch it".
 */
export function readBox(box: Element): string | null {
  const map = (box as unknown as LexicalBox).__lexicalEditor?.getEditorState()?._nodeMap;
  if (!map) return null;
  const text = (key: unknown): string => {
    const node = typeof key === 'string' ? map.get(key) : undefined;
    if (!node) return '';
    if (typeof node.__text === 'string') return node.__text;
    if (node.__type === 'linebreak') return '\n';
    return childKeys(node).map(text).join(node.__type === 'root' ? '\n' : '');
  };
  const childKeys = (node: LexicalNode): unknown[] => {
    if (Array.isArray(node.__children)) return node.__children;
    const keys: unknown[] = [];
    for (let k = node.__first; typeof k === 'string'; k = map.get(k)?.__next) keys.push(k);
    return keys;
  };
  return map.has('root') ? text('root') : null;
}

type Win = Window & typeof globalThis;

/** Put the caret after whatever the box holds. */
function caretToEnd(box: HTMLElement, win: Win): void {
  box.focus();
  const range = win.document.createRange();
  range.selectNodeContents(box);
  range.collapse(false);
  const selection = win.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
}

/** Paste, because it carries line breaks and opens none of the pickers that typing would. */
function paste(box: HTMLElement, text: string, win: Win): void {
  caretToEnd(box, win);
  const data = new win.DataTransfer();
  data.setData('text/plain', text);
  box.dispatchEvent(new win.ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
}

/** Resolves true once the box reads as `text`, or false when it never does. */
async function settles(box: HTMLElement, text: string, sleep: JobContext['sleep']): Promise<boolean> {
  for (let waited = 0; waited < EDIT_MS; waited += POLL_MS) {
    if (readBox(box) === text) return true;
    await sleep(POLL_MS);
  }
  return readBox(box) === text;
}

/** Empty the box. `execCommand('delete')` returns true here and the editor undoes it. */
async function clear(box: HTMLElement, win: Win, sleep: JobContext['sleep']): Promise<boolean> {
  box.focus();
  win.document.execCommand('selectAll');
  win.document.dispatchEvent(new win.Event('selectionchange'));
  await sleep(SELECTION_MS);
  box.dispatchEvent(new win.InputEvent('beforeinput', {
    inputType: 'deleteContentBackward', bubbles: true, cancelable: true, composed: true,
  }));
  return settles(box, '', sleep);
}

/**
 * Take back the text we put in, and leave anything the user added since.
 *
 * Never gives up early on account of the time limit: every error but `Unconfirmed` promises
 * that nothing of ours is left in the box.
 */
async function takeBack(box: HTMLElement, text: string, win: Win, sleep: JobContext['sleep']): Promise<void> {
  const now = readBox(box);
  if (now === null || now === '') return;
  const theirs = now.includes(text) ? now.replace(text, () => '') : '';
  if (!(await clear(box, win, sleep))) {
    console.error('Loft messaging: could not empty the message box');
    return;
  }
  if (theirs) paste(box, theirs, win);
}

// --- Opening a chat -----------------------------------------------------------------------

const rowKey = (row: Element): string | null => {
  let fiber = fiberOf(row);
  for (let i = 0; fiber && i < 8; i++, fiber = fiber.return ?? undefined) {
    const key = normalizeJid(fiber.key);
    if (key) return key;
  }
  return null;
};

async function findRow(key: string, doc: Document, win: Win, ctx: Pick<JobContext, 'check' | 'sleep'>): Promise<Element | null> {
  const pane = doc.querySelector(PANE);
  if (!pane) return null;
  const drawn = (): Element | null =>
    [...pane.querySelectorAll(ROWS)].find((row) => rowKey(row) === key) ?? null;
  const now = drawn();
  if (now) return now;
  const step = Math.max(1, Math.floor(pane.clientHeight * 0.8));
  for (let y = 0; y <= pane.scrollHeight; y += step) {
    ctx.check();
    pane.scrollTop = y;
    // A page that was never shown moves the pane but is never told it scrolled.
    pane.dispatchEvent(new win.Event('scroll'));
    await ctx.sleep(80);
    const row = drawn();
    if (row) return row;
  }
  return null;
}

/** Click the chat's row, then put the list back where it was. */
async function clickChat(key: string, doc: Document, win: Win, ctx: Pick<JobContext, 'sleep' | 'check'>): Promise<boolean> {
  const pane = doc.querySelector(PANE);
  const scrolledTo = pane?.scrollTop ?? 0;
  try {
    const row = await findRow(key, doc, win, ctx);
    if (row) dispatchRealClick(deepestLeaf(row), win);
    return !!row;
  } finally {
    if (pane && pane.scrollTop !== scrolledTo) {
      pane.scrollTop = scrolledTo;
      pane.dispatchEvent(new win.Event('scroll'));
    }
  }
}

/** The box of this chat, opening the chat first if it isn't open already. */
async function openBox(key: string, doc: Document, win: Win, ctx: JobContext): Promise<HTMLElement> {
  const mine = (): HTMLElement | null => {
    const box = findBox(doc);
    return box && boxOwner(box) === key ? box : null;
  };
  const already = mine();
  if (already) return already;

  // WhatsApp keeps a half-written text when the chat changes. We can't promise that for a photo
  // chosen but not sent, or for a voice message, which has a Send button and no message box.
  const recording = !findBox(doc) && sendButtons(doc.querySelector('#main footer')).length > 0;
  if (recording || openChat(doc)?.attachMediaContents) {
    throw new PageError('Busy', 'There is something unfinished in the open chat.');
  }
  if (!(await clickChat(key, doc, win, ctx))) {
    throw new PageError('Failed', "Loft couldn't reach that chat in the list.");
  }
  for (let waited = 0; waited < OPEN_MS; waited += POLL_MS) {
    await ctx.sleep(POLL_MS);
    const box = mine();
    if (box) return box;
    ctx.check();
  }
  throw new PageError('Failed', 'The chat opened without a message box Loft could use.');
}

/**
 * Put the page back on the chat that was open before, or on none. Only ever leaves a chat that
 * has nothing unsent in it: Escape would take the user's reply off their message.
 */
async function goBack(to: string | null, doc: Document, win: Win, ctx: Pick<JobContext, 'sleep' | 'check'>): Promise<void> {
  ctx.check();
  const chat = openChat(doc);
  if (!chat || chatKey(chat) === to) return;
  const nothingUnsent = (): boolean => {
    const box = findBox(doc);
    return (!box || readBox(box) === '') && !hasUnsent(chat);
  };
  if (!nothingUnsent()) return;
  if (to !== null) {
    await clickChat(to, doc, win, ctx);
    // Long enough to draw it, while the job still keeps frames coming.
    for (let i = 0; i < 40 && chatKey(openChat(doc)) !== to; i++) {
      await ctx.sleep(POLL_MS);
      ctx.check();
    }
    return;
  }
  for (let i = 0; i < 3 && openChat(doc) && nothingUnsent(); i++) {
    (findBox(doc) ?? doc.body).dispatchEvent(new win.KeyboardEvent('keydown', {
      key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true, cancelable: true,
    }));
    for (let waited = 0; waited < CLOSE_MS && openChat(doc); waited += POLL_MS) {
      await ctx.sleep(POLL_MS);
      ctx.check();
    }
  }
}

// --- Sending ------------------------------------------------------------------------------

/** Has the user left something in this chat: a text, a reply, or a photo? */
function hasUnsent(chat: WaChat): boolean {
  const text = chat.__x_draftMessage?.text;
  return (typeof text === 'string' && text !== '') || hasReplyOrPhoto(chat);
}

const hasReplyOrPhoto = (chat: WaChat): boolean => !!chat.composeQuotedMsg || !!chat.attachMediaContents;

/**
 * Is WhatsApp connected? Null when the page won't say, which must not stop a message: the proof
 * that it went comes from the message itself. This only spares the user a message that would
 * hang in the chat and go out hours later.
 */
function isConnected(win: Win): boolean | null {
  if (win.navigator.onLine === false) return false;
  try {
    const load = (win as unknown as { require?: (name: string) => unknown }).require;
    const socket = (load?.('WAWebSocketModel') as { Socket?: { __x_state?: unknown } } | undefined)?.Socket;
    return typeof socket?.__x_state === 'string' ? socket.__x_state === 'CONNECTED' : null;
  } catch {
    return null;
  }
}

const NOT_CONNECTED = "WhatsApp isn't connected right now.";

async function waitUntilConnected(win: Win, ctx: JobContext): Promise<void> {
  for (let waited = 0; isConnected(win) === false; waited += POLL_MS) {
    if (waited >= CONNECT_MS) throw new PageError('Failed', NOT_CONNECTED);
    ctx.check();
    await ctx.sleep(POLL_MS);
  }
}

const sendButtons = (footer: Element | null): HTMLButtonElement[] =>
  [...(footer?.querySelectorAll('button') ?? [])].filter((button) =>
    [...button.querySelectorAll('svg title')].some((title) => SEND_ICON.test(title.textContent ?? '')));

/** The one Send button that belongs to this box, or null when that isn't certain. */
function sendButton(box: Element): HTMLButtonElement | null {
  const found = sendButtons(box.closest('footer'));
  const [button] = found;
  const usable = found.length === 1 && !button.disabled && button.getAttribute('aria-disabled') !== 'true';
  return usable ? button : null;
}

/** The user's own messages in this chat, by id. Null when the page won't show them. */
function ownMessages(chat: WaChat): Map<string, WaMessage> | null {
  const models = chat.msgs?._models;
  if (!Array.isArray(models)) return null;
  const own = new Map<string, WaMessage>();
  for (const m of models as WaMessage[]) {
    if (m.__x_id?.fromMe === true && typeof m.__x_id.id === 'string') own.set(m.__x_id.id, m);
  }
  return own;
}

/** What is needed to tell the message about to be sent from every other one in the chat. */
interface Before { ids: ReadonlySet<string>; since: number }

/** How far the clocks behind two messages' times may disagree, in seconds. */
const CLOCK_SLACK_S = 60;

/** Null when the page won't show the chat's messages, so that nothing could be recognised. */
function takeStock(chat: WaChat): Before | null {
  const own = ownMessages(chat);
  if (!own) return null;
  const times = [chat, ...(chat.msgs!._models as WaMessage[])].map((x) => x.__x_t);
  const latest = Math.max(0, ...times.filter((t): t is number => typeof t === 'number'));
  return { ids: new Set(own.keys()), since: Math.min(latest, Date.now() / 1000) - CLOCK_SLACK_S };
}

/**
 * Was this message written after we took stock? Not being there before is no proof: a chat that
 * was just opened goes on loading its older messages, and one of them may say the very same
 * thing ("On my way") and have gone out weeks ago.
 */
const isNewSince = (before: Before, id: string, m: WaMessage): boolean =>
  !before.ids.has(id) && (m.__x_rowId === undefined || m.__x_rowId === null)
  && typeof m.__x_t === 'number' && m.__x_t >= before.since;

/** WhatsApp trims a message as it goes, so only the words can be compared. */
const sameWords = (a: unknown, b: string): boolean =>
  typeof a === 'string' && a.replace(/\s+/g, ' ').trim() === b.replace(/\s+/g, ' ').trim();

/**
 * Wait for WhatsApp's server to take the message. Called once send has been pressed, so it ends
 * in success or in `Unconfirmed`, and leaves the page alone either way.
 */
async function waitUntilAccepted(chat: WaChat, before: Before, text: string, ctx: JobContext): Promise<void> {
  for (;;) {
    const mine = [...(ownMessages(chat) ?? [])]
      .filter(([id, m]) => isNewSince(before, id, m) && sameWords(m.__x_body, text))
      .map(([, m]) => (typeof m.__x_ack === 'number' ? m.__x_ack : 0));
    if (mine.some((ack) => ack >= ACK_SERVER)) return;
    if (mine.length > 0 && mine.every((ack) => ack < 0)) {
      throw new PageError('Unconfirmed', 'WhatsApp marked the message as not sent.');
    }
    if (ctx.timeLeft() <= 0) {
      throw new PageError('Unconfirmed', mine.length > 0
        ? 'The message is in the chat, but WhatsApp has not sent it yet.'
        : "Loft pressed send, but didn't see the message appear.");
    }
    await ctx.sleep(POLL_MS);
  }
}

export function whatsappPage(doc: Document, win: Window): MessagingPage {
  const w = win as Win;

  /** The chat with this key, or the refusal that fits. Opens nothing. */
  const chatFor = async (key: string, ctx: JobContext): Promise<WaChat> => {
    // Before waiting for the page: a key WhatsApp could never have will not turn up.
    if (normalizeJid(key) !== key) throw new PageError('NotFound', 'That is not a WhatsApp chat.');
    await waitUntilReady(doc, ctx);
    ctx.check();
    const chat = ((listProps(doc)?.chats ?? []) as WaChat[]).find((c) => chatKey(c) === key);
    if (!chat) {
      throw filterIsOn(doc)
        ? new PageError('Failed', 'A filter in WhatsApp may be hiding that chat.')
        : new PageError('NotFound', 'WhatsApp has no chat with that key.');
    }
    if (chat.__x_canSend === false) {
      throw new PageError('Failed', "WhatsApp doesn't let you write in that chat.");
    }
    return chat;
  };

  const inTheWay = (): PageError =>
    new PageError('DraftInTheWay', 'There is already something unsent in that chat.');

  /**
   * Put `text` in the chat's empty box, then run `then` with it there. Any failure up to the end
   * of `then` takes the text out again, except `Unconfirmed`, after which nothing is touched.
   */
  const write = async (
    chat: WaChat, key: string, text: string, ctx: JobContext, then: (box: HTMLElement) => Promise<void> | void,
  ): Promise<void> => {
    const box = await openBox(key, doc, w, ctx);
    await ctx.sleep(DRAFT_SETTLE_MS);
    ctx.check();
    const before = readBox(box);
    if (before === null) throw new PageError('Failed', "Loft couldn't read the message box.");
    if (before !== '' || hasUnsent(chat)) throw inTheWay();
    try {
      paste(box, text, w);
      if (!(await settles(box, text, ctx.sleep))) {
        ctx.check();
        throw new PageError('Failed', 'WhatsApp changed the text.');
      }
      ctx.check();
      stillOurs(box, key, text);
      await then(box);
    } catch (err) {
      if (!(err instanceof PageError && err.code === 'Unconfirmed')) await takeBack(box, text, w, ctx.sleep);
      throw err;
    }
  };

  /** The page may have moved on while we waited, and the box with it. */
  const stillOurs = (box: HTMLElement, key: string, text: string): void => {
    if (findBox(doc) !== box || boxOwner(box) !== key) {
      throw new PageError('Failed', 'WhatsApp switched to another chat.');
    }
    if (readBox(box) !== text) throw new PageError('Failed', 'The text in the box changed.');
  };

  /** How to get back to the chat that is open now, for once the job is over. */
  const wayBack = (): Parameters<JobContext['afterwards']>[0] => {
    const to = chatKey(openChat(doc));
    // Something is open, but there is no telling what. Then there is no way back to it.
    if (to === null && doc.querySelector('#main')) return async () => {};
    return (ctx) => goBack(to, doc, w, ctx);
  };

  return {
    async list(ctx) {
      await waitUntilReady(doc, ctx);
      return readChats(doc);
    },

    async compose(key, text, ctx) {
      const chat = await chatFor(key, ctx);
      const back = wayBack();
      try {
        await write(chat, key, text, ctx, (box) => caretToEnd(box, w));
      } catch (err) {
        // The user is about to be shown what is in the way, so stay on it.
        if (!(err instanceof PageError && err.code === 'DraftInTheWay')) ctx.afterwards(back);
        throw err;
      }
    },

    async send(key, text, ctx) {
      const chat = await chatFor(key, ctx);
      // Before opening it. A chat that is open already is judged by its box, below.
      if (chatKey(openChat(doc)) !== key && hasUnsent(chat)) throw inTheWay();
      await waitUntilConnected(w, ctx);
      ctx.afterwards(wayBack());

      await write(chat, key, text, ctx, async (box) => {
        for (let waited = 0; !sendButton(box) && waited < EDIT_MS; waited += POLL_MS) await ctx.sleep(POLL_MS);

        // From here to the click nothing waits, so nothing can change in between.
        ctx.check();
        stillOurs(box, key, text);
        if (hasReplyOrPhoto(chat)) throw inTheWay();
        if (isConnected(w) === false) throw new PageError('Failed', NOT_CONNECTED);
        if (ctx.timeLeft() < CONFIRM_MS) throw new PageError('Timeout', 'Too little time left to send it safely.');
        const button = sendButton(box);
        if (!button) throw new PageError('Failed', "Loft couldn't find WhatsApp's send button.");
        if (chatKey(chatAround(button)) !== key) throw new PageError('Failed', 'The send button is for another chat.');
        const before = takeStock(chat);
        if (!before) throw new PageError('Failed', "Loft couldn't read the messages in that chat.");

        try {
          button.click(); // One event, so one press. The only place anything is ever sent.
          await waitUntilAccepted(chat, before, text, ctx);
        } catch (err) {
          if (err instanceof PageError) throw err;
          console.error('Loft messaging: lost track after pressing send:', err);
          throw new PageError('Unconfirmed', 'Loft lost track of the message. It may have gone.');
        }
      });
    },
  };
}
