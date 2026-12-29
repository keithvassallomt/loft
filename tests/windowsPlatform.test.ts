import { describe, it, expect, vi } from 'vitest';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { MenuItemConstructorOptions } from 'electron';
import { windowsBasics } from '../src/main/platform/windows/basics';
import { createAutostart, type LoginItems } from '../src/main/platform/windows/autostart';
import { trayIconSize } from '../src/main/platform/windows/tray';
import { drawTrayOverlay } from '../src/main/tray/draw';
import { trayMenuTemplate } from '../src/main/tray/menu';
import type { MenuModel, TrayDeps } from '../src/main/tray/types';

describe('Windows folders', () => {
  it('keeps logins on this computer and settings in the roaming folder', () => {
    const env = { LOCALAPPDATA: 'L', APPDATA: 'R' } as NodeJS.ProcessEnv;
    expect(windowsBasics.dataHome(env)).toBe('L');
    expect(windowsBasics.configHome(env)).toBe('R');
    expect(windowsBasics.dataHome({})).toBe(join(homedir(), 'AppData', 'Local'));
    expect(windowsBasics.configHome({})).toBe(join(homedir(), 'AppData', 'Roaming'));
  });
});

describe('start at login on Windows', () => {
  /** What Windows remembers: the entry, and whether the user switched it off. */
  function windows(over: { entry?: boolean; refused?: boolean; isPackaged?: boolean } = {}) {
    const state = { entry: over.entry ?? false, refused: over.refused ?? false };
    const set = vi.fn((s: { openAtLogin: boolean }) => { state.entry = s.openAtLogin; state.refused = false; });
    const app: LoginItems = {
      isPackaged: over.isPackaged ?? true,
      getLoginItemSettings: () => ({
        openAtLogin: state.entry, executableWillLaunchAtLogin: state.entry && !state.refused,
      }),
      setLoginItemSettings: set,
    };
    return { state, set, autostart: createAutostart(app) };
  }

  it('writes an entry that starts Loft in the tray, and removes it again', async () => {
    const { set, autostart } = windows();
    await autostart.sync(true, true);
    expect(set).toHaveBeenCalledWith({ openAtLogin: true, args: ['--minimized'] });
    expect(autostart.isEnabled()).toBe(true);
    await autostart.sync(false, true);
    expect(autostart.isEnabled()).toBe(false);
  });

  it('respects a user who switched it off in Windows, and says it is blocked', async () => {
    const { set, autostart } = windows({ entry: true, refused: true });
    await autostart.sync(true, true);
    expect(set).not.toHaveBeenCalled();
    expect(autostart.isEnabled()).toBe(false);
    expect(autostart.fix()).toBe('windows');
  });

  it('notices when the user allows it again in Windows', async () => {
    const { state, autostart } = windows({ entry: true, refused: true });
    expect(await autostart.recheck()).toBe(false);
    expect(await autostart.recheck()).toBe(false);
    state.refused = false;
    expect(await autostart.recheck()).toBe(true);
    expect(await autostart.recheck()).toBe(false);
  });

  it('writes nothing in a development run', async () => {
    const { set, autostart } = windows({ isPackaged: false });
    await autostart.sync(true, true);
    await autostart.sync(false, true);
    expect(set).not.toHaveBeenCalled();
  });

  it('never rejects', async () => {
    const app = { isPackaged: true, getLoginItemSettings: () => { throw new Error('no'); }, setLoginItemSettings: () => {} };
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
    await expect(createAutostart(app as LoginItems).sync(true)).resolves.toBeUndefined();
    quiet.mockRestore();
  });
});

