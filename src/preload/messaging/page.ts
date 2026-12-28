import type { ChatList, PageErrorCode } from '../../shared/messagingWire';

/** Why a page could not do its part. Whatever the code, nothing was sent, bar `Unconfirmed`. */
export class PageError extends Error {
  constructor(readonly code: PageErrorCode, message: string) {
    super(message);
    this.name = 'PageError';
  }
}

/** What one job may use besides the page itself. */
export interface JobContext {
  sleep(ms: number): Promise<void>;
  /**
   * Throws once the time is up, or once the user has started using the page. Called between
   * steps, so a job stops at the next one rather than carrying on under the user's hands.
   */
  check(): void;
  /** Milliseconds until the job has to be over. Zero or less once it should be. */
  timeLeft(): number;
  /**
   * Ask Loft whether this page may send. It says yes to one page per message, so a message can't
   * go twice when the service reloads halfway. Call it before the last check and the send, which
   * have to follow each other without a wait. Throws on a no.
   */
  clearToSend(): Promise<void>;
  /**
   * Run this once the job has been answered, and before the next one starts. For putting the
   * page back as it was, which must not hold up the answer or change it. It gets a few seconds
   * of its own, and its `check` throws as soon as the user has touched the page.
   */
  afterwards(tidy: (ctx: Pick<JobContext, 'sleep' | 'check'>) => Promise<void>): void;
}

/**
 * One kind's page, for finding chats and writing in them. Nothing here comes from Electron, so
 * that Ari can load the same code in a web view of its own (docs/loft-messaging-for-ari.md).
 *
 * All of them wait for a page that is still starting, and all of them throw PageError.
 */
export interface MessagingPage {
  /**
   * Does `send` open chats and type, as a user would? Then it has to keep out of the user's way,
   * and is refused with `Busy` while they are using the page.
   */
  readonly sendTouchesPage: boolean;
  list(ctx: JobContext): Promise<ChatList>;
  /** Leave `text`, and nothing else, in the message box of the chat with this key. */
  compose(key: string, text: string, ctx: JobContext): Promise<void>;
  /**
   * Send `text` as one message to the chat with this key. Resolves only once the page shows that
   * the service itself accepted it. Asks `clearToSend` first, presses send once at most, and
   * after that throws nothing but `Unconfirmed`.
   */
  send(key: string, text: string, ctx: JobContext): Promise<void>;
}
