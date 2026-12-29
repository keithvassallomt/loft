/** Loft's own module for what Electron doesn't offer (native/macos-focus). */
export interface FocusModule {
  /** Is a Focus on? Null when the user hasn't let Loft know. */
  read(): Promise<boolean | null>;
  /** Ask the user to let Loft know. Does nothing before they have allowed notifications, or when
   *  they have answered already. */
  ask(): void;
}

/** Whether the Mac is in a Focus, which is what Do Not Disturb has become there. */
export interface Focus {
  /** There is a service, so it matters. Can put macOS's question on screen. */
  start(): void;
  on(): boolean;
  /** False when `on` is only a guess. */
  known(): boolean;
  onChange(cb: (on: boolean) => void): void;
  stop(): void;
}

export interface FocusDeps {
  /** Undefined for a Loft that can't use it. May throw. */
  load(): FocusModule | undefined;
  setTimer(fn: () => void, ms: number): unknown;
  clearTimer(t: unknown): void;
}

/** macOS doesn't say when it changes, so Loft has to keep asking. */
export const EVERY_MS = 2_000;

export function createFocus(deps: FocusDeps): Focus {
  let started = false;
  let stopped = false;
  let state: boolean | null = null;
  let timer: unknown;
  const cbs: Array<(on: boolean) => void> = [];

  const look = async (module: FocusModule): Promise<void> => {
    const now = await module.read().catch(() => null);
    if (stopped) return;
    const changed = (now ?? false) !== (state ?? false);
    state = now;
    if (changed) for (const cb of cbs) cb(now ?? false);
    if (now === null) module.ask();
    timer = deps.setTimer(() => { void look(module); }, EVERY_MS);
  };

  return {
    start() {
      if (started || stopped) return;
      started = true;
      try {
        const module = deps.load();
        if (!module) return;
        void look(module);
      } catch (err) {
        console.error('Loft will not notice a Focus:', err);
      }
    },
    on: () => state ?? false,
    known: () => state !== null,
    onChange: (cb) => { cbs.push(cb); },
    stop() {
      stopped = true;
      deps.clearTimer(timer);
    },
  };
}
