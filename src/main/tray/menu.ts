import type { MenuItemConstructorOptions, NativeImage } from 'electron';
import type { MenuModel, TrayDeps } from './types';

/**
 * The tray menu on Windows and the Mac. The same items, in the same order, as the Linux one
 * (platform/linux/tray/dbusMenu.ts), so that Loft reads the same everywhere.
 */
export function trayMenuTemplate(
  model: MenuModel,
  deps: TrayDeps,
  icon: (id: string) => NativeImage | undefined,
): MenuItemConstructorOptions[] {
  const separator: MenuItemConstructorOptions = { type: 'separator' };
  return [
    { label: 'Show Window', click: () => deps.onShowWindow() },
    {
      label: 'Do Not Disturb', type: 'checkbox', checked: model.globalDnd,
      click: () => deps.onToggleGlobalDnd(!model.globalDnd),
    },
    separator,
    ...model.running.map((s): MenuItemConstructorOptions => ({
      label: menuText(s.unread ? `${s.label} •` : s.label),
      icon: icon(s.id),
      submenu: [
        { label: s.visible ? 'Hide' : 'Show', click: () => deps.onToggleService(s.id) },
        {
          label: 'Do Not Disturb', type: 'checkbox', checked: s.dnd,
          click: () => deps.onToggleDnd(s.id, !s.dnd),
        },
        { label: 'Quit', click: () => deps.onQuitService(s.id) },
      ],
    })),
    ...(model.available.length > 0 ? [separator] : []),
    ...model.available.map((s): MenuItemConstructorOptions => ({
      label: menuText(s.label), icon: icon(s.id), click: () => deps.onLaunchService(s.id),
    })),
    separator,
    { label: 'Settings…', click: () => deps.onShowHub() },
    { label: 'Quit Loft', click: () => deps.onQuit() },
  ];
}

/** A single & never shows in one of Electron's menus: it marks the letter after it. */
export const menuText = (label: string): string => label.replace(/&/g, '&&');
