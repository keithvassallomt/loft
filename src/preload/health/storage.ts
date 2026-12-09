/**
 * Notice when a web app cannot read its own saved data back out of IndexedDB.
 *
 * Chromium keeps any IndexedDB value too large to store inline as a separate file beside
 * the database. If the machine goes down before that file's contents reach the disk, the
 * database can survive while the file is left empty, and every later read of that value
 * fails with `UnknownError: Failed to read large IndexedDB value`. Measured on a real
 * install: four hard resets left four empty files in Telegram's store, and the one holding
 * Telegram's saved app state failed every load for two weeks. Telegram sat on its loading
 * screen the whole time, with no error anywhere a user would look.
 *
 * Main decides what to do about it (storageRepair.ts). This side only notices, once per
 * page load.
 *
 * How it notices: IndexedDB error events bubble from the request to its transaction and on
 * to the database connection, so one listener on each connection sees every failed read on
 * it, without touching the app's own handlers. Connections are reached by wrapping
 * `IDBFactory.prototype.open`, which this preload does before any page script runs.
 *
 * Limits, accepted: a database opened inside a Web Worker is out of reach (a preload cannot
 * get into a worker), and an app that stops the error event's propagation hides it. Both
 * fail towards doing nothing, which is what Loft did before.
 */

/**
 * Chromium's message for a large value whose file cannot be read. Matched on the message,
 * because the exception's name (`UnknownError`) is shared by unrelated failures. If a
 * future Chromium rewords it, this stops matching and Loft simply stops repairing.
 */
export const UNREADABLE_VALUE_MESSAGE = 'Failed to read large IndexedDB value';

export function isUnreadableValueError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const message = (err as { message?: unknown }).message;
  return typeof message === 'string' && message.includes(UNREADABLE_VALUE_MESSAGE);
}

export interface StorageWatchWin {
  IDBFactory?: unknown;
}

type Listenable = { addEventListener(type: string, fn: (ev: { target?: unknown }) => void): void };

/**
 * Wrap IndexedDB's `open` so every connection the page opens reports an unreadable value
 * to `onUnreadable`, at most once for the life of this page.
 */
export function watchIndexedDb(win: StorageWatchWin, onUnreadable: () => void): void {
  const proto = (win.IDBFactory as { prototype?: { open?: unknown } } | undefined)?.prototype;
  if (!proto || typeof proto.open !== 'function') return;

  let reported = false;
  const onError = (ev: { target?: unknown }): void => {
    if (reported) return;
    let err: unknown;
    // `error` throws if the request has not finished. Inside its own error event it has,
    // but this listener must never be what breaks the page.
    try { err = (ev.target as { error?: unknown } | undefined)?.error; } catch { return; }
    if (!isUnreadableValueError(err)) return;
    reported = true;
    onUnreadable();
  };

  // A Proxy with an apply trap rather than a replacement function, so `open` keeps its own
  // name, length and native-looking toString.
  proto.open = new Proxy(proto.open as (...a: unknown[]) => unknown, {
    apply(target, thisArg, args): unknown {
      const request = Reflect.apply(target, thisArg, args) as Listenable & { result?: unknown };
      try {
        request.addEventListener('success', () => {
          try { (request.result as Listenable).addEventListener('error', onError); } catch { /* not a connection */ }
        });
      } catch {
        /* not an event target; leave the page's request exactly as it was */
      }
      return request;
    },
  });
}
