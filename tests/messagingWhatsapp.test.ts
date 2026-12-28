// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { readLexical } from '../src/preload/messaging/lexical';
import { boxOwner, pageState, readChats, whatsappPage } from '../src/preload/messaging/whatsapp';
import { PageError, type JobContext } from '../src/preload/messaging/page';

const GAIL = '111@lid', BOB = '222@lid', TEAM = '333-444@g.us';

interface FakeChat { id: string; title?: string; phone?: string; size?: number; canSend?: boolean; draft?: string; reply?: boolean; photo?: boolean }
interface FakeMessage { __x_id: { fromMe: boolean; id: string }; __x_body: string; __x_ack: number; __x_t: number; __x_rowId?: number }
const NOW_S = Math.floor(Date.now() / 1000);
/** Every test sends into a chat whose last message is an hour old. */
const message = (id: string, body: string, ack: number, over: Partial<FakeMessage> = {}): FakeMessage =>
  ({ __x_id: { fromMe: true, id }, __x_body: body, __x_ack: ack, __x_t: NOW_S, ...over });
const waChat = (c: FakeChat) => ({
  __x_id: { _serialized: c.id },
  __x_formattedTitle: c.title,
  __x_canSend: c.canSend ?? true,
  __x_draftMessage: c.draft === undefined ? undefined : { text: c.draft },
  __x_contact: { __x_phoneNumber: c.phone ? { _serialized: `${c.phone}@c.us` } : undefined, __x_pushname: 'Mum' },
  __x_groupMetadata: c.size ? { __x_size: c.size } : undefined,
  composeQuotedMsg: c.reply ? {} : null,
  attachMediaContents: c.photo ? {} : undefined,
  // An old message with the very words the tests send, which must never count as the new one.
  msgs: { _models: [message('old', 'hi', 3, { __x_t: NOW_S - 3600, __x_rowId: 1 })] },
  __x_t: NOW_S - 3600,
});
const icon = (name: string): string => `<button><svg><title>${name}</title></svg></button>`;
/** The footer as measured: Schedule sits beside Send. */
const FOOTER = `<footer><div contenteditable="true" tabindex="0"></div>${icon('ic-attach-file')}${icon('ic-schedule')}${icon('ic-send-filled')}</footer>`;

/**
 * A WhatsApp page as measured on the live one: `chats` on a component under the pane, only some
 * rows drawn until a scroll EVENT arrives, a click that has to start on a leaf, and an editor
 * that takes a paste, ignores execCommand('delete') and clears on a beforeinput.
 */
