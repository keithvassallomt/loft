import type { Autostart } from '../types';

const ARGS = ['--minimized'];

/** The part of Electron's `app` this needs. */
export interface LoginItems {
  isPackaged: boolean;
  getLoginItemSettings(options: { args: string[] }): {
    openAtLogin: boolean;
    executableWillLaunchAtLogin: boolean;
  };
  setLoginItemSettings(settings: { openAtLogin: boolean; args: string[] }): void;
}

/**
 * Start at login, for Loft installed from its own installer: one entry under the user's `Run`
 * key.
 *
 * The user can also switch it off in Windows (Settings > Apps > Startup, or Task Manager).
 * Windows leaves the entry alone then and notes the refusal beside it, and writing the entry
 * again would wipe that note. So an entry that is already there is never written again: Loft
 * says it is blocked and where to allow it.
 */
export function createAutostart(app: LoginItems): Autostart {
  const settings = (): ReturnType<LoginItems['getLoginItemSettings']> =>
    app.getLoginItemSettings({ args: ARGS });

  return {
    isEnabled: () => {
      const s = settings();
      return s.openAtLogin && s.executableWillLaunchAtLogin;
    },
    async sync(enabled) {
      try {
        if (enabled === settings().openAtLogin) return;
        if (enabled && !app.isPackaged) {
          // A development run would leave a bare Electron window opening at every login.
          console.debug('Not starting at login: this is a development run');
          return;
        }
        app.setLoginItemSettings({ openAtLogin: enabled, args: ARGS });
      } catch (err) {
        console.error('Could not change whether Loft starts at login:', err);
      }
    },
    fix: () => 'windows',
    // Loft was not on Windows when each service had an entry of its own.
    removeLegacy: () => [],
  };
}
