import type { BrowserWindow } from 'electron';

type Window = Pick<BrowserWindow,
  'getTitle' | 'getNativeWindowHandle' | 'isDestroyed' | 'isVisible' | 'minimize' | 'restore' | 'flashFrame'>;

export interface FrontDeps {
  windows(): Window[];
  /** The window Windows has in front, or undefined when there is no way to know. */
  front(): Promise<number | undefined>;
  wait(ms: number): Promise<void>;
}

/** Windows takes a moment to change windows, and has none in front meanwhile. */
const SETTLE = 100;

/**
 * Make sure a window that was just shown is in front.
 *
 * Windows lets a program come to the front only after the user did something with it. When a
 * connected app writes a message, the user is somewhere else: Loft would open behind their
 * window, and Electron would still call it focused, so Loft would announce no new messages. A
 * window that comes back from being minimized does get to the front.
 */
export function createFront(deps: FrontDeps): (title: string) => Promise<void> {
  const inFront = async (): Promise<boolean> => {
    const now = await deps.front();
    return now === undefined
      // Another of Loft's own is fine: Windows then lets Loft choose between them.
      || deps.windows().some((w) => !w.isDestroyed() && w.getNativeWindowHandle().readUInt32LE(0) === now);
  };

  const bring = async (title: string): Promise<void> => {
    const window = deps.windows().find((w) =>
      !w.isDestroyed() && (w.getTitle() === title || w.getTitle().startsWith(`${title} (`)));
    if (!window?.isVisible() || await inFront()) return;
    await deps.wait(SETTLE);
    if (await inFront() || window.isDestroyed() || !window.isVisible()) return;
    window.minimize();
    window.restore();
    await deps.wait(SETTLE);
    if (await inFront() || window.isDestroyed()) return;
    // Better in the taskbar, asking for attention, than behind another window and taken for read.
    window.minimize();
    window.flashFrame(true);
  };

  // One at a time, because opening a service can ask more than once.
  let last = Promise.resolve();
  return (title) => (last = last.then(() => bring(title)).catch((err) => {
    console.error(`Could not bring ${title} to the front:`, err);
  }));
}
