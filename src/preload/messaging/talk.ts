import type { ChatEntry, ChatList } from '../../shared/messagingWire';
import { caretToEnd, DRAFT_SETTLE_MS, EDIT_MS, POLL_MS, type Win } from './box';
import { CONNECT_MS, lastCheck, notConnected } from './connection';
import { PageError, type JobContext, type MessagingPage } from './page';
import { request } from './request';

/**
 * Finding a chat, writing in it and sending on NextCloud Talk, in a page nobody can see.
 *
 * Talk's server has a documented interface for all of this, and the page is signed in to it, so
 * finding and sending ask the server and leave the page alone. Every message carries a tag of
 * ours, which the server keeps: when an answer gets lost, Loft can look the message up. Read from
 * the published source and measured on Talk 25.0.10 (notes and probes in
 * dev_local/connected_apps_spike).
 *
 * Never ask the server about a chat that isn't in the user's list. It takes that for somebody
 * guessing their way into chats, and slows down everything that comes from this connection.
 */

const API = '/ocs/v2.php/apps/spreed/api';
/** For the server to answer one question. */
const ASK_MS = 8_000;
const RETRY_MS = 1_000;
/** Kept back from the wait for an answer, to look the message up when none came. */
const LOOK_UP_MS = 2_000;
/** Times to not find a message before giving up. The server may still be busy saving it. */
const LOOKS = 3;
const OPEN_MS = 8_000;
/** Some sign-ins only pass through another site's page, and go on by themselves. */
const PASSING_MS = 3_000;

const PERSON = 1, GROUP = 2, PUBLIC = 3, NOTE_TO_SELF = 6;
/** What the numbers in `attributes` and `permissions` stand for. */
const VOICE_ROOM = 1, CHANNEL = 8, MAY_WRITE = 128;
/** Breakout rooms, which the page hides too, and rooms that only exist for a call. */
const NOT_A_CHAT: readonly unknown[] = ['room', 'share:password', 'phone', 'phone_persist', 'phone_temporary'];
/**
 * Answers the server gives before it saves anything. 400 is not one of them: it also stands for
 * "something went wrong afterwards".
 */
const NOT_SAVED: readonly number[] = [401, 403, 404, 412, 413, 429];

interface Room {
  token: string; type: number; displayName?: unknown;
  /** The other person's user id, in a chat with one person. */
  name?: unknown;
  readOnly?: number; permissions?: number; attributes?: number;
  objectType?: unknown; isArchived?: boolean;
  /** Set for a chat that lives on somebody else's server. */
  remoteServer?: string;
}

/** The parts we use of Talk's own objects. Any of them can go missing. */
interface Extras {
  getChatInput(token: string): string;
  setChatInput(draft: { token: string; text: string }): void;
  removeChatInput(token: string): void;
}
interface Route { name?: unknown; fullPath: string; params: { token?: unknown }; query: { threadId?: unknown } }
interface Talk {
  $router: { push(to: object | string): Promise<unknown>; currentRoute: { value: Route } };
  $pinia: { _s: { get(name: 'chatExtras'): Extras | undefined; get(name: 'token'): { token?: unknown } | undefined } };
}
type TalkWindow = Win & { OC?: { webroot?: unknown }; OCA?: { Talk?: { instance?: Talk } } };

interface Answer { status: number; data: unknown }

