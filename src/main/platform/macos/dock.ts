import type { BrowserWindow, Menu, MenuItemConstructorOptions } from 'electron';
import type { TrayModel } from '../../tray/model';
import { menuText } from '../../tray/menu';
import type { TrayDeps } from '../../tray/types';

/** The part of Electron's `app` this needs. */
export interface DockApp {
  dock?: { setBadge(text: string): void; setMenu(menu: Menu): void };
  on(event: 'activate', cb: (event: unknown, hasVisibleWindows: boolean) => void): unknown;
}

/**
 * Loft in the Dock: how many messages are unread, the services on a right click, and the window
 * back on a click after it was closed.
 *
 * Do Not Disturb takes the count away along with the menu bar's dot, since both ask for
 * attention. The rail still shows it.
 *
 * Returns what to call when the model has changed, and when the icon is back after it was away.
 */
export function startDock(
  app: DockApp,
  deps: Pick<TrayDeps, 'onLaunchService' | 'onShowWindow'>,
  model: Pick<TrayModel, 'menuModel' | 'unreadTotal'>,
  buildMenu: (items: MenuItemConstructorOptions[]) => Menu,
): { refresh(): void; iconBack(): void } {
  // Clicking the Dock icon, or opening Loft again from Finder.
  app.on('activate', (_event, hasVisibleWindows) => { if (!hasVisibleWindows) deps.onShowWindow(); });

  let badge = '';
  let listed = '';
  const refresh = (): void => {
    const unread = model.unreadTotal();
    const text = unread > 0 ? String(unread) : '';
    if (text !== badge) app.dock?.setBadge(badge = text);

    const { running, available } = model.menuModel();
    const services = [...running, ...available].map((s) => ({
      id: s.id, label: menuText('unread' in s && s.unread ? `${s.label} •` : s.label),
    }));
    const names = JSON.stringify(services);
    if (names === listed) return;
    listed = names;
    // Showing one that is asleep starts it, so there is one action for all of them.
    app.dock?.setMenu(buildMenu(services.map((s) => ({
      label: s.label, click: () => deps.onLaunchService(s.id),
    }))));
  };
  refresh();
  return {
    refresh,
    // The new icon comes without the count, and macOS passes on only what differs from the last
    // one it was given.
    iconBack: () => {
      if (badge === '') return;
      app.dock?.setBadge('');
      app.dock?.setBadge(badge);
    },
  };
}

/** The part of Electron's `app` that shows and hides the icon. */
export interface DockIconApp {
  dock?: { show(): Promise<void>; hide(): void };
  isHidden(): boolean;
  on(event: 'browser-window-created', cb: (event: unknown, window: BrowserWindow) => void): unknown;
}

/** Electron ignores `dock.hide()` for a second after `dock.show()`, because macOS can otherwise
 *  leave a second icon behind. */
const REST = 1100;

/** The Dock makes the icon a few milliseconds after `dock.show()` says it is done, and forgets a
 *  count that reaches it before that. */
const SETTLE = 500;

/**
 * Keep Loft in the Dock while one of its windows is open, and only in the menu bar otherwise.
 *
 * Call pop-ups count as well. So does a minimized window, which is in the Dock itself, and Loft
 * hidden with Cmd+H, which is still among the open apps.
 */
export function watchDockIcon(
  app: DockIconApp, windows: () => BrowserWindow[], iconBack: () => void,
): void {
  let shown = true;
  let shownAt = 0;
  let timer: NodeJS.Timeout | undefined;

  const needed = (): boolean =>
    app.isHidden() || windows().some((w) => !w.isDestroyed() && (w.isVisible() || w.isMinimized()));
  const look = (): void => {
    clearTimeout(timer);
    if (needed()) {
      if (shown) return;
      shown = true;
      shownAt = Date.now();
      void app.dock?.show().then(() => setTimeout(iconBack, SETTLE));
    } else if (shown) {
      // Not at once either: a service that moves to another window closes one and opens the next.
      timer = setTimeout(() => {
        if (needed()) return;
        shown = false;
        app.dock?.hide();
      }, Math.max(200, shownAt + REST - Date.now()));
    }
  };

  // A new window is also looked at when nothing shows it: Loft can start without one on screen.
  app.on('browser-window-created', (_event, window) => {
    for (const event of ['show', 'hide', 'minimize', 'restore', 'closed'] as const) {
      window.on(event as 'show', look);
    }
    look();
  });
}
