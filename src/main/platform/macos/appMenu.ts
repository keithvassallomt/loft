import type { MenuItemConstructorOptions } from 'electron';
import type { AppMenuActions } from '../types';

/**
 * The menus at the top of the screen.
 *
 * They are not only for show: on a Mac, Copy, Paste, Close Window and Quit are menu items, and
 * their shortcuts do nothing in an app without them. A page still gets every key first, so a
 * service that has its own use for one keeps it.
 */
export function appMenuTemplate(actions: AppMenuActions): MenuItemConstructorOptions[] {
  const separator: MenuItemConstructorOptions = { type: 'separator' };
  return [
    {
      label: 'Loft', // macOS puts the app's name here whatever this says
      submenu: [
        { role: 'about' },
        separator,
        { label: 'Settings…', accelerator: 'Cmd+,', click: () => actions.showSettings() },
        separator,
        { role: 'services' },
        separator,
        { role: 'hide' },
        { role: 'hideOthers' },
        { role: 'unhide' },
        separator,
        { role: 'quit' },
      ],
    },
    { role: 'fileMenu' },
    { role: 'editMenu' },
    {
      label: 'View',
      submenu: [
        { label: 'Reload', accelerator: 'Cmd+R', click: () => actions.reload() },
        separator,
        { label: 'Actual Size', accelerator: 'Cmd+0', click: () => actions.resetZoom() },
        { label: 'Zoom In', accelerator: 'Cmd+Plus', click: () => actions.zoom(+0.1) },
        // The same key without Shift, which is how most people press it.
        { label: 'Zoom In', accelerator: 'Cmd+=', visible: false, click: () => actions.zoom(+0.1) },
        { label: 'Zoom Out', accelerator: 'Cmd+-', click: () => actions.zoom(-0.1) },
        separator,
        { role: 'togglefullscreen' },
      ],
    },
    { role: 'windowMenu' },
  ];
}