function fakePage(chats: FakeChat[], opts: { drawn?: number; owner?: string; mangle?: (t: string) => string; onPaste?: () => void; footer?: string; acks?: number[]; deafEscapes?: number } = {}) {
  const models = chats.map(waChat);
  document.body.innerHTML =
    '<button id="all-filter" aria-pressed="true"></button><div id="pane-side"></div><div id="slot"></div>';
  const pane = document.querySelector('#pane-side') as HTMLElement;
  Object.defineProperty(pane, 'clientHeight', { value: 100 });
  Object.defineProperty(pane, 'scrollHeight', { value: 1000 });
  const props = { chats: models, isSearching: false };
  Object.assign(pane, { __reactFiber$x: { memoizedProps: {}, child: { memoizedProps: {}, sibling: { memoizedProps: props } } } });

  const page = {
    props, models, opened: [] as string[], text: '', pasted: 0, pressed: [] as string[], escapes: 0,
    on: () => (document.querySelector('#main') ? page.opened.at(-1) ?? null : null),
    of: (id: string) => models.find((m) => m.__x_id._serialized === id)!,
  };
  let deaf = opts.deafEscapes ?? 0;
  const open = (id: string): void => {
    page.opened.push(id);
    page.text = chats.find((c) => c.id === id)?.draft ?? '';
    document.querySelector('#slot')!.innerHTML = `<div id="main"><header></header>${opts.footer ?? FOOTER}</div>`;
    const owner = opts.owner ? waChat({ id: opts.owner }) : page.of(id);
    const fiber = { memoizedProps: {}, return: { memoizedProps: { chat: owner }, return: { memoizedProps: { chat: waChat({ id: BOB }) } } } };
    for (const el of document.querySelectorAll('#main header, #main button')) Object.assign(el, { __reactFiber$x: fiber });
    for (const button of document.querySelectorAll('#main button')) {
      button.addEventListener('click', () => {
        const name = button.querySelector('title')!.textContent!;
        page.pressed.push(name);
        if (!name.includes('send')) return;
        const sent = message(`new${page.pressed.length}`, page.text.trim(), 0);
        page.text = '';
        // What WhatsApp's server says, one step for every look Loft takes. The last one stays.
        const acks = [...(opts.acks ?? [0, 0, 1])];
        if (acks.length === 0) return;
        Object.defineProperty(sent, '__x_ack', { get: () => (acks.length > 1 ? acks.shift() : acks[0]) });
        owner.msgs._models.push(sent);
      });
    }
    const box = document.querySelector<HTMLElement>('#main [contenteditable]');
    if (!box) return;
    box.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      page.escapes += 1;
      if (deaf > 0) { deaf -= 1; return; }
      if (owner.composeQuotedMsg) { owner.composeQuotedMsg = null; return; }
      document.querySelector('#main')!.remove();
    });
    Object.assign(box, {
      __reactFiber$x: fiber,
      __lexicalEditor: { getEditorState: () => ({ _nodeMap: nodeMap(page.text) }) },
    });
    let selected = false;
    document.execCommand = ((c: string) => { selected = c === 'selectAll'; return true; }) as typeof document.execCommand;
    box.addEventListener('paste', (e) => {
      page.pasted += 1;
      const t = (e as unknown as { clipboardData: { getData(k: string): string } }).clipboardData.getData('text/plain');
      page.text += (opts.mangle ?? ((x) => x))(t);
      opts.onPaste?.();
    });
    box.addEventListener('beforeinput', (e) => {
      if (selected && (e as InputEvent).inputType === 'deleteContentBackward') page.text = '';
    });
  };
  const draw = (from: number): void => {
    pane.innerHTML = '';
    for (const c of chats.slice(from, from + (opts.drawn ?? chats.length))) {
      const row = document.createElement('div');
      row.setAttribute('role', 'row');
      row.innerHTML = '<div><span></span></div>';
      Object.assign(row, { __reactFiber$x: { key: null, return: { key: `chat-${c.id}` } } });
      row.firstElementChild!.addEventListener('click', () => open(c.id));
      pane.append(row);
    }
  };
  draw(0);
  pane.addEventListener('scroll', () => draw(Math.floor(pane.scrollTop / 100)));
  return { page, open, pane };
}

/** The editor's node map: one paragraph per line, as Lexical keeps a pasted text. */
function nodeMap(text: string): Map<string, unknown> {
  const map = new Map<string, unknown>();
  const lines = text === '' ? [] : text.split('\n');
  map.set('root', { __type: 'root', __first: lines.length ? 'p0' : null });
  lines.forEach((line, i) => {
    map.set(`p${i}`, { __type: 'paragraph', __first: `t${i}`, __next: i + 1 < lines.length ? `p${i + 1}` : null });
    map.set(`t${i}`, { __type: 'text', __text: line, __next: null });
  });
  return map;
}

/** Time passes only by sleeping. `finish` does what the bridge does once a job is answered. */
function context(check: () => void = () => {}, budget = 27_500) {
  let slept = 0;
  const tidies: Parameters<JobContext['afterwards']>[0][] = [];
  const sleep = async (ms: number): Promise<void> => { slept += ms; };
  const ctx: JobContext = { sleep, check, timeLeft: () => budget - slept, clearToSend: async () => {}, afterwards: (tidy) => { tidies.push(tidy); } };
  return { ctx, slept: () => slept, finish: async () => { for (const tidy of tidies) await tidy({ sleep, check: () => {} }); } };
}
const ctx = (check?: () => void): JobContext => context(check).ctx;
const compose = (key: string, text: string, c = ctx()) => whatsappPage(document, window).compose(key, text, c);
const codeOf = async (work: Promise<unknown>): Promise<string> =>
  work.then(() => 'none', (e: unknown) => { if (e instanceof PageError) return e.code; throw e; });

beforeEach(() => {
  document.body.innerHTML = '';
  vi.stubGlobal('DataTransfer', class { d: Record<string, string> = {}; setData(k: string, v: string) { this.d[k] = v; } getData(k: string) { return this.d[k]; } });
  vi.stubGlobal('ClipboardEvent', class extends Event {
    clipboardData: unknown;
    constructor(t: string, i: EventInit & { clipboardData?: unknown }) { super(t, i); this.clipboardData = i.clipboardData; }
  });
  Object.assign(window, { DataTransfer: globalThis.DataTransfer, ClipboardEvent: globalThis.ClipboardEvent });
});

