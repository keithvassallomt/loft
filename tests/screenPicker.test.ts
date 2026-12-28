import { EventEmitter } from 'node:events';
import { beforeEach, describe, it, expect, vi } from 'vitest';

const h = vi.hoisted(() => ({ sources: [] as unknown[], pickers: [] as unknown[], asked: [] as string[][] }));
vi.mock('electron', async () => {
  const { EventEmitter: Emitter } = await import('node:events');
  class BrowserWindow extends Emitter {
    static fromWebContents = (wc: { window?: unknown }): unknown => wc.window ?? null;
    webContents = { send: vi.fn(), ipc: new Emitter() };
    gone = false;
    show = vi.fn();
    focus = vi.fn();
    constructor(readonly options: Record<string, unknown>) { super(); h.pickers.push(this); }
    loadFile = async (): Promise<void> => {};
    getMediaSourceId = (): string => 'window:7:1';
    isDestroyed(): boolean { return this.gone; }
    close(): void { this.gone = true; this.emit('closed'); }
  }
  return {
    BrowserWindow,
    nativeTheme: { shouldUseDarkColors: false },
    screen: { getDisplayMatching: () => ({ workArea: { x: 1920, y: 0, width: 1920, height: 1040 } }) },
    desktopCapturer: {
      getSources: async ({ types }: { types: string[] }) => {
        h.asked.push(types);
        return (h.sources as Array<{ id: string }>).filter((s) => types.includes(s.id.split(':')[0]!));
      },
    },
  };
});

import { createScreenPicker, pickerPosition, pickerSources } from '../src/main/screenPicker';

const image = (data = 'data:image/png;base64,AA=='): never =>
  ({ isEmpty: () => data === '', toDataURL: () => data }) as never;
const source = (id: string, name: string) => ({ id, name, thumbnail: image(), appIcon: image('') });

describe('pickerSources', () => {
  it('lists screens first, then windows, each in the order Windows gave', () => {
    const list = pickerSources(
      [source('window:1:0', 'B'), source('screen:0:0', 'Screen 1'), source('window:2:0', 'A'), source('screen:1:0', 'Screen 2')],
      'window:7:1',
    );
    expect(list.map((s) => [s.kind, s.name])).toEqual([
      ['screen', 'Screen 1'], ['screen', 'Screen 2'], ['window', 'B'], ['window', 'A'],
    ]);
  });

  it('leaves out the picker itself, whatever the end of its id says', () => {
    const list = pickerSources([source('window:7:0', 'Choose what to share'), source('window:77:0', 'Other')], 'window:7:1');
    expect(list.map((s) => s.name)).toEqual(['Other']);
  });

  it('leaves out windows with no name, and says when there is no picture or icon', () => {
    const list = pickerSources([
      source('window:1:0', '  '),
      { ...source('window:2:0', 'Empty'), thumbnail: image('') },
    ], 'window:7:1');
    expect(list).toEqual([{ id: 'window:2:0', kind: 'window', name: 'Empty', picture: '', icon: undefined }]);
  });
});

describe('pickerPosition', () => {
  const area = { x: 1920, y: 0, width: 1920, height: 1040 };
  it('is over the middle of the window that asked', () => {
    expect(pickerPosition({ x: 2000, y: 100, width: 1000, height: 800 }, area)).toEqual({ x: 2120, y: 200 });
  });
  it('stays on the screen when that window is near an edge', () => {
    expect(pickerPosition({ x: 1900, y: -8, width: 400, height: 300 }, area)).toEqual({ x: 1920, y: 0 });
    expect(pickerPosition({ x: 3600, y: 900, width: 400, height: 300 }, area)).toEqual({ x: 3080, y: 440 });
  });
});

interface Picker extends EventEmitter {
  options: Record<string, unknown>;
  webContents: { send: ReturnType<typeof vi.fn>; ipc: EventEmitter };
  gone: boolean;
  show: ReturnType<typeof vi.fn>;
  focus: ReturnType<typeof vi.fn>;
  close(): void;
}
const pickers = h.pickers as Picker[];
const newPage = (window?: object) =>
  Object.assign(new EventEmitter(), { window, isDestroyed: () => false }) as never as EventEmitter;

