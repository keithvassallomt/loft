import { join } from 'node:path';
import { homedir } from 'node:os';
import type { PlatformBasics } from '../types';

const appData = (kind: string): string => join(homedir(), 'AppData', kind);
const localAppData = (env: NodeJS.ProcessEnv): string => env.LOCALAPPDATA || appData('Local');

/**
 * What Windows calls Loft's package from the Microsoft Store. The last part is worked out from the
 * publisher in electron-builder.yml, so it stays the same for good.
 */
export const STORE_PACKAGE = 'KeithVassallo.LoftChat_6yrb7p0jctzc8';

/** Who that Loft is to the taskbar and to notifications. */
export const STORE_APP_ID = `${STORE_PACKAGE}!Loft`;

/**
 * A Store app has folders of its own, which go when it is uninstalled. Windows would lead it there
 * from the usual ones too, but only Loft: another program that is given the path of a file finds
 * nothing, and the one that draws notifications needs their pictures. It would also show Loft what
 * a Loft from outside the Store has saved.
 */
const storeFolder = (env: NodeJS.ProcessEnv, kind: string): string =>
  join(localAppData(env), 'Packages', STORE_PACKAGE, kind);

/**
 * How to start a Loft from the Store, whatever its version: the program itself is in a folder with the
 * version in its name.
 */
export const storeCommand = (env: NodeJS.ProcessEnv = process.env): string =>
  join(localAppData(env), 'Microsoft', 'WindowsApps', STORE_PACKAGE, 'loft.exe');

/**
 * Logins and caches go in Local, which stays on this computer. Settings go in Roaming, which a
 * company network may copy between computers: fine for a settings file, and far too much for a
 * browser profile. A Store app's two folders differ in the same way: Windows leaves LocalCache out
 * of backups, and a WhatsApp login must never be on two computers.
 */
export const windowsBasics: PlatformBasics = {
  dataHome: (env) => (process.windowsStore ? storeFolder(env, 'LocalCache') : localAppData(env)),
  configHome: (env) => (process.windowsStore
    ? storeFolder(env, 'LocalState')
    : env.APPDATA || appData('Roaming')),
  // Chrome says this on Windows 11 too, on every kind of processor.
  userAgentSystem: 'Windows NT 10.0; Win64; x64',
  fileBusyCodes: ['EPERM', 'EACCES', 'EBUSY'],
};
