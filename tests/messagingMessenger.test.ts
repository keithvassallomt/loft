// @vitest-environment jsdom
import { setImmediate as nextTurn } from 'node:timers';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { messengerPage } from '../src/preload/messaging/messenger';
import { PageError, type JobContext } from '../src/preload/messaging/page';

const ME = '100', GAIL = '61550000000001', SAM = '61550000000002', KIM = '61550000000003';
const DAY = 86_400_000;

/** A 64-bit number the way Messenger holds one: a pair of signed 32-bit halves. */
const big = (n: string | number): [number, number] => {
  const v = BigInt.asUintN(64, BigInt(n));
  return [Number(BigInt.asIntN(32, v >> 32n)), Number(BigInt.asIntN(32, v))];
};
const toText = ([hi, lo]: [number, number]): string => BigInt.asIntN(64, (BigInt(hi) << 32n) | BigInt.asUintN(32, BigInt(lo))).toString();

interface FakeChat {
  key: string; people?: string[]; type?: number; name?: string | null; folder?: string; parent?: number;
  daysAgo?: number; at?: number; nicknames?: Record<string, string>;
}

/** Messenger as measured on the live one: `pages` holds the older chats, one page per request. */
function fakeMessenger(chats: FakeChat[], opts: { pages?: FakeChat[][]; ready?: boolean; user?: string } = {}) {
  const tables = {
    threads: [] as Record<string, unknown>[],
    participants: [] as Record<string, unknown>[],
    contacts: [
      { id: big(ME), name: 'Me Myself', firstName: 'Me', username: 'me' },
      { id: big(GAIL), name: 'Gail Borg', firstName: 'Gail', username: 'gail.borg.7' },
      { id: big(SAM), name: 'Sam Vella', firstName: null, username: null },
      { id: big(KIM), name: 'Kim Zahra', firstName: 'Kim', username: 'kim' },
    ] as Record<string, unknown>[],
    threads_ranges_v2__generated: [
      { parentThreadKey: big(-1), hasMoreBefore: true, isLoadingBefore: false, minLastActivityTimestampMs: big(1) },
    ] as Record<string, unknown>[],
    messages: [] as Record<string, unknown>[],
    connectivity_status: [{ statusId: big(0), internetConnectionState: big(1) }] as Record<string, unknown>[],
  };
  const addPeople = (c: FakeChat): void => {
    for (const who of c.people ?? [ME, GAIL]) {
      tables.participants.push({ threadKey: big(c.key), contactId: big(who), nickname: c.nicknames?.[who] ?? null });
    }
  };
  const add = (c: FakeChat, withPeople = true): void => {
    tables.threads.push({
      threadKey: big(c.key), threadType: big(c.type ?? 15), threadName: c.name ?? null, isHidden: (c.type ?? 15) === 15,
      folderName: c.folder ?? 'inbox', parentThreadKey: big(c.parent ?? 0),
      lastActivityTimestampMs: big(c.at ?? Date.now() - (c.daysAgo ?? 0) * DAY),
    });
    if (withPeople) addPeople(c);
  };
  for (const c of chats) add(c);
  const pages = [...(opts.pages ?? [])];
  const range = {
    parentThreadKey: big(0), hasMoreBefore: pages.length > 0, isLoadingBefore: false,
    minLastActivityTimestampMs: big(Date.now() - 30 * DAY),
  };
  tables.threads_ranges_v2__generated.push(range);
  /** What the server does when asked for the next page. */
  const server = { answer: (): void => {
    const page = pages.shift() ?? [];
    for (const c of page) add(c);
    range.minLastActivityTimestampMs = big(Date.now() - Math.max(30, ...page.map((c) => c.daysAgo ?? 0)) * DAY);
    range.hasMoreBefore = pages.length > 0; range.isLoadingBefore = false;
  } };
  const loadMore = vi.fn(async (given: unknown, parent: [number, number]) => {
    expect(given).toBe(tables);
    expect(toText(parent)).toBe('0');
    if (range.isLoadingBefore || !range.hasMoreBefore) return;
    range.isLoadingBefore = true;
    nextTurn(() => server.answer());
  });
  const state = { ready: opts.ready ?? true };
  const store = {
    tables,
    runInTransaction: (work: (t: unknown) => Promise<unknown>, mode: string) => { expect(mode).toBe('readwrite'); return work(tables); },
  };
  const modules: Record<string, unknown> = {
    CurrentUserInitialData: { USER_ID: opts.user ?? ME },
    ReQL: { fromTableAscending: (t: unknown) => t, toArrayAsync: async (t: unknown[]) => [...t] },
    I64: { to_string: toText, zero: big(0) },
    LSDatabaseSingleton: { LSDatabaseSingleton: Promise.resolve(store) },
    loadMoreLSThreads: loadMore,
  };
  Object.assign(window, { require: (name: string) => {
    if (!state.ready || !(name in modules)) throw new Error(`Requiring unknown module "${name}"`);
    return modules[name];
  } });
  return { tables, range, loadMore, server, state, modules, add, addPeople };
}

/** What the page does by itself as time passes. Set by `fakeBox`. */
let tick: (ms: number) => void = () => {};

/**
 * Time passes only by sleeping, though each sleep is a real turn of the event loop. `finish` does
 * what the bridge does once a job is answered.
 */
