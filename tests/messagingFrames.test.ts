import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { installFrameStandIn, FRAME_MS } from '../src/preload/messaging/frames';

/** A window whose real frames arrive only when the test says so, like one never shown. */
function fakeWindow() {
  const real = new Map<number, FrameRequestCallback>();
  let n = 0;
  const win = {
    requestAnimationFrame: (cb: FrameRequestCallback) => { real.set(++n, cb); return n; },
    cancelAnimationFrame: (id: number) => { real.delete(id); },
    performance: { now: () => 5 } as Performance,
  };
  const frame = (): void => { const now = [...real.values()]; real.clear(); now.forEach((cb) => cb(1)); };
  return { win, frame, real };
}

describe('installFrameStandIn', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('changes nothing at rest: only real frames run callbacks', () => {
    const { win, frame } = fakeWindow();
    installFrameStandIn(win);
    const cb = vi.fn();
    win.requestAnimationFrame(cb);
    vi.advanceTimersByTime(1_000);
    expect(cb).not.toHaveBeenCalled();
    frame();
    expect(cb).toHaveBeenCalledExactlyOnceWith(1);
  });

  it('answers a frame asked for BEFORE the hold, which is the one a hidden page waits on', () => {
    const { win, frame } = fakeWindow();
    const frames = installFrameStandIn(win);
    const cb = vi.fn();
    win.requestAnimationFrame(cb);
    frames.hold();
    vi.advanceTimersByTime(FRAME_MS);
    frame(); // the real one must not run it a second time
    expect(cb).toHaveBeenCalledExactlyOnceWith(5);
  });

  it('keeps a chain of frames going until the last hold is released', () => {
    const { win } = fakeWindow();
    const frames = installFrameStandIn(win);
    let runs = 0;
    const loop = (): void => { runs += 1; win.requestAnimationFrame(loop); };
    win.requestAnimationFrame(loop);
    const a = frames.hold();
    const b = frames.hold();
    a(); a(); // releasing twice must not cancel somebody else's hold
    vi.advanceTimersByTime(FRAME_MS * 5);
    expect(runs).toBe(5);
    b();
    vi.advanceTimersByTime(FRAME_MS * 5);
    expect(runs).toBeLessThanOrEqual(6);
  });

  it('honours a cancel, and one callback that throws does not stop the rest', () => {
    const { win, real } = fakeWindow();
    const frames = installFrameStandIn(win);
    const cancelled = vi.fn(), after = vi.fn();
    win.requestAnimationFrame(() => { throw new Error('page bug'); });
    win.cancelAnimationFrame(win.requestAnimationFrame(cancelled));
    win.requestAnimationFrame(after);
    frames.hold();
    expect(() => vi.advanceTimersByTime(FRAME_MS + 1)).toThrow('page bug');
    expect(cancelled).not.toHaveBeenCalled();
    expect(after).toHaveBeenCalledOnce();
    expect(real.size).toBe(0);
  });
});
