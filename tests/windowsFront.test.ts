import { describe, it, expect, vi } from 'vitest';
import { createFront } from '../src/main/platform/windows/front';

const OTHER = 7;

/** One of Loft's windows. `rises` is whether Windows lets it to the front when it is restored. */
function setup(over: { front?: number | undefined; rises?: boolean; visible?: boolean; title?: string } = {}) {
  let front: number | undefined = 'front' in over ? over.front : OTHER;
  const window = (title: string, handle: number) => {
    const b = Buffer.alloc(8);
    b.writeUInt32LE(handle, 0);
    return {
      getTitle: () => title, getNativeWindowHandle: () => b,
      isDestroyed: () => false, isVisible: () => over.visible ?? true,
      minimize: vi.fn(), restore: vi.fn(() => { if (over.rises ?? true) front = handle; }), flashFrame: vi.fn(),
    };
  };
  const loft = window(over.title ?? 'Loft', 1);
  const slack = window('Slack', 2);
  const wait = vi.fn(async () => {});
  const bring = createFront({ windows: () => [slack, loft], front: async () => front, wait });
  return { loft, slack, bring, wait, setFront: (h: number) => { front = h; } };
}

describe('bringing a window to the front on Windows', () => {
  it('leaves a window alone that is there already, or when another of Loft\'s is', async () => {
    for (const front of [1, 2]) {
      const { loft, bring } = setup({ front });
      await bring('Loft');
      expect(loft.minimize).not.toHaveBeenCalled();
    }
  });

  it('leaves it alone when there is no way to know', async () => {
    const { loft, bring } = setup({ front: undefined });
    await bring('Loft');
    expect(loft.minimize).not.toHaveBeenCalled();
  });

  it('gives Windows a moment first', async () => {
    const { loft, bring, wait, setFront } = setup({ front: 0 });
    wait.mockImplementationOnce(async () => { setFront(1); });
    await bring('Loft');
    expect(loft.minimize).not.toHaveBeenCalled();
  });

  it('brings one from behind another program, whatever its unread count', async () => {
    const { loft, slack, bring } = setup({ title: 'Loft (3)' });
    await bring('Loft');
    expect(loft.minimize).toHaveBeenCalledTimes(1);
    expect(loft.restore).toHaveBeenCalledTimes(1);
    expect(loft.flashFrame).not.toHaveBeenCalled();
    expect(slack.minimize).not.toHaveBeenCalled();
  });

  it('asks for attention from the taskbar when Windows says no', async () => {
    const { loft, bring } = setup({ rises: false });
    await bring('Loft');
    expect(loft.minimize).toHaveBeenCalledTimes(2);
    expect(loft.flashFrame).toHaveBeenCalledWith(true);
  });

  it('does it once when asked twice', async () => {
    const { loft, bring } = setup();
    await Promise.all([bring('Loft'), bring('Loft')]);
    expect(loft.minimize).toHaveBeenCalledTimes(1);
  });

  it('leaves a hidden window hidden, and does nothing for one that is gone', async () => {
    const { loft, bring } = setup({ visible: false });
    await bring('Loft');
    await bring('Telegram');
    expect(loft.minimize).not.toHaveBeenCalled();
  });
});
