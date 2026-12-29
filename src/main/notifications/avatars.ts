import { createHash } from 'node:crypto';
import { readdirSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { dataHome as defaultDataHome } from '../paths';

export const AVATAR_TTL_MS = 3_600_000;

/** A notification may show its picture again for as long as it exists. Windows keeps one for three days. */
export const AVATAR_KEEP_MS = 3 * 24 * 3_600_000;

const PREFIX = 'loft-avatar-';

export function avatarCacheDir(dataHome?: string): string {
  return join(dataHome || defaultDataHome(), 'loft', 'avatars');
}

/**
 * Takes all of a data URI, however long. JPEGs from the same encoder begin alike, so a part of it
 * can stand for several people, and one would get another's picture.
 */
export function avatarCacheKey(input: string): string {
  return createHash('sha1').update(input).digest('hex');
}

/**
 * Delete the pictures saved before a point in time (`Infinity` for all of them). Their names don't
 * say whose or which service's they are.
 */
export function deleteAvatars(savedBefore: number, cacheDir: string = avatarCacheDir()): void {
  let names: string[];
  try {
    names = readdirSync(cacheDir);
  } catch {
    return; // no picture was ever saved
  }
  for (const name of names) {
    if (!name.startsWith(PREFIX)) continue;
    const path = join(cacheDir, name);
    try {
      if (statSync(path).mtimeMs < savedBefore) rmSync(path, { force: true });
    } catch (err) {
      console.error('Could not delete a notification picture; trying again later:', err);
    }
  }
}

/** Decode a `data:[mime];base64,<data>` URI to bytes; null if not a base64 data URI with a comma. */
export function parseDataUri(uri: string): Buffer | null {
  if (!uri.startsWith('data:')) return null;
  const comma = uri.indexOf(',');
  if (comma < 0) return null;
  try {
    return Buffer.from(uri.slice(comma + 1), 'base64');
  } catch {
    return null;
  }
}

export function isFresh(mtimeMs: number, nowMs: number, ttlMs: number): boolean {
  return nowMs - mtimeMs < ttlMs;
}

export interface AvatarDeps {
  fetch(url: string): Promise<{ ok: boolean; status: number; arrayBuffer(): Promise<ArrayBuffer> }>;
  statMtimeMs(path: string): number | null;
  writeFile(path: string, data: Buffer): void;
  now(): number;
}

/** Resolve an icon reference to a cached local file path (or undefined). Port of notifications.rs. */
export async function resolveAvatar(
  icon: string | undefined,
  deps: AvatarDeps,
  cacheDir: string = avatarCacheDir(),
): Promise<string | undefined> {
  if (!icon) return undefined;

  const cachePath = join(cacheDir, `${PREFIX}${avatarCacheKey(icon)}`);
  const mtime = deps.statMtimeMs(cachePath);
  if (mtime !== null && isFresh(mtime, deps.now(), AVATAR_TTL_MS)) return cachePath;

  if (icon.startsWith('data:')) {
    const bytes = parseDataUri(icon);
    if (!bytes || bytes.length === 0) return undefined;
    deps.writeFile(cachePath, bytes);
    return cachePath;
  }

  if (icon.startsWith('http://') || icon.startsWith('https://')) {
    try {
      const res = await deps.fetch(icon);
      if (!res.ok) return undefined;
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length < 100) return undefined; // too small to be an image (parity with notifications.rs)
      deps.writeFile(cachePath, buf);
      return cachePath;
    } catch {
      return undefined;
    }
  }

  return undefined; // blob: / relative — resolved in-page before reaching main
}
