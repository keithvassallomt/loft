import { Menu } from 'electron';
import { createNotifications } from '../../notifications';
import type { Platform } from '../types';
import { appMenuTemplate } from './appMenu';
import { startTray } from './tray';

/** macOS 15 and later, on Apple silicon. Notifications, Focus, start at login and Connected Apps
 *  are still to come (backlog.md). */
export function createMacosPlatform(): Platform {
  return {
    features: {
      windowButtons: 'system', placesWindows: true, trayStyles: false, launchers: false,
    },

    setAppMenu(actions) {
      Menu.setApplicationMenu(Menu.buildFromTemplate(appMenuTemplate(actions)));
    },

    // Showing a window also brings Loft to the front here, and a hidden one is in no switcher.
    windows: {
      focus: () => {},
      hide: () => {},
      setOpen: () => {},
      onForgotten: () => {},
    },

    autostart: {
      isEnabled: () => false,
      async sync(enabled) {
        if (enabled) console.warn('Loft does not start at login on macOS yet');
      },
      recheck: async () => false,
      fix: () => 'macos',
      // Loft was not on the Mac when each service had an entry of its own.
      removeLegacy: () => [],
    },

    // A Mac has no way to list a part of an app among the apps.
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
      connect: () => Promise.reject(new Error('Loft does not send notifications on macOS yet')),
      watchSystemDnd: () => ({ current: () => false, known: () => false, stop: () => {} }),
    }),

    startStatusLine: () => undefined,

    // macOS shows its own picker (see configureSession).
    askToShare: undefined,

    // Chromium follows the Mac's setting by itself, while Loft runs too.
    watchTheme: () => ({ stop: () => {} }),

    async startRemoteControl() {
      return { exportInstance: () => {}, unexportInstance: () => {}, announceMessagingEnabled: () => {} };
    },

    // At logout macOS quits each app the way the user would, so Loft's own way out covers it.
    onSessionEnd: () => {},
  };
}
