import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  createMessagingDriver, CALL_LIMIT_MS, PAGE_MARGIN_MS, REPEAT_MS, type DriverDeps,
} from '../src/main/messagingDriver';
import { MessagingError } from '../src/main/messaging';
import { listInstances, type ServiceInstance } from '../src/main/instances';
import type { ChatEntry, PageRequest } from '../src/shared/messagingWire';

const [work, home] = listInstances({ services: { whatsapp: {}, 'whatsapp-2': { kind: 'whatsapp', name: 'Work' } } }) as ServiceInstance[];
const chat = (key: string, title: string): ChatEntry => ({ key, title, type: 'person' });

function setup(over: Partial<DriverDeps> = {}) {
  const posts: { id: string; request: PageRequest }[] = [];
  const deps = {
    load: vi.fn(), reveal: vi.fn(),
    post: vi.fn((id: string, request: PageRequest) => { posts.push({ id, request }); }),
    now: () => Date.now(),
    setTimer: (fn: () => void, ms: number) => setTimeout(fn, ms),
    clearTimer: (h: unknown) => clearTimeout(h as NodeJS.Timeout),
    ...over,
  };
  return { driver: createMessagingDriver(deps), deps, posts };
}
const outcome = (work: Promise<unknown>): Promise<unknown> =>
  work.then((v) => v ?? 'ok', (e: unknown) => (e instanceof MessagingError ? e.code : e));
const flush = (): Promise<unknown> => vi.advanceTimersByTimeAsync(0);

