import type { Platform, PlatformBasics } from './types';
import { linuxBasics } from './linux/basics';
import { windowsBasics } from './windows/basics';

interface System {
  basics: PlatformBasics;
  /** Loads the system's folder, so it must not run until its code is wanted. */
  create(): Platform;
}

const linux: System = {
  basics: linuxBasics,
  // `require`, not an import at the top: an import would load the D-Bus library everywhere.
  create: () => (require('./linux') as typeof import('./linux')).createLinuxPlatform(),
};

const windows: System = {
  basics: windowsBasics,
  create: () => (require('./windows') as typeof import('./windows')).createWindowsPlatform(),
};

/**
 * Which system Loft is on. Decided here, once, and nowhere else: everything outside this
 * folder asks for "the tray" or "notifications" and never checks the system itself
 * (tests/platformBoundary.test.ts).
 */
const system: System = process.platform === 'win32' ? windows : linux;

export const basics: PlatformBasics = system.basics;

export function createPlatform(): Platform {
  return system.create();
}
