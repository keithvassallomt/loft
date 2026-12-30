import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
// @ts-expect-error - plain .mjs build script, no type declarations
import { stayWith, MOST_ATTEMPTS } from '../scripts/retryWithoutMachine.mjs';

const read = (path: string): string => readFileSync(resolve(__dirname, '..', path), 'utf8');

// As GitHub wrote it on the release of 2.0.0, which got no Mac twice.
const NO_MACHINE = 'The job was not acquired by Runner of type hosted even after multiple attempts';
const BUSY = 'Due to capacity constraints, jobs targeting macOS arm64 runners may experience longer queue times.';

type Job = { name: string; conclusion: string; messages?: string[] };
const windows: Job = { name: 'windows / build', conclusion: 'success' };
const noMac: Job = { name: 'macos / build', conclusion: 'cancelled', messages: [NO_MACHINE, BUSY] };
const publish: Job = { name: 'build', conclusion: 'skipped' };
const good: Job[] = [windows, { name: 'macos / build', conclusion: 'success' }, { name: 'build', conclusion: 'success' }];

/** GitHub with one run, whose attempts end as listed. `slow` answers show the attempt before, or none at all. */
function fakeGitHub(attempts: Job[][], { event = 'push', tag = 'abc', faults = 0 } = {}) {
  let attempt = 1;
  let stale = 0;
  let restarts = 0;
  const github = async (path: string, method = 'GET'): Promise<unknown> => {
    if (faults > 0) { faults--; throw new Error('GitHub said 502'); }
    if (method === 'POST') {
      expect(path).toBe('actions/runs/7/rerun-failed-jobs');
      restarts++;
      attempt++;
      stale = 1;
      return undefined;
    }
    if (path === 'actions/runs/7') {
      const shown = stale-- > 0 ? attempt - 1 : attempt;
      return { status: 'completed', run_attempt: shown, event, head_branch: 'v2.0.0', head_sha: 'abc' };
    }
    const jobs = attempts[Math.min(attempt, attempts.length) - 1];
    if (path.startsWith('actions/runs/7/jobs')) return { jobs: jobs.map((j, id) => ({ id, ...j })) };
    const notes = /^check-runs\/(\d+)\/annotations$/.exec(path);
    if (notes) return (jobs[Number(notes[1])].messages ?? []).map((message) => ({ message }));
    if (path === 'commits/v2.0.0') return tag ? { sha: tag } : null;
    throw new Error(`unexpected: ${path}`);
  };
  return { github, restarts: () => restarts };
}
const quiet = { sleep: async () => {}, log: () => {} };

describe('starting a run again that got no machine', () => {
  it('keeps at it until there was one', async () => {
    const { github, restarts } = fakeGitHub([[windows, noMac, publish], [windows, noMac, publish], good]);
    expect(await stayWith('7', github, quiet)).toMatchObject({ again: false, why: 'Nothing is missing.' });
    expect(restarts()).toBe(2);
  });

  it('gives up after some attempts, and says so', async () => {
    const { github, restarts } = fakeGitHub([[windows, noMac, publish]]);
    expect(await stayWith('7', github, quiet)).toMatchObject({ failed: true });
    expect(restarts()).toBe(MOST_ATTEMPTS - 1);
  });

  it.each([
    ['the build failed', [windows, { name: 'macos / build', conclusion: 'failure', messages: ['Process completed with exit code 1.'] }, publish]],
    ['somebody cancelled it', [windows, { name: 'macos / build', conclusion: 'cancelled', messages: ['The run was canceled by @someone.'] }, publish]],
    ['something else failed as well', [{ name: 'windows / build', conclusion: 'failure', messages: ['Process completed with exit code 1.'] }, noMac, publish]],
  ])('leaves it alone when %s', async (_what, jobs) => {
    const { github, restarts } = fakeGitHub([jobs]);
    expect(await stayWith('7', github, quiet)).toMatchObject({ again: false });
    expect(restarts()).toBe(0);
  });

  it.each([['moved', 'def'], ['deleted', '']])('doesn\'t release an old commit after its tag was %s', async (_what, tag) => {
    const { github, restarts } = fakeGitHub([[windows, noMac, publish]], { tag });
    expect(await stayWith('7', github, quiet)).toMatchObject({ again: false });
    expect(restarts()).toBe(0);
  });

  it('doesn\'t ask about a tag for a run that was started by hand', async () => {
    const { github, restarts } = fakeGitHub([[noMac], [good[1]]], { event: 'workflow_dispatch', tag: '' });
    await stayWith('7', github, quiet);
    expect(restarts()).toBe(1);
  });

  it('lives through GitHub not answering for a while, but not for ever', async () => {
    const some = fakeGitHub([[noMac], good], { faults: 5 });
    expect(await stayWith('7', some.github, quiet)).toMatchObject({ why: 'Nothing is missing.' });
    await expect(stayWith('7', fakeGitHub([good], { faults: 100 }).github, quiet)).rejects.toThrow('502');
  });

  // GitHub finds them by name, and says nothing when there is none.
  it('watches workflows that exist', () => {
    const names = /workflows: \[(.+)\]/.exec(read('.github/workflows/retry.yml'))![1].split(', ');
    expect(names).toEqual(['release', 'macos']);
    for (const name of names) expect(read(`.github/workflows/${name}.yml`)).toMatch(new RegExp(`^name: ${name}$`, 'm'));
  });
});
