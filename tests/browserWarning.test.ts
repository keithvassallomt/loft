import { describe, it, expect, beforeEach } from 'vitest';
import { JSDOM } from 'jsdom';
import { acceptElementsBrowserWarning, LOFT_MARK, type WarningWin } from '../src/preload/browserWarning';

const KEY = 'mx_accepts_unsupported_browser';

/** A page load on the same origin: new prototypes, with what localStorage held carried over. */
function load(kept: Record<string, string> = {}): WarningWin {
  const win = new JSDOM('', { url: 'https://element.example/' }).window as unknown as WarningWin;
  for (const [key, value] of Object.entries(kept)) win.localStorage.setItem(key, value);
  acceptElementsBrowserWarning(win);
  return win;
}
const kept = (win: WarningWin): Record<string, string> => ({ ...win.localStorage });

// What Element 1.12.38 does, in its own order. None of it depends on a Chrome version: these
// all assume a browser that Element would warn about.
const saveSession = (win: WarningWin): void => {
  win.localStorage.setItem('mx_hs_url', 'https://matrix.example');
  win.localStorage.setItem('mx_user_id', '@gail:example.org');
  win.localStorage.setItem('mx_is_guest', 'false');
};
const signIn = (win: WarningWin): void => { win.localStorage.clear(); saveSession(win); };
/** `checkBrowserSupport`, once the session is saved. */
const warns = (win: WarningWin): boolean => !win.localStorage.getItem(KEY);
/** The check as the page loads, which only matters when a browser feature is missing. */
const wouldShowMissingFeatures = (win: WarningWin): boolean => !win.localStorage.getItem(KEY);

describe("Element's browser warning", () => {
  let win: WarningWin;
  beforeEach(() => { win = load(); });

  it('is accepted when a session is restored', () => {
    saveSession(win);
    expect(warns(win)).toBe(false);
  });

  it('is accepted when signing in, although that wipes localStorage first', () => {
    signIn(win);
    expect(warns(win)).toBe(false);
  });

  it('is accepted again after signing out and back in, without a reload', () => {
    signIn(win);
    win.localStorage.clear();
    signIn(win);
    expect(warns(win)).toBe(false);
  });

  it('is accepted on every later load', () => {
    signIn(win);
    const next = load(kept(win));
    saveSession(next);
    expect(warns(next)).toBe(false);
  });

  it('leaves the page about missing features working on every load', () => {
    expect(wouldShowMissingFeatures(win)).toBe(true);
    signIn(win);
    expect(wouldShowMissingFeatures(load(kept(win)))).toBe(true);
  });

  it("keeps the user's own acceptance", () => {
    const next = load({ [KEY]: 'true' });
    expect(next.localStorage.getItem(KEY)).toBe('true');
    saveSession(next);
    expect(next.localStorage.getItem(KEY)).toBe('true');
  });

  it('writes nothing until a session starts, and nothing for other keys', () => {
    win.localStorage.setItem('mx_theme', 'dark');
    win.Storage.prototype.setItem.call((win as unknown as Window).sessionStorage, 'mx_user_id', '@gail:example.org');
    expect(kept(win)).toEqual({ mx_theme: 'dark' });
  });

  it("saves the page's own values as before", () => {
    saveSession(win);
    expect(kept(win)).toEqual({
      mx_hs_url: 'https://matrix.example', mx_user_id: '@gail:example.org', mx_is_guest: 'false', [KEY]: LOFT_MARK,
    });
  });

  it('never breaks a sign-in when localStorage is full', () => {
    const full = new JSDOM('', { url: 'https://element.example/' }).window as unknown as WarningWin;
    const real = full.Storage.prototype.setItem;
    full.Storage.prototype.setItem = function (this: Storage, key: string, value: string): void {
      if (key === KEY) throw new Error('QuotaExceededError');
      real.call(this, key, value);
    };
    acceptElementsBrowserWarning(full);
    expect(() => saveSession(full)).not.toThrow();
    expect(full.localStorage.getItem('mx_user_id')).toBe('@gail:example.org');
  });

  it('does nothing on a page without localStorage', () => {
    const blank = new JSDOM('').window as unknown as WarningWin;
    expect(() => acceptElementsBrowserWarning(blank)).not.toThrow();
  });
});
