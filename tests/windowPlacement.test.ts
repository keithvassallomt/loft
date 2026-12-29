import { describe, it, expect } from 'vitest';
import type { BrowserWindow } from 'electron';
import type { WindowButtonsState } from '../src/shared/windowButtons';
import {
  openingBounds, placeWindow, watchOnScreen, watchSize, windowButtons, windowFrame,
} from '../src/main/windowPlacement';

const main = { x: 0, y: 0, width: 1920, height: 1040 };
const second = { x: 1920, y: 0, width: 2560, height: 1400 };

describe('openingBounds', () => {
  it('uses the default size for a window that has never been placed', () => {
    expect(openingBounds(undefined, [main])).toEqual({ width: 1100, height: 800 });
  });

  it('keeps a position on a screen that is still there', () => {
    const saved = { x: 2000, y: 50, width: 900, height: 700 };
    expect(openingBounds(saved, [main, second])).toEqual(saved);
  });

  it('drops a position on a screen that has gone, and fits the window to the main one', () => {
    expect(openingBounds({ x: 2000, y: 50, width: 2400, height: 1300 }, [main]))
      .toEqual({ width: 1920, height: 1040 });
  });

  it('counts a window as reachable only if enough of its title bar shows', () => {
    const at = (x: number, y: number) => openingBounds({ x, y, width: 900, height: 700 }, [main]).x;
    expect(at(1820, 0)).toBe(1820); // 100 pixels of it
    expect(at(1821, 0)).toBeUndefined();
    expect(at(0, 1020)).toBe(0); // half its height
    expect(at(0, 1021)).toBeUndefined();
    expect(at(-8, -8)).toBe(-8); // against the edge, as Windows puts it
    expect(at(0, -30)).toBeUndefined(); // the bottom is on screen, the title bar isn't
  });

  it('leaves the position alone where the desktop places windows', () => {
    const saved = { x: 9999, y: 9999, width: 900, height: 700 };
    expect(openingBounds(saved, [])).toEqual(saved);
  });
});

/** A window with the states Windows and macOS give one. */
function fakeWindow(over: { x?: number } = {}) {
  const calls: string[] = [];
  const listeners: Record<string, (() => void)[]> = {};
  const fire = (event: string): void => { for (const fn of listeners[event] ?? []) fn(); };
  const on = (event: string, fn: () => void): void => { (listeners[event] ??= []).push(fn); };
  const w = {
    calls, fire,
    emit: fire,
    shown: false, minimized: false, maximized: false, focused: false, fullScreen: false,
    normal: { x: over.x ?? 10, y: 20, width: 900, height: 700 },
    destroyed: false,
    isDestroyed: () => w.destroyed,
    on,
    once: (event: string, fn: () => void) => {
      const once = (): void => { listeners[event] = listeners[event].filter((l) => l !== once); fn(); };
      on(event, once);
    },
    contentView: { on: (event: string, fn: () => void) => on(`view ${event}`, fn) },
    isVisible: () => w.shown,
    isFocused: () => w.focused,
    blur: () => { calls.push('blur'); w.focused = false; },
    hide: () => { calls.push('hide'); w.shown = false; },
    isMinimized: () => w.minimized,
    isMaximized: () => w.maximized && !w.minimized,
    isFullScreen: () => w.fullScreen,
    // It only starts to: the system animates it, and says so when it is done.
    setFullScreen: (yes: boolean) => { calls.push(`full screen ${yes}`); },
    getNormalBounds: () => w.normal,
    getBounds: () => w.normal,
    getSize: () => [1, 2],
    getPosition: () => [3, 4],
    setSize: (width: number, height: number) => { calls.push(`size ${width}x${height}`); },
    center: () => { calls.push('center'); },
    show: () => { calls.push('show'); w.shown = true; },
    focus: () => { calls.push('focus'); },
    restore: () => { calls.push('restore'); w.minimized = false; },
    maximize: () => { calls.push('maximize'); w.maximized = true; w.shown = true; },
    unmaximize: () => { calls.push('unmaximize'); w.maximized = false; },
  };
  return w;
}
const asWindow = (w: ReturnType<typeof fakeWindow>): BrowserWindow => w as unknown as BrowserWindow;
const withButtons = { buttons: 'all', workAreas: () => [main] } as const;
const without = { buttons: 'close', workAreas: () => [] } as const;
const mac = { buttons: 'system', workAreas: () => [main] } as const;

