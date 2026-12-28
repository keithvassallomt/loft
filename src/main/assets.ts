import { join } from 'node:path';

/**
 * The files shipped with the app: `dist/assets`, next to `dist/main`.
 *
 * Import this rather than counting `..` from `__dirname`. A wrong count is silent: the tray
 * drew a transparent icon and its menu left the pictures out, with nothing in the log.
 */
export const assetsDir = join(__dirname, '..', 'assets');

/**
 * Loft's own programs, on systems that need one. In an installed Loft they are beside the
 * archive with the rest of the code, because a program can't be started from inside it.
 */
export const nativeDir = join(__dirname, '..', 'native').replace('app.asar', 'app.asar.unpacked');

/** The brand icons, and the coloured ones in `variants/`. */
export const bundledIconsDir = join(assetsDir, 'icons');
