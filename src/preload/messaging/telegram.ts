import type { ChatEntry, ChatList } from '../../shared/messagingWire';
import { CONVERSATION_ADAPTERS } from '../conversation/adapters';
import { executePlan } from '../conversation/open';
import { caretToEnd, settles, takeBack, DRAFT_SETTLE_MS, POLL_MS, type Editor, type Win } from './box';
import { lastCheck, waitUntilConnected } from './connection';
import { PageError, type JobContext, type MessagingPage } from './page';

/**
 * Finding a chat, writing in it and sending on Telegram Web A, in a page nobody can see.
 *
 * Telegram's page holds no connection. A worker does, and the page asks it for everything in
 * plain messages: "list the chats", "send this". Loft asks the same worker the same way, so
 * finding and sending open no chat, type nothing and leave the user's drafts alone. Read from the
 * published source and measured on 13.0.8 on 2026-12-27 (notes and probes in
 * dev_local/connected_apps_spike).
 *
 * What `send` rests on is the worker's own word on each message: `updateMessageSendSucceeded`,
 * which it gives only once Telegram's server has numbered the message, or
 * `updateMessageSendFailed` with the reason.
 */

/** What the worker tells the page. Any of it can change with a new version. */
interface Update { '@type'?: unknown; [field: string]: unknown }
interface Payload {
  type?: unknown; updates?: unknown;
  messageId?: unknown; response?: unknown;
}
interface Chat {
  id: string; type: string; title: string; accessHash?: string;
  usernames?: { username?: unknown; isActive?: unknown }[];
  membersCount?: number; isForum?: boolean; isMonoforum?: boolean;
  /** The group this one was replaced by when it grew. */
  migratedTo?: unknown;
  adminRights?: { anonymous?: boolean };
}
interface ChatPage {
  chats: Chat[];
  lastMessageByChatId?: Record<string, number>;
  /** Missing when the pinned chats, which are asked for separately, did not arrive. */
  orderedPinnedIds?: string[];
  isLastPage?: boolean;
  nextOffsetId?: number; nextOffsetPeerId?: string; nextOffsetDate?: number;
}
interface Self { id: string; accessHash?: string }
interface LocalMessage { id: number; chatId: string; content?: { text?: { text?: unknown } } }

const PERSON = 'chatTypePrivate';
const SUPERGROUP = 'chatTypeSuperGroup';
const GROUPS: readonly string[] = ['chatTypeBasicGroup', SUPERGROUP];
/** Telegram's own notices, codes and stand-ins for hidden accounts. Nobody can write to these. */
const NOBODY: readonly string[] = ['777000', '489000', '1271266957', '2666000'];
/** As many as the page asks for at a time. */
const PAGE_SIZE = 100;
/** For reading the whole list. A page took about 0.1 s in the trial. */
const LIST_MS = 10_000;
/**
 * How long a list is good for another search. Telegram takes about six requests for it in a row
 * and makes the next one wait (19 s in the trial), and the page needs some of those itself.
 */
export const LIST_FRESH_MS = 20_000;
const OPEN_MS = 8_000;
/** For how the user posts in a group. After three questions in a row Telegram took 10 s for the next. */
const POSTS_AS_MS = 12_000;
/** Before deciding that Telegram is showing something other than its chats. */
const STARTING_MS = 10_000;
const LOCKED_MS = 1_500;
/**
 * The server's own no, like CHAT_WRITE_FORBIDDEN. Everything vaguer leaves the message in doubt:
 * after a reconnect Telegram repeats it, and "you already sent that" then comes back as a failure.
 */
const REFUSAL = /^[A-Z][A-Z0-9]*(_[A-Z0-9]+)+$/;

// --- The worker ---------------------------------------------------------------------------

class TelegramWorker {
  /** Telegram uses workers for other things too. This is the one that said who is signed in. */
  private worker: Worker | null = null;
  private readonly answers = new Map<string, Payload | null>();
  private readonly followers = new Set<(update: Update) => void>();
  private asked = 0;

  auth: string | null = null;
  me: Self | null = null;
  connected: boolean | null = null;
  /** Goes up whenever the connection drops or comes back, which is when messages are repeated. */
  reconnects = 0;

