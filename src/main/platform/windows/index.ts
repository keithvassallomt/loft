import { app, BrowserWindow, Menu, Notification } from 'electron';
import { startMessagingServer } from '../../messagingServer';
import { createNotifications } from '../../notifications';
import { createScreenPicker } from '../../screenPicker';
import type { Platform } from '../types';
import { createAutostart, createStoreAutostart } from './autostart';
import { STORE_APP_ID } from './basics';
import { createFront } from './front';
import { createHelper } from './helper';
import { pipePath } from './messagingPipe';
import { createToasts, type Toasts } from './toasts';
import { startTray } from './tray';

/**
 * Who Loft is to Windows, which decides the name and picture on its notifications and what a
 * click on one of them starts. The second id is what Windows starts Loft by for such a click,
 * so it must never change, and the Store package has to name the same one.
 *
 * A development run is someone else. Electron adds a Start menu entry for whoever sends a
 * notification, and for a development run that entry starts a bare Electron.
 */
const LOFT = { appId: 'chat.loft.Loft', clickId: '{1EACF1C9-689E-453D-9B5D-17EF40A9B612}' };
const LOFT_DEV = { appId: 'chat.loft.Loft.dev', clickId: '{FA09F9BE-6DAD-4FBB-AD2A-AAE171099044}' };

/** Windows 11. */
export function createWindowsPlatform(): Platform {
  // Both have to be set before the first window opens, which this is.
  const me = app.isPackaged ? LOFT : LOFT_DEV;
  // The Store gives its apps an id of its own, and with any other one notifications stop working.
  // Electron has to be told it all the same: asked for the taskbar's list, it would make one up and
  // give that to the whole program.
  app.setAppUserModelId(process.windowsStore ? STORE_APP_ID : me.appId);
  app.setToastActivatorCLSID(me.clickId);

  const helper = createHelper();
  const autostart = process.windowsStore ? createStoreAutostart(helper) : createAutostart(app);
  const bringToFront = createFront({
    windows: () => BrowserWindow.getAllWindows(),
    front: () => helper.front(),
    wait: (ms) => new Promise((resolve) => { setTimeout(resolve, ms); }),
  });
  let toasts: Toasts | undefined;

  return {
    features: {
      windowButtons: 'all', placesWindows: true, trayStyles: false, launchers: false,
    },
    downloadEnding: app.isPackaged && !process.windowsStore ? '.exe' : undefined,

    // Loft's windows have no frame, so a menu bar would have nowhere to go.
    setAppMenu: () => Menu.setApplicationMenu(null),

    // Windows leaves a hidden window out of the taskbar and Alt+Tab by itself.
    windows: {
      focus: (title) => { void bringToFront(title); },
      hide: () => {},
      setOpen: () => {},
      onForgotten: () => {},
    },

    autostart,
    // Both kinds of entry say `--minimized`.
    startedAtLogin: () => false,

    // Windows apps don't add their own Start menu entries for parts of themselves, and the
    // installer makes Loft's.
    launchers: {
      write: () => {},
      remove: () => {},
      exists: () => false,
      ensureOwn: () => {},
    },

    async prepareDesktop() {
      helper.start();
      await autostart.recheck();
    },

    async startTray(deps) {
      return startTray(deps);
    },

    startNotifications: (deps) => createNotifications(deps, {
      connect: async () => (toasts = createToasts(Notification)),
      watchSystemDnd: (onChange) => {
        helper.onDnd(onChange);
        return { current: () => helper.dnd(), known: () => true, stop: () => helper.stop() };
      },
    }),

    startStatusLine: () => undefined,

    recording: { askToShare: createScreenPicker() },

    // Chromium follows the Windows setting by itself, while Loft runs too.
    watchTheme: () => ({ stop: () => {} }),

    // Connected Apps, and clicks on old notifications: requests from outside, which may be what
    // started Loft. The services have no objects of their own here, as only the Linux desktops'
    // panels use those.
    async startRemoteControl(deps, messaging) {
      try {
        await startMessagingServer(messaging, pipePath());
      } catch (err) {
        console.error('Connected Apps will not work, as Loft could not open its pipe:', err);
      }
      toasts?.onOldClick(deps.show);
      return { exportInstance: () => {}, unexportInstance: () => {}, announceMessagingEnabled: () => {} };
    },

    onSessionEnd(exit) {
      // Windows tells windows, not programs, and Loft's own exist whether they show or not.
      app.on('browser-window-created', (_event, window) => { window.on('session-end', exit); });
    },
  };
}
