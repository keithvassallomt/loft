import { describe, it, expect, vi } from 'vitest';
import { RECENT_INPUT_MS, TIDY_MS, startMessagingBridge } from '../src/preload/messaging/bridge';
import { PageError, type JobContext, type MessagingPage } from '../src/preload/messaging/page';
import { CLEAR_CHANNEL, type PageReply, type PageRequest } from '../src/shared/messagingWire';

function setup(page: Partial<MessagingPage>, focused = false) {
  const sent: PageReply[] = [];
  const clear = vi.fn(async (_channel: string, _id: number, _from: number): Promise<unknown> => true);
  let deliver: (r: PageRequest) => void = () => {};
  const input = new Map<string, (e: Event) => void>();
  const clock = { now: 100_000 };
  let holds = 0;
  startMessagingBridge(
    { sendTouchesPage: true, list: async () => ({ chats: [], complete: true }), compose: async () => {}, send: async () => {}, ...page },
    {
      ipc: { on: (_c, fn) => { deliver = (r) => fn({}, r); }, send: (_c, r) => { sent.push(r); }, invoke: clear },
      win: { addEventListener: ((t: string, fn: (e: Event) => void) => { input.set(t, fn); }) as Window['addEventListener'] },
      doc: { hasFocus: () => focused },
      frames: { hold: () => { holds += 1; return () => { holds -= 1; }; } },
      now: () => clock.now,
      sleep: async () => {},
    },
  );
  const press = (isTrusted = true): void => input.get('keydown')!({ isTrusted } as Event);
  const settled = (): Promise<void> => vi.waitFor(() => { expect(sent).not.toHaveLength(0); });
  return { sent, clear, clock, press, settled, deliver: (r: PageRequest) => deliver(r), holds: () => holds };
}
// The clock in setup() starts at 100,000 and only moves when a test moves it.
const list = (id: number): PageRequest => ({ id, job: { op: 'list' }, deadline: 101_000 });
const write = (id: number, deadline = 200_000): PageRequest => ({ id, job: { op: 'compose', key: 'k', text: 't' }, deadline });
const send = (id: number, deadline = 200_000): PageRequest => ({ id, job: { op: 'send', key: 'k', text: 't' }, deadline });