function context(over: { check?: () => void; budget?: number; onSleep?: (slept: number) => void } = {}) {
  let slept = 0;
  const tidies: Parameters<JobContext['afterwards']>[0][] = [];
  const sleep = async (ms: number): Promise<void> => {
    slept += ms; tick(ms); over.onSleep?.(slept);
    await new Promise<void>((r) => { nextTurn(r); });
  };
  const ctx: JobContext = {
    sleep, check: over.check ?? (() => {}), timeLeft: () => (over.budget ?? 27_500) - slept, clearToSend: async () => {}, afterwards: (t) => { tidies.push(t); },
  };
  return { ctx, slept: () => slept, finish: async (check = (): void => {}) => { for (const t of tidies) await t({ sleep, check }); } };
}

const PHONE = 'from the phone';
/** The editor's node map: one paragraph, with a line break between lines, as measured. */
function nodeMap(text: string): Map<string, unknown> {
  const map = new Map<string, unknown>([['root', { __type: 'root', __first: 'p' }]]);
  const nodes = text === '' ? [] : text.split('\n').flatMap((line, i) => [
    ...(i > 0 ? [{ __type: 'linebreak' }] : []), ...(line ? [{ __type: 'text', __text: line }] : []),
  ]);
  map.set('p', { __type: 'paragraph', __first: nodes.length ? 'n0' : null });
  nodes.forEach((n, i) => map.set(`n${i}`, { ...n, __next: i + 1 < nodes.length ? `n${i + 1}` : null }));
  return map;
}

type FakeFiber = { type?: unknown; stateNode?: unknown; memoizedProps?: object | null; child?: FakeFiber; sibling?: FakeFiber; return?: FakeFiber };
const fiber = (f: FakeFiber, ...children: FakeFiber[]): FakeFiber => {
  children.forEach((c, i) => { c.return = f; if (i > 0) children[i - 1].sibling = c; });
  if (children[0]) f.child = children[0];
  return f;
};

interface BoxOptions {
  /** How long Messenger takes to save a text, and to put a saved one back. Measured. */
  saveMs?: number; restoreMs?: number;
  /** Chats without a message box, or whose box says it belongs to another chat. */
  locked?: string[]; claims?: Record<string, string>;
  mangle?: (text: string) => string; onPaste?: () => void;
  /** What becomes of a message we send: one status per look, and the last one stays. */
  statuses?: string[]; onSend?: () => void;
  /** The component behind the button at the end of the box, when there is something to send. */
  sendName?: string;
  /** The Send button takes this long to show, and `meanwhile` happens while it does. */
  sendMs?: number; meanwhile?: () => void;
  /** Things that would mean the page no longer looks as it was measured. */
  noContexts?: boolean; twoBoxes?: boolean; buttonFor?: string;
}

