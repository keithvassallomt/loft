import type { Platform, PlatformBasics } from './types';
import { linuxBasics } from './linux/basics';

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

/**
 * Which system Loft is on. Decided here, once, and nowhere else: everything outside this
 * folder asks for "the tray" or "notifications" and never checks the system itself
 * (tests/platformBoundary.test.ts). Linux is the only one so far, so it is the answer
 * everywhere.
 */
const system: System = linux;

export const basics: PlatformBasics = system.basics;

export function createPlatform(): Platform {
  return system.create();
}