  /** Has to run before the page's own scripts, which make the worker first thing. */
  constructor(private readonly win: Win) {
    // On top of the health tracker's wrapper, for the same reasons: see src/preload/health/tracker.ts.
    win.Worker = new Proxy(win.Worker, {
      construct: (target, args, newTarget): object => {
        const worker = Reflect.construct(target, args, newTarget) as Worker;
        worker.addEventListener('message', (e: MessageEvent) => this.hear(worker, e.data));
        return worker;
      },
    });
  }

  private hear(from: Worker, data: unknown): void {
    const payloads = (data as { payloads?: unknown } | null)?.payloads;
    if (!Array.isArray(payloads)) return;
    for (const payload of payloads as Payload[]) {
      if (payload?.type === 'updates' && Array.isArray(payload.updates)) {
        for (const update of payload.updates as Update[]) this.note(from, update);
      } else if (payload?.type === 'methodResponse' && this.answers.has(String(payload.messageId))) {
        this.answers.set(String(payload.messageId), payload);
      }
    }
  }

  private note(from: Worker, update: Update): void {
    const type = update?.['@type'];
    if (type === 'updateConnectionState' || type === 'updateAuthorizationState') {
      if (this.worker !== from) {
        // Telegram starts a new one when the old one stops answering.
        this.worker = from;
        this.auth = this.me = this.connected = null;
      }
      if (type === 'updateAuthorizationState') this.auth = String(update.authorizationState);
      else {
        this.connected = update.connectionState === 'connectionStateReady';
        this.reconnects += 1;
      }
    }
    if (this.worker !== from) return;
    if (type === 'updateCurrentUser') {
      const user = update.currentUser as { id?: unknown; accessHash?: string } | undefined;
      if (typeof user?.id === 'string') this.me = { id: user.id, accessHash: user.accessHash };
    }
    for (const follower of this.followers) follower(update);
  }

  /** Hear every update until the returned function is called. */
  follow(follower: (update: Update) => void): () => void {
    this.followers.add(follower);
    return () => { this.followers.delete(follower); };
  }

  /** Ask for something and don't wait. */
  post(name: string, args: object, messageId?: string): void {
    if (!this.worker) throw new PageError('Failed', "Telegram isn't running yet.");
    this.worker.postMessage({ payloads: [{ type: 'callMethod', name, args: [args], ...(messageId ? { messageId } : {}) }] });
  }

  /** Undefined when there is no answer by `until`, or when Telegram couldn't do it. */
  async ask(name: string, args: object, ctx: JobContext, until = Infinity): Promise<unknown> {
    const id = `loft-${++this.asked}`;
    const asked = this.worker;
    this.answers.set(id, null);
    try {
      this.post(name, args, id);
      for (;;) {
        const answer = this.answers.get(id);
        if (answer) return answer.response;
        if (this.worker !== asked) throw new PageError('Failed', 'Telegram restarted.');
        if (Date.now() > until) return undefined;
        ctx.check();
        await ctx.sleep(POLL_MS);
      }
    } finally {
      this.answers.delete(id);
    }
  }

  /** Take a message that never went out of the chat, the way the page hears of any deletion. */
  forget(message: LocalMessage): void {
    const updates = [{ '@type': 'deleteMessages', chatId: message.chatId, ids: [message.id] }];
    this.worker?.dispatchEvent(new this.win.MessageEvent('message', { data: { payloads: [{ type: 'updates', updates }] } }));
  }
}

// --- Chats --------------------------------------------------------------------------------

const activeName = (chat: Chat): string | undefined => {
  const name = chat.usernames?.find((u) => u.isActive)?.username;
  return typeof name === 'string' && name ? `@${name}` : undefined;
};

function describe(chat: Chat, me: string): ChatEntry {
  if (chat.id === me) return { key: chat.id, title: 'Saved Messages', type: 'person' };
  const title = typeof chat.title === 'string' ? chat.title.trim() : '';
  if (chat.type === PERSON) {
    const detail = activeName(chat);
    return { key: chat.id, title, type: 'person', ...(detail ? { detail } : {}) };
  }
  const size = chat.membersCount ?? 0;
  return { key: chat.id, title, type: 'group', ...(size > 1 ? { detail: `${size} members` } : {}) };
}

/** Channels are left out: a message there goes to every subscriber. */
const isConversation = (chat: Chat): boolean =>
  chat.type === PERSON || (GROUPS.includes(chat.type) && !chat.isMonoforum && !chat.migratedTo);

interface Found { chats: Map<string, Chat>; last: Record<string, number>; complete: boolean }

