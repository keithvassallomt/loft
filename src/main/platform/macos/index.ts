import { join } from 'node:path';
import { app, dialog, Menu, nativeImage, Notification, shell, systemPreferences } from 'electron';
import { nativeDir } from '../../assets';
import { createNotifications } from '../../notifications';
import type { RecordingDevice } from '../../session';
import type { Platform } from '../types';
import { appMenuTemplate } from './appMenu';
import { createAutostart } from './autostart';
import { createDeviceAccess } from './devices';
import { createFocus, type FocusModule } from './focus';
import { startMessagingSocket } from './messagingSocket';
import { createToasts } from './toasts';
import { startTray } from './tray';

/** How large Electron gets a notification's picture, in pixels. macOS draws it much smaller, and
 *  Electron keeps it for as long as the notification can be clicked. */
const PICTURE = 128;

async function explainRefusal(device: RecordingDevice): Promise<void> {
  const pane = device === 'camera' ? 'Camera' : 'Microphone';
  const { response } = await dialog.showMessageBox({
    message: `Loft isn't allowed to use the ${device}`,
    detail: `To use it in calls, turn Loft on in System Settings, under Privacy & Security → ${pane}.`,
    buttons: ['Open System Settings', 'Not Now'],
    defaultId: 0,
    cancelId: 1,
  });
  if (response === 0) {
    await shell.openExternal(`x-apple.systempreferences:com.apple.settings.PrivacySecurity.extension?Privacy_${pane}`);
  }
}

/** macOS 15 and later, on Apple silicon. */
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
    downloadEnding: app.isPackaged && !process.mas ? '.dmg' : undefined,

    setAppMenu(actions) {
      Menu.setApplicationMenu(Menu.buildFromTemplate(appMenuTemplate(actions)));
    },

    // Showing a window also brings Loft to the front here, even when another program asked for it
    // (tried on macOS 27.2). A hidden one is in no switcher.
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

    recording: {
      // What to share is asked by macOS, with a picker of its own (see configureSession).
      askForDevices: createDeviceAccess({
        status: (device) => systemPreferences.getMediaAccessStatus(device),
        ask: (device) => systemPreferences.askForMediaAccess(device),
        explain: (device) => { explainRefusal(device).catch((err) => console.error('Could not open System Settings:', err)); },
      }),
      leaveOutOwnSound: true,
    },

    // Chromium follows the Mac's setting by itself, while Loft runs too.
    watchTheme: () => ({ stop: () => {} }),

    // Connected Apps, and clicks on old notifications: requests from outside, which may be what
    // started Loft. The services have no objects of their own here, as only the Linux desktops'
    // panels use those.
    async startRemoteControl(deps, messaging) {
      try {
        await startMessagingSocket(messaging);
      } catch (err) {
        console.error('Connected Apps will not work, as Loft could not open its socket:', err);
      }
      toasts.onOldClick(deps.show);
      return { exportInstance: () => {}, unexportInstance: () => {}, announceMessagingEnabled: () => {} };
    },

    // At logout macOS quits each app the way the user would, so Loft's own way out covers it.
    onSessionEnd: () => {},
  };
}
