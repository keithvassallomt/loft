#!/usr/bin/env node
/**
 * Build Loft's own native code for the system this runs on, into dist/native/: a program on
 * Windows (native/windows-helper), a module on a Mac (native/macos-focus). Linux needs none.
 *
 * Without the tools for it (Rust, or Apple's command line tools) it says so and carries on: Loft
 * then runs, but doesn't notice Do Not Disturb. `--required` makes that a failure, for a build
 * that is going to users.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { NtExecutable, NtExecutableResource, Resource } from 'resedit';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'dist', 'native');

if (process.platform === 'win32') buildForWindows();
else if (process.platform === 'darwin') buildForMac();

function notBuilt(why) {
  console.warn(`${why}, so Loft's native part was not built.`);
  process.exit(process.argv.includes('--required') ? 1 : 0);
}

function buildForWindows() {
  const source = join(ROOT, 'native', 'windows-helper');
  const built = join(source, 'target', 'release', 'loft-helper.exe');
  const target = join(OUT, 'loft-helper.exe');

  const cargo = spawnSync('cargo', ['build', '--release', '--locked'], { cwd: source, stdio: 'inherit' });
  if (cargo.error?.code === 'ENOENT') notBuilt('Rust is not installed (https://rustup.rs)');
  if (cargo.status !== 0) process.exit(cargo.status ?? 1);

  const program = withDetails(readFileSync(built));
  // Windows won't replace a program that is running, and a Loft that is open is running this one.
  if (existsSync(target) && readFileSync(target).equals(program)) return;
  mkdirSync(OUT, { recursive: true });
  try {
    writeFileSync(target, program);
  } catch (err) {
    if (err.code !== 'EBUSY' && err.code !== 'EPERM') throw err;
    console.error('The Windows helper is in use. Quit Loft and build again.');
    process.exit(1);
  }
}

/**
 * What Windows shows about a file, in Task Manager for instance. The product and the version are the
 * same as in Loft.exe, which electron-builder fills in.
 */
function withDetails(program) {
  const { version } = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
  const [major, minor, patch] = version.split('.').map(Number);
  const file = NtExecutable.from(program);
  const resources = NtExecutableResource.from(file);
  const details = Resource.VersionInfo.createEmpty();
  // Windows shows only one language, so everything has to be in the same.
  const english = 1033;
  details.setFileVersion(major, minor, patch, 0, english);
  details.setProductVersion(major, minor, patch, 0, english);
  details.setStringValues({ lang: english, codepage: 1200 }, {
    ProductName: 'Loft',
    FileDescription: 'Loft helper',
    CompanyName: 'Keith Vassallo',
    LegalCopyright: /^copyright: (.+)$/m.exec(readFileSync(join(ROOT, 'electron-builder.yml'), 'utf8'))[1],
  });
  details.outputToResourceEntries(resources.entries);
  resources.outputResource(file);
  return Buffer.from(file.generate());
}

function buildForMac() {
  // `clang++` is always there, but without the tools all it does is offer to install them.
  if (spawnSync('xcode-select', ['-p']).status !== 0) {
    notBuilt("Apple's command line tools are not installed (xcode-select --install)");
  }
  // Every Node comes with these. What is built with them works in Electron too.
  const headers = join(dirname(process.execPath), '..', 'include', 'node');
  if (!existsSync(join(headers, 'node_api.h'))) notBuilt(`This Node came without its headers (${headers})`);

  mkdirSync(OUT, { recursive: true });
  const clang = spawnSync('clang++', [
    '-std=c++17', '-O2', '-Wall', '-fobjc-arc', '-arch', 'arm64', '-mmacosx-version-min=15.0',
    '-bundle', '-undefined', 'dynamic_lookup', '-I', headers,
    '-framework', 'Foundation', '-framework', 'Intents', '-framework', 'UserNotifications',
    '-o', join(OUT, 'loft-focus.node'), join(ROOT, 'native', 'macos-focus', 'focus.mm'),
  ], { stdio: 'inherit' });
  if (clang.status !== 0) process.exit(clang.status ?? 1);
}