describe('placeWindow', () => {
  it('without the buttons, only shows and focuses', () => {
    const w = fakeWindow();
    const p = placeWindow(asWindow(w), { width: 1, height: 1, maximized: true }, without);
    p.reveal();
    w.focused = true;
    p.putAway();
    expect(w.calls).toEqual(['show', 'focus', 'hide']);
    expect(p.bounds()).toEqual({ x: 3, y: 4, width: 1, height: 2 });
  });

  it('hands the keyboard to the next window when it goes to the tray', () => {
    const w = fakeWindow();
    const p = placeWindow(asWindow(w), undefined, withButtons);
    p.putAway(); // not the one in use, so there is nothing to hand over
    w.focused = true;
    p.putAway();
    expect(w.calls).toEqual(['hide', 'blur', 'hide']);
  });

  it('brings a minimized window back', () => {
    const w = fakeWindow();
    w.shown = w.minimized = true;
    const p = placeWindow(asWindow(w), undefined, withButtons);
    expect(p.onScreen()).toBe(false);
    p.reveal();
    expect(w.calls).toEqual(['restore', 'show', 'focus']);
    expect(p.onScreen()).toBe(true);
  });

  it('maximizes a remembered window when it is first shown, not while Loft starts in the tray', () => {
    const w = fakeWindow();
    const p = placeWindow(asWindow(w), { ...w.normal, maximized: true }, withButtons);
    expect(w.calls).toEqual([]);
    expect(p.bounds()).toEqual({ ...w.normal, maximized: true }); // still remembered if Loft quits now
    p.reveal();
    expect(w.calls).toEqual(['show', 'maximize', 'focus']);
    p.reveal();
    expect(w.calls.filter((c) => c === 'maximize')).toHaveLength(1);
  });

  it('saves the size it was given, not the larger one a scaled display reports', () => {
    const w = fakeWindow();
    const saved = { x: 10, y: 20, width: 896, height: 699 }; // Windows made it 900 by 700
    const p = placeWindow(asWindow(w), saved, withButtons);
    expect(p.bounds()).toEqual(saved);
    w.normal = { x: 15, y: 20, width: 1000, height: 700 }; // moved 5 and widened 100 by the user
    expect(p.bounds()).toEqual({ x: 15, y: 20, width: 996, height: 699 });
  });

  it('remembers the size a maximized window goes back to, and nothing about a minimized one', () => {
    const w = fakeWindow();
    const p = placeWindow(asWindow(w), w.normal, withButtons);
    expect(p.bounds()).toEqual(w.normal);
    w.maximized = true;
    expect(p.bounds()).toEqual({ ...w.normal, maximized: true });
    w.minimized = true;
    expect(p.bounds()).toBeUndefined();
  });

  it('brings back a window whose screen went while it was in the tray', () => {
    const w = fakeWindow({ x: 3000 });
    w.maximized = true;
    placeWindow(asWindow(w), undefined, withButtons).reveal();
    expect(w.calls).toEqual(['unmaximize', 'size 900x700', 'center', 'show', 'maximize', 'focus']);
  });
});