describe('startMessagingBridge', () => {
  it('runs with frames held, and answers once however often it is asked', async () => {
    let held = -1;
    const run = vi.fn(async () => { held = b.holds(); return { chats: [], complete: true }; });
    const b = setup({ list: run });
    b.deliver(list(1)); b.deliver(list(1));
    await b.settled();
    b.deliver(list(1));
    expect(run).toHaveBeenCalledOnce();
    expect(held).toBe(1);
    expect(b.holds()).toBe(0);
    expect(b.sent).toEqual([{ id: 1, from: expect.any(Number), kind: 'done', list: { chats: [], complete: true } }]);
  });

  it('refuses to write while the user is using the page, but still reads the list', async () => {
    const compose = vi.fn(async () => {});
    const b = setup({ compose }, true);
    b.press();
    b.clock.now += RECENT_INPUT_MS - 1;
    b.deliver(write(1));
    await b.settled();
    expect(b.sent.at(-1)).toMatchObject({ kind: 'failed', code: 'Busy' });
    expect(compose).not.toHaveBeenCalled();
    b.deliver(list(2));
    await vi.waitFor(() => expect(b.sent.at(-1)).toMatchObject({ id: 2, kind: 'done' }));
    b.clock.now += 1;
    b.deliver(write(3));
    await vi.waitFor(() => expect(b.sent.at(-1)).toMatchObject({ id: 3, kind: 'done' }));
  });

  it('writes when the last key press was here but the user has moved to another app', async () => {
    const b = setup({}, false);
    b.press();
    b.deliver(write(1));
    await b.settled();
    expect(b.sent.at(-1)).toMatchObject({ kind: 'done' });
  });

  it("stops for the user's keys during a call, not for the ones Loft makes up", async () => {
    const during = (trusted: boolean) => async (_k: string, _t: string, ctx: JobContext): Promise<void> => {
      b.clock.now += 1; b.press(trusted); ctx.check();
    };
    let b = setup({ compose: (...a) => during(false)(...a) });
    b.deliver(write(1)); await b.settled();
    expect(b.sent.at(-1)).toMatchObject({ kind: 'done' });
    b = setup({ compose: (...a) => during(true)(...a) });
    b.deliver(write(1)); await b.settled();
    expect(b.sent.at(-1)).toMatchObject({ kind: 'failed', code: 'Busy' });
  });

  it('does not even begin a job whose time is already up', async () => {
    const run = vi.fn(async () => {});
    const b = setup({ send: run, compose: run });
    // As after a hang or a sleep: the caller was told long ago that nothing went.
    b.deliver(send(1, 100_000));
    await b.settled();
    expect(b.sent.at(-1)).toMatchObject({ kind: 'failed', code: 'Timeout' });
    expect(run).not.toHaveBeenCalled();
  });

  it('refuses to send while the user is using the page', async () => {
    const run = vi.fn(async () => {});
    const b = setup({ send: run }, true);
    b.press();
    b.deliver(send(1)); await b.settled();
    expect(b.sent.at(-1)).toMatchObject({ code: 'Busy' });
    expect(run).not.toHaveBeenCalled();
  });

  it('sends under the user\'s hands when sending never touches the page, but still will not write', async () => {
    const send_ = async (_k: string, _t: string, ctx: JobContext): Promise<void> => { b.clock.now += 1; b.press(); ctx.check(); };
    const b = setup({ sendTouchesPage: false, send: send_ }, true);
    b.press();
    b.deliver(send(1)); await b.settled();
    expect(b.sent.at(-1)).toMatchObject({ id: 1, kind: 'done' });
    b.deliver(write(2));
    await vi.waitFor(() => expect(b.sent.at(-1)).toMatchObject({ id: 2, code: 'Busy' }));
  });

  it("won't promise that nothing went when a send breaks off after it was cleared", async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    let b = setup({ send: async (_k, _t, ctx) => { await ctx.clearToSend(); throw new TypeError('x'); } });
    b.deliver(send(1)); await b.settled();
    expect(b.sent.at(-1)).toMatchObject({ kind: 'failed', code: 'Unconfirmed' });
    b = setup({ send: async () => { throw new TypeError('x'); } });
    b.deliver(send(1)); await b.settled();
    expect(b.sent.at(-1)).toMatchObject({ kind: 'failed', code: 'Failed' });
    log.mockRestore();
  });

  it('asks Loft before sending, and takes anything but a yes for a no', async () => {
    const after = vi.fn();
    for (const answer of [true, false, undefined]) {
      const b = setup({ send: async (_k, _t, ctx) => { await ctx.clearToSend(); after(); } });
      b.clear.mockResolvedValue(answer);
      b.deliver(send(7)); await b.settled();
      expect(b.clear).toHaveBeenCalledExactlyOnceWith(CLEAR_CHANNEL, 7, b.sent[0].from);
      expect(b.sent.at(-1)).toMatchObject(answer ? { kind: 'done' } : { kind: 'failed', code: 'Timeout' });
    }
    expect(after).toHaveBeenCalledOnce();
  });

  it('answers first, then puts the page back, and only then takes the next job', async () => {
    const steps: string[] = [];
    const b = setup({
      send: async (_k, _t, ctx) => { ctx.afterwards(async () => { steps.push(`tidy, held ${b.holds()}, answered ${b.sent.some((r) => r.kind === 'done')}`); }); },
      list: async () => { steps.push('list'); return { chats: [], complete: true }; },
    });
    b.deliver(send(1)); b.deliver(list(2));
    await vi.waitFor(() => expect(b.sent.at(-1)).toMatchObject({ id: 2, kind: 'done' }));
    expect(steps).toEqual(['tidy, held 1, answered true', 'list']);
    await vi.waitFor(() => expect(b.holds()).toBe(0));
  });

  it("stops putting the page back when the user takes over or it drags on, and the answer stands", async () => {
    const tidied = async (before: (b: ReturnType<typeof setup>) => void): Promise<string> => {
      let end = 'pending';
      const b = setup({
        send: async (_k, _t, ctx) => {
          ctx.afterwards(async (tidy) => {
            before(b);
            try { tidy.check(); end = 'finished'; } catch (err) { end = (err as PageError).code; throw err; }
          });
        },
      });
      b.deliver(send(1));
      await vi.waitFor(() => expect(end).not.toBe('pending'));
      expect(b.sent).toEqual([{ id: 1, from: expect.any(Number), kind: 'done' }]);
      return end;
    };
    expect(await tidied(() => {})).toBe('finished');
    expect(await tidied((b) => { b.clock.now += 1; b.press(); })).toBe('Busy');
    expect(await tidied((b) => { b.clock.now += TIDY_MS; })).toBe('Timeout');
  });

  it('runs out of time by its own clock, and passes on what went wrong', async () => {
    let b = setup({ list: async (ctx) => { b.clock.now += 1_000; ctx.check(); return { chats: [], complete: true }; } });
    b.deliver(list(1)); await b.settled();
    expect(b.sent.at(-1)).toMatchObject({ code: 'Timeout' });
    b = setup({ compose: async () => { throw new PageError('NotFound', 'gone'); } });
    b.deliver(write(1)); await b.settled();
    expect(b.sent.at(-1)).toEqual({ id: 1, from: expect.any(Number), kind: 'failed', code: 'NotFound', message: 'gone' });
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    b = setup({ compose: async () => { throw new TypeError('secret path'); } });
    b.deliver(write(1)); await b.settled();
    expect(b.sent.at(-1)).toMatchObject({ code: 'Failed', message: 'Something went wrong on the page.' });
    log.mockRestore();
  });
});
