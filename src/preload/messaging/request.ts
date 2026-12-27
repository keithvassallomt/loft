import { POLL_MS, type Win } from './box';
import type { JobContext } from './page';

/** `json` is null when the answer held none. */
export interface Reply { status: number; json: unknown }

/** Ask the service's server something, as its own page does. Null when no answer came by `until`. */
export async function request(
  win: Win, url: string, init: RequestInit, ctx: Pick<JobContext, 'sleep' | 'check'>, until: number,
): Promise<Reply | null> {
  const stop = new win.AbortController();
  let reply: Reply | null | undefined;
  win.fetch(url, { ...init, cache: 'no-store', signal: stop.signal }).then(async (res) => {
    reply = { status: res.status, json: await res.json().catch(() => null) };
  }).catch(() => { reply = null; });
  try {
    while (reply === undefined) {
      if (Date.now() >= until) return null;
      ctx.check();
      await ctx.sleep(POLL_MS);
    }
    return reply;
  } finally {
    // So that a message we have given up on doesn't leave this computer later.
    stop.abort();
  }
}