/** The part of the page that opens chats, writes and sends. */
function fakeBox(m: ReturnType<typeof fakeMessenger>, opts: BoxOptions = {}) {
  const ui = {
    open: null as string | null, text: '', reply: null as unknown, edit: null as unknown, file: false,
    drafts: new Map<string, string>(), went: [] as string[], pasted: 0, pressed: [] as string[], recording: false,
    online: true as boolean | undefined, late: false,
    path: () => window.location.pathname,
    write: (text: string): void => { ui.text = text; save(); },
    show: (key: string | null): void => { ui.open = key; ui.text = key ? ui.drafts.get(key) ?? '' : ''; ui.reply = null; ui.file = false; ui.edit = null; move(key ? `/messages/e2ee/t/${key}/` : '/messages/'); draw(); },
    link: (state: number): void => { m.tables.connectivity_status[0].internetConnectionState = big(state); },
    /** Keeps a status that changes with every look, which copying the row would freeze. */
    addMessage: (row: Record<string, unknown>): void => {
      m.tables.messages.push(Object.defineProperties(
        { threadKey: big(GAILS), senderId: big(ME), text: 'x##scrambled', timestampMs: big(Date.now()) }, Object.getOwnPropertyDescriptors(row),
      ));
    },
  };
  const move = (path: string): void => window.history.pushState(null, '', path);
  let due: { at: number; run: () => void }[] = [];
  let clock = 0;
  let visit = 0;
  const later = (ms: number, run: () => void): void => {
    const mine = visit;
    due.push({ at: clock + ms, run: () => { if (visit === mine) run(); } });
  };
  tick = (ms) => {
    clock += ms;
    const now = due.filter((d) => d.at <= clock);
    due = due.filter((d) => d.at > clock);
    for (const d of now) d.run();
  };
  /** Messenger looks at the box a moment after it changed, if the chat is still open. */
  const save = (): void => later(opts.saveMs ?? 100, () => { if (ui.text) ui.drafts.set(ui.open!, ui.text); else ui.drafts.delete(ui.open!); });

  const draw = (): void => {
    const locked = ui.open !== null && (opts.locked ?? []).includes(ui.open);
    const button = '<div role="button"></div>';
    document.body.innerHTML = `<div><div id="mount"><div role="main">${ui.open === null ? '' : ui.recording ? `<div role="region">${button}</div>`
      : locked ? '<h3>They can\'t access this chat yet</h3>' : `<div role="region"><div contenteditable="true" data-lexical-editor="true"></div>${button}</div>`}</div></div></div>`;
    const el = (q: string): HTMLElement | null => document.querySelector(q);
    const region = el('[role="region"]'), box = el('[contenteditable]'), end = el('[role="button"]');
    const thread = { threadKey: big(opts.claims?.[ui.open ?? ''] ?? ui.open ?? 0) };
    const endType = { get displayName() { return (ui.text && !ui.late) || ui.file || ui.recording ? opts.sendName ?? 'h [from MWV2ComposerSendButton.react]' : 'g [from MWV2ChatHotlikeButton.react]'; } };
    const tree = fiber({},
      fiber({ stateNode: document.createElement('aside') }, { memoizedProps: { thread: { threadKey: big(SAMS) } } }),
      fiber({ memoizedProps: { value: opts.noContexts ? {} : { setReply: () => {}, get reply() { return ui.reply; } } } },
        fiber({ memoizedProps: { value: { setEditMessageData: () => {}, get editMessageData() { return ui.edit; } } } },
          fiber({ memoizedProps: { thread } }, ...(region ? [fiber({ stateNode: region },
            ...(box ? [fiber({ memoizedProps: { threadID: 'not a pair' } }, { stateNode: box, memoizedProps: {} })] : []),
            fiber({ type: endType, memoizedProps: opts.buttonFor ? { threadKey: big(opts.buttonFor) } : {} }, { stateNode: end }))] : [])))));
    Object.assign(el('#mount')!, { __reactContainer$x: { stateNode: { current: tree } } });

    end?.addEventListener('click', () => {
      if (!ui.text && !ui.file) { ui.pressed.push('LIKE'); return; }
      ui.pressed.push(ui.text);
      ui.write('');
      const statuses = [...(opts.statuses ?? ['1', '1', '2'])];
      if (statuses.length > 0) {
        ui.addMessage({ offlineThreadingId: `ours${ui.pressed.length}`, messageId: 'mid.1', get sendStatusV2() { return big(statuses.length > 1 ? statuses.shift()! : statuses[0]); } });
      }
      opts.onSend?.();
    });
    if (!box) return;
    if (opts.twoBoxes) box.after(box.cloneNode());
    Object.assign(box, { __lexicalEditor: { getEditorState: () => ({ _nodeMap: nodeMap(ui.text) }) } });
    let selected = false;
    document.execCommand = ((c: string) => { selected = c === 'selectAll'; return true; }) as typeof document.execCommand;
    box.addEventListener('paste', (e) => {
      ui.pasted += 1;
      const text = (e as unknown as { clipboardData: { getData(k: string): string } }).clipboardData.getData('text/plain');
      ui.write(ui.text + (opts.mangle ?? ((x) => x))(text));
      if (opts.sendMs) {
        ui.late = true;
        later(opts.sendMs / 2, () => opts.meanwhile?.());
        later(opts.sendMs, () => { ui.late = false; });
      }
      opts.onPaste?.();
    });
    box.addEventListener('beforeinput', (e) => { if (selected && (e as InputEvent).inputType === 'deleteContentBackward') ui.write(''); });
  };
  m.modules.MWPComposerDraftMessages = { getDraftMessageTexts: () => ui.drafts };
  m.modules.NetworkStatus = { isOnline: () => ui.online };
  m.modules.currentCometRouterInstance = { get_THIS_IS_NOT_WHAT_YOU_WANT: () => ({ dispatcher: { go: (path: string) => {
    ui.went.push(path);
    move(path);
    visit += 1; // whatever wasn't saved yet is lost, and so is a reply
    Object.assign(ui, { open: /\/t\/(\d+)/.exec(path)?.[1] ?? null, text: '', reply: null, edit: null, file: false });
    document.body.innerHTML = '';
    later(300, draw);
    later(300 + (opts.restoreMs ?? 1_200), () => { ui.text = ui.drafts.get(ui.open ?? '') ?? ui.text; });
  } } }) };
  ui.show(null);
  return ui;
}

const GAILS = '7001', SAMS = '7002';
const CHATS: FakeChat[] = [{ key: GAILS }, { key: SAMS, people: [ME, SAM], daysAgo: 1 }];
/** Two encrypted chats and a working message box. */
const setUp = (opts: BoxOptions = {}, chats = CHATS) => { const m = fakeMessenger(chats); return { m, ui: fakeBox(m, opts) }; };
const compose = (key: string, text: string, c = context()) => messengerPage(document, window).compose(key, text, c.ctx);
const send = (key: string, text: string, c = context()) => messengerPage(document, window).send(key, text, c.ctx);
const list = (c = context()) => messengerPage(document, window).list(c.ctx);
const errorOf = async (work: Promise<unknown>): Promise<string> =>
  work.then(() => 'none', (e: unknown) => { if (e instanceof PageError) return e.code; throw e; });
const outOfTime = (): void => { throw new PageError('Timeout', 'late'); };

let log: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  document.body.innerHTML = '';
  window.history.pushState(null, '', '/messages/');
  tick = () => {};
  log = vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.stubGlobal('DataTransfer', class { d: Record<string, string> = {}; setData(k: string, v: string) { this.d[k] = v; } getData(k: string) { return this.d[k]; } });
  vi.stubGlobal('ClipboardEvent', class extends Event {
    clipboardData: unknown;
    constructor(t: string, i: EventInit & { clipboardData?: unknown }) { super(t, i); this.clipboardData = i.clipboardData; }
  });
  Object.assign(window, { DataTransfer: globalThis.DataTransfer, ClipboardEvent: globalThis.ClipboardEvent });
});
afterEach(() => { log.mockRestore(); delete (window as unknown as Record<string, unknown>).require; });

