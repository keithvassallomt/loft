import { matchChats, usefulDetails } from '../shared/chatMatch';
import type { ChatList, PageJob, PageReply, PageRequest } from '../shared/messagingWire';
import type { ServiceInstance } from './instances';
import { MessagingError, type MessagingDriver } from './messaging';

/** The limit agreed with Ari, counted from when the call arrives. Ari itself waits 45 seconds. */
export const CALL_LIMIT_MS = 30_000;
/** Kept back from the page's share, so it can take text back out of a box and still answer. */
export const PAGE_MARGIN_MS = 2_500;
/** A page that is still loading has nobody listening, so a request is repeated until taken. */
export const REPEAT_MS = 500;

export interface DriverDeps {
  /** Load the service if it is asleep, WITHOUT showing, raising or focusing anything. */
  load(account: ServiceInstance): void;
  /** Send a request to the service's page. Losing it is fine: it will be repeated. */
  post(id: string, request: PageRequest): void;
  /** Show and focus the service, with the keyboard in its page. */
  reveal(account: ServiceInstance): void;
  /** The wall clock: the page holds itself to the same deadline. */
  now(): number;
  setTimer(fn: () => void, ms: number): unknown;
  clearTimer(handle: unknown): void;
}

export interface PageDriver extends MessagingDriver {
  /** An answer from the page of the service with this id. */
  reply(id: string, reply: PageReply): void;
  /** Is a call running in this service? The liveness monitor must not reload it if so. */
  isActive(id: string): boolean;
  /** The service was unloaded, so nothing will answer the call running in it. */
  stopped(id: string): void;
}

interface Running {
  requestId: number;
  taken(): void;
  finish(outcome: { list?: ChatList } | MessagingError): void;
  /** The page will not answer any more. */
  lost(code: 'Timeout' | 'Failed', message: string): void;
}

/**
 * Carries out calls in the services' pages. Calls for one account run one at a time, in the
 * order they arrived. Each one's limit counts from its arrival, waiting included, so a queued
 * call always starts before its own time is up: the ones ahead of it run out sooner.
 */
export function createMessagingDriver(deps: DriverDeps): PageDriver {
  const running = new Map<string, Running>();
  const tails = new Map<string, Promise<unknown>>();
  let lastRequestId = 0;

  const ask = (account: ServiceInstance, job: PageJob, deadline: number): Promise<{ list?: ChatList }> =>
    new Promise((resolve, reject) => {
      const { id } = account;
      const requestId = ++lastRequestId;
      let repeat: unknown;
      let taken = false;
      const finish: Running['finish'] = (outcome) => {
        if (running.get(id)?.requestId !== requestId) return;
        running.delete(id);
        deps.clearTimer(limit);
        deps.clearTimer(repeat);
        if (outcome instanceof MessagingError) reject(outcome); else resolve(outcome);
      };
      // A page that took a send and then went quiet may have pressed the button first, and every
      // code but this one promises that it didn't. A page that never took it can't have, and
      // won't later: by the time it looks at the request, its deadline is past.
      const lost: Running['lost'] = (code, message) => finish(job.op === 'send' && taken
        ? new MessagingError('Unconfirmed', 'Loft lost track of the message. It may have gone.')
        : new MessagingError(code, message));
      const timedOut = (): void => lost('Timeout', `${account.displayName} took too long.`);
      const limit = deps.setTimer(timedOut, Math.max(0, deadline - deps.now()));
      running.set(id, {
        requestId, finish, lost, taken: () => { taken = true; deps.clearTimer(repeat); },
      });

      const post = (): void => {
        const pageDeadline = deadline - PAGE_MARGIN_MS;
        if (deps.now() >= pageDeadline) { timedOut(); return; }
        repeat = deps.setTimer(post, REPEAT_MS);
        deps.post(id, { id: requestId, job, deadline: pageDeadline });
      };
      try {
        deps.load(account);
        post();
      } catch (err) {
        console.error(`Messaging: could not load ${id}:`, err);
        finish(new MessagingError('Failed', `Loft couldn't open ${account.displayName}.`));
      }
    });

  const inTurn = (account: ServiceInstance, job: PageJob): Promise<{ list?: ChatList }> => {
    const deadline = deps.now() + CALL_LIMIT_MS;
    const mine = (tails.get(account.id) ?? Promise.resolve()).then(() => ask(account, job, deadline));
    const tail = mine.catch(() => {});
    tails.set(account.id, tail);
    void tail.then(() => { if (tails.get(account.id) === tail) tails.delete(account.id); });
    return mine;
  };

  return {
    async find(account, query) {
      const { list } = await inTurn(account, { op: 'list' });
      if (!list) throw new MessagingError('Failed', "Loft couldn't read the chat list.");
      const { matches, truncated } = matchChats(list.chats, query);
      return { matches: usefulDetails(matches), complete: list.complete && !truncated };
    },

    async compose(account, key, text) {
      try {
        await inTurn(account, { op: 'compose', key, text });
      } catch (err) {
        // The user is shown their own draft, so they can see why nothing was written.
        if (err instanceof MessagingError && err.code === 'DraftInTheWay') deps.reveal(account);
        throw err;
      }
      deps.reveal(account);
    },

    // Nothing is shown, whatever happens: the user is in another app, and Ari tells them.
    async send(account, key, text) {
      await inTurn(account, { op: 'send', key, text });
    },

    reply(id, reply) {
      const call = running.get(id);
      if (!call || call.requestId !== reply.id) return; // late, or not ours
      if (reply.kind === 'started') call.taken();
      else if (reply.kind === 'done') call.finish({ list: reply.list });
      else call.finish(new MessagingError(reply.code, reply.message));
    },

    isActive: (id) => running.has(id),

    stopped(id) {
      running.get(id)?.lost('Failed', 'The service was closed.');
    },
  };
}