/** Read the main chat list from Telegram's server, as the page does. */
async function readChats(telegram: TelegramWorker, me: Self, ctx: JobContext): Promise<Found> {
  const seen = new Map<string, Chat>();
  const last: Record<string, number> = {};
  const done = (complete: boolean): Found => {
    // Telegram offers this one from its menu, and only lists it once it has been used.
    if (!seen.has(me.id)) seen.set(me.id, { ...me, type: PERSON, title: '' });
    return { chats: new Map([...seen].filter(([, chat]) => isConversation(chat))), last, complete };
  };
  const until = Date.now() + LIST_MS;
  let offset: object = {};
  let pinnedToo = true;
  for (let first = true; ; first = false) {
    const page = await telegram.ask('fetchChats', { limit: PAGE_SIZE, archived: false, withPinned: first, ...offset }, ctx, until) as ChatPage | undefined;
    if (!Array.isArray(page?.chats)) {
      if (first) throw new PageError('Failed', "Telegram didn't return its list of chats.");
      return done(false);
    }
    if (first) pinnedToo = Array.isArray(page.orderedPinnedIds);
    const before = seen.size;
    for (const chat of page.chats) seen.set(chat.id, chat);
    Object.assign(last, page.lastMessageByChatId);
    if (page.isLastPage) return done(pinnedToo);
    const peer = page.nextOffsetPeerId === undefined ? undefined : seen.get(page.nextOffsetPeerId);
    // No way to ask for the rest, or the same page again. Neither proves that this was all.
    if (!peer || page.nextOffsetDate === undefined || seen.size === before) return done(false);
    offset = { offsetPeer: { id: peer.id, accessHash: peer.accessHash }, offsetId: page.nextOffsetId, offsetDate: page.nextOffsetDate };
  }
}

// --- The message box ----------------------------------------------------------------------

const BOX = '#MiddleColumn .Transition_slide-active #editable-message-text[contenteditable="true"]';
const HEADER = '#MiddleColumn .MiddleHeader .Transition_slide-active [data-peer-id]';

/** Tiptap, the editor Telegram uses, leaves itself on its own element. */
interface Tiptap {
  getJSON(): Node;
  commands: { clearContent(emitUpdate: boolean): boolean };
  view: { pasteText(text: string): boolean };
}
interface Node { type?: string; text?: string; attrs?: Record<string, unknown>; content?: Node[] }

const tiptapOf = (box: Element): Tiptap | null => (box as { editor?: Tiptap }).editor ?? null;

/** Stands for anything in the box that isn't text, so that it never passes for ours or for empty. */
const NOT_TEXT = '\uFFFC';

function plain(node: Node): string {
  if (node.type === 'text') return node.text ?? '';
  if (node.type === 'hardBreak') return '\n';
  if (node.type === 'paragraph') return (node.content ?? []).map(plain).join('');
  // Telegram may swap an emoji for a picture of itself.
  return typeof node.attrs?.alt === 'string' ? node.attrs.alt : NOT_TEXT;
}

const editor: Editor = {
  read(box) {
    try {
      const doc = tiptapOf(box)?.getJSON();
      return doc?.type === 'doc' ? (doc.content ?? []).map(plain).join('\n') : null;
    } catch {
      return null;
    }
  },
  erase: (box) => { tiptapOf(box)?.commands.clearContent(true); },
  // Not a paste event: Telegram reads those as Markdown, and "- milk" would turn into a list.
  // This is its own "paste as plain text".
  insert: (box, text, win) => {
    caretToEnd(box, win);
    tiptapOf(box)?.view.pasteText(text);
  },
};

// --- The page -----------------------------------------------------------------------------

