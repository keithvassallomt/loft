import { describe, it, expect, afterEach } from 'vitest';
import { mkdtempSync, rmSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  addInstance, adoptInstance, deleteRemovedPartitions, removeInstance, removePartitionData,
} from '../src/main/install';
import { getKind } from '../src/main/registry';
import { resolveInstance } from '../src/main/instances';
import { removeServiceLauncher } from '../src/main/platform/linux/desktop';
import type { LoftConfig } from '../src/main/config';

const wa = getKind('whatsapp')!;
const tmps: string[] = [];
function tmp(): string { const d = mkdtempSync(join(tmpdir(), 'loft-inst-')); tmps.push(d); return d; }
afterEach(() => { for (const d of tmps.splice(0)) rmSync(d, { recursive: true, force: true }); });

describe('install', () => {
  it('gives the first account the bare kind id, the brand icon, and no launcher', () => {
    const cfg: LoftConfig = { services: {} };
    const inst = addInstance(wa, cfg, { customUrl: 'https://x', iconSourceDir: tmp() });
    expect(inst.id).toBe('whatsapp');
    expect(cfg.services.whatsapp).toEqual({ kind: 'whatsapp', customUrl: 'https://x' });
    expect(inst.displayName).toBe('WhatsApp');
    expect(inst.icon).toBe('brand');
    expect(cfg.services.whatsapp.launcher).toBeUndefined();
  });

  it('gives the second account -2, a default name and the next unused variant', () => {
    const cfg: LoftConfig = { services: { whatsapp: { kind: 'whatsapp' } } };
    const inst = addInstance(wa, cfg, { variants: ['rose', 'sky'], iconSourceDir: tmp() });
    expect(inst.id).toBe('whatsapp-2');
    expect(inst.displayName).toBe('WhatsApp 2');
    expect(cfg.services['whatsapp-2'].icon).toBe('rose');
    // The name is NOT stored: it is the default, and deriving it keeps a future
    // registry rename propagating. The icon IS, because an auto-pick is not stable
    // as siblings come and go.
    expect(cfg.services['whatsapp-2'].name).toBeUndefined();
  });

  it('skips a variant a sibling already uses', () => {
    const cfg: LoftConfig = {
      services: { whatsapp: { kind: 'whatsapp' }, 'whatsapp-2': { kind: 'whatsapp', icon: 'rose' } },
    };
    const inst = addInstance(wa, cfg, { variants: ['rose', 'sky'], iconSourceDir: tmp() });
    expect(inst.id).toBe('whatsapp-3');
    expect(cfg.services['whatsapp-3'].icon).toBe('sky');
  });

  it('stores a name only when the default is taken', () => {
    const cfg: LoftConfig = { services: { whatsapp: { kind: 'whatsapp', name: 'WhatsApp 2' } } };
    const inst = addInstance(wa, cfg, { iconSourceDir: tmp() });
    expect(inst.displayName).toBe('WhatsApp 3');
    expect(cfg.services['whatsapp-2'].name).toBe('WhatsApp 3');
  });

  it('deploys the instance icon so the rail has something to draw', () => {
    const data = tmp();
    const src = tmp();
    writeFileSync(join(src, 'whatsapp.png'), 'BRAND');
    const cfg: LoftConfig = { services: {} };
    addInstance(wa, cfg, { iconSourceDir: src, env: { XDG_DATA_HOME: data } as NodeJS.ProcessEnv });
    expect(existsSync(join(data, 'loft', 'icons', 'whatsapp.png'))).toBe(true);
  });

  it('removeInstance drops the launcher, the deployed icon and the config entry', () => {
    const data = tmp();
    const env = { XDG_DATA_HOME: data } as NodeJS.ProcessEnv;
    const cfg: LoftConfig = { services: { 'whatsapp-2': { kind: 'whatsapp', launcher: true } } };
    const apps = join(data, 'applications');
    const icons = join(data, 'loft', 'icons');
    mkdirSync(apps, { recursive: true });
    mkdirSync(icons, { recursive: true });
    writeFileSync(join(apps, 'loft-whatsapp-2.desktop'), '[Desktop Entry]');
    writeFileSync(join(icons, 'whatsapp-2.png'), 'x');
    const part = join(data, 'loft', 'Partitions', 'whatsapp-2');
    mkdirSync(part, { recursive: true });

    removeInstance(resolveInstance('whatsapp-2', cfg)!, cfg, true, (i) => removeServiceLauncher(i, env), env);
    expect(cfg.services['whatsapp-2']).toBeUndefined();
    expect(existsSync(join(apps, 'loft-whatsapp-2.desktop'))).toBe(false);
    expect(existsSync(join(icons, 'whatsapp-2.png'))).toBe(false);
    // Chromium still has the session open, so the folder waits for the next start.
    expect(existsSync(part)).toBe(true);
    expect(cfg.deletePartitions).toEqual(['whatsapp-2']);
  });

  it('keeps the partition when the user does not ask to delete login data', () => {
    const data = tmp();
    const env = { XDG_DATA_HOME: data } as NodeJS.ProcessEnv;
    const cfg: LoftConfig = { services: { whatsapp: { kind: 'whatsapp' } } };
    const part = join(data, 'loft', 'Partitions', 'whatsapp');
    mkdirSync(part, { recursive: true });
    removeInstance(resolveInstance('whatsapp', cfg)!, cfg, false, (i) => removeServiceLauncher(i, env), env);
    expect(existsSync(part)).toBe(true);
    expect(cfg.deletePartitions).toBeUndefined();
  });
});