describe('the picker', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    h.pickers.length = 0;
    h.asked.length = 0;
    h.sources = [source('screen:0:0', 'Screen 1'), source('window:42:0', 'Notepad')];
    return () => { vi.useRealTimers(); };
  });

  const WINDOW = { getBounds: () => ({ x: 2000, y: 100, width: 1000, height: 800 }) };

  async function open(sound = false, page = newPage(WINDOW)) {
    const ask = createScreenPicker();
    const answer = ask(page as never, sound);
    await vi.waitFor(() => expect(pickers[0]!.show).toHaveBeenCalled());
    const picker = pickers[0]!;
    const says = (channel: string, ...args: unknown[]): void => { picker.webContents.ipc.emit(channel, {}, ...args); };
    return { ask, page, answer, picker, says };
  }

  it('belongs to the window that asked, and opens over it', async () => {
    const { picker, says, answer } = await open();
    expect(picker.options).toMatchObject({ parent: WINDOW, modal: true, x: 2120, y: 200 });
    says('picker:cancel');
    await answer;
  });

  it('gives back the chosen source and closes', async () => {
    const { picker, says, answer } = await open();
    says('picker:share', 'window:42:0', false);
    expect(await answer).toEqual({ video: { id: 'window:42:0', name: 'Notepad' } });
    expect(picker.gone).toBe(true);
  });

  it('shares nothing after Cancel, or when its window is closed', async () => {
    const first = await open();
    first.says('picker:cancel');
    expect(await first.answer).toBeUndefined();
    h.pickers.length = 0;
    const second = await open();
    second.picker.close();
    expect(await second.answer).toBeUndefined();
  });

  it('takes only something that is on the list', async () => {
    const { says, answer, picker } = await open();
    says('picker:share', 'window:99:0', false);
    says('picker:share', undefined, false);
    expect(picker.gone).toBe(false);
    says('picker:cancel');
    expect(await answer).toBeUndefined();
  });

  it('adds sound only for a screen, when the page and the user both want it', async () => {
    const share = async (wanted: boolean, id: string, ticked: unknown): Promise<unknown> => {
      h.pickers.length = 0;
      const { says, answer } = await open(wanted);
      says('picker:share', id, ticked);
      return (await answer)?.audio;
    };
    expect(await share(true, 'screen:0:0', true)).toBe('loopbackWithoutChrome');
    expect(await share(true, 'screen:0:0', false)).toBeUndefined();
    expect(await share(true, 'window:42:0', true)).toBeUndefined();
    expect(await share(false, 'screen:0:0', true)).toBeUndefined();
  });

  it('refuses a second request while it is open, and works again afterwards', async () => {
    const { ask, says, answer, picker } = await open();
    expect(await ask(newPage(WINDOW) as never, false)).toBeUndefined();
    expect(pickers).toHaveLength(1);
    expect(picker.focus).toHaveBeenCalled();
    says('picker:cancel');
    await answer;
    const again = ask(newPage(WINDOW) as never, false);
    await vi.waitFor(() => expect(pickers[1]?.show).toHaveBeenCalled());
    pickers[1]!.close();
    await again;
  });

  it('closes when the page goes or moves on, and leaves nothing listening', async () => {
    const gone = await open();
    gone.page.emit('destroyed');
    expect(await gone.answer).toBeUndefined();
    h.pickers.length = 0;
    const moved = await open();
    moved.page.emit('did-start-navigation', { isMainFrame: true, isSameDocument: true });
    moved.page.emit('did-start-navigation', { isMainFrame: false, isSameDocument: false });
    expect(moved.picker.gone).toBe(false);
    moved.page.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false });
    expect(await moved.answer).toBeUndefined();
    expect(moved.page.eventNames()).toEqual([]);
  });

  it('keeps the list of windows up to date, without taking the screens again', async () => {
    const { picker, says, answer } = await open();
    h.sources = [source('screen:0:0', 'With the picker on it'), source('window:43:0', 'Paint')];
    await vi.advanceTimersByTimeAsync(2_000);
    expect(h.asked).toEqual([['screen', 'window'], ['window']]);
    const [, state] = picker.webContents.send.mock.lastCall!;
    expect(state.sources.map((s: { name: string }) => s.name)).toEqual(['Screen 1', 'Paint']);
    says('picker:cancel');
    await answer;
    await vi.advanceTimersByTimeAsync(10_000);
    expect(h.asked).toHaveLength(2);
  });
});
