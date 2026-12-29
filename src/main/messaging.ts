import type { ConnectedApps } from './connectedApps';
import type { ServiceInstance } from './instances';

/**
 * What Connected Apps can ask for, minus the way in (D-Bus on Linux, a named pipe on Windows,
 * a socket on a Mac) and minus the pages.
 *
 * The contract is in docs/connected-apps.md, and the reasons behind it in
 * docs/ari-messaging-reply.md. One rule sits
 * above the rest: a message sent to the wrong person cannot be taken back, so every doubtful
 * case ends with nothing sent and an error saying so. Each error is therefore a promise about
 * what Loft did, not only a description of what went wrong.
 */
export type MessagingErrorCode =
  | 'Disabled' | 'NotPaired' | 'BadCode' | 'NoSuchAccount' | 'NotSupported' | 'NotSignedIn'
  | 'UnsafeText' | 'NotFound' | 'DraftInTheWay' | 'Busy' | 'Timeout' | 'Failed' | 'Unconfirmed';

export class MessagingError extends Error {
  constructor(readonly code: MessagingErrorCode, message: string) {
    super(message);
    this.name = 'MessagingError';
  }
}

/** Raised when a call changes meaning. */
export const MESSAGING_VERSION = 1;

/**
 * What a caller is told about something a call threw: always one of the agreed names. Anything
 * unplanned goes to the log instead, as it could hold our file paths.
 */
export function publicError(err: unknown): { name: string; message: string } {
  if (err instanceof MessagingError) return { name: `chat.loft.Error.${err.code}`, message: err.message };
  console.error('Messaging: call failed:', err);
  return { name: 'chat.loft.Error.Failed', message: 'Something went wrong in Loft.' };
}

export type Capability = 'find' | 'compose' | 'send';

/**
 * What each KIND can do today. A kind with no entry can do nothing. Ari reads this before it
 * promises the user anything, so a capability goes in here only once it has been proven on
 * the live service.
 */
const SUPPORT: Readonly<Record<string, readonly Capability[]>> = {
  whatsapp: ['find', 'compose', 'send'],
  element: ['find', 'compose', 'send'],
  messenger: ['find', 'compose', 'send'],
  telegram: ['find', 'compose', 'send'],
  talk: ['find', 'compose', 'send'],
  slack: ['find', 'compose', 'send'],
};

const DOING: Record<Capability, string> = {
  find: 'find chats', compose: 'write messages', send: 'send messages',
};

export function capabilitiesOf(kind: string): readonly Capability[] {
  return Object.hasOwn(SUPPORT, kind) ? SUPPORT[kind] : [];
}

export interface Account { id: string; kind: string; name: string; can: readonly Capability[] }

export interface Match {
  key: string;
  title: string;
  type: 'person' | 'group' | 'unknown';
  /** Tells same-named chats apart. Read aloud by Ari, so never anything from the messages. */
  detail?: string;
}
export interface FindResult { matches: Match[]; complete: boolean }

/** The part that touches a live page. Called only once every cheap refusal has passed. */
export interface MessagingDriver {
  find(account: ServiceInstance, query: string): Promise<FindResult>;
  compose(account: ServiceInstance, key: string, text: string): Promise<void>;
  send(account: ServiceInstance, key: string, text: string): Promise<void>;
}

export interface MessagingDeps {
  apps: Pick<ConnectedApps, 'isEnabled' | 'pair' | 'authorize'>;
  /** Installed accounts, not registry kinds. */
  instances(): readonly ServiceInstance[];
  capabilities(kind: string): readonly Capability[];
  driver: MessagingDriver;
}

export interface Messaging {
  isEnabled(): boolean;
  pair(code: string, app: string): string;
  listAccounts(token: string): Account[];
  find(token: string, account: string, query: string): Promise<FindResult>;
  compose(token: string, account: string, key: string, text: string): Promise<void>;
  send(token: string, account: string, key: string, text: string): Promise<void>;
}

export const MAX_TEXT_LENGTH = 2000;

/** Why this text must not be typed into a message box, or null when it may be. */
export function unsafeTextReason(text: string): string | null {
  if (text.trim() === '') return 'The message is empty.';
  // Code points, not UTF-16 units: an emoji is one character to the person who said it.
  if ([...text].length > MAX_TEXT_LENGTH) return `The message is over ${MAX_TEXT_LENGTH} characters.`;
  // A newline is the one control character a message can hold. The rest are keys, not text.
  if (/(?!\n)\p{Cc}/u.test(text)) return 'The message holds a control character.';
  return null;
}

export function createMessaging(deps: MessagingDeps): Messaging {
  const requireToken = (token: string): void => {
    if (!deps.apps.authorize(token)) {
      throw new MessagingError('NotPaired', 'This app is not paired with Loft.');
    }
  };

  /** Every refusal that needs no page, in the agreed order. */
  const admit = (token: string, account: string, need: Capability): ServiceInstance => {
    if (!deps.apps.isEnabled()) {
      throw new MessagingError('Disabled', "Connected Apps is switched off in Loft's settings.");
    }
    requireToken(token);
    const inst = deps.instances().find((i) => i.id === account);
    if (!inst) throw new MessagingError('NoSuchAccount', 'Loft has no account with that id.');
    if (!deps.capabilities(inst.kind).includes(need)) {
      throw new MessagingError('NotSupported', `Loft can't ${DOING[need]} in ${inst.displayName} yet.`);
    }
    return inst;
  };

  const requireSafeText = (text: string): void => {
    const reason = unsafeTextReason(text);
    if (reason) throw new MessagingError('UnsafeText', reason);
  };

  return {
    isEnabled: () => deps.apps.isEnabled(),

    pair(code, app) {
      const res = deps.apps.pair(code, app);
      if (res.ok) return res.token;
      if (res.reason === 'disabled') {
        throw new MessagingError('Disabled', "Connected Apps is switched off in Loft's settings.");
      }
      throw new MessagingError('BadCode', 'That code is wrong, used or out of date.');
    },

    // Works while the switch is off, so an app can still name what the user needs to turn on.
    listAccounts(token) {
      requireToken(token);
      return deps.instances().map((i) => ({
        id: i.id, kind: i.kind, name: i.displayName, can: deps.capabilities(i.kind),
      }));
    },

    async find(token, account, query) {
      const inst = admit(token, account, 'find');
      return deps.driver.find(inst, query);
    },

    async compose(token, account, key, text) {
      const inst = admit(token, account, 'compose');
      requireSafeText(text);
      return deps.driver.compose(inst, key, text);
    },

    async send(token, account, key, text) {
      const inst = admit(token, account, 'send');
      requireSafeText(text);
      try {
        await deps.driver.send(inst, key, text);
      } catch (err) {
        if (err instanceof MessagingError) throw err;
        // Something nobody planned for, and it may have struck after send was pressed.
        // `Failed` promises that nothing went, which is exactly what is not known here.
        console.error(`Messaging: send in ${inst.id} broke off:`, err);
        throw new MessagingError('Unconfirmed', 'Loft lost track of the message. It may have gone.');
      }
    },
  };
}
