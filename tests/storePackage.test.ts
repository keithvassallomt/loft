// @vitest-environment jsdom
import { afterEach, describe, it, expect } from 'vitest';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { STORE_APP_ID, STORE_PACKAGE, windowsBasics } from '../src/main/platform/windows/basics';

/**
 * The Microsoft Store package names things that Loft's code names as well. Nothing complains when
 * the two differ: start at login, a click on a notification or a login just stops working.
 */
const root = join(__dirname, '..');
const read = (path: string): string => readFileSync(join(root, path), 'utf8');
const settings = read('electron-builder.yml').split(/^appx:$/m)[1];
const setting = (name: string): string => new RegExp(`^  ${name}: (.+)$`, 'm').exec(settings)![1];
const manifest = new DOMParser().parseFromString(read(setting('customManifestPath')), 'text/xml');
const attr = (tag: string, name: string): string | null =>
  manifest.getElementsByTagName(tag)[0]?.getAttribute(name) ?? null;

/** How Windows gets the last part of a package's name from its publisher. */
function publisherId(publisher: string): string {
  const hash = createHash('sha256').update(Buffer.from(publisher, 'utf16le')).digest().subarray(0, 8);
  const bits = `${[...hash].map((b) => b.toString(2).padStart(8, '0')).join('')}0`;
  return bits.match(/.{5}/g)!.map((five) => '0123456789abcdefghjkmnpqrstvwxyz'[parseInt(five, 2)]).join('');
}

describe('the Microsoft Store package', () => {
  it('has a manifest that can be read', () => {
    expect(manifest.getElementsByTagName('parsererror')).toHaveLength(0);
  });

  it('is called what Loft thinks it is called', () => {
    // Microsoft's own, to check the sum.
    expect(publisherId('CN=Microsoft Corporation, O=Microsoft Corporation, L=Redmond, S=Washington, C=US'))
      .toBe('8wekyb3d8bbwe');
    expect(STORE_PACKAGE).toBe(`${setting('identityName')}_${publisherId(setting('publisher'))}`);
    expect(STORE_APP_ID).toBe(`${STORE_PACKAGE}!${setting('applicationId')}`);
  });

  it('has the startup entry that the helper switches, off to begin with and without a window', () => {
    const name = /STARTUP_TASK: &str = "(\w+)"/.exec(read('native/windows-helper/src/main.rs'))?.[1];
    expect(attr('desktop:StartupTask', 'TaskId')).toBe(name);
    expect(attr('desktop:StartupTask', 'Enabled')).toBe('false');
    expect(attr('desktop:Extension', 'uap10:Parameters')).toBe('--minimized');
  });

  it('starts Loft for a click on one of its notifications', () => {
    const id = /const LOFT = .*clickId: '\{([\w-]+)\}'/.exec(read('src/main/platform/windows/index.ts'))?.[1];
    expect(id).toBeTruthy();
    expect(attr('com:Class', 'Id')).toBe(id);
    expect(attr('desktop:ToastNotificationActivation', 'ToastActivatorCLSID')).toBe(id);
  });

  it('can be started as loft.exe', () => {
    expect(attr('uap5:ExecutionAlias', 'Alias')).toBe('loft.exe');
    expect(read('docs/connected-apps.md')).toContain('`loft.exe --minimized`');
  });

  it('brings every picture it names, so that none of electron-builder\'s samples get in', () => {
    const pictures = readdirSync(join(root, 'build', 'appx'));
    for (const name of ['StoreLogo', 'Square44x44Logo', 'Square150x150Logo', 'Wide310x150Logo']) {
      expect(pictures).toContain(`${name}.scale-200.png`);
    }
    for (const form of ['', '_altform-unplated', '_altform-lightunplated']) {
      expect(existsSync(join(root, 'build', 'appx', `Square44x44Logo.targetsize-32${form}.png`))).toBe(true);
    }
  });
});

describe('the folders of a Loft from the Microsoft Store', () => {
  afterEach(() => { delete (process as { windowsStore?: boolean }).windowsStore; });

  it('are the package\'s own, with the logins in the one that Windows does not back up', () => {
    const env = { LOCALAPPDATA: 'L', APPDATA: 'R' } as NodeJS.ProcessEnv;
    Object.defineProperty(process, 'windowsStore', { value: true, configurable: true });
    expect(windowsBasics.dataHome(env)).toBe(join('L', 'Packages', STORE_PACKAGE, 'LocalCache'));
    expect(windowsBasics.configHome(env)).toBe(join('L', 'Packages', STORE_PACKAGE, 'LocalState'));
  });
});
