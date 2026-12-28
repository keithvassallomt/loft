import {
  CLEAR_CHANNEL, REPLY_CHANNEL, REQUEST_CHANNEL, type PageReply, type PageRequest,
} from '../../shared/messagingWire';
import type { FrameStandIn } from './frames';
import { PageError, type JobContext, type MessagingPage } from './page';

/**
 * How long after a key press or click the user still counts as using the page. A guess: long
 * enough to cover a pause for thought between words, short enough not to refuse someone who has
 * turned to Ari. To be tuned in use.
 */
export const RECENT_INPUT_MS = 5_000;
/** For putting the page back after a job. Going back to a chat took about half a second. */
export const TIDY_MS = 5_000;

export interface BridgeDeps {
  ipc: {
    on(channel: string, listener: (event: unknown, request?: PageRequest) => void): unknown;
    send(channel: string, reply: PageReply): void;
    invoke(channel: string, id: number, from: number): Promise<unknown>;
  };
  win: Pick<Window, 'addEventListener'>;
  doc: Pick<Document, 'hasFocus'>;
  frames: FrameStandIn;
  /** The wall clock, which main's deadlines are on. */
  now(): number;
  sleep(ms: number): Promise<void>;
}

/** Carries out main's requests on the page, one at a time, and answers each exactly once. */
export function startMessagingBridge(page: MessagingPage, deps: BridgeDeps): void {
  /** Tells this page's answers from those of the page before or after it. */
  const from = Math.random();
  let lastInput = -Infinity;
  // `isTrusted` separates the user's own hands from the clicks and keys Loft makes up.
  const noteInput = (e: Event): void => { if (e.isTrusted) lastInput = deps.now(); };
  deps.win.addEventListener('keydown', noteInput, true);
  deps.win.addEventListener('pointerdown', noteInput, true);

  const busy = (): PageError => new PageError('Busy', 'The user is using this service right now.');

  type Tidy = Parameters<JobContext['afterwards']>[0];

  const run = async (request: PageRequest, arrived: number, tidies: Tidy[]): Promise<PageReply> => {
    const { id, job, deadline } = request;
    let cleared = false;
    const timeLeft = (): number => deadline - deps.now();
    const context = (minds: boolean): JobContext => ({
      sleep: deps.sleep,
      check: () => {
        if (minds && lastInput > arrived) throw busy();
        if (timeLeft() <= 0) throw new PageError('Timeout', 'Loft ran out of time.');
      },
      timeLeft,
      clearToSend: async () => {
        if (await deps.ipc.invoke(CLEAR_CHANNEL, id, from) !== true) {
          throw new PageError('Timeout', 'Loft is no longer waiting for this message.');
        }
        cleared = true;
      },
      afterwards: (tidy) => { tidies.push(tidy); },
    });
    try {
      // Reading the list changes nothing on the page, so it needn't wait for the user.
      if (job.op === 'list') return { id, from, kind: 'done', list: await page.list(context(false)) };
      const touches = job.op === 'compose' || page.sendTouchesPage;
      if (touches && deps.doc.hasFocus() && arrived - lastInput < RECENT_INPUT_MS) throw busy();
      const ctx = context(touches);
      // A page that hung may only be getting to this now, with the caller long since told that
      // nothing went.
      ctx.check();
      await page[job.op](job.key, job.text, ctx);
      return { id, from, kind: 'done' };
    } catch (err) {
      if (err instanceof PageError) return { id, from, kind: 'failed', code: err.code, message: err.message };
      console.error('Loft messaging: the page job broke off:', err);
      return cleared
        // Nobody planned for this error, so nobody can say whether send had been pressed.
        ? { id, from, kind: 'failed', code: 'Unconfirmed', message: 'Loft lost track of the message. It may have gone.' }
        : { id, from, kind: 'failed', code: 'Failed', message: 'Something went wrong on the page.' };
    }
  };

  const perform = async (request: PageRequest, arrived: number): Promise<void> => {
    const tidies: Tidy[] = [];
    const release = deps.frames.hold();
    try {
      deps.ipc.send(REPLY_CHANNEL, await run(request, arrived, tidies));
      const until = deps.now() + TIDY_MS;
      const check = (): void => {
        if (lastInput > arrived) throw busy();
        if (deps.now() >= until) throw new PageError('Timeout', 'Putting the page back took too long.');
      };
      for (const tidy of tidies) await tidy({ sleep: deps.sleep, check });
    } catch (err) {
      // The caller has its answer already. The page is only left on another chat.
      if (!(err instanceof PageError)) console.error('Loft messaging: could not put the page back:', err);
    } finally {
      release();
    }
  };

  let lastId = 0;
  let tail: Promise<void> = Promise.resolve();
  deps.ipc.on(REQUEST_CHANNEL, (_event, request) => {
    // Main repeats a request until it is answered, so the same one arrives many times.
    if (!request || request.id <= lastId) return;
    lastId = request.id;
    const arrived = deps.now();
    tail = tail.then(() => perform(request, arrived));
  });
}