describe('pageState', () => {
  it('tells loading, signed out and ready apart', () => {
    expect(pageState(document)).toBe('loading');
    document.body.innerHTML = '<div id="whatsapp-web-logged-out"></div>';
    expect(pageState(document)).toBe('signed-out');
    fakePage([{ id: GAIL, title: 'Gail' }]);
    expect(pageState(document)).toBe('ready');
  });

  it('is ready when a filter matches nothing, which takes the list away', () => {
    document.body.innerHTML = '<button id="all-filter" aria-pressed="false"></button>';
    expect(pageState(document)).toBe('ready');
    expect(readChats(document)).toEqual({ chats: [], complete: false });
  });
});

describe('readChats', () => {
  it('lists every chat, drawn or not, with nothing taken from the drawn rows', () => {
    fakePage([
      { id: GAIL, title: 'Gail Borg', phone: '35699123456' },
      { id: BOB, title: '+356 9900 0000' },
      { id: TEAM, title: 'Team', size: 8 },
      { id: '555@g.us' },
    ], { drawn: 1 });
    expect(readChats(document)).toEqual({
      complete: true,
      chats: [
        { key: GAIL, title: 'Gail Borg', type: 'person', detail: 'number ending 3456' },
        // Not in the user's contacts: their number, never the "Mum" they call themselves.
        { key: BOB, title: '+356 9900 0000', type: 'person' },
        { key: TEAM, title: 'Team', type: 'group', detail: '8 members' },
      ],
    });
  });

  it('claims a complete list only when the page proves nothing is hidden', () => {
    const { page } = fakePage([{ id: GAIL, title: 'Gail' }]);
    const all = document.querySelector('#all-filter')!;
    all.setAttribute('aria-pressed', 'false');
    expect(readChats(document).complete).toBe(false);
    all.removeAttribute('aria-pressed');
    expect(readChats(document).complete).toBe(false);
    all.setAttribute('aria-selected', 'true'); // the page has used both
    expect(readChats(document).complete).toBe(true);
    page.props.isSearching = true;
    expect(readChats(document).complete).toBe(false);
    page.props.isSearching = false;
    all.remove();
    expect(readChats(document).complete).toBe(false);
  });
});

describe('compose', () => {
  it('opens a chat that is not drawn, writes the text, and puts the scroll back', async () => {
    const { page, pane } = fakePage([
      { id: BOB, title: 'Bob' }, { id: TEAM, title: 'Team' }, { id: '9@lid', title: 'Nine' }, { id: GAIL, title: 'Gail' },
    ], { drawn: 1 });
    await compose(GAIL, 'Running late\n\nsorry 🎉');
    expect(page.opened).toEqual([GAIL]);
    expect(page.text).toBe('Running late\n\nsorry 🎉');
    expect(readLexical(document.querySelector('[contenteditable]')!)).toBe(page.text);
    expect(pane.scrollTop).toBe(0);
  });

  it('does not click anything when the chat is already open', async () => {
    const { page, open } = fakePage([{ id: GAIL, title: 'Gail' }]);
    open(GAIL);
    await compose(GAIL, 'hi');
    expect(page.opened).toEqual([GAIL]);
    expect(page.text).toBe('hi');
  });

  it('refuses keys WhatsApp has no chat for, without opening anything', async () => {
    const { page } = fakePage([{ id: GAIL, title: 'Gail' }]);
    for (const key of ['', 'gail', `chat-${GAIL}`, '999@lid']) {
      expect(await codeOf(compose(key, 'hi'))).toBe('NotFound');
    }
    document.querySelector('#all-filter')!.setAttribute('aria-pressed', 'false');
    // It may only be filtered out, so "there is no such chat" would be a guess.
    expect(await codeOf(compose('999@lid', 'hi'))).toBe('Failed');
    expect(page.opened).toEqual([]);
  });

  it('refuses a chat the user cannot write in', async () => {
    const { page } = fakePage([{ id: TEAM, title: 'Announcements', canSend: false }]);
    expect(await codeOf(compose(TEAM, 'hi'))).toBe('Failed');
    expect(page.opened).toEqual([]);
  });

  it("leaves the user's own draft exactly as it was", async () => {
    const { page } = fakePage([{ id: GAIL, title: 'Gail', draft: 'half a tho' }]);
    expect(await codeOf(compose(GAIL, 'hi'))).toBe('DraftInTheWay');
    expect(page.text).toBe('half a tho');
    expect(page.pasted).toBe(0);
  });

  it("never types into a box that belongs to another chat, whatever was clicked", async () => {
    const { page } = fakePage([{ id: GAIL, title: 'Gail' }], { owner: BOB });
    expect(await codeOf(compose(GAIL, 'hi'))).toBe('Failed');
    expect(page.pasted).toBe(0);
  });

  it('empties the box when the page changed the text', async () => {
    const { page } = fakePage([{ id: GAIL, title: 'Gail' }], { mangle: (t) => t.replace(':)', '🙂') });
    expect(await codeOf(compose(GAIL, 'ok :)'))).toBe('Failed');
    expect(page.pasted).toBe(1);
    expect(page.text).toBe('');
  });

  it("takes back only its own text when the user starts typing in the middle", async () => {
    let typing = false;
    const { page } = fakePage([{ id: GAIL, title: 'Gail' }], { onPaste: () => { if (!typing) { typing = true; page.text += ' mine'; } } });
    const check = (): void => { if (typing) throw new PageError('Busy', 'typing'); };
    expect(await codeOf(compose(GAIL, "it's $& late", ctx(check)))).toBe('Busy');
    expect(page.text).toBe(' mine');
  });

  it('waits for a page that is still starting, and gives up when told to', async () => {
    let checks = 0;
    const check = (): void => { if (++checks > 3) throw new PageError('Timeout', 'time'); };
    expect(await codeOf(compose(GAIL, 'hi', ctx(check)))).toBe('Timeout');
    document.body.innerHTML = '<div data-ref="x"></div>';
    expect(await codeOf(compose(GAIL, 'hi'))).toBe('NotSignedIn');
  });
});

