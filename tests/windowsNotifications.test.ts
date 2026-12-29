import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { resolve } from 'node:path';
import type { Notification as ElectronNotification } from 'electron';
import { createHelper, type HelperProcess } from '../src/main/platform/windows/helper';
import { createStoreAutostart } from '../src/main/platform/windows/autostart';
import { createToasts, toastXml, xmlText } from '../src/main/platform/windows/toasts';

const message = {
  service: 'whatsapp-2', appName: 'Work & Co', appIcon: resolve('/icons/whatsapp.png'),
  summary: 'Ann <3', body: 'hi "there"',
};

describe('text in a Windows notification', () => {
  it('escapes what XML would read as markup', () => {
    expect(xmlText(`<b> & "c" 'd'`)).toBe('&lt;b&gt; &amp; &quot;c&quot; &apos;d&apos;');
  });

  it('drops characters XML does not allow, which would lose the whole notification', () => {
    expect(xmlText('a\u0000b\u001Fc\uD83Dd\uFFFEe')).toBe('abcde');
    expect(xmlText('line\nnext 👋')).toBe('line\nnext 👋');
  });

  it('is cut between characters, never inside an emoji or an escape', () => {
    expect(xmlText('👋👋👋', 9)).toBe('👋👋…');
    expect(xmlText('a&&', 8)).toBe('a&amp;…');
    expect(xmlText('abc', 3)).toBe('abc');
  });

  it('stays under the 5 KB Windows accepts, whatever the message', () => {
    for (const c of ['a', '"', '👋', '字']) {
      const xml = toastXml({ ...message, appName: c.repeat(9000), summary: c.repeat(9000), body: c.repeat(9000) }, 'tag');
      expect(Buffer.byteLength(xml)).toBeLessThan(3500);
      // Windows counts in a form that takes two bytes for a plain letter.
      expect(Buffer.byteLength(xml, 'utf16le')).toBeLessThan(5000);
    }
  });
});

describe('a Windows notification', () => {
  it('names the account, since Windows only says Loft', () => {
    const xml = toastXml(message, 'tag');
    expect(xml).toContain('<text>Ann &lt;3</text><text>hi &quot;there&quot;</text>');
    expect(xml).toContain('<text placement="attribution">Work &amp; Co</text>');
    expect(xml).toContain('<audio silent="true"/>');
    expect(xml).toContain('launch="type=click&amp;tag=tag&amp;service=whatsapp-2"');
  });

  it('shows the sender in a circle, or the service when there is no picture', () => {
    expect(toastXml({ ...message, imagePath: resolve('/a b/ann.png') }, 't'))
      .toMatch(/hint-crop="circle" src="file:\/\/\/.*a%20b\/ann\.png"/);
    expect(toastXml(message, 't')).toMatch(/placement="appLogoOverride" src="file:\/\/\/.*whatsapp\.png"/);
  });

  it('is titled with the account when the message has no title', () => {
    expect(toastXml({ ...message, summary: '', body: '' }, 't')).toContain('<text>Work &amp; Co</text><text placement');
  });
});