describe('Windows tray icon', () => {
  /** A white square, as blue, green, red and alpha. */
  const white = (size: number): Buffer => Buffer.alloc(size * size * 4, 0xff);
  const pixel = (b: Buffer, size: number, x: number, y: number): number[] => {
    const o = (y * size + x) * 4;
    return [...b.subarray(o, o + 4)];
  };

  it('is drawn at the size Windows shows', () => {
    expect([1, 1.25, 1.5, 2].map(trayIconSize)).toEqual([16, 20, 24, 32]);
  });

  it('marks the bottom right corner and leaves the rest of the logo alone', () => {
    for (const size of [16, 24, 32]) {
      for (const [kind, colour] of [['unread', [0x24, 0x1b, 0xe0, 255]], ['dnd', [0x88, 0x88, 0x88, 255]]] as const) {
        const b = white(size);
        drawTrayOverlay(b, size, kind);
        const middle = Math.floor(size * 0.75);
        expect(pixel(b, size, middle, middle)).toEqual(colour);
        expect(pixel(b, size, 0, 0)).toEqual([255, 255, 255, 255]);
        expect(pixel(b, size, size - 1, 0)).toEqual([255, 255, 255, 255]);
        expect(pixel(b, size, 0, size - 1)).toEqual([255, 255, 255, 255]);
      }
    }
  });

  it('draws nothing when there is nothing to say', () => {
    const b = white(16);
    drawTrayOverlay(b, 16, 'none');
    expect(b.equals(white(16))).toBe(true);
  });

  it('never makes a colour brighter than its alpha, which Windows would show as a halo', () => {
    const b = Buffer.alloc(16 * 16 * 4);
    drawTrayOverlay(b, 16, 'unread');
    for (let o = 0; o < b.length; o += 4) {
      expect(Math.max(b[o], b[o + 1], b[o + 2])).toBeLessThanOrEqual(b[o + 3]);
    }
  });
});

describe('Windows tray menu', () => {
  const model: MenuModel = {
    globalDnd: false,
    running: [{ id: 'slack', label: 'R&D', segment: 'Slack', unread: true, dnd: true, visible: false }],
    available: [{ id: 'telegram', label: 'Telegram', segment: 'Telegram' }],
  };
  const deps = () => ({
    onToggleService: vi.fn(), onLaunchService: vi.fn(), onQuitService: vi.fn(), onToggleDnd: vi.fn(),
    onToggleGlobalDnd: vi.fn(), onShowWindow: vi.fn(), onShowHub: vi.fn(), onQuit: vi.fn(),
  });
  const build = (m: MenuModel, d: ReturnType<typeof deps>) =>
    trayMenuTemplate(m, d as unknown as TrayDeps, () => undefined);
  const labels = (items: MenuItemConstructorOptions[]) => items.map((i) => (i.type === 'separator' ? '-' : i.label));
  const click = (items: MenuItemConstructorOptions[], label: string): void =>
    (items.find((i) => i.label === label)!.click as () => void)();

  it('has the same items as the Linux menu', () => {
    const items = build(model, deps());
    expect(labels(items)).toEqual([
      'Show Window', 'Do Not Disturb', '-', 'R&&D •', '-', 'Telegram', '-', 'Settings…', 'Quit Loft',
    ]);
    expect(labels(items[3].submenu as MenuItemConstructorOptions[])).toEqual(['Show', 'Do Not Disturb', 'Quit']);
  });

  it('leaves out the section for sleeping services when there are none', () => {
    expect(labels(build({ ...model, available: [] }, deps()))).toEqual([
      'Show Window', 'Do Not Disturb', '-', 'R&&D •', '-', 'Settings…', 'Quit Loft',
    ]);
  });

  it('sends each click where it belongs', () => {
    const d = deps();
    const items = build(model, d);
    const service = items[3].submenu as MenuItemConstructorOptions[];
    click(items, 'Do Not Disturb');
    expect(d.onToggleGlobalDnd).toHaveBeenCalledWith(true);
    click(items, 'Telegram');
    expect(d.onLaunchService).toHaveBeenCalledWith('telegram');
    click(service, 'Show');
    expect(d.onToggleService).toHaveBeenCalledWith('slack');
    click(service, 'Do Not Disturb');
    expect(d.onToggleDnd).toHaveBeenCalledWith('slack', false);
    click(service, 'Quit');
    expect(d.onQuitService).toHaveBeenCalledWith('slack');
    click(items, 'Settings…');
    expect(d.onShowHub).toHaveBeenCalled();
    click(items, 'Quit Loft');
    expect(d.onQuit).toHaveBeenCalled();
  });
});