describe('list', () => {
  it('lists the main list, latest first, and titles each chat as Messenger does', async () => {
    fakeMessenger([
      { key: '9007199254740993', people: [ME, SAM], daysAgo: 3 },
      { key: '11', daysAgo: 1 },
      { key: '12', type: 2, name: ' Climbing ', people: [ME, GAIL, SAM], daysAgo: 2 },
      { key: '13', type: 16, people: [ME, GAIL, SAM, KIM], daysAgo: 5 },
    ]);
    expect(await list()).toEqual({
      complete: true,
      chats: [
        { key: '11', title: 'Gail Borg', type: 'person', detail: 'gail.borg.7' },
        { key: '12', title: 'Climbing', type: 'group', detail: '3 members' },
        // Too big for a plain number, which would have rounded it to another chat's key.
        { key: '9007199254740993', title: 'Sam Vella', type: 'person' },
        { key: '13', title: 'Gail, Sam Vella, Kim', type: 'group', detail: '4 members' },
      ],
    });
  });

  it('gives a nickname and the real name, so that either can be asked for', async () => {
    fakeMessenger([{ key: '11', nicknames: { [GAIL]: 'Captain', [ME]: 'Matey' } }]);
    expect((await list()).chats[0].title).toBe('Captain (Gail Borg)');
    fakeMessenger([{ key: '11', nicknames: { [GAIL]: 'Gail Borg' } }]);
    expect((await list()).chats[0].title).toBe('Gail Borg');
  });

  it('leaves out requests, archived chats, Marketplace, Meta AI, and groups nobody else is in', async () => {
    fakeMessenger([
      { key: '1', folder: 'pending', parent: -1 }, { key: '2', folder: 'archived' }, { key: '3', type: 5, parent: -12 },
      { key: '4', parent: -12 }, { key: '5', type: 201 }, { key: '6', type: 6 }, { key: '7', type: 2, name: 'Left', people: [GAIL, SAM] },
      { key: '8', type: 2, name: 'Empty', people: [ME] }, { key: '9' },
    ]);
    const { chats, complete } = await list();
    expect(chats.map((c) => c.key)).toEqual(['9']);
    expect(complete).toBe(true);
  });

  it('loads older chats until there are no more', async () => {
    const { loadMore } = fakeMessenger([{ key: '1' }], {
      pages: [[{ key: '2', people: [ME, SAM], daysAgo: 90 }], [{ key: '3', people: [ME, KIM], daysAgo: 200 }]],
    });
    const { chats, complete } = await list();
    expect(chats.map((c) => c.title)).toEqual(['Gail Borg', 'Sam Vella', 'Kim Zahra']);
    expect(complete).toBe(true);
    expect(loadMore).toHaveBeenCalledTimes(2);
  });

  it('stops about a year back and admits that there may be more', async () => {
    const { loadMore } = fakeMessenger([{ key: '1' }], {
      pages: [[{ key: '2', people: [ME, SAM], daysAgo: 400 }], [{ key: '3', people: [ME, KIM], daysAgo: 800 }]],
    });
    const c = context();
    const first = await list(c);
    expect(first.chats).toHaveLength(2);
    expect(first.complete).toBe(false);
    expect(loadMore).toHaveBeenCalledTimes(1);
    // What was loaded stays loaded, so the next search has nothing to wait for.
    const again = context();
    expect((await list(again)).chats).toHaveLength(2);
    expect(again.slept()).toBeLessThanOrEqual(100);
    expect(loadMore).toHaveBeenCalledTimes(1);
  });

  it('waits out the start, when the list is still loading and chats have no people yet', async () => {
    const m = fakeMessenger([{ key: '1' }]);
    m.add({ key: '2', people: [ME, SAM] }, false);
    m.range.isLoadingBefore = true;
    const c = context({ onSleep: (slept) => {
      if (slept === 4_000) m.range.isLoadingBefore = false;
      if (slept === 5_000) m.addPeople({ key: '2', people: [ME, SAM] });
    } });
    const { chats, complete } = await list(c);
    expect(chats.map((x) => x.title).sort()).toEqual(['Gail Borg', 'Sam Vella']);
    expect(complete).toBe(true);
    expect(c.slept()).toBe(5_000);
  });

  it('leaves out a chat it cannot name, does not wait for ever, and does not call that complete', async () => {
    const m = fakeMessenger([{ key: '1' }, { key: '2', people: [ME, '555'] }, { key: '3', type: 2, people: [ME, GAIL, '555'] }]);
    m.add({ key: '4' }, false);
    const page = messengerPage(document, window);
    const c = context(), again = context();
    expect(await page.list(c.ctx)).toEqual({ complete: false, chats: [expect.objectContaining({ key: '1' })] });
    expect(c.slept()).toBeLessThanOrEqual(3_100);
    // It waited for those once. The next search is quick, and still doesn't claim to be complete.
    expect((await page.list(again.ctx)).complete).toBe(false);
    expect(again.slept()).toBeLessThanOrEqual(100);
  });

  it('skips the empty placeholder Messenger keeps for a chat that was never used', async () => {
    const m = fakeMessenger([{ key: '1' }]);
    m.add({ key: '2', at: -1 }, false);
    const c = context();
    expect(await list(c)).toEqual({ complete: true, chats: [expect.objectContaining({ key: '1' })] });
    expect(c.slept()).toBeLessThanOrEqual(100);
  });

  it('answers with what it has when the server is silent, unreachable, or the page has changed', async () => {
    const silent = fakeMessenger([{ key: '1' }], { pages: [[{ key: '2' }]] });
    silent.server.answer = () => {};
    const c = context();
    expect(await list(c)).toMatchObject({ complete: false, chats: [{ key: '1' }] });
    expect(c.slept()).toBeLessThanOrEqual(10_100);

    fakeMessenger([{ key: '1' }], { pages: [[{ key: '2' }]] }).loadMore.mockRejectedValue(new Error('gone'));
    expect(await list()).toMatchObject({ complete: false, chats: [{ key: '1' }] });

    delete fakeMessenger([{ key: '1' }], { pages: [[{ key: '2' }]] }).modules.loadMoreLSThreads;
    expect(await list()).toMatchObject({ complete: false, chats: [{ key: '1' }] });

    // Little time left to begin with: still an answer, not a Timeout.
    fakeMessenger([{ key: '1' }], { pages: [[{ key: '2' }]] }).server.answer = () => {};
    expect(await list(context({ budget: 4_000 }))).toMatchObject({ complete: false, chats: [{ key: '1' }] });
  });

  it('waits for the page to start, and tells signed out apart from slow', async () => {
    const m = fakeMessenger([{ key: '1' }], { ready: false });
    expect((await list(context({ onSleep: (slept) => { if (slept > 1_000) m.state.ready = true; } }))).chats).toHaveLength(1);
    m.state.ready = false;
    expect(await errorOf(list(context({ check: outOfTime })))).toBe('Timeout');

    document.body.innerHTML = '<form><input name="email"><input name="pass" type="password"></form>';
    expect(await errorOf(list(context({ check: outOfTime })))).toBe('NotSignedIn');
    fakeMessenger([], { user: '0' });
    expect(await errorOf(list(context({ check: outOfTime })))).toBe('NotSignedIn');
    // Measured: for a browser it knows, Facebook offers "Continue" and has no password box.
    document.body.innerHTML = '<div role="main"><div role="button">Continue</div></div>';
    expect(await errorOf(list(context({ check: outOfTime })))).toBe('NotSignedIn');
    // A password box is no proof on its own: Messenger asks for a PIN to restore old messages.
    fakeMessenger([{ key: '1' }]);
    expect((await list()).chats).toHaveLength(1);
  });

  it('reports a database that will not open as slow, and says why in the log', async () => {
    fakeMessenger([{ key: '1' }]).modules.LSDatabaseSingleton = { LSDatabaseSingleton: Promise.reject(new Error('no space')) };
    let checks = 0;
    expect(await errorOf(list(context({ check: () => { if (++checks > 5) outOfTime(); } })))).toBe('Timeout');
    expect(log).toHaveBeenCalledWith(expect.stringContaining('could not open'), expect.any(Error));
  });
});

