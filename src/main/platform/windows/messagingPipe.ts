import { createServer, type Server, type Socket } from 'node:net';
import { userInfo } from 'node:os';
import { MESSAGING_VERSION, publicError, type Messaging } from '../../messaging';

/**
 * Connected Apps on Windows, where there is no D-Bus: a named pipe with the same calls and the
 * same errors, as one line of JSON for each request and each answer. The contract is in
 * docs/connected-apps.md.
 *
 * Pipe names are shared by the whole computer, and two users can be signed in at once, so the
 * user's name is part of it. Windows lets no other user write to a pipe made this way. They can
 * open it to listen, so nothing is ever said here that wasn't asked for.
 */
export function pipePath(user: string = userInfo().username): string {
  return `\\\\.\\pipe\\chat.loft.Loft-${user}`;
}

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
  const say = (answer: Answer): void => {
    // The caller may be gone by now. What it asked for was still done.
    if (socket.writable) socket.write(`${JSON.stringify(answer)}\n`);
  };
  socket.on('error', () => {}); // a caller that ended without closing the pipe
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
      void answerLine(messaging, rest.subarray(0, end)).then(say);
      rest = rest.subarray(end + 1);
    }
  });
}

/** Resolves once other programs can connect, and rejects when the name is taken. */
export function startMessagingPipe(messaging: Messaging, path: string = pipePath()): Promise<Server> {
  return new Promise((resolve, reject) => {
    const server = createServer((socket) => serve(socket, messaging));
    server.once('error', reject);
    server.listen(path, () => {
      server.off('error', reject);
      server.on('error', (err) => console.error('Connected Apps pipe:', err));
      resolve(server);
    });
  });
}
