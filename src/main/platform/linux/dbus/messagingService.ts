import * as dbus from 'dbus-next';
import { MessagingError, type Messaging } from '../../../messaging';

const { Interface, ACCESS_READ } = dbus.interface;
const { DBusError, Variant } = dbus;

export const MESSAGING_IFACE = 'chat.loft.Messaging';
const ERROR_PREFIX = 'chat.loft.Error.';
/** Raised when a member changes meaning. */
const VERSION = 1;

/**
 * Turn whatever a call threw into one of the agreed error names. dbus-next answers any other
 * exception with its stack trace, which would hand another program our file paths and give it
 * a name the contract does not list.
 */
export function toDbusError(err: unknown): InstanceType<typeof DBusError> {
  if (err instanceof MessagingError) return new DBusError(ERROR_PREFIX + err.code, err.message);
  console.error('Messaging: call failed:', err);
  return new DBusError(`${ERROR_PREFIX}Failed`, 'Something went wrong in Loft.');
}

async function answer<T>(work: () => T | Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (err) {
    throw toDbusError(err);
  }
}

/**
 * Exported on the root object, beside chat.loft.Loft.
 *
 * The token is an argument of every call rather than a login per connection because dbus-next
 * hands a method its arguments and nothing about who sent them.
 */
export class LoftMessagingObject extends Interface {
  constructor(private messaging: Messaging) { super(MESSAGING_IFACE); }

  get Version(): number { return VERSION; }
  get Enabled(): boolean { return this.messaging.isEnabled(); }

  Pair(code: string, app: string): Promise<string> {
    return answer(() => this.messaging.pair(code, app));
  }

  ListAccounts(token: string): Promise<[string, string, string, string[]][]> {
    return answer(() => this.messaging.listAccounts(token)
      .map((a): [string, string, string, string[]] => [a.id, a.kind, a.name, [...a.can]]));
  }

  Find(token: string, account: string, query: string): Promise<[unknown[], boolean]> {
    return answer(async () => {
      const { matches, complete } = await this.messaging.find(token, account, query);
      return [
        matches.map((m) => [
          m.key, m.title, m.type,
          m.detail === undefined ? {} : { detail: new Variant('s', m.detail) },
        ]),
        complete,
      ] as [unknown[], boolean];
    });
  }

  Compose(token: string, account: string, key: string, text: string): Promise<void> {
    return answer(() => this.messaging.compose(token, account, key, text));
  }

  Send(token: string, account: string, key: string, text: string): Promise<void> {
    return answer(() => this.messaging.send(token, account, key, text));
  }

  /** Tell watchers that the switch moved. */
  announceEnabled(enabled: boolean): void {
    Interface.emitPropertiesChanged(this, { Enabled: enabled }, []);
  }
}
LoftMessagingObject.configureMembers({
  properties: {
    Version: { signature: 'u', access: ACCESS_READ },
    Enabled: { signature: 'b', access: ACCESS_READ },
  },
  methods: {
    Pair: { inSignature: 'ss', outSignature: 's' },
    ListAccounts: { inSignature: 's', outSignature: 'a(sssas)' },
    Find: { inSignature: 'sss', outSignature: 'a(sssa{sv})b' },
    Compose: { inSignature: 'ssss', outSignature: '' },
    Send: { inSignature: 'ssss', outSignature: '' },
  },
  signals: {},
});