describe('compose', () => {
  it('opens the chat, leaves exactly this text in its box, and sends nothing', async () => {
    const { ui } = setUp();
    const text = 'Loft test 👍\n\nlast  line ';
    await compose(GAILS, text);
    expect(ui).toMatchObject({ open: GAILS, text, went: [`/messages/e2ee/t/${GAILS}/`], pasted: 1, pressed: [] });
    // It is open already now, so there is nothing to open.
    ui.write('');
    await context().ctx.sleep(200);
    await compose(GAILS, 'again');
    expect(ui.went).toHaveLength(1);
    expect(ui.text).toBe('again');
  });

  it('sees a saved draft even while the box still looks empty, and stays there to show it', async () => {
    const { ui } = setUp({ restoreMs: 5_000 });
    ui.drafts.set(GAILS, 'half a thought');
    const c = context();
    expect(await errorOf(compose(GAILS, 'hi', c))).toBe('DraftInTheWay');
    expect(ui.text).toBe('');
    // Even if they clear it right away: it is their chat to look at now.
    ui.drafts.clear();
    await c.finish();
    expect(ui).toMatchObject({ open: GAILS, pasted: 0, pressed: [] });
  });

  it.each([['reply', { id: 1 }], ['edit', { id: 1 }], ['file', true], ['text', 'mine']])('refuses when the chat has a waiting %s', async (what, value) => {
    const { ui } = setUp();
    ui.show(GAILS);
    Object.assign(ui, { [what]: value });
    expect(await errorOf(compose(GAILS, 'hi'))).toBe('DraftInTheWay');
    expect(await errorOf(send(GAILS, 'hi'))).toBe('DraftInTheWay');
    expect(ui).toMatchObject({ [what]: value, pasted: 0, pressed: [], went: [] });
  });

  it.each([['reply', { id: 1 }], ['edit', { id: 1 }], ['file', true]])('does not leave another chat that has a waiting %s', async (what, value) => {
    const { ui } = setUp();
    ui.show(SAMS);
    Object.assign(ui, { [what]: value });
    expect(await errorOf(compose(GAILS, 'hi'))).toBe('Busy');
    expect(await errorOf(send(GAILS, 'hi'))).toBe('Busy');
    expect(ui).toMatchObject({ open: SAMS, [what]: value, went: [], pressed: [] });
  });

  it('leaves another chat with a text in it only once Messenger has saved that text', async () => {
    const slow = setUp({ saveMs: 60_000 }).ui;
    slow.show(SAMS);
    slow.write('for Sam');
    expect(await errorOf(compose(GAILS, 'hi'))).toBe('Busy');
    expect(slow).toMatchObject({ open: SAMS, text: 'for Sam', went: [] });

    const { ui } = setUp({ saveMs: 500 });
    ui.show(SAMS);
    ui.write('for Sam');
    await compose(GAILS, 'hi');
    expect(ui).toMatchObject({ open: GAILS, text: 'hi' });
    expect(ui.drafts.get(SAMS)).toBe('for Sam');
  });

  it('does not walk away from a voice message, which has a Send button and no box', async () => {
    const { ui } = setUp();
    ui.recording = true;
    ui.show(SAMS);
    expect(await errorOf(compose(GAILS, 'hi'))).toBe('Busy');
    expect(ui.went).toEqual([]);
    // A chat that can't be written in has no box either, and there is nothing to lose in it.
    const { ui: other } = setUp({ locked: [SAMS] });
    other.show(SAMS);
    await compose(GAILS, 'hi');
    expect(other.open).toBe(GAILS);
  });

  it('says so when the chat opens without a message box, and goes back', async () => {
    const { ui } = setUp({ locked: [GAILS] });
    ui.show(SAMS);
    const c = context();
    expect(await errorOf(compose(GAILS, 'hi', c))).toBe('Failed');
    await c.finish();
    expect(ui.open).toBe(SAMS);
  });

  it('never writes in a box that belongs to another chat, or to none it can name', async () => {
    for (const claims of [{ [GAILS]: SAMS }, { [GAILS]: '0' }]) {
      const { ui } = setUp({ claims });
      expect(await errorOf(compose(GAILS, 'hi'))).toBe('Failed');
      expect(await errorOf(send(GAILS, 'hi'))).toBe('Failed');
      expect(ui).toMatchObject({ pasted: 0, pressed: [] });
    }
  });

  it('refuses a page that no longer looks as it was measured', async () => {
    for (const odd of [{ noContexts: true }, { twoBoxes: true }]) {
      const { ui } = setUp(odd);
      expect(await errorOf(compose(GAILS, 'hi'))).toBe('Failed');
      ui.show(null);
      expect(await errorOf(send(GAILS, 'hi'))).toBe('Failed');
      expect(ui).toMatchObject({ pasted: 0, pressed: [] });
    }
  });

  it('writes in every kind of chat, at the address its kind has', async () => {
    const kinds: [number, string][] = [[1, '/messages/t/21/'], [2, '/messages/t/21/'], [15, '/messages/e2ee/t/21/'], [16, '/messages/e2ee/t/21/']];
    for (const [type, address] of kinds) {
      window.history.pushState(null, '', '/messages/');
      const { ui } = setUp({}, [...CHATS, { key: '21', type, name: 'Team', people: type === 2 || type === 16 ? [ME, GAIL, SAM] : [ME, GAIL] }]);
      await compose('21', '@Gail hi');
      expect(ui, String(type)).toMatchObject({ open: '21', text: '@Gail hi', went: [address], pressed: [] });
    }
  });

  it('tells a chat that does not exist from one that may not be loaded', async () => {
    const { ui } = setUp();
    for (const key of ['', '0', 'x', '12x', '-1', `/messages/t/${GAILS}`, '12345678901234567890']) expect(await errorOf(compose(key, 'hi'))).toBe('NotFound');
    expect(await errorOf(compose('4242', 'hi'))).toBe('NotFound');
    expect(ui.went).toEqual([]);

    // A key that can't be one is refused at once, without waiting for the page.
    const starting = fakeMessenger(CHATS, { ready: false });
    expect(await errorOf(compose('x', 'hi', context({ check: outOfTime })))).toBe('NotFound');
    starting.state.ready = true;

    const m = fakeMessenger(CHATS, { pages: [[{ key: '8', people: [ME, KIM], daysAgo: 500 }], [{ key: '4242', people: [ME, KIM], daysAgo: 900 }]] });
    const older = fakeBox(m);
    expect(await errorOf(compose('4242', 'hi'))).toBe('Failed');
    // One that is found on the way needs no more loading.
    const again = fakeMessenger(CHATS, { pages: [[{ key: '8', people: [ME, KIM], daysAgo: 60 }], [{ key: '9', people: [ME, KIM], daysAgo: 90 }]] });
    const ui2 = fakeBox(again);
    await compose('8', 'hi');
    expect(ui2.open).toBe('8');
    expect(again.loadMore).toHaveBeenCalledTimes(1);
    expect(older.went).toEqual([]);
  });

  it('takes the text out again when Messenger changed it, and leaves no draft of it behind', async () => {
    const { ui } = setUp({ mangle: (t) => t.toUpperCase(), saveMs: 400 });
    const c = context();
    await expect(compose(GAILS, 'hi', c)).rejects.toThrow('Messenger changed the text.');
    await c.finish();
    expect(ui).toMatchObject({ open: null, text: '', pressed: [] });
    expect(ui.drafts.size).toBe(0);
  });

  it('refuses when a window is open, or when the box or the drafts cannot be read', async () => {
    const { ui, m } = setUp();
    document.body.insertAdjacentHTML('beforeend', '<div role="dialog"></div>');
    expect(await errorOf(compose(GAILS, 'hi'))).toBe('Busy');
    expect(ui.went).toEqual([]);
    ui.show(null);
    delete m.modules.MWPComposerDraftMessages;
    expect(await errorOf(compose(GAILS, 'hi'))).toBe('Failed');
    expect(ui.pasted).toBe(0);
  });

  it('goes back to the chat that was open, with its text, when it fails', async () => {
    const { ui } = setUp({ mangle: () => 'no' });
    ui.show(SAMS);
    ui.write('for Sam');
    const c = context();
    expect(await errorOf(compose(GAILS, 'hi', c))).toBe('Failed');
    await c.finish();
    expect(ui).toMatchObject({ open: SAMS, text: 'for Sam' });
  });
});