describe('login data of removed accounts', () => {
  const profile = (...ids: string[]) => {
    const data = tmp();
    const dirs = ids.map((id) => join(data, 'loft', 'Partitions', id));
    for (const d of dirs) mkdirSync(d, { recursive: true });
    return { env: { XDG_DATA_HOME: data } as NodeJS.ProcessEnv, dirs };
  };

  it('is deleted at the next start, and nothing else is', () => {
    const { env, dirs: [removed, kept] } = profile('whatsapp-2', 'whatsapp');
    const cfg: LoftConfig = { services: { whatsapp: {} }, deletePartitions: ['whatsapp-2'] };
    expect(deleteRemovedPartitions(cfg, true, env)).toBe(true);
    expect(existsSync(removed)).toBe(false);
    expect(existsSync(kept)).toBe(true);
    expect(cfg).toEqual({ services: { whatsapp: {} } });
  });

  it('is kept when the account was added again before then', () => {
    const cfg: LoftConfig = { services: {}, deletePartitions: ['whatsapp', 'slack'] };
    expect(addInstance(wa, cfg, { iconSourceDir: tmp() }).id).toBe('whatsapp');
    expect(cfg.deletePartitions).toEqual(['slack']);
    adoptInstance('slack', getKind('slack')!, cfg, { iconSourceDir: tmp() });
    expect(cfg.deletePartitions).toBeUndefined();
  });

  it('is never deleted on the word of a backup, which may be older than a new login', () => {
    const { env, dirs: [dir] } = profile('whatsapp');
    const cfg: LoftConfig = { services: {}, deletePartitions: ['whatsapp'] };
    expect(deleteRemovedPartitions(cfg, false, env)).toBe(true);
    expect(existsSync(dir)).toBe(true);
    expect(cfg.deletePartitions).toBeUndefined();
  });

  it('changes nothing when there is nothing to delete', () => {
    expect(deleteRemovedPartitions({ services: {} }, true, profile().env)).toBe(false);
  });
});

describe('adopting an existing partition', () => {
  it('keeps the id the partition is bound to', () => {
    // The whole point: addInstance would allocate `whatsapp` here — the lowest free id —
    // and hand the account a different, empty session.
    const cfg: LoftConfig = { services: {} };
    const inst = adoptInstance('whatsapp-2', wa, cfg, { iconSourceDir: tmp() });
    expect(inst.id).toBe('whatsapp-2');
    expect(cfg.services['whatsapp-2']).toEqual({ kind: 'whatsapp' });
    expect(cfg.services.whatsapp).toBeUndefined();
    expect(inst.displayName).toBe('WhatsApp 2');
  });

  it('looks exactly like a service added by hand', () => {
    const cfg: LoftConfig = { services: {} };
    adoptInstance('whatsapp', wa, cfg, { iconSourceDir: tmp() });
    const added: LoftConfig = { services: {} };
    addInstance(wa, added, { iconSourceDir: tmp() });
    expect(cfg.services).toEqual(added.services);
  });

  it('gives a second account of a kind its own colour', () => {
    const cfg: LoftConfig = { services: { whatsapp: { kind: 'whatsapp' } } };
    adoptInstance('whatsapp-2', wa, cfg, { variants: ['rose', 'sky'], iconSourceDir: tmp() });
    expect(cfg.services['whatsapp-2'].icon).toBe('rose');
  });

  it('records a recovered server address', () => {
    const cfg: LoftConfig = { services: {} };
    const talk = getKind('talk')!;
    adoptInstance('talk', talk, cfg, { customUrl: 'https://nc.example.com', iconSourceDir: tmp() });
    expect(cfg.services.talk.customUrl).toBe('https://nc.example.com');
  });
});
