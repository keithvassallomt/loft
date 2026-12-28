import type { Autostart } from '../types';
import type { Helper, StartupState } from './helper';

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

  const isEnabled = (): boolean => {
    const s = settings();
    return s.openAtLogin && s.executableWillLaunchAtLogin;
  };
  let last: boolean | undefined;

  return {
    isEnabled,
    async recheck() {
      const before = last;
      last = isEnabled();
      return before !== undefined && before !== last;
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

/**
 * Start at login, for Loft from the Microsoft Store. The entry is part of the package, and the
 * helper switches it on and off. Windows keeps the user's refusal and turns down every later
 * request itself, so asking again does no harm.
 *
 * Has to be read once (`recheck`) before `isEnabled()` can be believed.
 */
export function createStoreAutostart(helper: Pick<Helper, 'startup'>): Autostart {
  let state: StartupState | undefined;
  const ask = async (command: 'read' | 'enable' | 'disable'): Promise<boolean> => {
    const before = state;
    state = await helper.startup(command) ?? before;
    return state !== before;
  };
  return {
    isEnabled: () => state === 'enabled',
    async sync(enabled) { await ask(enabled ? 'enable' : 'disable'); },
    recheck: () => ask('read'),
    fix: () => 'windows',
    removeLegacy: () => [],
  };
}
