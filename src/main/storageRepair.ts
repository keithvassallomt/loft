import type { Session } from 'electron';

/**
 * What to do when a service's page reports saved data it cannot read back
 * (preload/health/storage.ts: `Failed to read large IndexedDB value`).
 *
 * The cause seen in the wild is a crash or forced power-off that leaves one of Chromium's
 * large-value files empty while the database still points at it. The app then fails the
 * same read on every load, and a reload can never fix it: Telegram sat on its loading
 * screen for two weeks while the liveness monitor reloaded it every ten minutes.
 *
 * The cure is clearing the origin's IndexedDB, which is only safe where that holds nothing
 * but a cache (`ServiceKind.indexedDbIsCache`). Everywhere else the service is flagged in
 * the rail instead, and the user decides: for WhatsApp and Element that store is the
 * device's encryption identity, and Loft never clears that unasked.
 */
export type StorageRepairAction = 'clear' | 'flag';

export interface StorageRepairInput {
  /** The kind's `indexedDbIsCache`. */
  isCache: boolean;
  /** Has Loft already cleared this service's IndexedDB during this run? */
  alreadyCleared: boolean;
}

export function storageRepairAction(i: StorageRepairInput): StorageRepairAction {
  if (!i.isCache) return 'flag';
  // Once per run. If the data is unreadable again straight after a clear, something other
  // than one damaged file is wrong, and clearing on every load would quietly throw away the
  // app's cache each time it starts. Hand it to the user instead.
  if (i.alreadyCleared) return 'flag';
  return 'clear';
}

/** `scheme://host[:port]` for a page URL, or null for anything without a real origin. */
export function originOf(url: string): string | null {
  try {
    const origin = new URL(url).origin;
    return origin === 'null' ? null : origin;
  } catch {
    return null;
  }
}

/**
 * Delete every IndexedDB database of one origin in a session, and nothing else: cookies,
 * localStorage and the service worker stay, so a service whose login lives there (all of
 * the `indexedDbIsCache` ones) stays signed in. Chromium closes the page's open connections
 * itself; the caller reloads afterwards so the app starts from an empty store.
 */
export async function clearIndexedDb(ses: Session, origin: string): Promise<void> {
  await ses.clearStorageData({ origin, storages: ['indexdb'] });
}