describe('clicks on Windows notifications', () => {
  class Fake extends EventEmitter {
    static all: Fake[] = [];
    static supported = true;
    static activated?: (d: { arguments: string }) => void;
    static isSupported = () => Fake.supported;
    static handleActivation = (cb: (d: { arguments: string }) => void) => { Fake.activated = cb; };
    show = vi.fn();
    close = vi.fn();
    constructor(readonly options: { id: string; toastXml: string }) { super(); Fake.all.push(this); }
    /** What Windows hands back with a click. */
    get launch() { return /launch="([^"]*)"/.exec(this.options.toastXml)![1].replaceAll('&amp;', '&'); }
  }
  const make = () => createToasts(Fake as unknown as typeof ElectronNotification);

  beforeEach(() => { Fake.all = []; Fake.supported = true; Fake.activated = undefined; });

  it('open the right one, once, however often Windows reports the click', async () => {
    const toasts = make();
    const clicked = vi.fn();
    const old = vi.fn();
    toasts.onActionDefault(clicked);
    toasts.onOldClick(old);
    await toasts.notify(message);
    const second = await toasts.notify(message);
    expect(Fake.all[1].show).toHaveBeenCalled();
    Fake.activated!({ arguments: Fake.all[1].launch });
    Fake.all[1].emit('click', {});
    expect(clicked.mock.calls).toEqual([[second]]);
    expect(old).not.toHaveBeenCalled();
  });

  it('still work from the notification centre, after the banner has gone', async () => {
    const toasts = make();
    const clicked = vi.fn();
    toasts.onActionDefault(clicked);
    const id = await toasts.notify(message);
    Fake.all[0].emit('close', { reason: 'timedOut' });
    Fake.all[0].emit('click', {});
    expect(clicked).toHaveBeenCalledWith(id);
  });

  it('open the service when the notification is from before Loft was started', () => {
    const toasts = make();
    const old = vi.fn();
    toasts.onOldClick(old);
    Fake.activated!({ arguments: 'type=click&tag=gone&service=whatsapp-2' });
    Fake.activated!({ arguments: '' });
    expect(old.mock.calls).toEqual([['whatsapp-2']]);
  });

  it('say so when Windows has no notifications to offer', () => {
    Fake.supported = false;
    expect(make).toThrow('not available');
  });

  it('work for a call, which stays up until it is taken down', async () => {
    const toasts = make();
    const clicked = vi.fn();
    toasts.onActionDefault(clicked);
    const first = await toasts.notify(message);
    const call = await toasts.notify({ ...message, call: { urgent: true }, replaces: first });
    const [before, now] = Fake.all;
    expect(call).toBe(first);
    expect(now.options.id).toBe(before.options.id);
    expect(now.options.toastXml).toContain('scenario="incomingCall"');
    // Without a button, Windows treats it like any other.
    const button = /<action [^>]*arguments="([^"]*)"/.exec(now.options.toastXml)![1].replaceAll('&amp;', '&');
    expect(button).toBe(now.launch);
    before.emit('close', { reason: 'userCanceled' }); // the one that was replaced
    toasts.close(call);
    expect(now.close).toHaveBeenCalled();
    toasts.close(call);
    expect(now.close).toHaveBeenCalledTimes(1);
  });

  it('log a notification that Windows turned down', async () => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
    await make().notify(message);
    Fake.all[0].emit('failed', {}, 'Settings prevent the notification');
    expect(quiet).toHaveBeenCalledWith(expect.any(String), 'Settings prevent the notification');
    quiet.mockRestore();
  });
});

/** Let the text sent through a stream arrive. */
const arrive = () => new Promise((r) => setImmediate(() => setImmediate(r)));

