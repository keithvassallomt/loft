import { describe, it, expect } from 'vitest';
import { homedir } from 'node:os';
import { join } from 'node:path';
import {
  dataHome, configHome, loftDataDir, iconsDir, partitionDir,
} from '../src/main/paths';
import { applicationsDir, autostartDir } from '../src/main/platform/linux/paths';

const xdg = { XDG_DATA_HOME: '/x/data', XDG_CONFIG_HOME: '/x/cfg', HOME: '/home/u' };
const noXdg = { HOME: '/home/u' } as NodeJS.ProcessEnv;

describe('paths', () => {
  it('honours XDG_DATA_HOME/XDG_CONFIG_HOME', () => {
    expect(dataHome(xdg)).toBe('/x/data');
    expect(configHome(xdg)).toBe('/x/cfg');
    expect(applicationsDir(xdg)).toBe('/x/data/applications');
    expect(loftDataDir(xdg)).toBe('/x/data/loft');
    expect(iconsDir(xdg)).toBe('/x/data/loft/icons');
    expect(partitionDir('whatsapp', xdg)).toBe('/x/data/loft/Partitions/whatsapp');
    expect(autostartDir(xdg)).toBe('/x/cfg/autostart');
  });

  it('falls back to ~/.local/share and ~/.config', () => {
    expect(dataHome(noXdg)).toBe('/home/u/.local/share');
    expect(configHome(noXdg)).toBe('/home/u/.config');
    expect(applicationsDir(noXdg)).toBe('/home/u/.local/share/applications');
    expect(autostartDir(noXdg)).toBe('/home/u/.config/autostart');
  });

  it('falls back to os.homedir() when HOME is also unset', () => {
    const env = {} as NodeJS.ProcessEnv;
    expect(dataHome(env)).toBe(join(homedir(), '.local', 'share'));
    expect(configHome(env)).toBe(join(homedir(), '.config'));
  });
});
