import type { ChatEntry, ChatList } from '../../shared/messagingWire';
import { reactProp } from '../conversation/whatsappJid';
import { caretToEnd, paste, settles, takeBack, DRAFT_SETTLE_MS, POLL_MS, type Editor, type Win } from './box';
import { lastCheck, waitUntilConnected } from './connection';
import { PageError, type JobContext, type MessagingPage } from './page';

/**
 * Finding a room, writing in it and sending on Element Web, in a page nobody can see.
 *
 * Element leaves its Matrix client on the window, so finding and sending go through that: no room
 * is opened, nothing is typed, and the user's drafts are never in the way. Encryption is the
 * client's own doing, as it is for a message the user sends. Measured on 1.12.38 on 2026-12-27
 * (notes and probes in dev_local/connected_apps_spike).
 *
 * What `send` rests on is the status the client keeps on every message it is sending:
 *
 *   sending, encrypting, sending (encrypted rooms), then sent, or not_sent when it gave up
 *
 * "encrypting" and "queued" mean it has not left this computer, and only then can it be
 * cancelled. After that the server may have it, whatever error comes back.
 */

const BOX = '.mx_MessageComposer [contenteditable="true"]';
/** For a room to appear after it is asked for. It took well under a second in the trial. */
const OPEN_MS = 8_000;
const CONNECTED: readonly unknown[] = ['PREPARED', 'SYNCING', 'CATCHUP'];
const STILL_HERE: readonly unknown[] = ['encrypting', 'queued'];

/** The parts we use of Element's own objects. Any of them can go missing. */
interface MxEvent {
  status?: unknown;
  getTxnId?(): unknown;
  on?(name: 'Event.status', listener: (event: unknown, status: unknown) => void): unknown;
}
interface MxRoom {
  roomId: string;
  name?: unknown;
  getMyMembership(): unknown;
  /** Undefined for an ordinary room. Spaces and video rooms have one. */
  getType(): unknown;
  maySendMessage(): boolean;
  getJoinedMemberCount(): number;
  getInvitedMemberCount(): number;
  getPendingEvents(): MxEvent[];
  getMembers(): { userId: string; membership?: string }[];
  currentState: { getStateEvents(type: string, key: string): unknown };
}
interface MxClient {
  getUserId(): string | null;
  isInitialSyncComplete(): boolean;
  getSyncState(): unknown;
  /** Without the rooms that were replaced by a newer version of themselves. */
  getVisibleRooms(): MxRoom[];
  getAccountData(type: string): { getContent(): Record<string, unknown> } | undefined;
  sendMessage(room: string, thread: null, content: object, txnId: string): Promise<{ event_id?: unknown }>;
  cancelPendingEvent(event: MxEvent): void;
}
type ElementWindow = Win & {
  mxMatrixClientPeg?: { get(): MxClient | null };
  mxSettingsStore?: { getValue(name: string): unknown };
};

const clientOf = (win: ElementWindow): MxClient | null => win.mxMatrixClientPeg?.get() ?? null;

async function waitUntilReady(doc: Document, win: ElementWindow, ctx: JobContext): Promise<MxClient> {
  for (;;) {
    const client = clientOf(win);
    if (client?.isInitialSyncComplete()) return client;
    // Element also uses this page to confirm a sign-in that did work. When the server ends a
    // session but Element may keep its data, the client stays, and only this mark says so.
    const ended = win.localStorage.getItem('mx_soft_logout') === 'true';
    if ((!client || ended) && doc.querySelector('.mx_AuthPage')) {
      throw new PageError('NotSignedIn', 'Element is waiting for you to sign in.');
    }
    ctx.check();
    await ctx.sleep(POLL_MS);
  }
}

/** Ids of the rooms Element shows as direct chats. */
function directRooms(client: MxClient): Set<unknown> {
  const byUser = client.getAccountData('m.direct')?.getContent() ?? {};
  return new Set(Object.values(byUser).flatMap((ids) => (Array.isArray(ids) ? ids : [])));
}

/** "@gail:example.org" as something that can be read out: "gail on example.org". */
function spoken(userId: string): string | undefined {
  const [, name, server] = /^@([^:]+):(.+)$/.exec(userId) ?? [];
  return name && server ? `${name} on ${server}` : undefined;
}

