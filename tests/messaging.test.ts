import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  createMessaging, unsafeTextReason, capabilitiesOf, MessagingError, MAX_TEXT_LENGTH,
  type Capability, type MessagingDriver,
} from '../src/main/messaging';
import { LoftMessagingObject, toDbusError } from '../src/main/platform/linux/dbus/messagingService';
import { listInstances } from '../src/main/instances';
import { KINDS } from '../src/main/registry';

const ALL: Capability[] = ['find', 'compose', 'send'];

function setup(over: { enabled?: boolean; can?: Record<string, Capability[]> } = {}) {
  const driver = {
    find: vi.fn<MessagingDriver['find']>(async () => ({ matches: [], complete: true })),
    compose: vi.fn<MessagingDriver['compose']>(async () => {}),
    send: vi.fn<MessagingDriver['send']>(async () => {}),
  };
  const enabled = over.enabled ?? true;
  const can = over.can ?? { whatsapp: ALL };
  const messaging = createMessaging({
    apps: {
      isEnabled: () => enabled,
      pair: (code) => {
        if (!enabled) return { ok: false, reason: 'disabled' };
        return code === '123456' ? { ok: true, token: 'good' } : { ok: false, reason: 'bad-code' };
      },
      authorize: (t) => (t === 'good' ? { id: '1', name: 'Ari', tokenHash: '', pairedAt: 0 } : null),
    },
    instances: () => listInstances({
      services: { whatsapp: {}, 'whatsapp-2': { kind: 'whatsapp', name: 'Work' }, slack: {} },
    }),
    capabilities: (kind) => can[kind] ?? [],
    driver,
  });
  const untouched = () => {
    for (const fn of Object.values(driver)) expect(fn).not.toHaveBeenCalled();
  };
  return { messaging, driver, untouched };
}

const codeOf = async (work: () => unknown): Promise<string> => {
  try { await work(); } catch (e) {
    if (e instanceof MessagingError) return e.code;
    throw e;
  }
  return 'none';
};

describe('refusals', () => {
  it('come in the agreed order, each before any page is touched', async () => {
    const off = setup({ enabled: false });
    expect(await codeOf(() => off.messaging.send('bad', 'nope', 'k', ''))).toBe('Disabled');
    off.untouched();

    const on = setup();
    expect(await codeOf(() => on.messaging.send('bad', 'nope', 'k', ''))).toBe('NotPaired');
    expect(await codeOf(() => on.messaging.send('good', 'nope', 'k', ''))).toBe('NoSuchAccount');
    expect(await codeOf(() => on.messaging.send('good', 'slack', 'k', ''))).toBe('NotSupported');
    expect(await codeOf(() => on.messaging.send('good', 'whatsapp', 'k', ''))).toBe('UnsafeText');
    on.untouched();
  });

  it('apply to find and compose too', async () => {
    const s = setup({ can: { whatsapp: ['find'] } });
    expect(await codeOf(() => s.messaging.find('bad', 'whatsapp', 'gail'))).toBe('NotPaired');
    expect(await codeOf(() => s.messaging.compose('good', 'whatsapp', 'k', 'hi'))).toBe('NotSupported');
    s.untouched();
    expect(await codeOf(() => s.messaging.find('good', 'whatsapp', 'gail'))).toBe('none');
  });

  it('go by account, so a second account is reached by its own id', async () => {
    const s = setup();
    await s.messaging.send('good', 'whatsapp-2', 'k', 'hi');
    expect(s.driver.send.mock.calls[0][0].id).toBe('whatsapp-2');
    expect(s.driver.send.mock.calls[0].slice(1)).toEqual(['k', 'hi']);
  });
});

