import { POLL_MS } from './box';
import { PageError, type JobContext } from './page';

/** For the service to connect, after a load or a wake. Past this, better to say so than wait. */
export const CONNECT_MS = 12_000;
/** With less than this left, a send could not be confirmed in time, so there is none. */
const CONFIRM_MS = 3_000;

export const notConnected = (service: string): PageError =>
  new PageError('Failed', `${service} isn't connected right now.`);

/**
 * Is the service connected? Null when the page won't say, which must not stop a message: the
 * proof that it went comes from the service. This only spares the user a message that would hang
 * in the chat and go out hours later.
 */
export type IsConnected = () => boolean | null;

export async function waitUntilConnected(
  service: string, isConnected: () => ReturnType<IsConnected> | Promise<ReturnType<IsConnected>>, ctx: JobContext,
): Promise<void> {
  for (let waited = 0; (await isConnected()) === false; waited += POLL_MS) {
    if (waited >= CONNECT_MS) throw notConnected(service);
    ctx.check();
    await ctx.sleep(POLL_MS);
  }
}

/** The last look before the point of no return. Nothing may wait between this and the send. */
export function lastCheck(service: string, isConnected: IsConnected, ctx: JobContext): void {
  ctx.check();
  if (isConnected() === false) throw notConnected(service);
  if (ctx.timeLeft() < CONFIRM_MS) throw new PageError('Timeout', 'Too little time left to send it safely.');
}