function describe(room: MxRoom, client: MxClient, direct: ReadonlySet<unknown>): ChatEntry {
  const title = typeof room.name === 'string' ? room.name.trim() : '';
  if (!direct.has(room.roomId)) {
    const size = room.getJoinedMemberCount();
    return { key: room.roomId, title, type: 'group', ...(size > 1 ? { detail: `${size} members` } : {}) };
  }
  const others = room.getMembers().filter((m) => m.userId !== client.getUserId());
  const detail = others.length === 1 ? spoken(others[0].userId) : undefined;
  return { key: room.roomId, title, type: 'person', ...(detail ? { detail } : {}) };
}

/** Everybody else has left, and nobody named the room. Element calls it "Empty room (was Gail)". */
const isDeserted = (room: MxRoom): boolean =>
  room.getJoinedMemberCount() + room.getInvitedMemberCount() <= 1
  && !room.currentState.getStateEvents('m.room.name', '');

const chatRooms = (client: MxClient): MxRoom[] => client.getVisibleRooms().filter((room) =>
  room.getMyMembership() === 'join' && !room.getType() && !isDeserted(room));

export function readRooms(win: ElementWindow, client: MxClient): ChatList {
  const direct = directRooms(client);
  return {
    chats: chatRooms(client).map((room) => describe(room, client, direct)).filter((c) => c.title !== ''),
    // With this experiment on, Element loads its rooms a few at a time. True only on proof.
    complete: win.mxSettingsStore?.getValue('feature_simplified_sliding_sync') === false,
  };
}

// --- The message box ----------------------------------------------------------------------

interface Fiber { memoizedProps?: Record<string, unknown> | null; return?: Fiber | null }

/** The nearest value of a prop on the components around an element. */
function propAround(el: Element, name: string): unknown {
  let fiber = reactProp(el, '__reactFiber') as Fiber | null | undefined;
  for (let i = 0; fiber && i < 40; i++, fiber = fiber.return) {
    const value = fiber.memoizedProps?.[name];
    if (value !== undefined && value !== null) return value;
  }
  return null;
}

/** Which room this message box writes to. Element builds a new box for every room it shows. */
export const boxRoom = (box: Element): unknown => (propAround(box, 'room') as { roomId?: unknown } | null)?.roomId ?? null;

const editor: Editor = {
  read(box) {
    const parts = (propAround(box, 'model') as { parts?: unknown } | null)?.parts;
    if (!Array.isArray(parts)) return null;
    return parts.map((part: { text?: unknown }) => (typeof part.text === 'string' ? part.text : '')).join('');
  },
  erase: (_box, win) => { win.document.execCommand('delete'); },
};

// --- Sending ------------------------------------------------------------------------------

let sends = 0;

const pendingIn = (room: MxRoom): MxEvent[] => {
  try { return room.getPendingEvents(); } catch { return []; } // Element could be set up without it
};

/** The server looked at the message and said no. Any other failure may have struck on the way back. */
const wasRefused = (err: unknown): boolean => {
  const status = (err as { httpStatus?: unknown } | null)?.httpStatus;
  // 408 comes from something in between that gave up waiting, not from the server's own answer.
  return typeof status === 'number' && status >= 400 && status < 500 && status !== 408;
};

