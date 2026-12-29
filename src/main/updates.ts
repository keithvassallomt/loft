import type { HubUpdates, NewVersion } from '../shared/hubTypes';

/**
 * Telling the user about a new version, where nothing else does: a store or a package manager
 * updates Loft by itself, an installer from GitHub doesn't. Loft only says so and links to the
 * download. It never fetches or installs one.
 */
const REPOSITORY = 'keithvassallomt/loft';
const LATEST = `https://api.github.com/repos/${REPOSITORY}/releases/latest`;

const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;
/** Loft may be starting along with the computer, so the services go first. */
const SETTLE = 15_000;

/** A finished version's number. Anything else, such as `2.1.0-beta`, is not one to offer. */
function numbers(version: unknown): number[] | undefined {
  const found = typeof version === 'string' ? /^v?(\d+)\.(\d+)\.(\d+)$/.exec(version) : null;
  return found?.slice(1).map(Number);
}

function isNewer(a: number[], b: number[]): boolean {
  const at = a.findIndex((n, i) => n !== b[i]);
  return at !== -1 && a[at] > b[at];
}

/**
 * What GitHub's answer about the latest release means for this Loft. A release may be for other
 * systems only, and its files are added after it appears, so it has to hold a file for this one.
 *
 * The link is put together here, not taken from the answer: it goes to the user's browser.
 */
export function newVersion(answer: unknown, current: string, fileEnding: string): NewVersion | null {
  const release = (answer ?? {}) as { tag_name?: unknown; assets?: unknown };
  const theirs = numbers(release.tag_name);
  const ours = numbers(current);
  if (!theirs || !ours || !isNewer(theirs, ours)) return null;
  const files = Array.isArray(release.assets) ? release.assets as { name?: unknown }[] : [];
  if (!files.some((f) => typeof f?.name === 'string' && f.name.endsWith(fileEnding))) return null;
  return {
    version: theirs.join('.'),
    url: `https://github.com/${REPOSITORY}/releases/tag/${release.tag_name as string}`,
  };
}

export interface UpdateWatchDeps {
  current: string;
  /** What the name of this system's download ends with. */
  fileEnding: string;
  /** The user's setting. */
  enabled(): boolean;
  fetch(url: string, init: RequestInit): Promise<Pick<Response, 'ok' | 'status' | 'json'>>;
  onChange(): void;
  now(): number;
  setTimer(fn: () => void, ms: number): unknown;
  clearTimer(timer: unknown): void;
}

export interface UpdateWatch {
  state(): HubUpdates;
  start(): void;
  /** The user switched it on or off. */
  settingChanged(): void;
  stop(): void;
}

/**
 * Asks once a day. The timer runs every hour all the same: it stands still while the computer
 * sleeps, and an attempt without a network is worth another one soon.
 */
export function createUpdateWatch(deps: UpdateWatchDeps): UpdateWatch {
  let found: NewVersion | null = null;
  let answeredAt = -Infinity;
  let timer: unknown;

  const ask = async (): Promise<void> => {
    if (!deps.enabled() || deps.now() - answeredAt < DAY) return;
    try {
      const response = await deps.fetch(LATEST, {
        // GitHub refuses a request without a name. This one says nothing about the user.
        headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'Loft' },
        credentials: 'omit',
        signal: AbortSignal.timeout(30_000),
      });
      if (!response.ok) throw new Error(`GitHub answered ${response.status}`);
      const next = newVersion(await response.json(), deps.current, deps.fileEnding);
      answeredAt = deps.now();
      if (next?.version === found?.version) return;
      found = next;
      deps.onChange();
    } catch (err) {
      console.log('Could not look for a new version of Loft:', (err as Error)?.message ?? err);
    }
  };

  const schedule = (ms: number): void => {
    timer = deps.setTimer(() => { void ask(); schedule(HOUR); }, ms);
  };

  return {
    state: () => ({ check: deps.enabled(), available: deps.enabled() ? found : null }),
    start: () => schedule(SETTLE),
    settingChanged: () => { void ask(); },
    stop: () => deps.clearTimer(timer),
  };
}
