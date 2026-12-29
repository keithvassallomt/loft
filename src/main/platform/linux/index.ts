import { existsSync } from 'node:fs';
import { Menu } from 'electron';
import { assetsDir, bundledIconsDir } from '../../assets';
import { dataHome } from '../../paths';
import type { Platform } from '../types';
import { watchAppearance } from './appearance';
import { autostartFixFor, isAutostartEnabled, removeLegacyAutostart, syncAutostart } from './autostart';
import { startLoftDbusService } from './dbus/loftService';
import { ensureHubDesktopEntry, removeServiceLauncher, serviceLauncherPath, writeServiceLauncher } from './desktop';
import { startBackgroundStatus } from './gnome/backgroundStatus';
import { defaultHelperInstallDeps, ensureGnomeHelper } from './gnome/helperInstall';
import { registerSessionClient } from './gnome/sessionClient';
import { createShellHelperClient, type ShellHelperClient } from './gnome/shellHelper';
import { createKwinClient, type KwinClient } from './kde/kwin';
import { startNotifications } from './notifications';
import { createSignalShutdown } from './shutdown';
import { startTrayBackend } from './tray/backend';
import { isGnome, isKde, resolveTrayBackend } from './trayBackend';

/** Linux, with GNOME and KDE told apart in here and nowhere else. */
export function createLinuxPlatform(): Platform {
  const launcherOpts = { execPath: process.execPath, iconSourceDir: bundledIconsDir };

  // GNOME-only: bypasses focus-stealing prevention (FocusWindow/HideWindow) and
  // hides minimized Loft windows from alt-tab/overview/dock (SetLoftWindows).
  // The factory opens a session-bus connection synchronously and can throw if no
  // bus daemon exists at all (not just "helper absent"). Never let that crash
  // startup (Task 3 review finding).
  const gnome = isGnome(process.env);
  let helper: ShellHelperClient | undefined;
  if (gnome) {
    try {
      helper = createShellHelperClient();
    } catch (err) {
      console.error('Failed to create GNOME Shell helper client:', err);
    }
  }
  // KDE: KWin scripting bypasses focus-stealing prevention (the KDE analog of the
  // GNOME helper's FocusWindow/HideWindow). Only when not GNOME. Never let a missing
  // bus crash startup.
  const kde = !gnome && isKde(process.env);
  let kwin: KwinClient | undefined;
  if (kde) {
    try { kwin = createKwinClient(); }
    catch (err) { console.error('Failed to create KWin client:', err); }
  }

  return {
    // Close is hide, and the desktop's own keys and gestures do the rest.
    features: {
      windowButtons: 'close', placesWindows: false, trayStyles: true, launchers: true,
    },
    downloadEnding: undefined,

    // Loft's windows have no frame, so a menu bar would have nowhere to go.
    setAppMenu: () => Menu.setApplicationMenu(null),

    // Whichever WM integration is active (GNOME helper xor KWin xor nothing). Only one is
    // ever set; both are optional-chained + never-throw.
    windows: {
      focus: (title) => { void helper?.focusWindow(title); void kwin?.focusWindow(title); },
      hide: (title) => { void helper?.hideWindow(title); void kwin?.hideWindow(title); },
      setOpen: (titles) => { void helper?.setLoftWindows(titles); },
      // A shell restart, suspend/resume, or extension re-enable wipes the helper's key set.
      onForgotten: (cb) => { helper?.onHelperAppeared(cb); },
    },

    autostart: {
      isEnabled: () => isAutostartEnabled(),
      sync: (enabled) => syncAutostart(enabled, launcherOpts),
      recheck: async () => false,
      fix: () => autostartFixFor(),
      removeLegacy: (ids) => removeLegacyAutostart(ids),
    },
    // Loft's own entry says `--minimized`.
    startedAtLogin: () => false,

    launchers: {
      write: (inst) => writeServiceLauncher(inst, launcherOpts),
      remove: (inst) => removeServiceLauncher(inst),
      exists: (id) => existsSync(serviceLauncherPath(id)),
      ensureOwn: () => ensureHubDesktopEntry(launcherOpts),
    },

    // On GNOME, ensure the Shell helper is present. It's no longer bundled: we
    // install it from extensions.gnome.org on the user's OK (GNOME's own dialog
    // does the download+install+enable, loading it in-process, so no relogin). If
    // declined or GNOME Shell is unavailable, Loft falls back to the SNI tray.
    async prepareDesktop({ mayAsk }) {
      if (!gnome) return;
      await ensureGnomeHelper(
        defaultHelperInstallDeps({ dataHome: dataHome(), resourcesDir: assetsDir }), { mayAsk },
      );
    },

    // gnome-panel requires a live helper; force sni when the helper factory
    // was skipped (non-GNOME) or threw (Task 3 review finding) so
    // startTrayBackend never needs to dereference an absent helper.
    startTray(deps, preferred) {
      const backend = helper ? resolveTrayBackend(preferred, process.env) : 'sni';
      return startTrayBackend(deps, { backend, helper: helper! });
    },

    startNotifications: (deps) => startNotifications(deps),

    // GNOME Settings → Apps status line ("N services running" / "X: N unread"
    // via org.freedesktop.portal.Background). GNOME only: no equivalent on
    // other DEs.
    startStatusLine: (collect) => (gnome ? startBackgroundStatus({ collect }) : undefined),

    // The desktop's portal shows its own dialog, and a second one would only be in the way.
    recording: {},

    watchTheme: (onChange) => watchAppearance(onChange),

    startRemoteControl: (deps, messaging) => startLoftDbusService(deps, messaging),

    onSessionEnd(exit) {
      // Session-end, the RELIABLE path: let gnome-session tell us the logout is happening,
      // instead of racing the SIGTERM that follows it.
      //
      // By the time SIGTERM arrives it is already too late. systemd stops our scope, which
      // SIGTERMs us and our xdg-dbus-proxy together; the proxy exits in ~16ms, and Chromium
      // aborts the moment its D-Bus connection drops while we are alive. A harness modelling
      // that topology proved exiting-on-SIGTERM is not a fix but a coin flip: it never
      // survived a simultaneous bus death and won about two runs in five at the real gap.
      // The same app.exit(0) is reliably clean given ~940ms, so the fix is to buy budget, not
      // to shave microseconds. gnome-session's EndSession exchange completes before it stops
      // the app scopes, with the bus still healthy, and that is the budget. See gnome/sessionClient.ts.
      if (gnome) void registerSessionClient(exit);

      // Fallback for everything that is not GNOME, and for a SIGTERM that arrives without any
      // session-manager warning at all (kill, systemctl stop, a desktop with no such service).
      // Deliberately still does NOTHING but exit: any work here loses the race outright.
      const fastExit = createSignalShutdown({ exit });
      for (const sig of ['SIGTERM', 'SIGINT', 'SIGHUP'] as const) process.on(sig, fastExit);
    },
  };
}