describe('createMessagingDriver', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('loads the service, repeats the request until taken, and matches the list', async () => {
    const { driver, deps, posts } = setup();
    const found = outcome(driver.find(work, 'gail'));
    await vi.advanceTimersByTimeAsync(REPEAT_MS * 2);
    expect(deps.load).toHaveBeenCalledExactlyOnceWith(work);
    expect(posts).toHaveLength(3);
    expect(new Set(posts.map((p) => p.request.id)).size).toBe(1);
    // A fixed time on the clock, the same in every repeat: a page that only gets to it after a
    // hang or a sleep has to see that it is too late.
    const deadline = Date.now() - REPEAT_MS * 2 + CALL_LIMIT_MS - PAGE_MARGIN_MS;
    expect(posts.map((p) => p.request.deadline)).toEqual([deadline, deadline, deadline]);
    const { id } = posts[0].request;
    driver.reply('whatsapp', { id, kind: 'started' });
    await vi.advanceTimersByTimeAsync(REPEAT_MS * 4);
    expect(posts).toHaveLength(3);
    expect(driver.isActive('whatsapp')).toBe(true);
    driver.reply('whatsapp', { id, kind: 'done', list: { chats: [chat('a', 'Gail'), chat('b', 'Bob')], complete: true } });
    expect(await found).toEqual({ matches: [chat('a', 'Gail')], complete: true });
    expect(driver.isActive('whatsapp')).toBe(false);
    expect(deps.reveal).not.toHaveBeenCalled();
  });

  it('is complete only when the page said so and everything fitted', async () => {
    const { driver, posts } = setup();
    const ask = async (n: number, complete: boolean) => {
      const res = outcome(driver.find(work, 'gail'));
      await flush();
      const chats = Array.from({ length: n }, (_, i) => chat(`k${i}`, `Gail ${i}`));
      driver.reply('whatsapp', { id: posts.at(-1)!.request.id, kind: 'done', list: { chats, complete } });
      return (await res as { complete: boolean }).complete;
    };
    expect(await ask(1, true)).toBe(true);
    expect(await ask(1, false)).toBe(false);
    expect(await ask(11, true)).toBe(false);
  });

  it('runs one call at a time per account, and other accounts alongside', async () => {
    const { driver, posts } = setup();
    const first = outcome(driver.compose(work, 'k', '1'));
    const second = outcome(driver.compose(work, 'k', '2'));
    void outcome(driver.compose(home, 'k', '3'));
    await flush();
    const texts = (): string[] => posts.map((p) => (p.request.job as { text: string }).text);
    expect(texts()).toEqual(['1', '3']);
    driver.reply('whatsapp', { id: posts[0].request.id, kind: 'failed', code: 'Failed', message: 'x' });
    expect(await first).toBe('Failed');
    await flush();
    expect(texts()).toEqual(['1', '3', '2']);
    driver.reply('whatsapp', { id: posts[2].request.id, kind: 'done' });
    expect(await second).toBe('ok');
  });

  it('counts the limit from arrival, waiting included', async () => {
    const { driver } = setup();
    const started = Date.now();
    const first = outcome(driver.find(work, 'a'));
    await vi.advanceTimersByTimeAsync(10_000);
    let secondAt = 0;
    const second = outcome(driver.find(work, 'b')).then((r) => { secondAt = Date.now(); return r; });
    await vi.advanceTimersByTimeAsync(CALL_LIMIT_MS);
    expect(await first).toBe('Timeout');
    expect(await second).toBe('Timeout');
    expect(secondAt - started).toBeLessThanOrEqual(10_000 + CALL_LIMIT_MS);
  });

  it('shows the service only for a compose that worked or met a draft', async () => {
    const { driver, deps, posts } = setup();
    const run = async (reply: { kind: 'done' } | { kind: 'failed'; code: 'DraftInTheWay' | 'NotFound'; message: string }) => {
      deps.reveal.mockClear();
      const res = outcome(driver.compose(work, 'k', 'hi'));
      await flush();
      driver.reply('whatsapp', { id: posts.at(-1)!.request.id, ...reply });
      return [await res, deps.reveal.mock.calls.length];
    };
    expect(await run({ kind: 'done' })).toEqual(['ok', 1]);
    expect(await run({ kind: 'failed', code: 'DraftInTheWay', message: '' })).toEqual(['DraftInTheWay', 1]);
    expect(await run({ kind: 'failed', code: 'NotFound', message: '' })).toEqual(['NotFound', 0]);
  });

  it('shows nothing for a send, whatever comes of it', async () => {
    const { driver, deps, posts } = setup();
    const run = async (reply: { kind: 'done' } | { kind: 'failed'; code: 'DraftInTheWay' | 'Unconfirmed'; message: string }) => {
      const res = outcome(driver.send(work, 'k', 'hi'));
      await flush();
      expect(posts.at(-1)!.request.job).toEqual({ op: 'send', key: 'k', text: 'hi' });
      driver.reply('whatsapp', { id: posts.at(-1)!.request.id, ...reply });
      return res;
    };
    expect(await run({ kind: 'done' })).toBe('ok');
    expect(await run({ kind: 'failed', code: 'DraftInTheWay', message: '' })).toBe('DraftInTheWay');
    expect(await run({ kind: 'failed', code: 'Unconfirmed', message: '' })).toBe('Unconfirmed');
    expect(deps.reveal).not.toHaveBeenCalled();
  });

  it('never says "nothing was sent" once the page has taken a send and gone quiet', async () => {
    const lose = async (op: 'send' | 'compose', taken: boolean, how: 'time' | 'closed') => {
      const { driver, posts } = setup();
      const res = outcome(driver[op](work, 'k', 'hi'));
      await flush();
      if (taken) driver.reply('whatsapp', { id: posts[0].request.id, kind: 'started' });
      if (how === 'closed') driver.stopped('whatsapp'); else await vi.advanceTimersByTimeAsync(CALL_LIMIT_MS);
      return res;
    };
    expect(await lose('send', true, 'time')).toBe('Unconfirmed');
    expect(await lose('send', true, 'closed')).toBe('Unconfirmed');
    // The page never had it, so it can't have pressed anything.
    expect(await lose('send', false, 'time')).toBe('Timeout');
    expect(await lose('send', false, 'closed')).toBe('Failed');
    expect(await lose('compose', true, 'time')).toBe('Timeout');
    expect(await lose('compose', true, 'closed')).toBe('Failed');
  });

  it('never hands a page a send again once the page has taken it', async () => {
    const { driver, posts } = setup();
    void outcome(driver.send(work, 'k', 'hi'));
    await flush();
    driver.reply('whatsapp', { id: posts[0].request.id, kind: 'started' });
    await vi.advanceTimersByTimeAsync(CALL_LIMIT_MS);
    expect(posts).toHaveLength(1);
  });

  it('ignores a late answer and one from another service', async () => {
    const { driver, posts } = setup();
    const res = outcome(driver.compose(work, 'k', 'hi'));
    await flush();
    const { id } = posts[0].request;
    driver.reply('whatsapp-2', { id, kind: 'done' });
    driver.reply('whatsapp', { id: id - 1, kind: 'done' });
    expect(driver.isActive('whatsapp')).toBe(true);
    driver.stopped('whatsapp');
    expect(await res).toBe('Failed');
    driver.reply('whatsapp', { id, kind: 'done' });
  });

  it('fails cleanly when the service cannot be loaded, and still takes the next call', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const load = vi.fn().mockImplementationOnce(() => { throw new Error('no'); });
    const { driver, posts } = setup({ load });
    expect(await outcome(driver.find(work, 'a'))).toBe('Failed');
    void outcome(driver.find(work, 'a'));
    await flush();
    expect(posts).toHaveLength(1);
    log.mockRestore();
  });
});
