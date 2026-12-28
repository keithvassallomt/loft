import { describe, it, expect } from 'vitest';
import { buildHubState } from '../src/main/hubState';
import { KINDS } from '../src/main/registry';
import { listInstances } from '../src/main/instances';
import type { LoftConfig } from '../src/main/config';

const base = (config: LoftConfig) => ({
  instances: listInstances(config),
  kinds: KINDS,
  variants: { whatsapp: ['rose', 'sky'] },
  config,
  running: () => false,
  visible: () => false,
  badge: () => 0,
  trayBackend: 'auto' as const,
  autostartBlocked: false,
  autostartFix: 'native' as const,
  features: { trayStyles: true, launchers: true, connectedApps: true },
  iconEpoch: 0,
  connectedApps: { enabled: false, apps: [], pairing: null, pairingEnded: null },
});

describe('buildHubState', () => {
  it('lists installed accounts, not registry entries', () => {
    const config: LoftConfig = { services: { whatsapp: {}, 'whatsapp-2': { kind: 'whatsapp', name: 'Work' } } };
    const s = buildHubState(base(config));
    expect(s.services.map((x) => x.id)).toEqual(['whatsapp', 'whatsapp-2']);
    expect(s.services[1].displayName).toBe('Work');
    expect(s.services[1].kind).toBe('whatsapp');
  });

  it('counts instances per kind so the gallery knows Add from Add another', () => {
    const config: LoftConfig = { services: { whatsapp: {} } };
    const s = buildHubState(base(config));
    expect(s.kinds.find((k) => k.id === 'whatsapp')!.instanceCount).toBe(1);
    expect(s.kinds.find((k) => k.id === 'slack')!.instanceCount).toBe(0);
    expect(s.kinds).toHaveLength(KINDS.length);
  });

  it('hands each account its kind\'s variant list for the swatch row', () => {
    const s = buildHubState(base({ services: { whatsapp: {}, slack: {} } }));
    expect(s.services.find((x) => x.id === 'whatsapp')!.variants).toEqual(['rose', 'sky']);
    expect(s.services.find((x) => x.id === 'slack')!.variants).toEqual([]);
  });

  it('tells the hub whether a server is required and what the default is', () => {
    // The Add tile needs both: whether to block the Add button on an empty field, and the
    // real default URL to name in its hint rather than hardcoding one in the renderer.
    const s = buildHubState(base({ services: {} }));
    const el = s.kinds.find((x) => x.id === 'element')!;
    const talk = s.kinds.find((x) => x.id === 'talk')!;
    expect(el.serverRequired).toBe(false);
    expect(el.defaultUrl).toBe('https://app.element.io/');
    expect(talk.serverRequired).toBe(true);
  });

  it('reports the true badge even when the indicator is disabled', () => {
    const config: LoftConfig = { services: { whatsapp: { badgesEnabled: false } } };
    const s = buildHubState({ ...base(config), badge: (id) => (id === 'whatsapp' ? 5 : 0) });
    const wa = s.services.find((x) => x.id === 'whatsapp')!;
    expect(wa.badge).toBe(5);
    expect(wa.badgesEnabled).toBe(false);
  });

  it('derives running/visible/dnd/autoOpen/customUrl + globals', () => {
    const config: LoftConfig = {
      services: {
        telegram: { dnd: true, openOnStartup: true, customUrl: 'https://t' }, // legacy → 'login'
        slack: { autoOpen: 'launch' },
      },
    };
    const s = buildHubState({
      ...base(config), trayBackend: 'sni', autostartBlocked: true,
      running: (id) => id === 'telegram', visible: (id) => id === 'telegram',
    });
    const tg = s.services.find((x) => x.id === 'telegram')!;
    expect(tg).toMatchObject({ running: true, visible: true, dnd: true, autoOpen: 'login', customUrl: 'https://t' });
    expect(s.services.find((x) => x.id === 'slack')!.autoOpen).toBe('launch');
    expect(s.globals).toEqual({ features: base(config).features, trayBackend: 'sni', autostartBlocked: true, autostartFix: 'native', debug: false, iconEpoch: 0, connectedApps: base(config).connectedApps });
  });

  it('reports launcher as configured (absent means off)', () => {
    const config: LoftConfig = {
      services: { telegram: { launcher: true }, slack: {} },
    };
    const s = buildHubState(base(config));
    expect(s.services.find((x) => x.id === 'telegram')!.launcher).toBe(true);
    expect(s.services.find((x) => x.id === 'slack')!.launcher).toBe(false);
  });

  it('defaults badgesEnabled to true when unset', () => {
    const config: LoftConfig = { services: { slack: {} } };
    const s = buildHubState(base(config));
    expect(s.services.find((x) => x.id === 'slack')!.badgesEnabled).toBe(true);
  });

  it('surfaces autostartBlocked in globals', () => {
    const deps = base({ services: {} });
    expect(buildHubState({ ...deps, autostartBlocked: true }).globals.autostartBlocked).toBe(true);
    expect(buildHubState({ ...deps, autostartBlocked: false }).globals.autostartBlocked).toBe(false);
  });

  it('carries the remediation the warning should offer', () => {
    // The renderer picks its wording off this; main is the only place that knows both the
    // packaging and the desktop.
    const deps = { ...base({ services: {} }), autostartBlocked: true };
    expect(buildHubState({ ...deps, autostartFix: 'gnome' }).globals.autostartFix).toBe('gnome');
    expect(buildHubState({ ...deps, autostartFix: 'flatpak' }).globals.autostartFix).toBe('flatpak');
    expect(buildHubState({ ...deps, autostartFix: 'native' }).globals.autostartFix).toBe('native');
  });

  it('tells the settings page what this system has, and nothing more about it', () => {
    const features = { trayStyles: false, launchers: false, connectedApps: false, windowButtons: true };
    expect(buildHubState({ ...base({ services: {} }), features }).globals.features)
      .toEqual({ trayStyles: false, launchers: false, connectedApps: false });
  });
});