describe('the Windows helper', () => {
  function setup() {
    const runs: Array<HelperProcess & { said: string[]; say(line: string): void; end(): void }> = [];
    const timers: Array<{ fn: () => void; ms: number } | undefined> = [];
    const log = vi.fn();
    const helper = createHelper({
      run: () => {
        const events = new EventEmitter();
        const stdin = new PassThrough();
        const stdout = new PassThrough();
        const said: string[] = [];
        stdin.on('data', (d) => said.push(String(d)));
        const p = {
          stdin, stdout, said, kill: vi.fn(),
          on: (e: string, cb: (arg: unknown) => void) => events.on(e, cb),
          say: (line: string) => { stdout.write(`${line}\n`); },
          end: () => { events.emit('exit', 1); },
        };
        runs.push(p);
        return p;
      },
      setTimer: (fn, ms) => timers.push({ fn, ms }) - 1,
      clearTimer: (t) => { if (typeof t === 'number') timers[t] = undefined; },
      log,
    });
    const due = () => timers.flatMap((t) => (t ? [t.ms] : []));
    const fire = (ms: number) => {
      const i = timers.findIndex((t) => t?.ms === ms);
      const { fn } = timers[i]!;
      timers[i] = undefined;
      fn();
    };
    return { helper, runs, log, due, fire };
  }

  it('passes on Do Not Disturb, once per change', async () => {
    const { helper, runs } = setup();
    const changes = vi.fn();
    helper.onDnd(changes);
    helper.start();
    expect(helper.dnd()).toBe(false);
    for (const line of ['dnd off', 'dnd on', 'dnd on', 'dnd unknown']) runs[0].say(line);
    await arrive();
    expect(changes.mock.calls).toEqual([[true], [false]]);
  });

  it('matches answers to questions, a late one included', async () => {
    const { helper, runs, fire } = setup();
    helper.start();
    const slow = helper.startup('read');
    fire(5_000);
    expect(await slow).toBeUndefined();
    const next = helper.startup('enable');
    runs[0].say('startup disabled');
    runs[0].say('startup enabled');
    expect(await next).toBe('enabled');
    await arrive();
    expect(runs[0].said.join('')).toBe('startup read\nstartup enable\n');
  });

  it('says which window is in front, if it knows', async () => {
    const { helper, runs } = setup();
    helper.start();
    const answers = [helper.front(), helper.startup('read'), helper.front(), helper.front()];
    for (const line of ['front 132276', 'startup enabled', 'front 0', 'front']) runs[0].say(line);
    expect(await Promise.all(answers)).toEqual([132276, 'enabled', 0, undefined]);
  });

  it('is started again when it ends by itself, but not for ever', async () => {
    const { helper, runs, due, fire, log } = setup();
    helper.start();
    const question = helper.startup('read');
    runs[0].end();
    expect(await question).toBeUndefined();
    for (const [i, wait] of [1_000, 10_000, 60_000].entries()) {
      expect(due()).toContain(wait);
      fire(wait);
      runs[i + 1].end();
    }
    expect(runs).toHaveLength(4);
    expect(due().filter((ms) => ms !== 5_000)).toEqual([]);
    expect(log).toHaveBeenLastCalledWith(expect.stringContaining('doing without it'));
    expect(await helper.startup('read')).toBeUndefined();
  });

  it('stays stopped', () => {
    const { helper, runs, due } = setup();
    helper.start();
    helper.stop();
    expect(runs[0].kill).toHaveBeenCalled();
    runs[0].end();
    expect(due()).toEqual([]);
    helper.start();
    expect(runs).toHaveLength(1);
  });

  it('that cannot be started costs nothing but what it does', () => {
    const log = vi.fn();
    const helper = createHelper({
      run: () => { throw new Error('ENOENT'); }, setTimer: () => 0, clearTimer: () => {}, log,
    });
    expect(() => helper.start()).not.toThrow();
    expect(helper.dnd()).toBe(false);
  });
});

describe('start at login from the Microsoft Store', () => {
  let state: 'enabled' | 'disabled' | 'blocked' | undefined;
  const startup = vi.fn(async (command: string) => {
    if (state !== undefined && state !== 'blocked' && command !== 'read') {
      state = command === 'enable' ? 'enabled' : 'disabled';
    }
    return state;
  });
  beforeEach(() => { state = 'disabled'; });
  afterEach(() => { startup.mockClear(); });

  it('is switched on and off through the helper', async () => {
    const autostart = createStoreAutostart({ startup });
    await autostart.recheck();
    expect(autostart.isEnabled()).toBe(false);
    await autostart.sync(true, true);
    expect(autostart.isEnabled()).toBe(true);
    await autostart.sync(false, true);
    expect(autostart.isEnabled()).toBe(false);
  });

  it('is blocked once the user said no, and notices when they allow it again', async () => {
    state = 'blocked';
    const autostart = createStoreAutostart({ startup });
    await autostart.recheck();
    await autostart.sync(true, true);
    expect(autostart.isEnabled()).toBe(false);
    expect(autostart.fix()).toBe('windows');
    expect(await autostart.recheck()).toBe(false);
    state = 'enabled';
    expect(await autostart.recheck()).toBe(true);
    expect(autostart.isEnabled()).toBe(true);
  });

  it('keeps the last answer when the helper does not reply', async () => {
    state = 'enabled';
    const autostart = createStoreAutostart({ startup });
    await autostart.recheck();
    state = undefined;
    expect(await autostart.recheck()).toBe(false);
    expect(autostart.isEnabled()).toBe(true);
  });
});
