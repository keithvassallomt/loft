import type { Autostart } from '../types';

/** The part of Electron's `app` this needs. */
export interface LoginItems {
  isPackaged: boolean;
  getLoginItemSettings(): {
    status: 'not-registered' | 'enabled' | 'requires-approval' | 'not-found';
  };
  setLoginItemSettings(settings: { openAtLogin: boolean }): void;
}

/**
 * Start at login. macOS starts the app itself, and passes nothing along that could say
 * `--minimized`, so `Platform.startedAtLogin` tells Loft instead.
 *
 * The user can take Loft off the list in System Settings (General > Login Items & Extensions), and
 * macOS keeps no trace of that: Loft gets the same answer as when it was never on it (checked on
 * macOS 27.2). So Loft adds itself only when the user asks for it in Loft. If it also did so at its
 * start, as on Linux, it would undo what they chose every time.
 */
export function createAutostart(app: LoginItems): Autostart {
  const status = (): string => app.getLoginItemSettings().status;
  const isEnabled = (): boolean => status() === 'enabled';
  let last: boolean | undefined;

  return {
    isEnabled,
    async recheck() {
      const before = last;
      last = isEnabled();
      return before !== undefined && before !== last;
    },
    async sync(enabled, asked) {
      try {
        // `requires-approval` is a refusal that macOS does remember, and that Loft can't undo.
        if (enabled ? !asked || status() === 'requires-approval' : status() !== 'enabled') return;
        if (!app.isPackaged) {
          // It would be Electron itself that opens at every login.
          console.debug('Not starting at login: this is a development run');
          return;
        }
        app.setLoginItemSettings({ openAtLogin: enabled });
      } catch (err) {
        console.error('Could not change whether Loft starts at login:', err);
      }
    },
    fix: () => 'macos',
    // Loft was not on the Mac when each service had an entry of its own.
    removeLegacy: () => [],
  };
}
