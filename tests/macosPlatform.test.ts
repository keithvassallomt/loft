import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import type { BrowserWindow, MenuItemConstructorOptions } from 'electron';
import { macosBasics } from '../src/main/platform/macos/basics';
import { appMenuTemplate } from '../src/main/platform/macos/appMenu';
import { startDock, watchDockIcon, type DockApp } from '../src/main/platform/macos/dock';
import { drawTrayOverlay } from '../src/main/tray/draw';
import { TrayModel } from '../src/main/tray/model';

describe('Mac folders', () => {
  it('keeps settings and logins together, in the user\'s own Library', () => {
    const env = { HOME: '/Users/me' } as NodeJS.ProcessEnv;
    expect(macosBasics.dataHome(env)).toBe('/Users/me/Library/Application Support');
    expect(macosBasics.configHome(env)).toBe(macosBasics.dataHome(env));
  });
});

describe('Mac app menu', () => {
  const actions = () => ({ showSettings: vi.fn(), reload: vi.fn(), zoom: vi.fn(), resetZoom: vi.fn() });
  const items = (menus: MenuItemConstructorOptions[]): MenuItemConstructorOptions[] =>
    menus.flatMap((m) => (Array.isArray(m.submenu) ? m.submenu : [m]));

  it('has the menus that carry copy, paste, close and quit', () => {
    const roles = items(appMenuTemplate(actions())).map((i) => i.role).filter(Boolean);
    for (const role of ['quit', 'hide', 'fileMenu', 'editMenu', 'windowMenu', 'togglefullscreen']) {
      expect(roles).toContain(role);
    }
  });

  it('gives no two items the same shortcut', () => {
    const keys = items(appMenuTemplate(actions())).map((i) => i.accelerator).filter(Boolean);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('does what each item says', () => {
    const a = actions();
    const press = (key: string): void =>
      (items(appMenuTemplate(a)).find((i) => i.accelerator === key)!.click as () => void)();
    press('Cmd+,');
    expect(a.showSettings).toHaveBeenCalled();
    press('Cmd+R');
    expect(a.reload).toHaveBeenCalled();
    press('Cmd+Plus');
    press('Cmd+=');
    press('Cmd+-');
    expect(a.zoom.mock.calls).toEqual([[0.1], [0.1], [-0.1]]);
    press('Cmd+0');
    expect(a.resetZoom).toHaveBeenCalled();
  });
});

describe('Loft in the Dock', () => {
  function dock() {
    const model = new TrayModel();
    for (const [id, running] of [['slack', true], ['telegram', true], ['element', false]] as const) {
      model.addService({ id, displayName: id, segment: id, badge: 0, dnd: false, visible: false, running });
    }
    const setBadge = vi.fn();
    const menus: MenuItemConstructorOptions[][] = [];
    let activate: (event: unknown, visible: boolean) => void = () => {};
    const app: DockApp = {
      dock: { setBadge, setMenu: (menu) => { menus.push(menu as unknown as MenuItemConstructorOptions[]); } },
      on: (_event, cb) => { activate = cb; },
    };
    const deps = { onLaunchService: vi.fn(), onShowWindow: vi.fn() };
    const { refresh, iconBack } = startDock(app, deps, model, (items) => items as never);
    model.onChange = refresh;
    return { iconBack, model, setBadge, menus, deps, activate: (visible: boolean) => activate({}, visible) };
  }

  it('counts what is unread, without the services on Do Not Disturb', () => {
    const { model, setBadge } = dock();
    model.setBadge('slack', 3);
    model.setBadge('telegram', 2);
    model.setDnd('telegram', true);
    model.setGlobalDnd(true);
    model.setGlobalDnd(false);
    model.setBadge('slack', 0);
    expect(setBadge.mock.calls.map(([text]) => text)).toEqual(['3', '5', '3', '', '3', '']);
  });

  it('gives the count to an icon that has come back, as a change, since macOS drops a repeat', () => {
    const { model, setBadge, iconBack } = dock();
    iconBack();
    expect(setBadge).not.toHaveBeenCalled();
    model.setBadge('slack', 3);
    iconBack();
    expect(setBadge.mock.calls.map(([text]) => text)).toEqual(['3', '', '3']);
  });

  it('lists every service, and opens the one that is chosen', () => {
    const { model, menus, deps } = dock();
    expect(menus.at(-1)!.map((i) => i.label)).toEqual(['slack', 'telegram', 'element']);
    model.setBadge('telegram', 1);
    expect(menus.at(-1)!.map((i) => i.label)).toEqual(['slack', 'telegram •', 'element']);
    (menus.at(-1)![2].click as () => void)();
    expect(deps.onLaunchService).toHaveBeenCalledWith('element');
  });

  it('leaves the menu alone when only the count has changed', () => {
    const { model, menus } = dock();
    model.setBadge('slack', 1);
    const before = menus.length;
    model.setBadge('slack', 2);
    model.setVisible('slack', true);
    expect(menus).toHaveLength(before);
  });

  it('brings the window back on a click, unless there is one on screen already', () => {
    const { deps, activate } = dock();
    activate(true);
    expect(deps.onShowWindow).not.toHaveBeenCalled();
    activate(false);
    expect(deps.onShowWindow).toHaveBeenCalledOnce();
  });
});

describe('Loft\'s icon in the Dock', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  /** What Electron does: `hide` is ignored for a second after `show`. */
  function start() {
    const state = { hidden: false, icon: true, shownAt: -Infinity };
    const windows: Array<EventEmitter & { visible: boolean; minimized: boolean }> = [];
    const app = Object.assign(new EventEmitter(), {
      isHidden: () => state.hidden,
      dock: {
        show: () => { state.icon = true; state.shownAt = Date.now(); return Promise.resolve(); },
        hide: () => { if (Date.now() - state.shownAt >= 1000) state.icon = false; },
      },
    });
    const iconBack = vi.fn();
    watchDockIcon(app, () => windows as unknown as BrowserWindow[], iconBack);
    const open = (visible = true) => {
      const window = Object.assign(new EventEmitter(), {
        visible: false, minimized: false,
        isDestroyed: () => false,
        isVisible: () => window.visible,
        isMinimized: () => window.minimized,
      });
      windows.push(window);
      app.emit('browser-window-created', {}, window);
      if (visible) set(window, { visible: true }, 'show');
      return window;
    };
    const set = (window: ReturnType<typeof open>, to: Partial<{ visible: boolean; minimized: boolean }>, event: string) => {
      Object.assign(window, to);
      window.emit(event);
    };
    return { state, iconBack, open, set };
  }

  it('goes when the last window is closed, and comes back with it', async () => {
    const { state, iconBack, open, set } = start();
    const [main, call] = [open(), open()];
    set(main, { visible: false }, 'hide');
    vi.advanceTimersByTime(5000);
    expect(state.icon).toBe(true);
    set(call, { visible: false }, 'hide');
    vi.advanceTimersByTime(5000);
    expect(state.icon).toBe(false);
    expect(iconBack).not.toHaveBeenCalled();
    set(main, { visible: true }, 'show');
    expect(state.icon).toBe(true);
    await vi.advanceTimersByTimeAsync(1000);
    expect(iconBack).toHaveBeenCalledOnce();
  });

  it('stays while a window is minimized, or Loft is hidden with Cmd+H', () => {
    const { state, open, set } = start();
    const window = open();
    set(window, { visible: false, minimized: true }, 'minimize');
    vi.advanceTimersByTime(5000);
    expect(state.icon).toBe(true);
    set(window, { visible: true, minimized: false }, 'restore');
    state.hidden = true;
    set(window, { visible: false }, 'hide');
    vi.advanceTimersByTime(5000);
    expect(state.icon).toBe(true);
  });

  it('goes even when the window is closed right after it was opened', () => {
    const { state, open, set } = start();
    const window = open();
    set(window, { visible: false }, 'hide');
    vi.advanceTimersByTime(5000);
    set(window, { visible: true }, 'show');
    vi.advanceTimersByTime(100);
    set(window, { visible: false }, 'hide');
    vi.advanceTimersByTime(5000);
    expect(state.icon).toBe(false);
  });

  it('goes when Loft starts without a window on screen', () => {
    const { state, open } = start();
    open(false);
    vi.advanceTimersByTime(5000);
    expect(state.icon).toBe(false);
  });
});

describe('Mac menu bar icon', () => {
  it('marks it in the one colour macOS can tint', () => {
    const size = 36;
    for (const kind of ['unread', 'dnd'] as const) {
      const pixels = Buffer.alloc(size * size * 4);
      drawTrayOverlay(pixels, size, kind, [0, 0, 0]);
      const o = (27 * size + 27) * 4;
      expect([...pixels.subarray(o, o + 4)]).toEqual([0, 0, 0, 255]);
    }
  });
});
