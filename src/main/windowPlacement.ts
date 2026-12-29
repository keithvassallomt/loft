import type { BrowserWindow, BrowserWindowConstructorOptions } from 'electron';
import type { WindowButtonsState } from '../shared/windowButtons';
import type { Bounds } from './config';
import { TITLEBAR_HEIGHT, type Rect } from './layout';

/**
 * The buttons in the title bar, and who draws them.
 *
 * `close`: Loft draws ✕ and nothing else. `all`: Loft draws minimize, maximize and ✕.
 * `system`: the system puts its own on the left.
 */
export type WindowButtons = 'close' | 'all' | 'system';

/** What Loft's windows have to know about the system they are on. */
export interface WindowPlace {
  /** Anything but `close` means that a window can also be minimized or fill the screen, on top
   *  of being shown or hidden to the tray. */
  buttons: WindowButtons;
  /** The usable area of every screen, the main one first. Empty where the desktop places
   *  windows and a saved position means nothing. */
  workAreas(): Rect[];
}

/** One window's place on screen. */
export interface Placement {
  /** Bring the window up and to the front, wherever it went. */
  reveal(): void;
  /** Hide it to the tray. */
  putAway(): void;
  /** Can the user see it? A minimized window counts as put away, like one in the tray. */
  onScreen(): boolean;
  /** What to remember for next time, or undefined while the window has no useful answer. */
  bounds(): Bounds | undefined;
}

/** How much of the title bar has to be on a screen for the user to be able to drag it. */
const GRIP = { width: 100, height: 20 };

function canReach(b: { x: number; y: number; width: number }, area: Rect): boolean {
  const across = Math.min(b.x + b.width, area.x + area.width) - Math.max(b.x, area.x);
  const down = Math.min(b.y + TITLEBAR_HEIGHT, area.y + area.height) - Math.max(b.y, area.y);
  return across >= Math.min(GRIP.width, b.width) && down >= GRIP.height;
}

/**
 * Where to open a window. A saved position on a screen that has gone is dropped, so the window
 * opens on the main screen instead of out of reach, and no larger than that screen.
 */
export function openingBounds(saved: Bounds | undefined, workAreas: readonly Rect[]): Bounds {
  const { x, y, width, height } = saved ?? { width: 1100, height: 800 };
  if (x === undefined || y === undefined || workAreas.length === 0) return { x, y, width, height };
  if (workAreas.some((area) => canReach({ x, y, width }, area))) return { x, y, width, height };
  const [main] = workAreas;
  return { width: Math.min(width, main.width), height: Math.min(height, main.height) };
}

/** The part of a window's options that decides who draws its title bar. */
export function windowFrame(place: WindowPlace): BrowserWindowConstructorOptions {
  if (place.buttons !== 'system') return { frame: false };
  // The buttons are 14 pixels high, which this puts in the middle of Loft's title bar. The
  // title bar's stylesheet leaves room for them.
  return { titleBarStyle: 'hidden', trafficLightPosition: { x: 13, y: (TITLEBAR_HEIGHT - 14) / 2 } };
}

/** Bring back a hidden window whose screen has gone. The system moves the ones that are showing
 *  when that happens and leaves hidden ones where they are. */
function returnToScreen(window: BrowserWindow, now: Rect, place: WindowPlace): void {
  const open = openingBounds(now, place.workAreas());
  if (open.x !== undefined) return;
  window.setSize(open.width, open.height);
  window.center();
}