describe('placeWindow on a Mac', () => {
  it('leaves the frame to the system there, and has none anywhere else', () => {
    expect(windowFrame(without)).toEqual({ frame: false });
    expect(windowFrame(withButtons)).toEqual({ frame: false });
    expect(windowFrame(mac)).toMatchObject({ titleBarStyle: 'hidden' });
    expect(windowFrame(mac)).not.toHaveProperty('frame');
  });

  it('brings a minimized window back', () => {
    const w = fakeWindow();
    w.shown = w.minimized = true;
    const p = placeWindow(asWindow(w), undefined, mac);
    expect(p.onScreen()).toBe(false);
    p.reveal();
    expect(w.calls).toEqual(['restore', 'show', 'focus']);
  });

  it('leaves full screen before it hides', () => {
    const w = fakeWindow();
    w.shown = w.fullScreen = true;
    const p = placeWindow(asWindow(w), undefined, mac);
    p.putAway();
    expect(w.calls).toEqual(['full screen false']);
    w.fullScreen = false;
    w.fire('leave-full-screen');
    expect(w.calls).toEqual(['full screen false', 'hide']);
    // Leaving full screen on another day has nothing to do with hiding.
    p.reveal();
    w.fire('leave-full-screen');
    expect(w.calls.at(-1)).toBe('focus');
  });

  it('says that it is hidden, since nothing else does for a window that was covered', () => {
    const w = fakeWindow();
    w.shown = true;
    const seen: boolean[] = [];
    watchOnScreen(asWindow(w), mac, (on) => seen.push(on));
    placeWindow(asWindow(w), undefined, mac).putAway();
    expect(seen).toEqual([false]);
  });

  it('stays if the user wants it back while it is leaving full screen', () => {
    const w = fakeWindow();
    w.shown = w.fullScreen = true;
    const p = placeWindow(asWindow(w), undefined, mac);
    p.putAway();
    p.reveal();
    w.fire('leave-full-screen');
    expect(w.calls).not.toContain('hide');
  });

  it('remembers its size, except while it fills the screen', () => {
    const w = fakeWindow();
    const p = placeWindow(asWindow(w), undefined, mac);
    expect(p.bounds()).toEqual(w.normal);
    w.fullScreen = true;
    expect(p.bounds()).toBeUndefined();
  });

  it('brings back a window whose screen went while it was hidden', () => {
    const w = fakeWindow({ x: 3000 });
    placeWindow(asWindow(w), undefined, mac).reveal();
    expect(w.calls).toEqual(['size 900x700', 'center', 'show', 'focus']);
  });
});

describe('window state for the rest of Loft', () => {
  it('follows the size with the event that is right on each system, and never after closing', () => {
    let layouts = 0;
    const linux = fakeWindow();
    watchSize(asWindow(linux), without, () => { layouts += 1; });
    linux.fire('resize');
    expect(layouts).toBe(1);

    const windows = fakeWindow();
    watchSize(asWindow(windows), withButtons, () => { layouts += 1; });
    windows.fire('resize');
    expect(layouts).toBe(1);
    windows.fire('view bounds-changed');
    expect(layouts).toBe(2);
    windows.destroyed = true;
    windows.fire('view bounds-changed');
    expect(layouts).toBe(2);
  });

  it('counts minimizing as leaving the screen only where there is a button for it', () => {
    for (const [place, expected] of [
      [withButtons, [true, false, true, false]], [without, [true, false]],
    ] as const) {
      const w = fakeWindow();
      const seen: boolean[] = [];
      watchOnScreen(asWindow(w), place, (on) => seen.push(on));
      for (const event of ['show', 'minimize', 'restore', 'hide']) w.fire(event);
      expect(seen).toEqual(expected);
    }
  });

  it('looks for itself on a Mac, where a covered window also says that it is hidden', () => {
    const w = fakeWindow();
    const seen: boolean[] = [];
    watchOnScreen(asWindow(w), mac, (on) => seen.push(on));
    w.shown = true;
    w.fire('show');
    w.fire('hide'); // another window is in front of it
    w.minimized = true;
    w.fire('minimize');
    w.minimized = false;
    w.fire('restore');
    w.shown = false;
    w.fire('hide');
    expect(seen).toEqual([true, true, false, true, false]);
    w.destroyed = true;
    w.fire('hide'); // asking a window that has gone would throw
    expect(seen).toHaveLength(5);
  });

  it('tells the title bar about its buttons, and never where there is only the one', () => {
    const sent = (place: typeof mac | typeof withButtons | typeof without, events: string[]): WindowButtonsState[] => {
      const w = fakeWindow();
      const states: WindowButtonsState[] = [];
      windowButtons(asWindow(w), place, (s) => states.push(s)).push();
      for (const e of events) w.fire(e);
      return states;
    };
    expect(sent(without, ['maximize'])).toEqual([]);
    expect(sent(withButtons, ['maximize', 'unmaximize'])).toEqual([
      { kind: 'all', maximized: false }, { kind: 'all', maximized: true }, { kind: 'all', maximized: false },
    ]);
    expect(sent(mac, ['enter-full-screen', 'leave-full-screen'])).toEqual([
      { kind: 'system', fullScreen: false }, { kind: 'system', fullScreen: true }, { kind: 'system', fullScreen: false },
    ]);
  });
});
