import { app } from 'electron';
import { createNotifications } from '../../notifications';
import type { Platform } from '../types';
import { createAutostart } from './autostart';
import { startTray } from './tray';

/** Windows 11. Notifications, Do Not Disturb and Connected Apps are still to come (backlog.md). */
export function createWindowsPlatform(): Platform {
  return {
    features: {
      windowButtons: true, placesWindows: true, trayStyles: false, launchers: false, connectedApps: false,
    },

    // Nothing to add to what Electron does. Windows leaves a hidden window out of the taskbar
    // and Alt+Tab by itself, and every way of opening Loft (a click on its icon, starting it
    // again) also gives it the right to come to the front.
    windows: {
      focus: () => {},
      hide: () => {},
      setOpen: () => {},
      onForgotten: () => {},
    },

    autostart: createAutostart(app),

    // Windows apps don't add their own Start menu entries for parts of themselves, and the
    // installer makes Loft's.
    launchers: {
      write: () => {},
      remove: () => {},
      exists: () => false,
      ensureOwn: () => {},
    },

    async prepareDesktop() {},

    async startTray(deps) {
      return startTray(deps);
    },

    startNotifications: (deps) => createNotifications(deps, {
      connect: () => Promise.reject(new Error('Loft does not send notifications on Windows yet')),
      watchSystemDnd: () => ({ current: () => false, stop: () => {} }),
    }),

    startStatusLine: () => undefined,

    // Chromium follows the Windows setting by itself, while Loft runs too.
    watchTheme: () => ({ stop: () => {} }),

    async startRemoteControl() {
      return { exportInstance: () => {}, unexportInstance: () => {}, announceMessagingEnabled: () => {} };
    },

    onSessionEnd(exit) {
      // Windows tells windows, not programs, and Loft's own exist whether they show or not.
      app.on('browser-window-created', (_event, window) => { window.on('session-end', exit); });
    },
  };
}