describe('send', () => {
  let log: ReturnType<typeof vi.spyOn>;
  beforeEach(() => { log = vi.spyOn(console, 'error').mockImplementation(() => {}); });
  afterEach(() => { log.mockRestore(); });

  it('passes an agreed error through as it is', async () => {
    const s = setup();
    s.driver.send.mockRejectedValue(new MessagingError('DraftInTheWay', 'x'));
    expect(await codeOf(() => s.messaging.send('good', 'whatsapp', 'k', 'hi'))).toBe('DraftInTheWay');
  });

  it('never claims that nothing went when it does not know', async () => {
    const s = setup();
    s.driver.send.mockRejectedValue(new Error('the page went away'));
    expect(await codeOf(() => s.messaging.send('good', 'whatsapp', 'k', 'hi'))).toBe('Unconfirmed');
  });
});

describe('pairing and accounts', () => {
  it('names the reason a pairing failed', async () => {
    const s = setup();
    expect(s.messaging.pair('123456', 'Ari')).toBe('good');
    expect(await codeOf(() => s.messaging.pair('000000', 'Ari'))).toBe('BadCode');
    expect(await codeOf(() => setup({ enabled: false }).messaging.pair('123456', 'Ari'))).toBe('Disabled');
  });

  it('lists accounts with the switch off, but only for a paired app', async () => {
    const s = setup({ enabled: false });
    expect(await codeOf(() => s.messaging.listAccounts('bad'))).toBe('NotPaired');
    expect(s.messaging.listAccounts('good')).toEqual([
      { id: 'whatsapp', kind: 'whatsapp', name: 'WhatsApp', can: ALL },
      { id: 'whatsapp-2', kind: 'whatsapp', name: 'Work', can: ALL },
      { id: 'slack', kind: 'slack', name: 'Slack', can: [] },
    ]);
  });
});

describe('unsafeTextReason', () => {
  it('allows newlines, emoji and any script', () => {
    expect(unsafeTextReason('Running late\nسأتأخر 👩‍👩‍👧')).toBeNull();
  });

  it('refuses nothing at all, too much, and keys posing as text', () => {
    for (const t of ['', '  \n ', 'a\tb', 'a\rb', 'a\u0000b', 'a\u001bb']) {
      expect(unsafeTextReason(t)).not.toBeNull();
    }
    expect(unsafeTextReason('👍'.repeat(MAX_TEXT_LENGTH))).toBeNull();
    expect(unsafeTextReason('👍'.repeat(MAX_TEXT_LENGTH + 1))).not.toBeNull();
  });
});

describe('capabilitiesOf', () => {
  it('claims nothing that has not been proven on the live service', () => {
    const proven: Record<string, Capability[]> = { whatsapp: ALL, element: ALL, messenger: ALL, telegram: ALL, talk: ALL, slack: ALL };
    for (const k of KINDS) expect(capabilitiesOf(k.id)).toEqual(proven[k.id] ?? []);
    expect(capabilitiesOf('constructor')).toEqual([]);
  });
});

describe('the D-Bus object', () => {
  it('answers with the agreed error names', async () => {
    const obj = new LoftMessagingObject(setup().messaging);
    await expect(obj.Pair('000000', 'Ari')).rejects.toMatchObject({ type: 'chat.loft.Error.BadCode' });
    await expect(obj.Send('good', 'slack', 'k', 'hi')).rejects.toMatchObject({ type: 'chat.loft.Error.NotSupported' });
  });

  it('hands another program neither a stack trace nor our own wording for a crash', () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const e = toDbusError(new Error('ENOENT /home/someone/secret'));
    expect(e.type).toBe('chat.loft.Error.Failed');
    expect(e.text).not.toContain('secret');
    log.mockRestore();
  });

  it('leaves detail out rather than sending an empty one', async () => {
    const s = setup();
    s.driver.find.mockResolvedValue({
      matches: [
        { key: 'a', title: 'Gail Borg', type: 'person', detail: '+356 …123' },
        { key: 'b', title: 'Gail Camilleri', type: 'unknown' },
      ],
      complete: true,
    });
    const [matches, complete] = await new LoftMessagingObject(s.messaging).Find('good', 'whatsapp', 'gail');
    expect(complete).toBe(true);
    expect(matches).toMatchObject([
      ['a', 'Gail Borg', 'person', { detail: { signature: 's', value: '+356 …123' } }],
      ['b', 'Gail Camilleri', 'unknown', {}],
    ]);
  });
});
