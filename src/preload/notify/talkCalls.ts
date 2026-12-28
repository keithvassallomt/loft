/**
 * Calls in NextCloud Talk, asked of its server.
 *
 * Talk's notifications are sent by NextCloud's own notifications app, which plays a 5-second
 * ringtone once and never closes them. Nothing on the page tells when the caller has given up,
 * but the server can be asked, as Talk's own phone apps do.
 */

/* eslint-disable @typescript-eslint/no-explicit-any */

/** How often to ask whether it still rings. */
export const ASK_EVERY_MS = 2_000;
const ANSWER_MS = 5_000;

/** `status` is 0 when no answer came. */
async function get(win: any, path: string): Promise<{ status: number; data: any }> {
  const root = typeof win.OC?.webroot === 'string' ? win.OC.webroot : '';
  const stop = new win.AbortController();
  const timer = setTimeout(() => stop.abort(), ANSWER_MS);
  try {
    const res = await win.fetch(`${root}/ocs/v2.php/apps/${path}`, {
      headers: { 'OCS-APIRequest': 'true', Accept: 'application/json' }, cache: 'no-store', signal: stop.signal,
    });
    return { status: res.status, data: (await res.json().catch(() => null))?.ocs?.data };
  } catch {
    return { status: 0, data: undefined };
  } finally {
    clearTimeout(timer);
  }
}

/** The room that is calling, or null when the notification with this tag isn't a call. */
export async function roomCalling(win: any, tag: string): Promise<string | null> {
  // NextCloud's own number for the notification.
  if (!/^\d+$/.test(tag)) return null;
  const { data } = await get(win, `notifications/api/v2/notifications/${tag}`);
  return data?.object_type === 'call' && typeof data.object_id === 'string' ? data.object_id : null;
}

/** Can this server say whether a call still rings? */
export function canAskAboutCalls(win: any): boolean {
  try {
    const all = win.OC?.getCapabilities?.() ?? win._oc_capabilities;
    return !!all?.spreed?.features?.includes('call-notification-state-api');
  } catch {
    return false;
  }
}

/** 200 is still ringing, 201 is missed and 404 is over. No answer, or a busy server, says nothing. */
export async function stillRings(win: any, room: string): Promise<boolean> {
  const { status } = await get(win, `spreed/api/v4/call/${encodeURIComponent(room)}/notification-state`);
  return status === 200 || status === 0 || status === 429 || status >= 500;
}
