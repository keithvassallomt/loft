import { createHash, randomBytes, randomInt } from 'node:crypto';
import type { HubConnectedApps, PairingEnded } from '../shared/hubTypes';

/**
 * Connected Apps: which other programs may find chats and send messages through Loft.
 *
 * Two gates, both needed: a switch that is off by default, and a token each app gets by being
 * paired. The switch alone would let every program on the session bus in as soon as it was
 * turned on for one of them, and Loft cannot tell callers apart by looking at the bus (from
 * inside the Flatpak a caller's process is not visible).
 *
 * What pairing does NOT stop is a program running as the user outside any sandbox: it can
 * read Loft's own signed-in partitions, let alone a token. See docs/ari-messaging-reply.md.
 */
export interface PairedApp {
  /** Handle for the settings page. Says nothing about the token. */
  id: string;
  /** What the app called itself while pairing. A label, never an identity. */
  name: string;
  /** SHA-256 of the token, hex. The token itself is handed over once and never kept. */
  tokenHash: string;
  /** Milliseconds since the epoch. */
  pairedAt: number;
}

export interface ConnectedAppsConfig {
  /** Absent means off. */
  enabled?: boolean;
  /** Absent means none; an empty list is never written. Kept while the switch is off. */
  apps?: PairedApp[];
}

export const CODE_LIFETIME_MS = 2 * 60 * 1000;
export const MAX_WRONG_TRIES = 5;
const MAX_NAME_LENGTH = 60;
const UNNAMED_APP = 'Unnamed app';

/** A fast hash is right here: the token is 256 random bits, so there is nothing to guess. */
export function hashToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

/** The name arrives from another program and is drawn in the settings page: one short line. */
export function cleanAppName(raw: string): string {
  const oneLine = raw.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, ' ').replace(/\s+/g, ' ').trim();
  return [...oneLine].slice(0, MAX_NAME_LENGTH).join('').trim() || UNNAMED_APP;
}

function sanitizeApp(v: unknown): PairedApp | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const a = v as Record<string, unknown>;
  if (typeof a.id !== 'string' || a.id === '') return null;
  if (typeof a.tokenHash !== 'string' || !/^[0-9a-f]{64}$/.test(a.tokenHash)) return null;
  return {
    id: a.id,
    name: cleanAppName(typeof a.name === 'string' ? a.name : ''),
    tokenHash: a.tokenHash,
    pairedAt: typeof a.pairedAt === 'number' && Number.isFinite(a.pairedAt) ? a.pairedAt : 0,
  };
}

/** Whitelist the persisted value. Anything unclear reads as "off" or "not paired". */
export function sanitizeConnectedApps(v: unknown): ConnectedAppsConfig | undefined {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return undefined;
  const c = v as Record<string, unknown>;
  const out: ConnectedAppsConfig = {};
  if (c.enabled === true) out.enabled = true;
  if (Array.isArray(c.apps)) {
    const seen = new Set<string>();
    const apps = c.apps.map(sanitizeApp).filter((a): a is PairedApp => {
      if (!a || seen.has(a.id)) return false;
      seen.add(a.id);
      return true;
    });
    if (apps.length) out.apps = apps;
  }
  return out.enabled || out.apps ? out : undefined;
}

export type PairResult =
  | { ok: true; token: string }
  | { ok: false; reason: 'disabled' | 'bad-code' };

export interface ConnectedAppsDeps {
  /** The live config object; only its `connectedApps` field is touched. */
  config: { connectedApps?: ConnectedAppsConfig };
  save(): void;
  /** Something the settings page shows has changed. */
  onChange(): void;
  /** The switch moved. Drives the D-Bus property's change signal. */
  onEnabledChange(enabled: boolean): void;
  now(): number;
  setTimer(fn: () => void, ms: number): unknown;
  clearTimer(handle: unknown): void;
}

export interface ConnectedApps {
  isEnabled(): boolean;
  setEnabled(enabled: boolean): void;
  /** Show a fresh one-time code, replacing any earlier one. Does nothing while off. */
  startPairing(): void;
  cancelPairing(): void;
  /** Trade a code for a token. The only moment the token exists on this side. */
  pair(code: string, name: string): PairResult;
  /** The app a token belongs to, or null. Says nothing about the switch. */
  authorize(token: string): PairedApp | null;
  removeApp(id: string): void;
  state(): HubConnectedApps;
}