/** Ask Talk's server, as its page does. Null when no answer came by `until`. */
async function ask(
  win: TalkWindow, path: string, ctx: Pick<JobContext, 'sleep' | 'check'>, until: number, body?: object,
): Promise<Answer | null> {
  const reply = await request(win, `${typeof win.OC?.webroot === 'string' ? win.OC.webroot : ''}${API}${path}`, {
    method: body ? 'POST' : 'GET',
    headers: { 'OCS-APIRequest': 'true', Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  }, ctx, until);
  return reply && { status: reply.status, data: (reply.json as { ocs?: { data?: unknown } } | null)?.ocs?.data };
}

// --- Chats --------------------------------------------------------------------------------

/** Channels are left out: a message there goes to every subscriber. */
const isChat = (room: Room): boolean =>
  [PERSON, GROUP, PUBLIC, NOTE_TO_SELF].includes(room.type) && !room.isArchived
  && !NOT_A_CHAT.includes(room.objectType) && !((room.attributes ?? 0) & CHANNEL);

function describe(room: Room): ChatEntry {
  const title = typeof room.displayName === 'string' ? room.displayName.trim() : '';
  const type = room.type === PERSON || room.type === NOTE_TO_SELF ? 'person' : 'group';
  // Some servers number their users with a long code, which nobody could tell apart by ear.
  const detail = room.type === PERSON && typeof room.name === 'string' && !/^[0-9a-f-]{32,}$/i.test(room.name) ? room.name : '';
  return { key: room.token, title, type, ...(detail && detail !== title ? { detail } : {}) };
}

// --- The message box ----------------------------------------------------------------------

const FORM = '.new-message-form';
const BOX = `${FORM} .rich-contenteditable__input`;
/** A reply or an edit, a time to send at, the title of a new thread, and files waiting to go up. */
const EXTRAS = ['__quote', '__hint--scheduled', '__thread-title', ' .upload-editor'].map((part) => FORM + part).join(', ');

/** What the box shows, or null when it holds something other than text, like a mention. */
function shownIn(box: Element): string | null {
  let text = '';
  for (const node of box.childNodes) {
    if (node.nodeName === '#text') text += node.nodeValue;
    else if (node.nodeName === 'BR') text += '\n';
    else return null;
  }
  return text;
}

const newTag = (win: Win): string =>
  Array.from(win.crypto.getRandomValues(new Uint8Array(32)), (n) => n.toString(16).padStart(2, '0')).join('');

export function talkPage(doc: Document, plainWindow: Window): MessagingPage {
  const win = plainWindow as TalkWindow;

  /** With single sign-on, the server sends the user to a sign-in page that isn't NextCloud's. */
  const isElsewhere = (): boolean =>
    doc.readyState === 'complete' && !doc.body?.id.startsWith('body-') && !/\/(apps\/spreed|call)(\/|$)/.test(win.location.pathname);

  const waitUntilReady = async (ctx: JobContext): Promise<void> => {
    for (let elsewhere = 0; ; elsewhere = isElsewhere() ? elsewhere + POLL_MS : 0) {
      if (doc.body?.id === 'body-login' || elsewhere > PASSING_MS) {
        throw new PageError('NotSignedIn', 'Talk is waiting for you to sign in.');
      }
      if (doc.body?.id === 'body-user' && win.OC) return;
      ctx.check();
      await ctx.sleep(POLL_MS);
    }
  };

  /** Asked anew every time. It takes a moment, and shows that the server is there. */
  const readRooms = async (ctx: JobContext): Promise<Room[]> => {
    await waitUntilReady(ctx);
    const until = Date.now() + CONNECT_MS;
    for (;;) {
      // Without the messages, which Loft has no use for.
      const answer = win.navigator.onLine === false ? null
        : await ask(win, '/v4/room?noStatusUpdate=1&includeLastMessage=0', ctx, Math.min(until, Date.now() + ASK_MS));
      if (answer?.status === 401) throw new PageError('NotSignedIn', 'Talk has signed you out.');
      if (answer?.status === 200 && Array.isArray(answer.data)) return (answer.data as Room[]).filter(isChat);
      if (answer) throw new PageError('Failed', "Talk didn't return its list of chats.");
      if (Date.now() >= until) throw notConnected('Talk');
      ctx.check();
      await ctx.sleep(RETRY_MS);
    }
  };

  const roomFor = async (key: string, ctx: JobContext): Promise<Room> => {
    // Before waiting for the page: a key Talk could never have will not turn up.
    if (!/^[a-z0-9]{4,30}$/.test(key)) throw new PageError('NotFound', 'That is not a Talk chat.');
    const room = (await readRooms(ctx)).find((r) => r.token === key);
    if (!room) throw new PageError('NotFound', 'Talk has no chat with that key.');
    if (room.readOnly || !((room.permissions ?? MAY_WRITE) & MAY_WRITE)) {
      throw new PageError('Failed', "Talk doesn't let you write in that chat.");
    }
    return room;
  };

  /** Did the server save the message with this tag? Null when it can't be asked. */
  const wasSaved = async (key: string, tag: string, ctx: Pick<JobContext, 'sleep' | 'check'>, until: number): Promise<boolean | null> => {
    // The rest says: only looking. Nothing gets marked as read.
    const answer = await ask(win, `/v1/chat/${key}?lookIntoFuture=0&limit=50&setReadMarker=0&markNotificationsAsRead=0&noStatusUpdate=1`, ctx, until);
    if (answer?.status === 304) return false;
    if (answer?.status !== 200 || !Array.isArray(answer.data)) return null;
    return (answer.data as { referenceId?: unknown }[]).some((message) => message.referenceId === tag);
  };

  /** The box, if it writes to the main part of this chat and not to one of its threads. */
  const boxFor = (talk: Talk, key: string): HTMLElement | null => {
    const route = talk.$router.currentRoute.value;
    if (route.name !== 'conversation' || route.params.token !== key || route.query.threadId !== undefined) return null;
    if (talk.$pinia._s.get('token')?.token !== key) return null;
    const boxes = doc.querySelectorAll<HTMLElement>(BOX);
    // Talk switches it off until the server has let the user into the chat.
    return boxes.length === 1 && boxes[0].getAttribute('contenteditable') !== 'false' ? boxes[0] : null;
  };

  /** Doesn't wait: while the user is asked something, Talk's router never answers. */
  const go = (talk: Talk, to: object | string): void => { talk.$router.push(to).catch(() => {}); };

  return {
    sendTouchesPage: false,

    async list(ctx) {
      const chats = (await readRooms(ctx)).map(describe).filter((c) => c.title !== '');
      return { chats, complete: true } satisfies ChatList;
    },

    async compose(key, text, ctx) {
      const room = await roomFor(key, ctx);
      if ((room.attributes ?? 0) & VOICE_ROOM) throw new PageError('Failed', 'Opening that chat would join its call.');
      let talk = win.OCA?.Talk?.instance;
      for (let waited = 0; !talk; waited += POLL_MS, talk = win.OCA?.Talk?.instance) {
        if (waited >= OPEN_MS) throw new PageError('Failed', "Loft couldn't open chats in Talk.");
        ctx.check();
        await ctx.sleep(POLL_MS);
      }
      const page = talk;
      if ([...doc.querySelectorAll<HTMLElement>('.modal-mask')].some((m) => m.style.display !== 'none')) {
        throw new PageError('Busy', 'There is a window open in Talk.');
      }
      const cameFrom = page.$router.currentRoute.value.fullPath;
      /** Talk's own store of what is in each chat's box. The box follows it, and it follows the box. */
      let drafts: Extras | undefined;
      let box = boxFor(page, key);
      try {
        if (!box) {
          // Leaving would hang up the call, drop the files or stop the recording.
          if (doc.querySelector(`.in-call, ${FORM} .upload-editor, .audio-recorder .recording-indicator`)) {
            throw new PageError('Busy', 'There is a call or something unsent in another Talk chat.');
          }
          go(page, { name: 'conversation', params: { token: key } });
          for (let waited = 0; !box; waited += POLL_MS) {
            if (waited >= OPEN_MS) throw new PageError('Failed', 'The chat opened without a message box Loft could use.');
            await ctx.sleep(POLL_MS);
            ctx.check();
            box = boxFor(page, key);
          }
        }
        await ctx.sleep(DRAFT_SETTLE_MS);
        ctx.check();
        drafts = page.$pinia._s.get('chatExtras');
        if (!drafts) throw new PageError('Failed', "Loft couldn't read the message box.");
        if (drafts.getChatInput(key) !== '' || shownIn(box)?.trim() !== '' || doc.querySelector(EXTRAS)) {
          throw new PageError('DraftInTheWay', 'There is already something unsent in that chat.');
        }
        if (boxFor(page, key) !== box) throw new PageError('Failed', 'Talk switched to another chat.');

        drafts.setChatInput({ token: key, text });
        const put = drafts.getChatInput(key);
        try {
          // Talk leaves out the space around a message, here and when it is sent.
          if (put !== text.trim()) throw new PageError('Failed', 'Talk changed the text.');
          const isShown = (): boolean => { const shown = shownIn(box!); return shown === null || shown === put; };
          for (let waited = 0; !isShown(); waited += POLL_MS) {
            if (waited >= EDIT_MS) throw new PageError('Failed', "The text didn't show up in the message box.");
            await ctx.sleep(POLL_MS);
          }
          ctx.check();
          if (boxFor(page, key) !== box) throw new PageError('Failed', 'Talk switched to another chat.');
        } catch (err) {
          // Take ours back, and leave anything the user added since.
          const theirs = drafts.getChatInput(key).replace(put, () => '');
          if (theirs) drafts.setChatInput({ token: key, text: theirs }); else drafts.removeChatInput(key);
          throw err;
        }
        caretToEnd(box, win);
      } catch (err) {
        // The user is about to be shown what is in the way, so stay on it.
        if (!(err instanceof PageError && err.code === 'DraftInTheWay')) {
          ctx.afterwards(async (tidy) => {
            tidy.check();
            const now = page.$router.currentRoute.value;
            if (now.fullPath !== cameFrom && now.params.token === key && !drafts?.getChatInput(key)) go(page, cameFrom);
          });
        }
        throw err;
      }
    },

    async send(key, text, ctx) {
      const room = await roomFor(key, ctx);
      await ctx.clearToSend();
      lastCheck('Talk', () => win.navigator.onLine !== false, ctx);

      const tag = newTag(win);
      const patient = { sleep: ctx.sleep, check: () => {} };
      // The only place anything is ever sent.
      const answer = await ask(win, `/v1/chat/${key}`, patient, Date.now() + ctx.timeLeft() - LOOK_UP_MS, { message: text, referenceId: tag });
      const id = (answer?.data as { id?: unknown } | null | undefined)?.id;
      if (answer?.status === 201 && typeof id === 'number' && id > 0) return;
      if (answer?.status === 401) throw new PageError('NotSignedIn', 'Talk has signed you out.');
      if (answer && NOT_SAVED.includes(answer.status)) throw new PageError('Failed', "Talk's server refused the message.");

      console.error('Loft messaging: no clear answer from Talk:', answer?.status ?? 'none');
      for (let looks = 0; ctx.timeLeft() > 0;) {
        const saved = await wasSaved(key, tag, patient, Date.now() + Math.min(ASK_MS, ctx.timeLeft()));
        if (saved) return;
        // The server is done with the message and doesn't have it. Another server might.
        if (saved === false && answer?.status === 400 && !room.remoteServer) {
          throw new PageError('Failed', "Talk's server couldn't take the message.");
        }
        if (saved === false && ++looks === LOOKS) break;
        await ctx.sleep(Math.max(0, Math.min(RETRY_MS, ctx.timeLeft())));
      }
      throw new PageError('Unconfirmed', 'Talk lost touch with its server while sending.');
    },
  };
}
