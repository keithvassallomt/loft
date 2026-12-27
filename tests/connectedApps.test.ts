import { describe, it, expect, vi } from 'vitest';
import {
  createConnectedApps, sanitizeConnectedApps, cleanAppName, hashToken,
  CODE_LIFETIME_MS, MAX_WRONG_TRIES, type ConnectedAppsConfig,
} from '../src/main/connectedApps';
import { parseConfig } from '../src/main/config';

function setup(initial?: ConnectedAppsConfig) {
  const config: { connectedApps?: ConnectedAppsConfig } = initial ? { connectedApps: initial } : {};
  let clock = 1_000_000;
  const timers: { fn: () => void; live: boolean }[] = [];
  const save = vi.fn();
  const onChange = vi.fn();
  const onEnabledChange = vi.fn();
  const apps = createConnectedApps({
    config, save, onChange, onEnabledChange,
    now: () => clock,
    setTimer: (fn) => { const t = { fn, live: true }; timers.push(t); return t; },
    clearTimer: (h) => { (h as { live: boolean }).live = false; },
  });
  return {
    apps, config, save, onChange, onEnabledChange,
    advance: (ms: number) => { clock += ms; },
    fireTimers: () => { for (const t of timers) if (t.live) { t.live = false; t.fn(); } },
    liveTimers: () => timers.filter((t) => t.live).length,
    code: () => apps.state().pairing!.code,
  };
}

const wrong = (code: string): string => (code === '000000' ? '000001' : '000000');

function pairOne(s: ReturnType<typeof setup>, name = 'Ari'): string {
  s.apps.startPairing();
  const res = s.apps.pair(s.code(), name);
  if (!res.ok) throw new Error('pairing failed');
  return res.token;
}

describe('the switch', () => {
  it('is off until it is turned on, and announces the change once', () => {
    const s = setup();
    expect(s.apps.isEnabled()).toBe(false);
    s.apps.setEnabled(true);
    s.apps.setEnabled(true);
    expect(s.apps.isEnabled()).toBe(true);
    expect(s.onEnabledChange.mock.calls).toEqual([[true]]);
    expect(s.save).toHaveBeenCalledTimes(1);
  });

  it('leaves nothing behind in the config when turned off with no apps', () => {
    const s = setup({ enabled: true });
    s.apps.setEnabled(false);
    expect(s.config).toEqual({});
  });

  it('keeps the pairings, but takes down a code on show', () => {
    const s = setup({ enabled: true });
    const token = pairOne(s);
    s.apps.startPairing();
    const code = s.code();
    s.apps.setEnabled(false);
    expect(s.apps.state().pairing).toBeNull();
    s.apps.setEnabled(true);
    expect(s.apps.pair(code, 'Late')).toEqual({ ok: false, reason: 'bad-code' });
    expect(s.apps.authorize(token)?.name).toBe('Ari');
  });
});

