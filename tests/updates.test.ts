import { describe, it, expect, vi } from 'vitest';
import { createUpdateWatch, newVersion } from '../src/main/updates';
import { parseConfig } from '../src/main/config';

const release = (tag: string, ...files: string[]) => ({
  tag_name: tag,
  // Never followed: where the user is sent is Loft's to decide.
  html_url: 'https://example.com/not-loft',
  assets: files.map((name) => ({ name })),
});
const SETUP = 'Loft-2.1.0-x64-setup.exe';

describe('is there a newer Loft?', () => {
  it('says which, and links to its page on GitHub', () => {
    expect(newVersion(release('v2.1.0', 'loft_2.1.0_amd64.deb', SETUP), '2.0.0', '.exe')).toEqual({
      version: '2.1.0', url: 'https://github.com/keithvassallomt/loft/releases/tag/v2.1.0',
    });
  });

  it('compares numbers, not letters', () => {
    expect(newVersion(release('v2.10.0', SETUP), '2.9.0', '.exe')?.version).toBe('2.10.0');
    expect(newVersion(release('v3.0.0', SETUP), '2.9.9', '.exe')?.version).toBe('3.0.0');
    for (const same of ['v2.0.0', 'v1.9.9', 'v1.10.12']) {
      expect(newVersion(release(same, SETUP), '2.0.0', '.exe')).toBeNull();
    }
  });

  it('says nothing about a release without a file for this system', () => {
    expect(newVersion(release('v2.1.0', 'loft_2.1.0_amd64.deb', 'Loft.flatpak'), '2.0.0', '.exe')).toBeNull();
    expect(newVersion(release('v2.1.0'), '2.0.0', '.exe')).toBeNull();
  });

  it('ignores previews and anything it does not understand', () => {
    for (const odd of [
      release('preview', SETUP), release('v2.1.0-beta.1', SETUP), release('v2.1.0/../../evil', SETUP),
      {}, null, 'nonsense', { tag_name: 'v2.1.0', assets: [null, {}, { name: 3 }] },
    ]) expect(newVersion(odd, '2.0.0', '.exe')).toBeNull();
  });
});

describe('looking for one', () => {
  const HOUR = 60 * 60_000;

  function setup(over: { answers?: unknown[]; enabled?: boolean } = {}) {
    const state = { now: 1_000_000, enabled: over.enabled ?? true };
    const answers = over.answers ?? [release('v2.1.0', SETUP)];
    const timers: { fn: () => void; ms: number }[] = [];
    const fetch = vi.fn(async () => {
      const answer = answers.length > 1 ? answers.shift() : answers[0];
      if (answer instanceof Error) throw answer;
      if (typeof answer === 'number') return { ok: false, status: answer, json: async () => ({}) };
      return { ok: true, status: 200, json: async () => answer };
    });
    const onChange = vi.fn();
    const watch = createUpdateWatch({
      current: '2.0.0', fileEnding: '.exe', enabled: () => state.enabled, fetch, onChange,
      now: () => state.now,
      setTimer: (fn, ms) => timers.push({ fn, ms }),
      clearTimer: () => {},
    });
    /** Let the timer run once, that much later. */
    const tick = async (): Promise<void> => {
      const { fn, ms } = timers.pop()!;
      state.now += ms;
      fn();
      await vi.waitFor(() => expect(timers).toHaveLength(1));
      await new Promise((done) => { setTimeout(done, 0); });
    };
    return { watch, state, fetch, onChange, tick };
  }

  it('asks once a day, though it wakes up every hour', async () => {
    const { watch, fetch, tick, onChange } = setup();
    watch.start();
    expect(watch.state()).toEqual({ check: true, available: null });
    await tick();
    expect(watch.state().available?.version).toBe('2.1.0');
    for (let i = 0; i < 23; i++) await tick();
    expect(fetch).toHaveBeenCalledTimes(1);
    await tick();
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(onChange).toHaveBeenCalledTimes(1); // the second answer was the same
  });

  it('tells GitHub nothing about the user', async () => {
    const { watch, fetch, tick } = setup();
    watch.start();
    await tick();
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://api.github.com/repos/keithvassallomt/loft/releases/latest');
    expect(init.headers).toEqual({ Accept: 'application/vnd.github+json', 'User-Agent': 'Loft' });
    expect(init.credentials).toBe('omit');
  });

  it('tries again an hour later when it got no answer', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const { watch, fetch, tick } = setup({ answers: [new Error('offline'), 403, release('v2.1.0', SETUP)] });
    watch.start();
    for (let i = 0; i < 3; i++) await tick();
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(watch.state().available?.version).toBe('2.1.0');
    log.mockRestore();
  });

  it('never asks while the user has it switched off, and asks at once when it is switched on', async () => {
    const { watch, state, fetch, tick } = setup({ enabled: false });
    watch.start();
    for (let i = 0; i < 30; i++) await tick();
    expect(fetch).not.toHaveBeenCalled();
    expect(watch.state()).toEqual({ check: false, available: null });

    state.enabled = true;
    watch.settingChanged();
    await vi.waitFor(() => expect(watch.state().available?.version).toBe('2.1.0'));

    state.enabled = false; // takes the notice away too
    expect(watch.state()).toEqual({ check: false, available: null });
    expect(state.now).toBeLessThan(1_000_000 + 31 * HOUR);
  });

  it('is on unless the settings say otherwise', () => {
    expect(parseConfig('{"services":{}}').checkUpdates).toBeUndefined();
    expect(parseConfig('{"services":{},"checkUpdates":false}').checkUpdates).toBe(false);
    expect(parseConfig('{"services":{},"checkUpdates":true}')).not.toHaveProperty('checkUpdates');
  });
});