interface ActiveCode { code: string; expiresAt: number; wrongTries: number; timer: unknown }

export function createConnectedApps(deps: ConnectedAppsDeps): ConnectedApps {
  let active: ActiveCode | null = null;
  /** Why the last code stopped working, so the settings page can say so. */
  let ended: PairingEnded | null = null;

  const isEnabled = (): boolean => deps.config.connectedApps?.enabled === true;
  const apps = (): PairedApp[] => deps.config.connectedApps?.apps ?? [];

  const write = (next: ConnectedAppsConfig): void => {
    // Absent rather than empty, like every other optional field in config.json.
    const clean = sanitizeConnectedApps(next);
    if (clean) deps.config.connectedApps = clean; else delete deps.config.connectedApps;
    deps.save();
  };

  const endCode = (why: PairingEnded | null): void => {
    if (active) deps.clearTimer(active.timer);
    active = null;
    ended = why;
  };

  /** Checked against the clock as well as the timer: Linux freezes timers during a suspend,
   *  so a code shown just before the lid closes would otherwise outlive its two minutes. */
  const liveCode = (): ActiveCode | null => {
    if (active && deps.now() >= active.expiresAt) endCode('expired');
    return active;
  };

  return {
    isEnabled,

    setEnabled(enabled) {
      if (enabled === isEnabled()) return;
      if (!enabled) endCode(null);
      write({ ...deps.config.connectedApps, enabled });
      deps.onEnabledChange(enabled);
      deps.onChange();
    },

    startPairing() {
      if (!isEnabled()) return;
      endCode(null);
      active = {
        code: String(randomInt(0, 1_000_000)).padStart(6, '0'),
        expiresAt: deps.now() + CODE_LIFETIME_MS,
        wrongTries: 0,
        timer: deps.setTimer(() => { endCode('expired'); deps.onChange(); }, CODE_LIFETIME_MS),
      };
      deps.onChange();
    },

    cancelPairing() {
      endCode(null);
      deps.onChange();
    },

    pair(code, name) {
      if (!isEnabled()) return { ok: false, reason: 'disabled' };
      const wasOnShow = active !== null;
      const current = liveCode();
      if (!current) {
        // Ran out just now, with its timer cleared: nothing else would take it off the page.
        if (wasOnShow) deps.onChange();
        return { ok: false, reason: 'bad-code' };
      }
      // The settings page shows the code as two groups, so accept it typed that way.
      if (code.replace(/[\s-]/g, '') !== current.code) {
        current.wrongTries += 1;
        if (current.wrongTries >= MAX_WRONG_TRIES) { endCode('too-many-tries'); deps.onChange(); }
        return { ok: false, reason: 'bad-code' };
      }
      endCode(null);
      const token = randomBytes(32).toString('base64url');
      const app: PairedApp = {
        id: randomBytes(8).toString('hex'),
        name: cleanAppName(name),
        tokenHash: hashToken(token),
        pairedAt: deps.now(),
      };
      // Appended, never replacing an app of the same name: two builds of one app both call
      // themselves the same thing, and pairing one must not cut the other off.
      write({ ...deps.config.connectedApps, apps: [...apps(), app] });
      deps.onChange();
      return { ok: true, token };
    },

    authorize(token) {
      const hash = hashToken(token);
      return apps().find((a) => a.tokenHash === hash) ?? null;
    },

    removeApp(id) {
      const rest = apps().filter((a) => a.id !== id);
      if (rest.length === apps().length) return;
      write({ ...deps.config.connectedApps, apps: rest });
      deps.onChange();
    },

    state() {
      const code = liveCode();
      return {
        enabled: isEnabled(),
        // Hashes stay in main: the page has no use for them.
        apps: apps().map(({ id, name, pairedAt }) => ({ id, name, pairedAt })),
        pairing: code ? { code: code.code, expiresAt: code.expiresAt } : null,
        pairingEnded: ended,
      };
    },
  };
}
