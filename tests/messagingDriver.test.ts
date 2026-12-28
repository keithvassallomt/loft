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
/** Two pages the same service shows one after the other. */
const FIRST = 0.25, NEXT = 0.75;
const flush = (): Promise<unknown> => vi.advanceTimersByTimeAsync(0);

describe('createMessagingDriver', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('loads the service, repeats the request until it is answered, and matches the list', async () => {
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
    expect(driver.isActive('whatsapp')).toBe(true);
    driver.reply('whatsapp', { id, from: FIRST, kind: 'done', list: { chats: [chat('a', 'Gail'), chat('b', 'Bob')], complete: true } });
    expect(await found).toEqual({ matches: [chat('a', 'Gail')], complete: true });
    expect(driver.isActive('whatsapp')).toBe(false);
    expect(deps.reveal).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(CALL_LIMIT_MS);
    expect(posts).toHaveLength(3);
  });

  it('is complete only when the page said so and everything fitted', async () => {
    const { driver, posts } = setup();
    const ask = async (n: number, complete: boolean) => {
      const res = outcome(driver.find(work, 'gail'));
      await flush();
      const chats = Array.from({ length: n }, (_, i) => chat(`k${i}`, `Gail ${i}`));
      driver.reply('whatsapp', { id: posts.at(-1)!.request.id, from: FIRST, kind: 'done', list: { chats, complete } });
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
    driver.reply('whatsapp', { id: posts[0].request.id, from: FIRST, kind: 'failed', code: 'Failed', message: 'x' });
    expect(await first).toBe('Failed');
    await flush();
    expect(texts()).toEqual(['1', '3', '2']);
    driver.reply('whatsapp', { id: posts[2].request.id, from: FIRST, kind: 'done' });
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
      driver.reply('whatsapp', { id: posts.at(-1)!.request.id, from: FIRST, ...reply });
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
      driver.reply('whatsapp', { id: posts.at(-1)!.request.id, from: FIRST, ...reply });
      return res;
    };
    expect(await run({ kind: 'done' })).toBe('ok');
    expect(await run({ kind: 'failed', code: 'DraftInTheWay', message: '' })).toBe('DraftInTheWay');
    expect(await run({ kind: 'failed', code: 'Unconfirmed', message: '' })).toBe('Unconfirmed');
    expect(deps.reveal).not.toHaveBeenCalled();
  });

  it('says "nothing was sent" only when no page had been cleared to send', async () => {
    const lose = async (op: 'send' | 'compose', cleared: boolean, how: 'time' | 'closed') => {
      const { driver, posts } = setup();
      const res = outcome(driver[op](work, 'k', 'hi'));
      await flush();
      const { id } = posts[0].request;
      if (cleared) expect(driver.clear('whatsapp', id, FIRST)).toBe(op === 'send');
      if (how === 'closed') driver.stopped('whatsapp'); else await vi.advanceTimersByTimeAsync(CALL_LIMIT_MS);
      // A page that hung until now must not send any more.
      expect(driver.clear('whatsapp', id, FIRST)).toBe(false);
      return res;
    };
    expect(await lose('send', true, 'time')).toBe('Unconfirmed');
    expect(await lose('send', true, 'closed')).toBe('Unconfirmed');
    expect(await lose('send', false, 'time')).toBe('Timeout');
    expect(await lose('send', false, 'closed')).toBe('Failed');
    expect(await lose('compose', true, 'time')).toBe('Timeout');
    expect(await lose('compose', true, 'closed')).toBe('Failed');
  });

  it('asks the next page when the first one goes away without an answer', async () => {
    for (const op of ['find', 'compose', 'send'] as const) {
      const { driver, posts } = setup();
      const res = outcome(op === 'find' ? driver.find(work, 'gail') : driver[op](work, 'k', 'hi'));
      // The first page had it from the start. The sign-in page has only just loaded.
      await vi.advanceTimersByTimeAsync(REPEAT_MS * 10);
      driver.reply('whatsapp', { id: posts.at(-1)!.request.id, from: NEXT, kind: 'failed', code: 'NotSignedIn', message: '' });
      expect(await res, op).toBe('NotSignedIn');
    }
  });

  it('clears one page to send, once, and from then on hears no other', async () => {
    const { driver, posts } = setup();
    const res = outcome(driver.send(work, 'k', 'hi'));
    await flush();
    const { id } = posts[0].request;
    expect(driver.clear('whatsapp', id - 1, FIRST)).toBe(false);
    expect(driver.clear('whatsapp-2', id, FIRST)).toBe(false);
    expect(driver.clear('whatsapp', id, FIRST)).toBe(true);
    expect(driver.clear('whatsapp', id, FIRST)).toBe(false);
    expect(driver.clear('whatsapp', id, NEXT)).toBe(false);
    await vi.advanceTimersByTimeAsync(REPEAT_MS * 4);
    expect(posts).toHaveLength(1);
    // It can't know what the page before it did with the message.
    driver.reply('whatsapp', { id, from: NEXT, kind: 'failed', code: 'NotSignedIn', message: '' });
    expect(driver.isActive('whatsapp')).toBe(true);
    driver.reply('whatsapp', { id, from: FIRST, kind: 'done' });
    expect(await res).toBe('ok');
  });

  it('ignores a late answer and one from another service', async () => {
    const { driver, posts } = setup();
    const res = outcome(driver.compose(work, 'k', 'hi'));
    await flush();
    const { id } = posts[0].request;
    driver.reply('whatsapp-2', { id, from: FIRST, kind: 'done' });
    driver.reply('whatsapp', { id: id - 1, from: FIRST, kind: 'done' });
    expect(driver.isActive('whatsapp')).toBe(true);
    driver.stopped('whatsapp');
    expect(await res).toBe('Failed');
    driver.reply('whatsapp', { id, from: FIRST, kind: 'done' });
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