describe('send', () => {
  const send = (key: string, text: string, c = ctx()) => whatsappPage(document, window).send(key, text, c);
  const socket = (state: unknown): void => { Object.assign(window, { require: () => ({ Socket: { __x_state: state } }) }); };
  const errorOf = async (work: Promise<unknown>): Promise<string> =>
    work.then(() => 'none', (e: unknown) => { if (e instanceof PageError) return `${e.code}: ${e.message}`; throw e; });
  afterEach(() => { delete (window as { require?: unknown }).require; });

  it('presses Send once, and returns only when the server has the message', async () => {
    const { page } = fakePage([{ id: GAIL, title: 'Gail' }], { acks: [0, 0, 0, 1] });
    // Another Send button elsewhere on the page is neither pressed nor in the way.
    document.body.insertAdjacentHTML('beforeend', icon('ic-send-filled'));
    const c = context();
    await send(GAIL, 'Running late\n\nsorry 🎉 ', c.ctx);
    expect(page.pressed).toEqual(['ic-send-filled']); // and not Schedule, right beside it
    expect(page.of(GAIL).msgs._models.map((m) => m.__x_body)).toEqual(['hi', 'Running late\n\nsorry 🎉']);
    expect(c.slept()).toBeGreaterThan(0);
  });

  it('sends only once Loft has cleared it to', async () => {
    const { page } = fakePage([{ id: GAIL, title: 'Gail' }], { acks: [0, 1] });
    const c = context();
    c.ctx.clearToSend = async () => { expect(page.pressed).toHaveLength(0); throw new PageError('Timeout', 'no'); };
    expect(await codeOf(send(GAIL, 'hi', c.ctx))).toBe('Timeout');
    expect(page.pressed).toHaveLength(0);
    c.ctx.clearToSend = async () => { expect(page.pressed).toHaveLength(0); };
    await send(GAIL, 'hi', c.ctx);
    expect(page.pressed).toHaveLength(1);
  });

  it("won't call it sent while it is only showing in the chat", async () => {
    const { page } = fakePage([{ id: GAIL, title: 'Gail' }], { acks: [0] });
    // 'hi' is also the text of an old message that did go.
    expect(await errorOf(send(GAIL, 'hi'))).toBe('Unconfirmed: The message is in the chat, but WhatsApp has not sent it yet.');
    expect(page.pressed).toHaveLength(1);
  });

  it('is unconfirmed when the message fails, never appears, or is not the one we wrote', async () => {
    let c = context();
    fakePage([{ id: GAIL, title: 'Gail' }], { acks: [0, -1] });
    expect(await errorOf(send(GAIL, 'hi', c.ctx))).toBe('Unconfirmed: WhatsApp marked the message as not sent.');
    expect(c.slept()).toBeLessThan(5_000); // no point in waiting out the clock
    fakePage([{ id: GAIL, title: 'Gail' }], { acks: [] });
    expect(await codeOf(send(GAIL, 'hi'))).toBe('Unconfirmed');
    // The user's phone sends something else to the same chat at the same moment.
    const { page } = fakePage([{ id: GAIL, title: 'Gail' }], { acks: [] });
    c = context();
    const sleep = c.ctx.sleep;
    c.ctx.sleep = async (ms) => {
      if (page.pressed.length === 1) page.of(GAIL).msgs._models.push(message('phone', 'other', 2));
      await sleep(ms);
    };
    expect(await codeOf(send(GAIL, 'hi', c.ctx))).toBe('Unconfirmed');
  });

  it('is not fooled by an old message with the same words that loads after the press', async () => {
    const late = async (old: FakeMessage): Promise<string> => {
      const { page } = fakePage([{ id: GAIL, title: 'Gail' }], { acks: [0] });
      const c = context();
      const sleep = c.ctx.sleep;
      c.ctx.sleep = async (ms) => {
        if (page.pressed.length === 1 && page.of(GAIL).msgs._models.length === 2) page.of(GAIL).msgs._models.unshift(old);
        await sleep(ms);
      };
      return codeOf(send(GAIL, 'On my way', c.ctx));
    };
    expect(await late(message('week', 'On my way', 3, { __x_t: NOW_S - 600_000, __x_rowId: 7 }))).toBe('Unconfirmed');
    // Either sign is enough: the storage row of one sent moments ago, or the age of any other.
    expect(await late(message('just', 'On my way', 3, { __x_rowId: 8 }))).toBe('Unconfirmed');
    expect(await late(message('week', 'On my way', 3, { __x_t: NOW_S - 600_000 }))).toBe('Unconfirmed');
  });

  it('is not fooled by the same words sent a moment ago', async () => {
    const { page } = fakePage([{ id: GAIL, title: 'Gail' }], { acks: [0] });
    page.of(GAIL).msgs._models.push(message('earlier', 'yes', 3));
    expect(await codeOf(send(GAIL, 'yes'))).toBe('Unconfirmed');
  });

  it("still recognises its message when the two clocks don't quite agree", async () => {
    const { page } = fakePage([{ id: GAIL, title: 'Gail' }]);
    // The other side wrote last, by a clock that runs half a minute ahead of ours.
    Object.assign(page.of(GAIL), { __x_t: NOW_S + 30 });
    await send(GAIL, 'hi');
    expect(page.pressed).toHaveLength(1);
  });

  it('leaves everything alone once Send was pressed, even when nothing seemed to happen', async () => {
    // A button that takes the click and shows nothing for it. It may still be working on it.
    const { page } = fakePage([{ id: GAIL, title: 'Gail' }]);
    const dead = (e: Event): void => { if ((e.target as Element).closest('#main button')) { page.pressed.push('ignored'); e.stopPropagation(); } };
    document.addEventListener('click', dead, true);
    const c = context();
    expect(await errorOf(send(GAIL, 'hello', c.ctx))).toBe("Unconfirmed: Loft pressed send, but didn't see the message appear.");
    await c.finish();
    document.removeEventListener('click', dead, true);
    expect([page.pressed, page.text, page.on()]).toEqual([['ignored'], 'hello', GAIL]);
  });

  it('is unconfirmed when the page breaks right after the press', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { page } = fakePage([{ id: GAIL, title: 'Gail' }], { acks: [] });
    const real = page.of(GAIL).msgs;
    Object.defineProperty(page.of(GAIL), 'msgs', { get: () => { if (page.pressed.length) throw new TypeError('gone'); return real; } });
    expect(await codeOf(send(GAIL, 'hello'))).toBe('Unconfirmed');
    expect(page.pressed).toHaveLength(1);
    log.mockRestore();
  });

  it("refuses over anything the user left unsent, without so much as opening the chat", async () => {
    for (const left of [{ draft: 'half a tho' }, { reply: true }, { photo: true }]) {
      const { page } = fakePage([{ id: GAIL, title: 'Gail', ...left }]);
      expect(await codeOf(send(GAIL, 'hi'))).toBe('DraftInTheWay');
      expect([page.opened, page.pasted, page.pressed]).toEqual([[], 0, []]);
    }
  });

  it('refuses over them in the chat that is already open, and leaves them there', async () => {
    for (const left of [{ draft: 'half a tho' }, { reply: true }, { photo: true }]) {
      const { page, open } = fakePage([{ id: GAIL, title: 'Gail', ...left }]);
      open(GAIL);
      const c = context();
      expect(await codeOf(send(GAIL, 'hi', c.ctx))).toBe('DraftInTheWay');
      await c.finish();
      expect(page.text).toBe(left.draft ?? '');
      expect([page.pasted, page.pressed, page.escapes]).toEqual([0, [], 0]);
      expect(!!page.of(GAIL).composeQuotedMsg).toBe(!!left.reply);
    }
  });

  it('takes its text back when the user adds a reply or types before the press', async () => {
    let hit = (): void => {};
    let { page } = fakePage([{ id: GAIL, title: 'Gail' }], { onPaste: () => hit() });
    hit = () => { page.of(GAIL).composeQuotedMsg = {}; };
    expect(await codeOf(send(GAIL, 'hello'))).toBe('DraftInTheWay');
    expect([page.text, page.pressed]).toEqual(['', []]);
    let typing = false;
    ({ page } = fakePage([{ id: GAIL, title: 'Gail' }], { onPaste: () => { if (!typing) { typing = true; page.text += ' mine'; } } }));
    const check = (): void => { if (typing) throw new PageError('Busy', 'typing'); };
    expect(await codeOf(send(GAIL, 'hello', ctx(check)))).toBe('Busy');
    expect([page.text, page.pressed]).toEqual([' mine', []]);
  });

  it('presses nothing unless there is exactly one Send button, in this chat, that works', async () => {
    const box = '<div contenteditable="true" tabindex="0"></div>';
    const one = icon('ic-send-filled');
    for (const buttons of ['', icon('ic-schedule'), one + one, one.replace('<button', '<button disabled'), one.replace('<button', '<button aria-disabled="true"')]) {
      const { page } = fakePage([{ id: GAIL, title: 'Gail' }], { footer: `<footer>${box}${buttons}</footer>` });
      // The one that belongs to a photo waiting to go, elsewhere on the page.
      document.body.insertAdjacentHTML('beforeend', one);
      expect(await codeOf(send(GAIL, 'hi'))).toBe('Failed');
      expect([page.text, page.pressed]).toEqual(['', []]);
    }
  });

  it("presses nothing in a box that belongs to another chat, or in one that says it isn't", async () => {
    const { page } = fakePage([{ id: GAIL, title: 'Gail' }], { owner: BOB });
    expect(await codeOf(send(GAIL, 'hi'))).toBe('Failed');
    expect([page.pasted, page.pressed]).toEqual([0, []]);
    // The box still says Gail, but the button has gone over to Bob.
    const second = fakePage([{ id: GAIL, title: 'Gail' }], {
      onPaste: () => Object.assign(document.querySelector('#main button:last-child')!, { __reactFiber$x: { memoizedProps: { chat: waChat({ id: BOB }) } } }),
    }).page;
    expect(await codeOf(send(GAIL, 'hi'))).toBe('Failed');
    expect([second.text, second.pressed]).toEqual(['', []]);
  });

  it('refuses while WhatsApp is not connected, and waits for one that is connecting', async () => {
    const { page } = fakePage([{ id: GAIL, title: 'Gail' }]);
    socket('OPENING');
    expect(await errorOf(send(GAIL, 'hi'))).toBe("Failed: WhatsApp isn't connected right now.");
    expect(page.opened).toEqual([]);
    const c = context();
    const sleep = c.ctx.sleep;
    c.ctx.sleep = async (ms) => { await sleep(ms); if (c.slept() > 2_000) socket('CONNECTED'); };
    await send(GAIL, 'hi', c.ctx);
    expect(page.pressed).toHaveLength(1);
  });

  it('refuses when the connection drops between typing and pressing', async () => {
    const { page } = fakePage([{ id: GAIL, title: 'Gail' }], { onPaste: () => socket('TIMEOUT') });
    socket('CONNECTED');
    expect(await codeOf(send(GAIL, 'hi'))).toBe('Failed');
    expect([page.text, page.pressed]).toEqual(['', []]);
  });

  it('relies on the message alone when the page no longer says whether it is connected', async () => {
    const { page } = fakePage([{ id: GAIL, title: 'Gail' }]);
    for (const load of [undefined, () => { throw new Error('no such module'); }, () => ({})]) {
      Object.assign(window, { require: load });
      await send(GAIL, 'hi');
    }
    expect(page.pressed).toHaveLength(3);
  });

  it('would rather not press with too little time left to see what came of it', async () => {
    const { page } = fakePage([{ id: GAIL, title: 'Gail' }]);
    expect(await codeOf(send(GAIL, 'hi', context(undefined, 3_000).ctx))).toBe('Timeout');
    expect([page.text, page.pressed]).toEqual(['', []]);
  });

  it("refuses when the chat's messages can't be read, since nothing could be confirmed", async () => {
    const { page } = fakePage([{ id: GAIL, title: 'Gail' }]);
    Object.assign(page.of(GAIL), { msgs: {} });
    expect(await codeOf(send(GAIL, 'hi'))).toBe('Failed');
    expect([page.text, page.pressed]).toEqual(['', []]);
  });

  it("won't walk away from a photo or a voice message in the open chat", async () => {
    let { page, open } = fakePage([{ id: BOB, title: 'Bob', photo: true }, { id: GAIL, title: 'Gail' }]);
    open(BOB);
    expect(await codeOf(send(GAIL, 'hi'))).toBe('Busy');
    expect(page.opened).toEqual([BOB]);
    ({ page, open } = fakePage([{ id: BOB, title: 'Bob' }, { id: GAIL, title: 'Gail' }], { footer: `<footer>${icon('ic-delete')}${icon('ic-send-filled')}</footer>` }));
    open(BOB);
    expect(await codeOf(send(GAIL, 'hi'))).toBe('Busy');
    expect([page.opened, page.pressed]).toEqual([[BOB], []]);
  });

  describe('afterwards', () => {
    const chats = [{ id: BOB, title: 'Bob', draft: 'to Bob' }, { id: GAIL, title: 'Gail' }];

    it('goes back to the chat that was open, or closes the chat if none was', async () => {
      const first = fakePage(chats);
      first.open(BOB);
      let c = context();
      await send(GAIL, 'hi', c.ctx);
      expect(first.page.on()).toBe(GAIL); // not before the answer is given
      await c.finish();
      expect(first.page.on()).toBe(BOB);
      expect(first.page.text).toBe('to Bob');
      const second = fakePage(chats, { deafEscapes: 1 });
      c = context();
      await send(GAIL, 'hi', c.ctx);
      await c.finish();
      expect([second.page.on(), second.page.escapes]).toEqual([null, 2]);
    });

    it('stays put when the chat was open to begin with', async () => {
      const { page, open } = fakePage(chats);
      open(GAIL);
      const c = context();
      await send(GAIL, 'hi', c.ctx);
      await c.finish();
      expect([page.opened, page.escapes]).toEqual([[GAIL], 0]);
    });

    it('never presses Escape on a chat with something of the user in it', async () => {
      const { page } = fakePage(chats);
      const c = context();
      await send(GAIL, 'hi', c.ctx);
      page.of(GAIL).composeQuotedMsg = {};
      await c.finish();
      expect([page.on(), page.escapes]).toEqual([GAIL, 0]);
    });

    it('also tidies up after a compose that failed, but not one the user will be looking at', async () => {
      const run = async (list: FakeChat[], mangle?: (t: string) => string) => {
        const { page } = fakePage(list, { mangle });
        const c = context();
        const code = await codeOf(compose(GAIL, 'ok :)', c.ctx));
        await c.finish();
        return [code, page.on()];
      };
      expect(await run(chats, (t) => t.toUpperCase())).toEqual(['Failed', null]);
      expect(await run(chats)).toEqual(['none', GAIL]);
      expect(await run([{ id: GAIL, title: 'Gail', draft: 'mine' }])).toEqual(['DraftInTheWay', GAIL]);
    });
  });
});

describe('boxOwner', () => {
  it('is the nearest chat above the box, or null when nothing names one', () => {
    const { open } = fakePage([{ id: GAIL, title: 'Gail' }]);
    open(GAIL);
    expect(boxOwner(document.querySelector('[contenteditable]')!)).toBe(GAIL);
    expect(boxOwner(document.body)).toBeNull();
  });
});
