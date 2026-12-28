#!/usr/bin/env node
/**
 * Build native/windows-helper and put it in dist/native/, on Windows. Does nothing elsewhere,
 * so nobody needs Rust to work on Loft for Linux.
 *
 * Without Rust it says so and carries on: Loft then runs, but doesn't notice Do Not Disturb.
 * `--required` makes that a failure, for a build that is going to users.
 */
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

if (process.platform !== 'win32') process.exit(0);

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const source = join(ROOT, 'native', 'windows-helper');
const built = join(source, 'target', 'release', 'loft-helper.exe');
const target = join(ROOT, 'dist', 'native', 'loft-helper.exe');

const cargo = spawnSync('cargo', ['build', '--release', '--locked'], { cwd: source, stdio: 'inherit' });
if (cargo.error?.code === 'ENOENT') {
  console.warn('Rust is not installed (https://rustup.rs), so the Windows helper was not built.');
  process.exit(process.argv.includes('--required') ? 1 : 0);
}
if (cargo.status !== 0) process.exit(cargo.status ?? 1);

// Windows won't replace a program that is running, and a Loft that is open is running this one.
if (existsSync(target) && readFileSync(target).equals(readFileSync(built))) process.exit(0);
mkdirSync(dirname(target), { recursive: true });
try {
  copyFileSync(built, target);
} catch (err) {
  if (err.code !== 'EBUSY' && err.code !== 'EPERM') throw err;
  console.error('The Windows helper is in use. Quit Loft and build again.');
  process.exit(1);
}
