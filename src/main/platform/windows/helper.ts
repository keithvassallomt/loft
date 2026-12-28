import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import type { Readable, Writable } from 'node:stream';
import { nativeDir } from '../../assets';

/** How Windows has Loft's startup entry. `blocked` is the user's doing, or their company's, and
 *  Loft can't undo it. `unavailable` is a Loft that did not come from the Store. */
export type StartupState = 'enabled' | 'disabled' | 'blocked' | 'unavailable';

/** Loft's own small program for what Electron doesn't offer (native/windows-helper). */
export interface Helper {
  start(): void;
  /** Is Windows in Do Not Disturb? False until the helper has said so. */
  dnd(): boolean;
  onDnd(cb: (on: boolean) => void): void;
  /** Read or change start at login. Undefined when the helper did not answer. */
  startup(command: 'read' | 'enable' | 'disable'): Promise<StartupState | undefined>;
  /** The handle of the window in front, of whatever program. Undefined when the helper did not
   *  answer. */
  front(): Promise<number | undefined>;
  stop(): void;
}

/** The part of a child process this needs. */
export interface HelperProcess {
  stdin: Writable;
  stdout: Readable;
  on(event: 'exit' | 'error', cb: (arg: unknown) => void): unknown;
  kill(): unknown;
}

export interface HelperDeps {
  run(): HelperProcess;
  setTimer(fn: () => void, ms: number): unknown;
  clearTimer(t: unknown): void;
  log(message: string): void;
}

/** When to start it again after it ended by itself, in milliseconds. After the last one Loft
 *  does without, rather than fight a virus scanner that keeps stopping it. */
const RESTARTS = [1_000, 10_000, 60_000];
const ANSWER_WITHIN = 5_000;

const STATES: readonly string[] = ['enabled', 'disabled', 'blocked', 'unavailable'];

export function createHelper(deps: HelperDeps = systemDeps): Helper {
  let child: HelperProcess | undefined;
  let stopped = false;
  let restarts = 0;
  let restartTimer: unknown;
  let dnd = false;
  const dndCbs: Array<(on: boolean) => void> = [];
  // One answer per question, in order.
  const waiting: Array<(answer: string | undefined) => void> = [];

  const heard = (line: string): void => {
    const [topic, value] = line.trim().split(' ');
    if (topic === 'startup' || topic === 'front') {
      waiting.shift()?.(value);
    } else if (topic === 'dnd') {
      const on = value === 'on';
      if (on === dnd) return;
      dnd = on;
      for (const cb of dndCbs) cb(on);
    }
  };

  const run = (): void => {
    let ended = false;
    const gone = (why: string): void => {
      if (ended) return; // a program that never started reports both `error` and `exit`
      ended = true;
      child = undefined;
      for (const answer of waiting.splice(0)) answer(undefined);
      if (stopped) return;
      const wait = RESTARTS[restarts++];
      deps.log(`Loft's helper ended (${why})${wait === undefined ? '; doing without it' : ''}`);
      if (wait !== undefined) restartTimer = deps.setTimer(run, wait);
    };
    try {
      const p = deps.run();
      child = p;
      p.on('error', (err) => gone((err as Error)?.message ?? String(err)));
      p.on('exit', (code) => gone(`code ${String(code)}`));
      // Writing to a program that has just gone is an error on the pipe, not on the process.
      p.stdin.on('error', () => {});
      createInterface({ input: p.stdout }).on('line', heard);
    } catch (err) {
      gone((err as Error)?.message ?? String(err));
    }
  };

  const ask = (question: string): Promise<string | undefined> => {
    const p = child;
    if (!p) return Promise.resolve(undefined);
    return new Promise((resolve) => {
      const timer = deps.setTimer(() => resolve(undefined), ANSWER_WITHIN);
      // Stays in line after giving up, so a late answer isn't taken for the next question's.
      waiting.push((answer) => { deps.clearTimer(timer); resolve(answer); });
      p.stdin.write(`${question}\n`);
    });
  };

  return {
    start: () => { if (!child && !stopped) run(); },
    dnd: () => dnd,
    onDnd: (cb) => { dndCbs.push(cb); },
    async startup(command) {
      const answer = await ask(`startup ${command}`);
      return answer !== undefined && STATES.includes(answer) ? answer as StartupState : undefined;
    },
    async front() {
      const answer = await ask('front');
      return answer !== undefined && /^\d+$/.test(answer) ? Number(answer) : undefined;
    },
    stop() {
      stopped = true;
      deps.clearTimer(restartTimer);
      child?.kill();
    },
  };
}

const systemDeps: HelperDeps = {
  run: () => spawn(join(nativeDir, 'loft-helper.exe'), [], {
    stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true,
  }),
  setTimer: (fn, ms) => { const t = setTimeout(fn, ms); t.unref(); return t; },
  clearTimer: (t) => clearTimeout(t as NodeJS.Timeout),
  log: (message) => console.warn(message),
};
