import { describe, it, expect } from 'vitest';
import { watchIndexedDb, isUnreadableValueError, UNREADABLE_VALUE_MESSAGE } from '../src/preload/health/storage';
import { storageRepairAction, originOf } from '../src/main/storageRepair';
import { getKind, KINDS } from '../src/main/registry';

/** Something with addEventListener that records its listeners, so a test can fire them. */
function listenable<T extends object>(extra: T) {
  const listeners = new Map<string, Array<(ev: { target?: unknown }) => void>>();
  return Object.assign(extra, {
    listeners,
    addEventListener(type: string, fn: (ev: { target?: unknown }) => void): void {
      listeners.set(type, [...(listeners.get(type) ?? []), fn]);
    },
    fire(type: string, ev: { target?: unknown } = {}): void {
      for (const fn of listeners.get(type) ?? []) fn(ev);
    },
  });
}

/** A page's IDBFactory whose open() hands back a request that succeeds with `db`. */
function fakeIdb() {
  const db = listenable({});
  const request = listenable({ result: db as unknown });
  const calls: Array<{ self: unknown; args: unknown[] }> = [];
  function IDBFactory(): void { /* constructor shape only */ }
  IDBFactory.prototype.open = function open(this: unknown, ...args: unknown[]) {
    calls.push({ self: this, args });
    return request;
  };
  return { win: { IDBFactory }, factory: new (IDBFactory as unknown as new () => { open(...a: unknown[]): unknown })(), db, request, calls };
}

const unreadable = { name: 'UnknownError', message: UNREADABLE_VALUE_MESSAGE };

describe('isUnreadableValueError', () => {
  it('matches Chromium\'s message for a large value it cannot read', () => {
    expect(isUnreadableValueError(unreadable)).toBe(true);
  });

  it('ignores other failures, including other UnknownErrors', () => {
    expect(isUnreadableValueError({ name: 'UnknownError', message: 'Internal error opening backing store' })).toBe(false);
    expect(isUnreadableValueError({ name: 'QuotaExceededError', message: 'quota' })).toBe(false);
    expect(isUnreadableValueError(null)).toBe(false);
    expect(isUnreadableValueError('Failed to read large IndexedDB value')).toBe(false);
  });
});

describe('watchIndexedDb', () => {
  it('reports an unreadable value on any connection the page opened', () => {
    // Measured: Telegram's saved app state sat in a file a crash left empty, and every load
    // failed this exact read, which bubbled up to the database connection.
    const idb = fakeIdb();
    let reports = 0;
    watchIndexedDb(idb.win, () => { reports += 1; });
    idb.factory.open('tt-data');
    idb.request.fire('success');
    idb.db.fire('error', { target: { error: unreadable } });
    expect(reports).toBe(1);
  });

  it('reports once per page, however many reads fail', () => {
    const idb = fakeIdb();
    let reports = 0;
    watchIndexedDb(idb.win, () => { reports += 1; });
    idb.factory.open('tt-data');
    idb.request.fire('success');
    idb.db.fire('error', { target: { error: unreadable } });
    idb.db.fire('error', { target: { error: unreadable } });
    expect(reports).toBe(1);
  });

  it('stays quiet for ordinary errors and for an error it cannot even read', () => {
    const idb = fakeIdb();
    let reports = 0;
    watchIndexedDb(idb.win, () => { reports += 1; });
    idb.factory.open('tt-data');
    idb.request.fire('success');
    idb.db.fire('error', { target: { error: { name: 'ConstraintError', message: 'Key already exists' } } });
    idb.db.fire('error', { target: { get error() { throw new Error('InvalidStateError'); } } });
    idb.db.fire('error', {});
    expect(reports).toBe(0);
  });

  it('leaves open() doing exactly what it did: same this, same arguments, same request', () => {
    const idb = fakeIdb();
    watchIndexedDb(idb.win, () => {});
    const got = idb.factory.open('tt-data', 3);
    expect(got).toBe(idb.request);
    expect(idb.calls).toEqual([{ self: idb.factory, args: ['tt-data', 3] }]);
    expect((idb.win.IDBFactory.prototype.open as { name: string }).name).toBe('open');
  });

  it('does nothing on a page with no IndexedDB', () => {
    expect(() => watchIndexedDb({}, () => {})).not.toThrow();
  });
});

describe('storageRepairAction', () => {
  it('clears a store that is only a cache, once', () => {
    expect(storageRepairAction({ isCache: true, alreadyCleared: false })).toBe('clear');
  });

  it('hands it to the user if the data is unreadable again after a clear', () => {
    // Clearing on every load would throw the cache away every time the app starts, and
    // still not fix whatever is really wrong.
    expect(storageRepairAction({ isCache: true, alreadyCleared: true })).toBe('flag');
  });

  it('never clears a store that holds more than a cache', () => {
    expect(storageRepairAction({ isCache: false, alreadyCleared: false })).toBe('flag');
  });
});

describe('which services Loft may clear', () => {
  it('never lets Loft clear WhatsApp, Element or Messenger on its own', () => {
    // WhatsApp and Element keep the device's encryption identity in IndexedDB; Messenger
    // keeps end-to-end-encryption keys there. Clearing signs the device out and can cost
    // message history, so this is the line that must not move by accident.
    for (const id of ['whatsapp', 'element', 'messenger']) {
      expect(getKind(id)?.indexedDbIsCache ?? false).toBe(false);
    }
  });

  it('allows it for the services whose IndexedDB is only a cache', () => {
    expect(KINDS.filter((k) => k.indexedDbIsCache).map((k) => k.id).sort())
      .toEqual(['slack', 'talk', 'telegram']);
  });
});

describe('originOf', () => {
  it('reduces a page URL to the origin Electron clears by', () => {
    expect(originOf('https://web.telegram.org/a/#12345')).toBe('https://web.telegram.org');
    expect(originOf('https://nc.example.test:8443/apps/spreed/')).toBe('https://nc.example.test:8443');
  });

  it('refuses anything without a real origin', () => {
    expect(originOf('about:blank')).toBeNull();
    expect(originOf('')).toBeNull();
    expect(originOf('not a url')).toBeNull();
  });
});
