import { join } from 'node:path';
import { homedir } from 'node:os';
import type { PlatformBasics } from '../types';

const appData = (kind: string): string => join(homedir(), 'AppData', kind);

/**
 * Logins and caches go in Local, which stays on this computer. Settings go in Roaming, which a
 * company network may copy between computers: fine for a settings file, and far too much for a
 * browser profile.
 */
export const windowsBasics: PlatformBasics = {
  dataHome: (env) => env.LOCALAPPDATA || appData('Local'),
  configHome: (env) => env.APPDATA || appData('Roaming'),
  // Chrome says this on Windows 11 too, on every kind of processor.
  userAgentSystem: 'Windows NT 10.0; Win64; x64',
  fileBusyCodes: ['EPERM', 'EACCES', 'EBUSY'],
};
