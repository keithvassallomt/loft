import { afterEach, describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { userInfo } from 'node:os';
import { join } from 'node:path';
import { socketPath } from '../src/main/platform/macos/messagingSocket';

const root = join(__dirname, '..');
const read = (path: string): string => readFileSync(join(root, path), 'utf8');
const rights = read('build/entitlements.mas.plist');
const settings = /^mas:\n((?: .+\n)+)/m.exec(read('electron-builder.yml'))![1];

describe('Loft from the Mac App Store', () => {
  afterEach(() => { delete (process as { mas?: boolean }).mas; });

  it('opens its socket in the folder that its rights name, outside the sandbox', () => {
    Object.defineProperty(process, 'mas', { value: true, configurable: true });
    const group = /application-groups<\/key>\s*<array>\s*<string>(.+)<\/string>/.exec(rights)![1];
    expect(socketPath()).toBe(join(userInfo().homedir, 'Library', 'Group Containers', group, 'connected-apps.sock'));
    expect(read('docs/connected-apps.md')).toContain(`~/Library/Group Containers/${group}`);
  });

  it('has a socket path that macOS accepts, for a long user name too', () => {
    Object.defineProperty(process, 'mas', { value: true, configurable: true });
    const rest = socketPath().slice(userInfo().homedir.length);
    expect(`/Users/${'x'.repeat(24)}${rest}`.length).toBeLessThanOrEqual(103);
  });

  it('may do in the sandbox what the services need', () => {
    for (const right of [
      'app-sandbox', 'network.client', 'network.server', 'device.camera', 'device.audio-input',
      'files.user-selected.read-write',
    ]) {
      expect(rights).toMatch(new RegExp(`<key>com\\.apple\\.security\\.${right.replaceAll('.', '\\.')}</key>\\s*<true/>`));
    }
  });

  it('names one team everywhere', () => {
    const team = /team-identifier<\/key>\s*<string>(\w+)</.exec(rights)![1];
    expect(rights).toContain(`<string>${team}.chat.loft.Loft</string>`);
    expect(settings).toContain(`ElectronTeamID: ${team}`);
  });

  it('gives a reason of its own for everything macOS could ask the user about', () => {
    const reasons = [...read('electron-builder.yml').matchAll(/^ {4}(NS\w+UsageDescription): (.+)$/gm)];
    expect(reasons.map((m) => m[1])).toEqual(expect.arrayContaining(['NSBluetoothAlwaysUsageDescription', 'NSCameraUsageDescription', 'NSMicrophoneUsageDescription']));
    for (const [, , reason] of reasons) expect(reason).toMatch(/^So that .+\.$/);
  });

  it('gives its helper programs nothing but Loft\'s own sandbox', () => {
    const keys = [...read('build/entitlements.mas.inherit.plist').matchAll(/<key>(.+)<\/key>/g)].map((m) => m[1]);
    expect(keys).toEqual([
      'com.apple.security.app-sandbox', 'com.apple.security.inherit', 'com.apple.security.cs.allow-jit',
    ]);
    expect(settings).toContain('hardenedRuntime: false');
  });
});