describe('send', () => {
  it('presses once, waits for the server, and puts the page back without a trace', async () => {
    const { ui } = setUp({ statuses: ['1', '1', '1', '1', '2'], saveMs: 600 });
    ui.show(SAMS);
    ui.write('for Sam');
    const c = context();
    await send(GAILS, 'on my way', c);
    expect(ui.pressed).toEqual(['on my way']);
    await c.finish();
    expect(ui).toMatchObject({ open: SAMS, text: 'for Sam' });
    expect([...ui.drafts]).toEqual([[SAMS, 'for Sam']]);
  });

  it('sends only once Loft has cleared it to', async () => {
    const { ui } = setUp();
    const c = context();
    c.ctx.clearToSend = async () => { expect(ui.pressed).toHaveLength(0); throw new PageError('Timeout', 'no'); };
    expect(await errorOf(send(GAILS, 'hi', c))).toBe('Timeout');
    expect(ui.pressed).toHaveLength(0);
    expect(ui.text).toBe('');
    c.ctx.clearToSend = async () => { expect(ui.pressed).toHaveLength(0); };
    await send(GAILS, 'hi', c);
    expect(ui.pressed).toHaveLength(1);
  });

  it('closes the chat when none was open, and leaves a chat alone that was open all along', async () => {
    const { ui } = setUp();
    const c = context();
    await send(GAILS, 'hi', c);
    await c.finish();
    expect(ui.path()).toBe('/messages/');
    ui.show(GAILS);
    ui.went.length = 0;
    const again = context();
    await send(GAILS, 'hi', again);
    await again.finish();
    expect(ui).toMatchObject({ open: GAILS, went: [], pressed: ['hi', 'hi'] });
  });

  it('does not pull the user back once they have moved on', async () => {
    const { ui } = setUp();
    const c = context();
    await send(GAILS, 'hi', c);
    ui.show(SAMS);
    ui.went.length = 0;
    await c.finish();
    expect(ui.went).toEqual([]);

    const again = context();
    await send(GAILS, 'hi', again);
    ui.went.length = 0;
    await expect(again.finish(() => { throw new PageError('Busy', 'typing'); })).rejects.toThrow();
    expect(ui.went).toEqual([]);
  });

  it('is unconfirmed while the message is only on its way, or was given up on', async () => {
    for (const statuses of [['1'], ['1', '4'], ['1', '5'], ['0'], []]) {
      const { ui } = setUp({ statuses });
      const c = context();
      expect(await errorOf(send(GAILS, 'hi', c))).toBe('Unconfirmed');
      expect(ui.pressed).toEqual(['hi']);
      // Once Messenger has given up there is nothing to wait for.
      if (statuses.length === 2) expect(c.slept()).toBeLessThan(3_000);
    }
  });

  it('does not take a message from the phone, or an old one, for ours', async () => {
    const twoHoursAgo = big(Date.now() - 7_200_000);
    for (const row of [
      // It arrives as sent. Only a message made on this page is ever seen on its way.
      { offlineThreadingId: PHONE, sendStatusV2: big(2) },
      // An older one that got stuck, loaded late, and goes out just now.
      { offlineThreadingId: 'old', timestampMs: twoHoursAgo, sent: 0, get sendStatusV2() { return big(this.sent++ < 3 ? 1 : 2); } },
      // Somebody else's.
      { offlineThreadingId: 'theirs', senderId: big(GAIL), sent: 0, get sendStatusV2() { return big(this.sent++ < 3 ? 1 : 2); } },
      { offlineThreadingId: 'elsewhere', threadKey: big(SAMS), sent: 0, get sendStatusV2() { return big(this.sent++ < 3 ? 1 : 2); } },
    ]) {
      const { ui } = setUp({ statuses: [], onSend: () => ui.addMessage(row) });
      expect(await errorOf(send(GAILS, 'hi'))).toBe('Unconfirmed');
      expect(ui.pressed).toEqual(['hi']);
    }
  });

  it('is not fooled by a message that was already stuck, or one the user adds after ours', async () => {
    let looks = 0;
    const { ui, m } = setUp({ statuses: ['1'], onSend: () => {
      m.tables.messages.unshift({ threadKey: big(GAILS), senderId: big(ME), offlineThreadingId: 'later', timestampMs: big(Date.now() + 900), get sendStatusV2() { return big(looks++ < 2 ? 1 : 2); } });
    } });
    let sent = 0;
    ui.addMessage({ offlineThreadingId: 'stuck', get sendStatusV2() { return big(ui.pressed.length === 0 || sent++ < 3 ? 1 : 2); } });
    expect(await errorOf(send(GAILS, 'hi'))).toBe('Unconfirmed');
  });

  it('gives Messenger time to connect, and otherwise says it is not connected', async () => {
    const { ui } = setUp();
    ui.link(0);
    const c = context();
    expect(await errorOf(send(GAILS, 'hi', c))).toBe('Failed');
    expect(c.slept()).toBeLessThanOrEqual(12_100);
    expect(ui).toMatchObject({ went: [], pressed: [] });
    ui.link(1); ui.online = false;
    expect(await errorOf(send(GAILS, 'hi'))).toBe('Failed');
    await send(GAILS, 'hi', context({ onSleep: (slept) => { if (slept > 5_000) ui.online = true; } }));
    expect(ui.pressed).toEqual(['hi']);
  });

  it('carries on when Messenger does not say whether it is connected', async () => {
    const { ui, m } = setUp();
    m.tables.connectivity_status.length = 0;
    delete m.modules.NetworkStatus;
    await send(GAILS, 'hi');
    delete (m.tables as Record<string, unknown>).connectivity_status;
    await send(GAILS, 'hi', context());
    expect(ui.pressed).toEqual(['hi', 'hi']);
  });

  it.each([
    ['the connection drops', (ui: ReturnType<typeof fakeBox>) => { ui.link(0); }, 'Failed'],
    ['Messenger notices it is offline', (ui: ReturnType<typeof fakeBox>) => { ui.online = false; }, 'Failed'],
    ['the user picks a message to reply to', (ui: ReturnType<typeof fakeBox>) => { ui.reply = { id: 1 }; }, 'DraftInTheWay'],
    ['the user starts to edit an old message', (ui: ReturnType<typeof fakeBox>) => { ui.edit = { id: 1 }; }, 'DraftInTheWay'],
  ])('takes the text back and presses nothing when %s at the last moment', async (_what, happens, code) => {
    const { ui } = setUp({ onPaste: () => happens(ui) });
    const c = context();
    expect(await errorOf(send(GAILS, 'hi', c))).toBe(code);
    expect(ui).toMatchObject({ pressed: [], text: '' });
  });

  it.each([
    ['the user picks a message to reply to', (ui: ReturnType<typeof fakeBox>) => { ui.reply = { id: 1 }; }, 'DraftInTheWay'],
    ['the text changes', (ui: ReturnType<typeof fakeBox>) => { ui.text = 'hi and more'; }, 'Failed'],
    ['the page moves on', () => { window.history.pushState(null, '', `/messages/t/${SAMS}/`); }, 'Failed'],
  ])('presses nothing when %s while it waits for the Send button', async (_what, happens, code) => {
    const { ui } = setUp({ sendMs: 600, meanwhile: () => happens(ui) });
    expect(await errorOf(send(GAILS, 'hi'))).toBe(code);
    expect(ui.pressed).toEqual([]);
    const { ui: fine } = setUp({ sendMs: 600 });
    await send(GAILS, 'hi');
    expect(fine.pressed).toEqual(['hi']);
  });

  it('never presses a Send button that says it is for another chat', async () => {
    const { ui } = setUp({ buttonFor: SAMS });
    expect(await errorOf(send(GAILS, 'hi'))).toBe('Failed');
    expect(ui.pressed).toEqual([]);
  });

  it('never presses the Like button, or one it does not know', async () => {
    const { ui } = setUp({ sendName: 'g [from MWV2ChatHotlikeButton.react]' });
    expect(await errorOf(send(GAILS, 'hi'))).toBe('Failed');
    expect(ui).toMatchObject({ pressed: [], text: '' });
    const other = setUp({ sendName: 'x [from MWV2ComposerSendButtonGroup.react]' }).ui;
    expect(await errorOf(send(GAILS, 'hi'))).toBe('Failed');
    expect(other.pressed).toEqual([]);
  });

  it('sends nothing when time is short or the user starts typing', async () => {
    const { ui } = setUp();
    expect(await errorOf(send(GAILS, 'hi', context({ budget: 3_000 })))).toBe('Timeout');
    expect(ui).toMatchObject({ pressed: [], text: '' });
    const c = context({ check: () => { if (ui.pasted > 1) throw new PageError('Busy', 'typing'); } });
    ui.show(null);
    expect(await errorOf(send(GAILS, 'hi', c))).toBe('Busy');
    expect(ui).toMatchObject({ pressed: [], text: '' });
  });

  it('keeps what the user typed after ours', async () => {
    const { ui } = setUp({ onPaste: () => { if (ui.pasted === 1) ui.write(`${ui.text} and mine`); } });
    expect(await errorOf(send(GAILS, 'hi'))).toBe('Failed');
    expect(ui).toMatchObject({ pressed: [], text: ' and mine' });
  });

  it('refuses a chat with a saved draft without opening it', async () => {
    const { ui } = setUp();
    ui.drafts.set(GAILS, 'half a thought');
    expect(await errorOf(send(GAILS, 'hi'))).toBe('DraftInTheWay');
    expect(ui).toMatchObject({ went: [], pressed: [] });
  });

  it('presses nothing when the page moves to another chat under it', async () => {
    const { ui } = setUp({ onPaste: () => window.history.pushState(null, '', `/messages/t/${SAMS}/`) });
    expect(await errorOf(send(GAILS, 'hi'))).toBe('Failed');
    expect(ui.pressed).toEqual([]);
  });

  it('cannot promise anything once the page breaks after the press', async () => {
    const { ui, m } = setUp({ onSend: () => { delete (m.tables as Record<string, unknown>).messages; } });
    expect(await errorOf(send(GAILS, 'hi'))).toBe('Unconfirmed');
    expect(ui.pressed).toEqual(['hi']);
  });
});
