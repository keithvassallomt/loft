import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseArgs } from '../src/main/cli';

const read = (p: string) => readFileSync(resolve(__dirname, '..', p), 'utf8');

const FLATPAK = 'data/chat.loft.Loft.service';
const NATIVE = 'data/native/chat.loft.Loft.service';
const INSTALLED = 'share/dbus-1/services/chat.loft.Loft.service';

/** The program and arguments of a service file's Exec line. */
const exec = (path: string) => read(path).match(/^Exec=(.+)$/m)![1].split(' ');

describe('starting Loft over D-Bus', () => {
  it.each([FLATPAK, NATIVE])('%s starts Loft without showing anything', (path) => {
    expect(read(path)).toMatch(/^\[D-BUS Service\]\nName=chat\.loft\.Loft$/m);
    expect(parseArgs(exec(path))).toEqual({ service: undefined, verbose: false, minimized: true, quit: false });
  });

  it('names the program each package installs', () => {
    expect(read('chat.loft.Loft.yml')).toContain(`flatpak/loft-launcher.sh ${exec(FLATPAK)[0]}`);
    // electron-builder installs to /opt/<productName>/<package.json name>.
    const product = read('electron-builder.yml').match(/^productName: (\S+)$/m)![1];
    expect(exec(NATIVE)[0]).toBe(`/opt/${product}/${JSON.parse(read('package.json')).name}`);
  });

  it('is installed by the Flatpak, the deb and the rpm', () => {
    expect(read('chat.loft.Loft.yml')).toContain(`- install -Dm644 ${FLATPAK} /app/${INSTALLED}`);
    const builder = read('electron-builder.yml');
    for (const target of ['deb', 'rpm']) {
      expect(builder).toContain(`\n${target}:\n  fpm:\n    - ${NATIVE}=/usr/${INSTALLED}\n`);
    }
  });
});