export function elementPage(doc: Document, plainWindow: Window): MessagingPage {
  const win = plainWindow as ElementWindow;

  const roomFor = async (key: string, ctx: JobContext): Promise<{ client: MxClient; room: MxRoom }> => {
    // Before waiting for the page: a key Matrix could never have will not turn up.
    if (!/^![^\s]+$/.test(key)) throw new PageError('NotFound', 'That is not a Matrix room.');
    const client = await waitUntilReady(doc, win, ctx);
    ctx.check();
    const room = chatRooms(client).find((r) => r.roomId === key);
    if (!room) {
      throw readRooms(win, client).complete
        ? new PageError('NotFound', 'Element has no chat with that key.')
        : new PageError('Failed', 'Element may not have loaded that chat yet.');
    }
    if (!room.maySendMessage()) throw new PageError('Failed', "Element doesn't let you write in that chat.");
    return { client, room };
  };

  /** Take back a message that never went. Without this Element would keep it, with a Retry button. */
  const cancel = (client: MxClient, event: MxEvent | undefined): boolean => {
    if (!event) return false;
    try { client.cancelPendingEvent(event); } catch { return false; }
    return event.status === 'cancelled';
  };

  return {
    sendTouchesPage: false,

    async list(ctx) {
      return readRooms(win, await waitUntilReady(doc, win, ctx));
    },

    async compose(key, text, ctx) {
      const { room } = await roomFor(key, ctx);
      const myBox = (): HTMLElement | null => {
        const box = doc.querySelector<HTMLElement>(BOX);
        return box && boxRoom(box) === room.roomId ? box : null;
      };
      // Settings, or a file waiting to go up. It would sit in front of what we are about to write.
      if (doc.querySelector('.mx_Dialog')) throw new PageError('Busy', 'There is a window open in Element.');
      const cameFrom = win.location.hash;
      let box = myBox();
      try {
        if (!box) {
          win.location.hash = `#/room/${room.roomId}`;
          for (let waited = 0; !box; waited += POLL_MS) {
            if (waited >= OPEN_MS) throw new PageError('Failed', 'The chat opened without a message box Loft could use.');
            await ctx.sleep(POLL_MS);
            ctx.check();
            box = myBox();
          }
        }
        await ctx.sleep(DRAFT_SETTLE_MS);
        ctx.check();
        const before = editor.read(box);
        if (before === null) throw new PageError('Failed', "Loft couldn't read the message box.");
        if (before !== '' || doc.querySelector('.mx_ReplyPreview')) {
          throw new PageError('DraftInTheWay', 'There is already something unsent in that chat.');
        }
        try {
          paste(box, text, win);
          const exact = await settles(box, text, editor, ctx.sleep);
          ctx.check();
          if (!exact) throw new PageError('Failed', 'Element changed the text.');
          if (myBox() !== box) throw new PageError('Failed', 'Element switched to another chat.');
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
            const left = myBox();
            if (win.location.hash !== cameFrom && (!left || editor.read(left) === '')) win.location.hash = cameFrom || '#/home';
          });
        }
        throw err;
      }
    },

    async send(key, text, ctx) {
      const { client, room } = await roomFor(key, ctx);
      const isConnected = (): boolean => win.navigator.onLine !== false && CONNECTED.includes(client.getSyncState());
      await waitUntilConnected('Element', isConnected, ctx);
      // Element parks a new message behind one that failed, until the user deals with that one.
      if (pendingIn(room).some((e) => e.status === 'not_sent')) {
        throw new PageError('Failed', "An earlier message in that chat wasn't sent, and Element is holding back new ones.");
      }
      await ctx.clearToSend();
      lastCheck('Element', isConnected, ctx);

      const txnId = `loft${Date.now()}.${++sends}`;
      let outcome: { sent?: unknown; error?: unknown } | undefined;
      // Plain text, so that the words arrive as they are. The empty m.mentions says that nobody
      // is mentioned, or a name in the text could set off that person's notifications.
      const content = { msgtype: 'm.text', body: text, 'm.mentions': {} };
      try {
        // The only place anything is ever sent.
        client.sendMessage(room.roomId, null, content, txnId).then(
          (res) => { outcome = { sent: res?.event_id }; },
          (error: unknown) => { outcome = { error }; },
        );
      } catch (error) {
        outcome = { error };
      }

      const event = pendingIn(room).find((e) => e.getTxnId?.() === txnId);
      /** Where the message had got to when Element gave up on it. */
      let reached: unknown = event?.status;
      event?.on?.('Event.status', (_event, status) => { if (status !== 'not_sent') reached = status; });
      const neverLeft = (): boolean => !!event && (STILL_HERE.includes(reached) || reached === 'not_sent');

      while (!outcome && ctx.timeLeft() > 0) await ctx.sleep(POLL_MS);

      if (typeof outcome?.sent === 'string' && outcome.sent.startsWith('$')) return;
      if (!outcome) {
        if (STILL_HERE.includes(event?.status) && cancel(client, event)) {
          throw new PageError('Timeout', "Element took too long to get the message ready, so Loft cancelled it.");
        }
        throw new PageError('Unconfirmed', 'Element is still trying to send the message.');
      }
      if ('error' in outcome) console.error('Loft messaging: Element could not send:', outcome.error);
      if (neverLeft() || wasRefused(outcome.error)) {
        if (!cancel(client, event)) console.error('Loft messaging: the unsent message may still show in the chat');
        throw new PageError('Failed', "Element couldn't send the message.");
      }
      throw new PageError('Unconfirmed', 'Element lost touch with the server while sending.');
    },
  };
}
