import { join } from 'node:path';
import { app, Menu, nativeImage, Notification } from 'electron';
import { nativeDir } from '../../assets';
import { createNotifications } from '../../notifications';
import type { Platform } from '../types';
import { appMenuTemplate } from './appMenu';
import { createAutostart } from './autostart';
import { createFocus, type FocusModule } from './focus';
import { createToasts } from './toasts';
import { startTray } from './tray';

/** How large Electron gets a notification's picture, in pixels. macOS draws it much smaller, and
 *  Electron keeps it for as long as the notification can be clicked. */
const PICTURE = 128;

/** macOS 15 and later, on Apple silicon. Connected Apps are still to come (backlog.md). */
export function createMacosPlatform(): Platform {
  const toasts = createToasts(Notification, (path) => {
    const picture = nativeImage.createFromPath(path);
    return picture.getSize().width > PICTURE ? picture.resize({ width: PICTURE }) : picture;
  });
  // Says so when a click on a notification is what started Loft.
  app.once('ready', (_event, info) => { if (info?.identifier) toasts.startedBy(String(info.identifier)); });

  const focus = createFocus({
    // macOS stops a program that asks about Focus without having declared why, and a development
    // run is Electron's own app, which hasn't.
    load: () => (app.isPackaged ? require(join(nativeDir, 'loft-focus.node')) as FocusModule : undefined),
    setTimer: (fn, ms) => { const t = setTimeout(fn, ms); t.unref(); return t; },
    clearTimer: (t) => clearTimeout(t as NodeJS.Timeout),
  });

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

    autostart: createAutostart(app),
    startedAtLogin: () => app.getLoginItemSettings().wasOpenedAtLogin,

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
      connect: async () => toasts,
      watchSystemDnd: (onChange) => {
        focus.onChange(onChange);
        return { current: focus.on, known: focus.known, stop: focus.stop };
      },
      // Which apps a Focus lets through is the user's choice, and macOS doesn't tell.
      systemHoldsBack: true,
      begin() {
        toasts.begin().catch((err) => console.error('Clicks on older notifications will not work:', err));
        focus.start();
      },
    }),

    startStatusLine: () => undefined,

    // macOS shows its own picker (see configureSession).
    askToShare: undefined,

    // Chromium follows the Mac's setting by itself, while Loft runs too.
    watchTheme: () => ({ stop: () => {} }),

    // Until Connected Apps are here, this is only for clicks on notifications from before Loft was
    // started. One of those may be what started it.
    async startRemoteControl(deps) {
      toasts.onOldClick(deps.show);
      return { exportInstance: () => {}, unexportInstance: () => {}, announceMessagingEnabled: () => {} };
    },

    // At logout macOS quits each app the way the user would, so Loft's own way out covers it.
    onSessionEnd: () => {},
  };
}