export function placeWindow(
  window: BrowserWindow,
  saved: Bounds | undefined,
  place: WindowPlace,
): Placement {
  if (place.buttons === 'system') return placeSystemWindow(window, place);
  if (place.buttons === 'close') {
    return {
      reveal: () => { window.show(); window.focus(); },
      putAway: () => window.hide(),
      onScreen: () => window.isVisible(),
      bounds: () => {
        const [width, height] = window.getSize();
        const [x, y] = window.getPosition();
        return { x, y, width, height };
      },
    };
  }

  // On a scaled display Windows reports a few pixels more than the window was given, and a size
  // saved like that would grow at every start. So take off what it added when it opened.
  const asked = openingBounds(saved, place.workAreas());
  const given = window.getNormalBounds();
  const added = {
    x: asked.x === undefined ? 0 : given.x - asked.x,
    y: asked.y === undefined ? 0 : given.y - asked.y,
    width: given.width - asked.width,
    height: given.height - asked.height,
  };

  // Maximizing a window also shows it, so a remembered one waits for the first reveal.
  let maximize = saved?.maximized === true;
  return {
    reveal: () => {
      if (window.isMinimized()) window.restore();
      else if (!window.isVisible()) {
        const now = window.getNormalBounds();
        if (window.isMaximized() && openingBounds(now, place.workAreas()).x === undefined) {
          window.unmaximize();
          maximize = true;
        }
        returnToScreen(window, now, place);
      }
      window.show();
      if (maximize) { maximize = false; window.maximize(); }
      window.focus();
    },
    putAway: () => {
      // Windows would leave the keyboard with the hidden window, and typing would go nowhere.
      // Losing the focus first hands it to the window underneath.
      if (window.isFocused()) window.blur();
      window.hide();
    },
    onScreen: () => window.isVisible() && !window.isMinimized(),
    bounds: () => {
      // A minimized window can't say whether it will come back maximized.
      if (window.isMinimized()) return undefined;
      const now = window.getNormalBounds();
      const b: Bounds = {
        x: now.x - added.x, y: now.y - added.y,
        width: now.width - added.width, height: now.height - added.height,
      };
      if (maximize || window.isMaximized()) b.maximized = true;
      return b;
    },
  };
}

/** The same for a Mac window. Its zoom button makes it fill the screen, as a space of its own. */
function placeSystemWindow(window: BrowserWindow, place: WindowPlace): Placement {
  let leaving = false;
  const hide = (): void => {
    window.hide();
    // Electron says so only when the window could be seen, and it may have been covered.
    window.emit('hide');
  };
  return {
    reveal: () => {
      leaving = false;
      if (window.isMinimized()) window.restore();
      else if (!window.isVisible()) returnToScreen(window, window.getBounds(), place);
      window.show();
      window.focus();
    },
    putAway: () => {
      if (!window.isFullScreen()) { hide(); return; }
      // Hiding it straight away would leave its black space behind with nothing in it.
      leaving = true;
      window.once('leave-full-screen', () => { if (leaving && !window.isDestroyed()) hide(); });
      window.setFullScreen(false);
    },
    onScreen: () => window.isVisible() && !window.isMinimized(),
    // The size from before it filled the screen is the one worth remembering, and it was saved
    // then. Electron's `getNormalBounds` can answer with an empty size here.
    bounds: () => (window.isFullScreen() ? undefined : window.getBounds()),
  };
}

/**
 * Lay the window's views out again whenever its size changes.
 *
 * On Windows, maximizing on a scaled display settles on the final height just after the last
 * `resize` event, which would leave a line of bare window under the page. The window's own view
 * reports every change, that one included.
 */
export function watchSize(window: BrowserWindow, place: WindowPlace, relayout: () => void): void {
  if (place.buttons === 'close') { window.on('resize', relayout); return; }
  window.contentView.on('bounds-changed', () => { if (!window.isDestroyed()) relayout(); });
}

/** Say when a window comes on screen and when it leaves it. */
export function watchOnScreen(
  window: BrowserWindow, place: WindowPlace, cb: (onScreen: boolean) => void,
): void {
  if (place.buttons === 'system') {
    // A Mac also says `hide` when other windows cover this one and `show` when they stop, so the
    // events only say when to look. One of them can still come from a window that is closing.
    const look = (): void => {
      if (!window.isDestroyed()) cb(window.isVisible() && !window.isMinimized());
    };
    window.on('show', look);
    window.on('hide', look);
    window.on('restore', look);
    window.on('minimize', look);
    return;
  }
  window.on('show', () => cb(true));
  window.on('hide', () => cb(false));
  if (place.buttons === 'close') return;
  window.on('restore', () => cb(true));
  window.on('minimize', () => cb(false));
}

/** Tell the title bar about its buttons, and again when they change. The title bar also has to
 *  be told when it finishes loading, which `push` is for. */
export function windowButtons(
  window: BrowserWindow, place: WindowPlace, send: (state: WindowButtonsState) => void,
): { push(): void } {
  switch (place.buttons) {
    case 'close':
      return { push: () => {} };
    case 'all':
      window.on('maximize', () => send({ kind: 'all', maximized: true }));
      window.on('unmaximize', () => send({ kind: 'all', maximized: false }));
      return { push: () => send({ kind: 'all', maximized: window.isMaximized() }) };
    case 'system':
      window.on('enter-full-screen', () => send({ kind: 'system', fullScreen: true }));
      window.on('leave-full-screen', () => send({ kind: 'system', fullScreen: false }));
      return { push: () => send({ kind: 'system', fullScreen: window.isFullScreen() }) };
  }
}
