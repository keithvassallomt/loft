/**
 * A stand-in for animation frames, for a page in a window that was never shown.
 *
 * Chromium gives such a page no frames at all, though its timers run. WhatsApp's chat list waits
 * on a frame before it redraws after a scroll, so without this a chat further down the list can
 * never be opened while Loft is in the tray (measured 2026-12-27; notes in
 * dev_local/connected_apps_spike/FINDINGS.md).
 *
 * It has to be installed before any page script runs. The page asks for the frame that matters
 * long before Loft needs it, and a frame asked of the real function can't be answered later.
 *
 * At rest it changes nothing: real frames run the callbacks, in order, as ever. Only while
 * something holds it does a timer run the callbacks that are still waiting.
 */
export interface FrameStandIn {
  /** Keep frames coming until the returned function is called. Holds can overlap. */
  hold(): () => void;
}

/** About 60 a second, which is what the page would get on screen. */
export const FRAME_MS = 16;

type FrameWindow = Pick<Window, 'requestAnimationFrame' | 'cancelAnimationFrame' | 'performance'>;

export function installFrameStandIn(win: FrameWindow): FrameStandIn {
  const real = win.requestAnimationFrame.bind(win);
  const realCancel = win.cancelAnimationFrame.bind(win);
  const waiting = new Map<number, { callback: FrameRequestCallback; handle: number }>();
  let lastId = 0;
  let holds = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const run = (id: number, time: number): void => {
    const entry = waiting.get(id);
    if (!entry) return;
    waiting.delete(id);
    realCancel(entry.handle);
    entry.callback(time);
  };

  const arm = (): void => {
    if (holds > 0 && timer === undefined && waiting.size > 0) timer = setTimeout(tick, FRAME_MS);
  };

  const tick = (): void => {
    timer = undefined;
    const now = win.performance.now();
    // A copy, because a callback usually asks for the next frame, which is not this one.
    for (const id of [...waiting.keys()]) {
      try {
        run(id, now);
      } catch (err) {
        // The page's own error. Report it as the browser would, and still run the others.
        setTimeout(() => { throw err; });
      }
    }
    arm();
  };

  win.requestAnimationFrame = (callback) => {
    const id = ++lastId;
    waiting.set(id, { callback, handle: real((time) => run(id, time)) });
    arm();
    return id;
  };
  win.cancelAnimationFrame = (id) => {
    const entry = waiting.get(id);
    if (!entry) return;
    waiting.delete(id);
    realCancel(entry.handle);
  };

  return {
    hold() {
      holds += 1;
      arm();
      let released = false;
      return () => {
        if (released) return;
        released = true;
        holds -= 1;
      };
    },
  };
}
