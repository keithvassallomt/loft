/**
 * What main and a service's page say to each other while another program finds a chat or has a
 * message written (docs/ari-messaging-reply.md). Shared so the two ends cannot drift.
 */
export type ChatType = 'person' | 'group' | 'unknown';

export interface ChatEntry {
  key: string;
  title: string;
  type: ChatType;
  /** Something that tells this chat from another with the same title. Never from its messages. */
  detail?: string;
}

/** `complete` is false whenever the page can't PROVE it listed the whole main chat list. */
export interface ChatList { chats: ChatEntry[]; complete: boolean }

export type PageJob =
  | { op: 'list' }
  | { op: 'compose'; key: string; text: string }
  | { op: 'send'; key: string; text: string };

/**
 * The failures only a page can discover. Each one promises that nothing was sent, except
 * `Unconfirmed`: send was pressed, and the page never showed that the service took the message.
 */
export type PageErrorCode =
  | 'NotSignedIn' | 'UnsafeText' | 'NotFound' | 'DraftInTheWay' | 'Busy' | 'Timeout' | 'Failed' | 'Unconfirmed';

/**
 * `deadline` is a time on the wall clock (`Date.now()`), which main and the page share. It can't
 * be a number of seconds left: a page that hung, or a computer that slept, would only start
 * counting afterwards, and could press send long after the caller was told that nothing went.
 */
export interface PageRequest { id: number; job: PageJob; deadline: number }

/**
 * `from` is a number each page makes up as it loads. A service can move from one page to another
 * in the middle of a call, and only the page that was cleared to send knows what became of the
 * message.
 */
export type PageReply = { id: number; from: number } & (
  | { kind: 'done'; list?: ChatList }
  | { kind: 'failed'; code: PageErrorCode; message: string }
);

export const REQUEST_CHANNEL = 'messaging:request';
export const REPLY_CHANNEL = 'messaging:reply';
/** Asked by a page that is about to send, with the request's id and its own `from`. True is a yes. */
export const CLEAR_CHANNEL = 'messaging:clear';
