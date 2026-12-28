import { join } from 'node:path';
import { basics } from './platform';

type Env = NodeJS.ProcessEnv;

/** Where programs keep their data. Each system has its own rule (platform/<system>/basics.ts). */
export function dataHome(env: Env = process.env): string {
  return basics.dataHome(env);
}

/** Where programs keep their settings. */
export function configHome(env: Env = process.env): string {
  return basics.configHome(env);
}

export function loftDataDir(env: Env = process.env): string {
  return join(dataHome(env), 'loft');
}

export function iconsDir(env: Env = process.env): string {
  return join(loftDataDir(env), 'icons');
}

/** Per-bubble avatar PNGs, keyed by bubble id — the same shape as iconsDir. */
export function bubblesDir(env: Env = process.env): string {
  return join(loftDataDir(env), 'bubbles');
}

/** Where every `persist:<id>` session lives. One directory per INSTANCE, named by its id. */
export function partitionsRoot(env: Env = process.env): string {
  return join(loftDataDir(env), 'Partitions');
}

export function partitionDir(id: string, env: Env = process.env): string {
  return join(partitionsRoot(env), id);
}
