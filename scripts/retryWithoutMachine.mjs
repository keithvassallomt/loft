// Starts a run on GitHub again when GitHub had no machine for it, which mostly happens to jobs that
// need a Mac: GitHub cancels a job that got none within 15 minutes, and never tries again.
// Only the jobs that are missing run again. Anything else that went wrong is left as it is.
//
// It stays until the run has ended for good and starts it again as often as that takes, because GitHub
// starts no workflow over something that another workflow did with its own token.
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const MOST_ATTEMPTS = 10;
const PAUSE = 30_000;
const MOST_FAULTS = 10;

const fine = new Set(['success', 'skipped', 'neutral']);
/** What GitHub writes on the job. Nothing else tells it from one that somebody cancelled. */
const gotNoMachine = (messages) => messages.some((m) => /not acquired by runner/i.test(m));

/**
 * What to do about a run that has ended.
 *
 * @param run      as GitHub describes it
 * @param problems the jobs that didn't succeed, each with what GitHub wrote on it
 * @param tagged   the commit that the run's tag names now, or undefined for a run without one
 */
export function decide(run, problems, tagged) {
  if (!problems.length) return { again: false, why: 'Nothing is missing.' };
  const other = problems.find((job) => !gotNoMachine(job.messages));
  if (other) return { again: false, why: `"${other.name}" ended for another reason (${other.conclusion}).` };
  // Otherwise the old build could replace the files of the new one.
  if (tagged !== undefined && tagged !== run.head_sha) return { again: false, why: `${run.head_branch} names another commit by now.` };
  if (run.run_attempt >= MOST_ATTEMPTS) {
    return { again: false, failed: true, why: `GitHub had no machine in ${run.run_attempt} attempts. Start it again by hand later.` };
  }
  return { again: true, why: `GitHub had no machine for ${problems.map((job) => `"${job.name}"`).join(' and ')}.` };
}

/**
 * Stays with one run until it has ended for good. Returns what `decide` said last.
 *
 * @param github (path, method) => the answer, or null if there is no such thing
 */
export async function stayWith(id, github, { sleep, log }) {
  let restarted = 0;
  let faults = 0;
  for (;;) {
    try {
      const run = await github(`actions/runs/${id}`);
      // For a moment after a restart, GitHub still describes the attempt before it.
      if (run.status === 'completed' && run.run_attempt > restarted) {
        const { jobs } = await github(`actions/runs/${id}/jobs?per_page=100`);
        const problems = [];
        for (const job of jobs.filter((j) => !fine.has(j.conclusion))) {
          const notes = await github(`check-runs/${job.id}/annotations`);
          problems.push({ name: job.name, conclusion: job.conclusion, messages: (notes ?? []).map((n) => n.message) });
        }
        // Only a tag starts a run by being pushed.
        const tagged = run.event === 'push'
          ? (await github(`commits/${encodeURIComponent(run.head_branch)}`))?.sha ?? null
          : undefined;
        const answer = decide(run, problems, tagged);
        log(`Attempt ${run.run_attempt}: ${answer.why}`);
        if (!answer.again) return answer;
        await github(`actions/runs/${id}/rerun-failed-jobs`, 'POST');
        restarted = run.run_attempt;
        log('Started again.');
      }
      faults = 0;
    } catch (err) {
      // GitHub doesn't always answer, and this can take hours.
      if (++faults >= MOST_FAULTS) throw err;
      log(String(err));
    }
    await sleep(PAUSE);
  }
}

async function main() {
  const { RUN_ID, GITHUB_TOKEN, GITHUB_REPOSITORY, GITHUB_API_URL = 'https://api.github.com' } = process.env;
  if (!/^\d+$/.test(RUN_ID ?? '')) throw new Error('RUN_ID has to be the number of a run.');
  const github = async (path, method = 'GET') => {
    const answer = await fetch(`${GITHUB_API_URL}/repos/${GITHUB_REPOSITORY}/${path}`, {
      method,
      headers: { accept: 'application/vnd.github+json', authorization: `Bearer ${GITHUB_TOKEN}` },
      signal: AbortSignal.timeout(30_000),
    });
    // GitHub says 422 for a tag that is gone.
    if (method === 'GET' && (answer.status === 404 || answer.status === 422)) return null;
    if (!answer.ok) throw new Error(`GitHub said ${answer.status} to ${method} ${path}`);
    return method === 'GET' ? answer.json() : undefined;
  };
  const end = await stayWith(RUN_ID, github, { sleep: (ms) => new Promise((done) => setTimeout(done, ms)), log: console.log });
  if (end.failed) {
    console.log(`::error::${end.why}`);
    process.exitCode = 1;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