describe('pairing', () => {
  it('shows no code while the switch is off, and refuses to pair', () => {
    const s = setup();
    s.apps.startPairing();
    expect(s.apps.state().pairing).toBeNull();
    expect(s.apps.pair('123456', 'Ari')).toEqual({ ok: false, reason: 'disabled' });
  });

  it('shows six digits, and trades them once for a token', () => {
    const s = setup({ enabled: true });
    s.apps.startPairing();
    const code = s.code();
    expect(code).toMatch(/^\d{6}$/);
    const res = s.apps.pair(code, 'Ari');
    expect(res.ok).toBe(true);
    expect(s.apps.state().pairing).toBeNull();
    expect(s.apps.state().pairingEnded).toBeNull();
    expect(s.apps.pair(code, 'Someone else')).toEqual({ ok: false, reason: 'bad-code' });
    expect(s.apps.state().apps.map((a) => a.name)).toEqual(['Ari']);
    expect(s.liveTimers()).toBe(0);
  });

  it('accepts the code spaced the way the settings page shows it', () => {
    const s = setup({ enabled: true });
    s.apps.startPairing();
    const code = s.code();
    expect(s.apps.pair(`${code.slice(0, 3)} ${code.slice(3)}`, 'Ari').ok).toBe(true);
  });

  it('keeps only a hash of the token, and never shows the page even that', () => {
    const s = setup({ enabled: true });
    const token = pairOne(s);
    expect(token.length).toBeGreaterThanOrEqual(43); // 256 bits
    expect(JSON.stringify(s.config)).not.toContain(token);
    expect(s.config.connectedApps!.apps![0].tokenHash).toBe(hashToken(token));
    expect(JSON.stringify(s.apps.state())).not.toContain(hashToken(token));
  });

  it('dies after two minutes', () => {
    const s = setup({ enabled: true });
    s.apps.startPairing();
    const code = s.code();
    s.onChange.mockClear();
    s.advance(CODE_LIFETIME_MS);
    s.fireTimers();
    expect(s.onChange).toHaveBeenCalledTimes(1);
    expect(s.apps.state()).toMatchObject({ pairing: null, pairingEnded: 'expired' });
    expect(s.apps.pair(code, 'Ari')).toEqual({ ok: false, reason: 'bad-code' });
  });

  it('dies on time even when a suspend has held its timer back', () => {
    const s = setup({ enabled: true });
    s.apps.startPairing();
    const code = s.code();
    s.onChange.mockClear();
    s.advance(CODE_LIFETIME_MS);
    expect(s.apps.pair(code, 'Ari')).toEqual({ ok: false, reason: 'bad-code' });
    expect(s.onChange).toHaveBeenCalledTimes(1); // or the page would go on showing it
  });

  it('dies on the fifth wrong try, right code or not', () => {
    const s = setup({ enabled: true });
    s.apps.startPairing();
    const code = s.code();
    for (let i = 1; i < MAX_WRONG_TRIES; i++) s.apps.pair(wrong(code), 'X');
    expect(s.apps.state().pairing).not.toBeNull();
    s.apps.pair(wrong(code), 'X');
    expect(s.apps.state()).toMatchObject({ pairing: null, pairingEnded: 'too-many-tries' });
    expect(s.apps.pair(code, 'Ari')).toEqual({ ok: false, reason: 'bad-code' });
  });

  it('starts the count again with each new code', () => {
    const s = setup({ enabled: true });
    s.apps.startPairing();
    for (let i = 1; i < MAX_WRONG_TRIES; i++) s.apps.pair(wrong(s.code()), 'X');
    s.apps.startPairing();
    s.apps.pair(wrong(s.code()), 'X');
    expect(s.apps.state().pairing).not.toBeNull();
    expect(s.liveTimers()).toBe(1);
  });

  it('keeps two apps of the same name apart', () => {
    const s = setup({ enabled: true });
    const first = pairOne(s);
    const second = pairOne(s);
    expect(first).not.toBe(second);
    const [a, b] = s.apps.state().apps;
    s.apps.removeApp(a.id);
    expect(s.apps.authorize(first)).toBeNull();
    expect(s.apps.authorize(second)?.id).toBe(b.id);
  });
});

describe('tokens', () => {
  it('turns away an unknown or empty one', () => {
    const s = setup({ enabled: true });
    pairOne(s);
    expect(s.apps.authorize('')).toBeNull();
    expect(s.apps.authorize('nonsense')).toBeNull();
    // The hash is in config.json, so it must not work as a token itself.
    expect(s.apps.authorize(s.config.connectedApps!.apps![0].tokenHash)).toBeNull();
  });

  it('stops working the moment its app is removed', () => {
    const s = setup({ enabled: true });
    const token = pairOne(s);
    s.save.mockClear();
    s.apps.removeApp(s.apps.state().apps[0].id);
    expect(s.apps.authorize(token)).toBeNull();
    expect(s.save).toHaveBeenCalledTimes(1);
    expect(s.config).toEqual({ connectedApps: { enabled: true } });
  });
});

describe('cleanAppName', () => {
  it('makes one short line out of whatever an app sends', () => {
    expect(cleanAppName('  Ari\n\tdesktop ')).toBe('Ari desktop');
    expect(cleanAppName('Ari\u202Egnp')).toBe('Ari gnp'); // a right-to-left override
    expect(cleanAppName('x'.repeat(500))).toHaveLength(60);
    expect(cleanAppName(' \n ')).toBe('Unnamed app');
  });
});

describe('the saved setting', () => {
  const app = { id: 'a1', name: 'Ari', tokenHash: 'a'.repeat(64), pairedAt: 5 };

  it('survives a round trip through config.json', () => {
    const cfg = parseConfig(JSON.stringify({ services: {}, connectedApps: { enabled: true, apps: [app] } }));
    expect(cfg.connectedApps).toEqual({ enabled: true, apps: [app] });
  });

  it('is absent when there is nothing to say', () => {
    expect('connectedApps' in parseConfig('{"services":{}}')).toBe(false);
    expect(sanitizeConnectedApps({ enabled: false, apps: [] })).toBeUndefined();
  });

  it('reads anything unclear as off, and drops an app it cannot check', () => {
    expect(sanitizeConnectedApps({ enabled: 'yes' })).toBeUndefined();
    expect(sanitizeConnectedApps([true])).toBeUndefined();
    expect(sanitizeConnectedApps({
      enabled: true,
      apps: [null, 'x', { ...app, id: '' }, { ...app, tokenHash: 'short' }, app, { ...app, name: 'Copy' }],
    })).toEqual({ enabled: true, apps: [app] });
  });
});
