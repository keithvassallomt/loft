import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { connect, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { afterEach, describe, it, expect, vi } from 'vitest';
import { MessagingError, type Messaging } from '../src/main/messaging';
import { answerLine, MAX_LINE, startMessagingServer } from '../src/main/messagingServer';
import { startMessagingSocket } from '../src/main/platform/macos/messagingSocket';
import { pipePath } from '../src/main/platform/windows/messagingPipe';

function fake(over: Partial<Messaging> = {}): Messaging {
  return {
    isEnabled: () => true,
    pair: vi.fn(() => 'secret'),
    listAccounts: vi.fn(() => [{ id: 'slack', kind: 'slack', name: 'Work', can: ['find', 'send'] as const }]),
    find: vi.fn(async () => ({ matches: [{ key: 'D1', title: 'Gail', type: 'person' as const, detail: 'gail' }], complete: true })),
    compose: vi.fn(async () => {}),
    send: vi.fn(async () => {}),
    ...over,
  };
}
const ask = (m: Messaging, request: unknown) =>
  answerLine(m, Buffer.from(typeof request === 'string' ? request : JSON.stringify(request)));
const send = { id: 1, method: 'Send', params: { token: 't', account: 'slack', key: 'D1', text: 'Ħello 👋\nline two' } };

describe('a request in JSON', () => {
  it('reaches the same calls as D-Bus, with the arguments in the right places', async () => {
    const m = fake();
    expect(await ask(m, { id: 1, method: 'Status' })).toEqual({ id: 1, result: { version: 1, enabled: true } });
    expect(await ask(m, { id: 'a', method: 'Pair', params: { code: '123 456', app: 'Ari' } }))
      .toEqual({ id: 'a', result: { token: 'secret' } });
    expect(m.pair).toHaveBeenCalledWith('123 456', 'Ari');
    expect(await ask(m, { id: 2, method: 'ListAccounts', params: { token: 't' } }))
      .toEqual({ id: 2, result: { accounts: [{ id: 'slack', kind: 'slack', name: 'Work', can: ['find', 'send'] }] } });
    expect(await ask(m, { id: 3, method: 'Find', params: { query: 'gail', account: 'slack', token: 't' } }))
      .toEqual({ id: 3, result: { matches: [{ key: 'D1', title: 'Gail', type: 'person', detail: 'gail' }], complete: true } });
    expect(m.find).toHaveBeenCalledWith('t', 'slack', 'gail');
    expect(await ask(m, { ...send, method: 'Compose' })).toEqual({ id: 1, result: {} });
    expect(m.compose).toHaveBeenCalledWith('t', 'slack', 'D1', 'Ħello 👋\nline two');
    expect(m.send).not.toHaveBeenCalled();
    expect(await ask(m, send)).toEqual({ id: 1, result: {} });
    expect(m.send).toHaveBeenCalledWith('t', 'slack', 'D1', 'Ħello 👋\nline two');
  });

  it('gets the agreed error, and never our own details', async () => {
    const busy = fake({ send: async () => { throw new MessagingError('Busy', 'You are using it.'); } });
    expect(await ask(busy, send)).toEqual({ id: 1, error: { name: 'chat.loft.Error.Busy', message: 'You are using it.' } });
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
    const broken = fake({ find: async () => { throw new Error('C:\\Users\\someone\\secret'); } });
    const { error } = await ask(broken, { id: 1, method: 'Find', params: { token: 't', account: 'a', query: 'q' } });
    expect(error).toEqual({ name: 'chat.loft.Error.Failed', message: 'Something went wrong in Loft.' });
    quiet.mockRestore();
  });

  it('is refused with nothing touched when it is malformed', async () => {
    const m = fake();
    const refused = async (request: unknown): Promise<unknown> => {
      const a = await ask(m, request);
      return [a.id, a.error?.name];
    };
    const bad = 'chat.loft.Error.InvalidArgs';
    expect(await refused('')).toEqual([null, bad]);
    expect(await refused('{"id":1')).toEqual([null, bad]);
    expect(await refused([send])).toEqual([null, bad]);
    expect(await refused({ ...send, id: undefined })).toEqual([null, bad]);
    expect(await refused({ ...send, id: {} })).toEqual([null, bad]);
    expect(await refused({ ...send, params: ['t', 'slack', 'D1', 'hi'] })).toEqual([1, bad]);
    expect(await refused({ ...send, params: { ...send.params, text: undefined } })).toEqual([1, bad]);
    expect(await refused({ ...send, params: { ...send.params, text: 5 } })).toEqual([1, bad]);
    for (const method of ['send', 'constructor', 'toString', undefined, 3]) {
      expect(await refused({ ...send, method })).toEqual([1, 'chat.loft.Error.UnknownMethod']);
    }
    expect(m.send).not.toHaveBeenCalled();
  });

  it('is refused rather than sent garbled', async () => {
    const m = fake();
    const line = JSON.stringify({ ...send, params: { ...send.params, text: 'café' } });
    expect((await answerLine(m, Buffer.from(line, 'latin1'))).error?.name).toBe('chat.loft.Error.InvalidArgs');
    expect((await answerLine(m, Buffer.from(line, 'utf16le'))).error?.name).toBe('chat.loft.Error.InvalidArgs');
    expect((await ask(m, line.replace('café', 'half \\ud83d'))).error?.name).toBe('chat.loft.Error.InvalidArgs');
    expect(m.send).not.toHaveBeenCalled();
    // Windows tools like to put a mark in front, and to end lines their own way.
    expect(await ask(m, `\ufeff${line}\r`)).toEqual({ id: 1, result: {} });
    expect(m.send).toHaveBeenCalledWith('t', 'slack', 'D1', 'café');
  });
});

describe('the way in for other programs', () => {
  const open: Array<() => void> = [];
  afterEach(() => { for (const f of open.splice(0).reverse()) f(); });

  // Node serves a pipe on Windows and a socket file on Linux with the same code.
  async function start(m: Messaging): Promise<{ path: string; dial(): Promise<{ socket: Socket; next(): Promise<unknown> }> }> {
    const dir = mkdtempSync(join(tmpdir(), 'loft-pipe-'));
    open.push(() => rmSync(dir, { recursive: true, force: true }));
    const path = process.platform === 'win32' ? `\\\\.\\pipe\\loft-test-${process.pid}-${Date.now()}` : join(dir, 's');
    const server = await startMessagingServer(m, path);
    open.push(() => server.close());
    return {
      path,
      dial: async () => {
        const socket = connect(path);
        open.push(() => socket.destroy());
        await new Promise((r) => socket.once('connect', r));
        const lines = createInterface({ input: socket })[Symbol.asyncIterator]();
        return { socket, next: async () => { const l = await lines.next(); return l.done ? 'closed' : JSON.parse(l.value as string); } };
      },
    };
  }

  it('has the name of the user in it on Windows, where all users share the names', () => {
    expect(pipePath('gail')).toBe('\\\\.\\pipe\\chat.loft.Loft-gail');
  });

  it('puts split requests back together, in the middle of a letter too', async () => {
    const m = fake();
    const { socket, next } = await (await start(m)).dial();
    const bytes = Buffer.from(`${JSON.stringify(send)}\n${JSON.stringify({ id: 2, method: 'Status' })}\n`);
    const cut = bytes.indexOf(Buffer.from('👋')) + 2;
    socket.write(bytes.subarray(0, cut));
    await new Promise((r) => setTimeout(r, 20));
    socket.write(bytes.subarray(cut));
    const answers = [await next(), await next()] as Array<{ id: number }>;
    expect(answers.map((a) => a.id).sort()).toEqual([1, 2]);
    expect(m.send).toHaveBeenCalledWith('t', 'slack', 'D1', 'Ħello 👋\nline two');
  });

  it('answers a quick call while a slow one is running', async () => {
    let done!: () => void;
    const { socket, next } = await (await start(fake({ send: () => new Promise<void>((r) => { done = r; }) }))).dial();
    socket.write(`${JSON.stringify(send)}\n${JSON.stringify({ id: 2, method: 'Status' })}\n`);
    expect(await next()).toMatchObject({ id: 2 });
    done();
    expect(await next()).toEqual({ id: 1, result: {} });
  });

  it('hangs up on a request with no end, and goes on serving others', async () => {
    const pipe = await start(fake());
    const { socket, next } = await pipe.dial();
    socket.write('x'.repeat(MAX_LINE + 1));
    expect(await next()).toMatchObject({ id: null, error: { name: 'chat.loft.Error.InvalidArgs' } });
    expect(await next()).toBe('closed');
    const other = await pipe.dial();
    other.socket.write('{"id":1,"method":"Status"}\n');
    expect(await other.next()).toMatchObject({ id: 1 });
  });

  it('finishes a call whose caller has gone', async () => {
    let done!: () => void;
    const m = fake({ send: vi.fn(() => new Promise<void>((r) => { done = r; })) });
    const pipe = await start(m);
    const { socket } = await pipe.dial();
    socket.write(`${JSON.stringify(send)}\n`);
    await vi.waitFor(() => expect(m.send).toHaveBeenCalled());
    socket.destroy();
    await new Promise((r) => setTimeout(r, 20));
    done();
    const other = await pipe.dial();
    other.socket.write('{"id":1,"method":"Status"}\n');
    expect(await other.next()).toMatchObject({ id: 1 });
  });

  it('still answers a caller that has said it will ask nothing more, and then hangs up', async () => {
    let done!: () => void;
    const { socket, next } = await (await start(fake({ send: () => new Promise<void>((r) => { done = r; }) }))).dial();
    socket.end(`${JSON.stringify(send)}\n${JSON.stringify({ id: 2, method: 'Status' })}\n`);
    expect(await next()).toMatchObject({ id: 2 });
    done();
    expect(await next()).toEqual({ id: 1, result: {} });
    expect(await next()).toBe('closed');
  });

  it.skipIf(process.platform === 'win32')('works on a Mac after a Loft that crashed', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'loft-socket-'));
    open.push(() => rmSync(dir, { recursive: true, force: true }));
    const path = join(dir, 's');
    writeFileSync(path, ''); // what is left of a socket is a file nobody listens on
    await expect(startMessagingServer(fake(), path)).rejects.toMatchObject({ code: 'EADDRINUSE' });
    const server = await startMessagingSocket(fake(), path);
    open.push(() => server.close());
    const socket = connect(path);
    await new Promise((r) => socket.once('connect', r));
    socket.destroy();
  });

  it('says so when another program has the name', async () => {
    const { path } = await start(fake());
    await expect(startMessagingServer(fake(), path)).rejects.toMatchObject({ code: 'EADDRINUSE' });
  });
});
