import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';

const main = resolve(__dirname, '..', 'src', 'main');
const platformDir = join(main, 'platform');

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    return e.isDirectory() ? sources(p) : p.endsWith('.ts') ? [p] : [];
  });
}

/** The code without its comments, which are free to mention Linux. */
const code = (file: string): string =>
  readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

const imports = (file: string): string[] =>
  [...code(file).matchAll(/(?:from|import|require\(|import\()\s*['"]([^'"]+)['"]/g)].map((m) => m[1]);

const shared = sources(main).filter((f) => !f.startsWith(platformDir + '/'));
const name = (f: string): string => relative(main, f);

describe('platform boundary', () => {
  it('finds the shared code', () => {
    expect(shared.map(name)).toContain('index.ts');
    expect(shared.length).toBeGreaterThan(30);
  });

  it('shared code never imports a system folder or its libraries', () => {
    const bad = shared.flatMap((f) => imports(f)
      .filter((i) => /platform\/(linux|windows|macos)\b/.test(i) || i === 'dbus-next')
      .map((i) => `${name(f)} -> ${i}`));
    expect(bad).toEqual([]);
  });

  it('shared code never works out the system for itself', () => {
    const bad = shared.filter((f) => /process\.platform|\bXDG_|FLATPAK_ID/.test(code(f))).map(name);
    expect(bad).toEqual([]);
  });

  it('choosing a system loads only its basics, not its folder', () => {
    // A plain import here would load the D-Bus library on every system.
    const top = [...code(join(platformDir, 'index.ts')).matchAll(/^import (?!type).*from '([^']+)'/gm)].map((m) => m[1]);
    expect(top).toEqual(['./linux/basics', './macos/basics', './windows/basics']);
    for (const system of ['linux', 'macos', 'windows']) {
      const own = imports(join(platformDir, system, 'basics.ts')).filter((i) => !i.startsWith('node:'));
      expect(own).toEqual(['../types']);
    }
  });

  it('one system never uses another, and only Linux uses D-Bus', () => {
    for (const [system, foreign] of [
      ['linux', /\/(windows|macos)\//], ['windows', /\/(linux|macos)\/|^dbus-next$/],
      ['macos', /\/(linux|windows)\/|^dbus-next$/],
    ] as const) {
      const bad = sources(join(platformDir, system)).filter((f) => imports(f).some((i) => foreign.test(i)));
      expect(bad.map(name)).toEqual([]);
    }
  });

  it('only assets.ts knows where the bundled files are', () => {
    const bad = sources(main).filter((f) => /__dirname[^;]*'assets'/.test(code(f))).map(name);
    expect(bad).toEqual(['assets.ts']);
  });
});
