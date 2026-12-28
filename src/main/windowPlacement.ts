import type { BrowserWindow } from 'electron';
import type { Bounds } from './config';
import { TITLEBAR_HEIGHT, type Rect } from './layout';

/** What Loft's windows have to know about the system they are on. */
export interface WindowPlace {
  /** Loft draws minimize and maximize buttons, so a window has those two states as well as
   *  shown and hidden to the tray. */
  buttons: boolean;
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

export function placeWindow(
  window: BrowserWindow,
  saved: Bounds | undefined,
  place: WindowPlace,
): Placement {
  if (!place.buttons) {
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
        // A screen can go while Loft is in the tray. Windows moves what is showing at that
        // moment and leaves hidden windows where they are.
        const now = window.getNormalBounds();
        const open = openingBounds(now, place.workAreas());
        if (open.x === undefined) {
          if (window.isMaximized()) { window.unmaximize(); maximize = true; }
          window.setSize(open.width, open.height);
          window.center();
        }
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

/**
 * Lay the window's views out again whenever its size changes.
 *
 * On Windows, maximizing on a scaled display settles on the final height just after the last
 * `resize` event, which would leave a line of bare window under the page. The window's own view
 * reports every change, that one included.
 */
export function watchSize(window: BrowserWindow, place: WindowPlace, relayout: () => void): void {
  if (!place.buttons) { window.on('resize', relayout); return; }
  window.contentView.on('bounds-changed', () => { if (!window.isDestroyed()) relayout(); });
}

/** Say when a window comes on screen and when it leaves it. */
export function watchOnScreen(
  window: BrowserWindow, place: WindowPlace, cb: (onScreen: boolean) => void,
): void {
  window.on('show', () => cb(true));
  window.on('hide', () => cb(false));
  if (!place.buttons) return;
  window.on('restore', () => cb(true));
  window.on('minimize', () => cb(false));
}

/** Tell the title bar to show the buttons, and which way round the maximize one is. The title
 *  bar also has to be told when it finishes loading, which `push` is for. */
export function windowButtons(
  window: BrowserWindow, place: WindowPlace, send: (state: { maximized: boolean }) => void,
): { push(): void } {
  if (!place.buttons) return { push: () => {} };
  window.on('maximize', () => send({ maximized: true }));
  window.on('unmaximize', () => send({ maximized: false }));
  return { push: () => send({ maximized: window.isMaximized() }) };
}