export function telegramPage(doc: Document, plainWindow: Window): MessagingPage {
  const win = plainWindow as Win;
  const telegram = new TelegramWorker(win);

  const waitUntilReady = async (ctx: JobContext): Promise<Self> => {
    const since = Date.now();
    let signedInSince: number | null = null;
    for (;;) {
      if (telegram.auth?.startsWith('authorizationStateWait')) {
        throw new PageError('NotSignedIn', 'Telegram is waiting for you to sign in.');
      }
      const showsChats = !!doc.querySelector('#LeftColumn');
      if (showsChats && telegram.me && telegram.auth === 'authorizationStateReady') return telegram.me;
      // Behind its passcode lock Telegram shows no chats, though its worker may still be running.
      // A page that is only starting knows who is signed in a moment before it shows them.
      if (telegram.me) signedInSince ??= Date.now();
      const locked = signedInSince !== null && Date.now() - signedInSince > LOCKED_MS;
      if (!showsChats && (locked || Date.now() - since > STARTING_MS)) {
        throw new PageError('NotSignedIn', "Telegram isn't showing its chats. It may be locked.");
      }
      ctx.check();
      await ctx.sleep(POLL_MS);
    }
  };

  let known: { me: string; at: number; found: Found } | null = null;
  /** The chats, from the server only if what we know is too old and doesn't have the one wanted. */
  const chatsOf = async (me: Self, ctx: JobContext, wanted?: string): Promise<Found> => {
    if (known?.me === me.id) {
      const hasIt = wanted !== undefined && known.found.chats.has(wanted);
      if (hasIt || Date.now() - known.at < LIST_FRESH_MS) return known.found;
    }
    const found = await readChats(telegram, me, ctx);
    known = { me: me.id, at: Date.now(), found };
    return found;
  };

  const chatFor = async (key: string, ctx: JobContext): Promise<{ chat: Chat; lastMessageId?: number }> => {
    // Before waiting for the page: a key Telegram could never have will not turn up.
    if (!/^-?[1-9]\d{0,18}$/.test(key)) throw new PageError('NotFound', 'That is not a Telegram chat.');
    const me = await waitUntilReady(ctx);
    const { chats, last, complete } = await chatsOf(me, ctx, key);
    const chat = chats.get(key);
    if (!chat) {
      throw complete
        ? new PageError('NotFound', 'Telegram has no chat with that key.')
        : new PageError('Failed', "Loft couldn't find that chat in Telegram.");
    }
    if (NOBODY.includes(key)) throw new PageError('Failed', "Telegram doesn't let you write in that chat.");
    // A message there also needs a topic to go in.
    if (chat.isForum) throw new PageError('Failed', "Loft can't write in Telegram chats with topics yet.");
    return { chat, lastMessageId: last[key] };
  };

  /**
   * In bigger groups the user can post as a channel of theirs, or as the group itself. Telegram's
   * page says so with every message. Leaving it out could show the group who they are.
   */
  const checkPostsAsSelf = async (chat: Chat, ctx: JobContext): Promise<void> => {
    if (chat.type !== SUPERGROUP) return;
    const answer = await telegram.ask('fetchFullChat', chat, ctx, Date.now() + POSTS_AS_MS) as { fullInfo?: { sendAsId?: unknown } } | undefined;
    if (!answer?.fullInfo) throw new PageError('Failed', "Telegram didn't say how you post in that group.");
    const { sendAsId } = answer.fullInfo;
    if (chat.adminRights?.anonymous || (sendAsId && sendAsId !== telegram.me?.id)) {
      throw new PageError('Failed', "You post under another name in that group, and Loft can't do that.");
    }
  };

  /** The box of this chat, if it is the one on the page. */
  const boxFor = (key: string): HTMLElement | null => {
    if (win.location.hash !== `#${key}`) return null;
    if (doc.querySelector<HTMLElement>(HEADER)?.dataset.peerId !== key) return null;
    return doc.querySelector<HTMLElement>(BOX);
  };

  const openChat = async (hash: string, ctx: Pick<JobContext, 'sleep' | 'check'>): Promise<void> => {
    const adapter = CONVERSATION_ADAPTERS.telegram;
    let waited = 0;
    const outcome = await executePlan(adapter.plan(hash, doc, win), {
      doc, win, scroller: adapter.scroller?.(doc),
      sleep: async (ms) => {
        ctx.check();
        if ((waited += ms) > OPEN_MS) throw new PageError('Failed', "Loft couldn't find that chat on the page.");
        await ctx.sleep(ms);
      },
    });
    if (outcome !== 'done') throw new PageError('Failed', "Loft couldn't open that chat.");
  };

  return {
    sendTouchesPage: false,

    async list(ctx) {
      const me = await waitUntilReady(ctx);
      const { chats, complete } = await chatsOf(me, ctx);
      return { chats: [...chats.values()].map((chat) => describe(chat, me.id)).filter((c) => c.title !== ''), complete } satisfies ChatList;
    },

    async compose(key, text, ctx) {
      await chatFor(key, ctx);
      // A file waiting to go up, or a question. It would sit in front of what we are about to write.
      if (doc.querySelector('.Modal.open')) throw new PageError('Busy', 'There is a window open in Telegram.');
      const cameFrom = win.location.hash;
      let box = boxFor(key);
      try {
        if (!box) {
          await openChat(`#${key}`, ctx);
          for (let waited = 0; !box; waited += POLL_MS) {
            if (waited >= OPEN_MS) throw new PageError('Failed', 'The chat opened without a message box Loft could use.');
            await ctx.sleep(POLL_MS);
            ctx.check();
            box = boxFor(key);
          }
        }
        await ctx.sleep(DRAFT_SETTLE_MS);
        ctx.check();
        const before = editor.read(box);
        if (before === null) throw new PageError('Failed', "Loft couldn't read the message box.");
        // The bar above the box: a reply, an edit or something being forwarded.
        if (before !== '' || doc.querySelector('#MiddleColumn .Transition_slide-active .ComposerEmbeddedMessage')) {
          throw new PageError('DraftInTheWay', 'There is already something unsent in that chat.');
        }
        try {
          editor.insert!(box, text, win);
          const exact = await settles(box, text, editor, ctx.sleep);
          ctx.check();
          if (!exact) throw new PageError('Failed', 'Telegram changed the text.');
          if (boxFor(key) !== box) throw new PageError('Failed', 'Telegram switched to another chat.');
        } catch (err) {
          await takeBack(box, text, editor, win, ctx.sleep);
          throw err;
        }
        caretToEnd(box, win);
      } catch (err) {
        // The user is about to be shown what is in the way, so stay on it.
        if (!(err instanceof PageError && err.code === 'DraftInTheWay')) {
          ctx.afterwards(async (tidy) => {
            tidy.check();
            const left = boxFor(key);
            if (cameFrom.length > 1 && win.location.hash !== cameFrom && (!left || editor.read(left) === '')) await openChat(cameFrom, tidy);
          });
        }
        throw err;
      }
    },

    async send(key, text, ctx) {
      const { chat, lastMessageId } = await chatFor(key, ctx);
      await checkPostsAsSelf(chat, ctx);
      const isConnected = (): boolean | null => (win.navigator.onLine === false ? false : telegram.connected);
      await waitUntilConnected('Telegram', isConnected, ctx);
      await ctx.clearToSend();
      // Here as well as below, so that a message with no chance of going never shows in the chat.
      lastCheck('Telegram', isConnected, ctx);

      // The page's own first step: the message as it will show in the chat. It goes nowhere yet,
      // and its number is how the answer is told from that of any other message.
      const message = await telegram.ask('sendMessageLocal', { chat, text, lastMessageId }, ctx) as LocalMessage | undefined;
      if (typeof message?.id !== 'number') throw new PageError('Failed', "Telegram wouldn't take the message.");

      let outcome: { sent?: unknown; error?: unknown } | undefined;
      const stop = telegram.follow((update) => {
        if (update.chatId !== key || update.localId !== message.id) return;
        if (update['@type'] === 'updateMessageSendSucceeded') outcome = { sent: (update.message as { id?: unknown } | undefined)?.id };
        if (update['@type'] === 'updateMessageSendFailed') outcome = { error: update.error };
      });
      try {
        const reconnects = telegram.reconnects;
        try {
          if (message.chatId !== key || message.content?.text?.text !== text) throw new PageError('Failed', 'Telegram changed the message.');
          lastCheck('Telegram', isConnected, ctx);
          // The only place anything is ever sent.
          telegram.post('sendMessage', { chat, text, lastMessageId, localMessage: message });
        } catch (err) {
          telegram.forget(message);
          throw err;
        }

        while (!outcome && ctx.timeLeft() > 0) await ctx.sleep(POLL_MS);

        if (!outcome) throw new PageError('Unconfirmed', 'Telegram is still trying to send the message.');
        // Until the server has numbered it, a message has a fraction of its own.
        if (Number.isInteger(outcome.sent) && Number(outcome.sent) > 0) return;
        if ('error' in outcome) console.error('Loft messaging: Telegram could not send:', outcome.error);
        if (typeof outcome.error === 'string' && REFUSAL.test(outcome.error) && telegram.reconnects === reconnects) {
          telegram.forget(message);
          throw new PageError('Failed', "Telegram's server refused the message.");
        }
        throw new PageError('Unconfirmed', 'Telegram lost track of the message while sending.');
      } finally {
        stop();
      }
    },
  };
}
