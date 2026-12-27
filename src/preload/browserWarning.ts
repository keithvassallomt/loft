/**
 * Keep Element from warning that its browser is not supported.
 *
 * Each Element release accepts only the two newest Chrome versions at the time it was built,
 * going by the number in the user agent. Chrome puts out a new one every two or three weeks, so
 * Loft's Chromium is always about to be "too old", however often Electron is upgraded. The number
 * is all Element looks at: the warning does not mean that anything is broken.
 *
 * Pressing Dismiss on it saves `mx_accepts_unsupported_browser`, and Loft saves the same. WHEN is
 * the hard part (Element 1.12.38, Lifecycle.ts and vector/index.ts):
 *
 *  - Signing in wipes localStorage and then starts the session, which is where Element decides
 *    whether to warn. Setting it once as the page loads would not survive that. But every start of
 *    a session, new or restored, saves the user's id between the two, so that is when Loft writes.
 *  - Element also reads it as the page loads, to skip its page about browser features that are
 *    really missing. That page is worth seeing, so Loft takes its own mark away again on each
 *    load. The mark has a value of its own, to leave alone one that the user made.
 *
 * If Element renames either key, the warning comes back and nothing else happens.
 */
const ACCEPTED_KEY = 'mx_accepts_unsupported_browser';
const USER_ID_KEY = 'mx_user_id';
/** Element only asks whether there is a value. Its own is "true". */
export const LOFT_MARK = 'loft';

export interface WarningWin {
  readonly localStorage: Storage;
  readonly Storage: { prototype: Storage };
}

/** Call before any page script runs, in Element only. */
export function acceptElementsBrowserWarning(win: WarningWin): void {
  let store: Storage;
  // Reading localStorage throws on a page that has none, such as about:blank.
  try { store = win.localStorage; } catch { return; }
  if (store.getItem(ACCEPTED_KEY) === LOFT_MARK) store.removeItem(ACCEPTED_KEY);

  const proto = win.Storage.prototype;
  const setItem = proto.setItem;
  proto.setItem = function (this: Storage, key: string, value: string): void {
    setItem.call(this, key, value);
    if (key !== USER_ID_KEY || this !== store) return;
    // A full localStorage throws here, and must cost the warning rather than the sign-in.
    try {
      if (!store.getItem(ACCEPTED_KEY)) setItem.call(store, ACCEPTED_KEY, LOFT_MARK);
    } catch { /* the warning shows, as it did before */ }
  };
}
