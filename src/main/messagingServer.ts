import { createServer, type Server, type Socket } from 'node:net';
import { MESSAGING_VERSION, publicError, type Messaging } from './messaging';

/**
 * Connected Apps where there is no D-Bus: the same calls and the same errors, as one line of JSON
 * for each request and each answer. It goes through a named pipe on Windows and a socket on a Mac,
 * which are the same thing to Node. The contract is in docs/connected-apps.md.
 *
 * Nothing may ever be said here that wasn't asked for: other Windows users can listen in on a pipe
 * they open themselves.
 */

/** The longest message fits several times over, however the caller escapes it. */
export const MAX_LINE = 64 * 1024;

interface Method {
  params: readonly string[];
  run(messaging: Messaging, ...params: string[]): object | Promise<object>;
}

const METHODS: Readonly<Record<string, Method>> = {
  // The two properties of the D-Bus interface.
  Status: { params: [], run: (m) => ({ version: MESSAGING_VERSION, enabled: m.isEnabled() }) },
  Pair: { params: ['code', 'app'], run: (m, code, app) => ({ token: m.pair(code, app) }) },
  ListAccounts: { params: ['token'], run: (m, token) => ({ accounts: m.listAccounts(token) }) },
  Find: {
    params: ['token', 'account', 'query'],
    run: (m, token, account, query) => m.find(token, account, query),
  },
  Compose: {
    params: ['token', 'account', 'key', 'text'],
    run: async (m, token, account, key, text) => { await m.compose(token, account, key, text); return {}; },
  },
  Send: {
    params: ['token', 'account', 'key', 'text'],
    run: async (m, token, account, key, text) => { await m.send(token, account, key, text); return {}; },
  },
};

type Id = string | number | null;
interface Answer { id: Id; result?: object; error?: { name: string; message: string } }

/** A request that D-Bus would have refused before Loft saw it. Nothing was touched. */
class BadRequest extends Error {
  constructor(readonly code: 'InvalidArgs' | 'UnknownMethod', message: string) { super(message); }
}

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** Answer one request. Never rejects. */
export async function answerLine(messaging: Messaging, line: Uint8Array): Promise<Answer> {
  let id: Id = null;
  try {
    let request: unknown;
    try {
      // Strict, because the text may be a message: one in another encoding has to be refused,
      // not sent with its accents broken.
      request = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(line));
    } catch {
      throw new BadRequest('InvalidArgs', 'A request is one line of JSON, in UTF-8.');
    }
    if (!isObject(request)) throw new BadRequest('InvalidArgs', 'A request is a JSON object.');
    if (typeof request.id !== 'string' && typeof request.id !== 'number') {
      throw new BadRequest('InvalidArgs', '"id" has to be a string or a number.');
    }
    id = request.id;
    const { method: name, params = {} } = request;
    const method = typeof name === 'string' && Object.hasOwn(METHODS, name) ? METHODS[name] : undefined;
    if (!method) throw new BadRequest('UnknownMethod', 'Loft has no such method.');
    if (!isObject(params)) throw new BadRequest('InvalidArgs', '"params" has to be an object.');
    const values = method.params.map((p) => {
      const value = params[p];
      if (typeof value !== 'string') throw new BadRequest('InvalidArgs', `"${p}" has to be a string.`);
      // Half a character, which JSON can hold and a message can't.
      if (/\p{Cs}/u.test(value)) throw new BadRequest('InvalidArgs', `"${p}" is not valid Unicode.`);
      return value;
    });
    return { id, result: await method.run(messaging, ...values) };
  } catch (err) {
    if (err instanceof BadRequest) {
      return { id, error: { name: `chat.loft.Error.${err.code}`, message: err.message } };
    }
    return { id, error: publicError(err) };
  }
}

/** Requests from one program. It may send the next before the last is answered. */
function serve(socket: Socket, messaging: Messaging): void {
  let rest = Buffer.alloc(0);
  let running = 0;
  let done = false;
  const say = (answer: Answer): void => {
    // The caller may be gone by now. What it asked for was still done.
    if (socket.writable) socket.write(`${JSON.stringify(answer)}\n`);
  };
  const hangUp = (): void => { if (done && running === 0) socket.end(); };
  socket.on('error', () => {}); // a caller that ended without closing its end
  // It has nothing more to ask, and may still be waiting for answers, as `nc` does on a Mac.
  socket.on('end', () => { done = true; hangUp(); });
  socket.on('data', (data: Buffer) => {
    rest = Buffer.concat([rest, data]);
    for (;;) {
      const end = rest.indexOf(10);
      if ((end < 0 ? rest.length : end) > MAX_LINE) {
        socket.removeAllListeners('data');
        say({ id: null, error: { name: 'chat.loft.Error.InvalidArgs', message: 'The request is too long.' } });
        socket.end();
        return;
      }
      if (end < 0) return;
      running++;
      void answerLine(messaging, rest.subarray(0, end)).then((answer) => { say(answer); running--; hangUp(); });
      rest = rest.subarray(end + 1);
    }
  });
}

/** Resolves once other programs can connect, and rejects when the path is taken. */
export function startMessagingServer(messaging: Messaging, path: string): Promise<Server> {
  return new Promise((resolve, reject) => {
    const server = createServer({ allowHalfOpen: true }, (socket) => serve(socket, messaging));
    server.once('error', reject);
    server.listen(path, () => {
      server.off('error', reject);
      server.on('error', (err) => console.error('Connected Apps:', err));
      resolve(server);
    });
  });
}
