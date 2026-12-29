import { describe, it, expect, vi } from 'vitest';

const { byFrame } = vi.hoisted(() => ({ byFrame: new Map<unknown, unknown>() }));
vi.mock('electron', () => ({ webContents: { fromFrame: (frame: unknown) => byFrame.get(frame) } }));

import { configureSession, isAllowedPermission, type AskToShare, type RecordingRules } from '../src/main/session';

describe('isAllowedPermission', () => {
  it('allows media and notifications (call-critical)', () => {
    expect(isAllowedPermission('media')).toBe(true);
    expect(isAllowedPermission('notifications')).toBe(true);
    expect(isAllowedPermission('display-capture')).toBe(true);
  });
  it('denies unrelated permissions', () => {
    expect(isAllowedPermission('geolocation')).toBe(false);
    expect(isAllowedPermission('midi')).toBe(false);
  });
});

/** Goes through a session the way Electron does: the permission first, then what to share. */
function setUp(rules: RecordingRules) {
  type Handler = (...args: unknown[]) => void;
  let permission!: Handler;
  let display!: Handler;
  let options: unknown;
  configureSession({
    setUserAgent: () => {},
    setPermissionRequestHandler: (h: Handler) => { permission = h; },
    setPermissionCheckHandler: () => {},
    setDisplayMediaRequestHandler: (h: Handler, o: unknown) => { display = h; options = o; },
  } as never, rules);
  const page = (): { frame: object } => {
    const wc = { frame: {} };
    byFrame.set(wc.frame, wc);
    return wc;
  };
  const allowed = (wc: object, name = 'display-capture', mediaTypes: string[] = ['video']): Promise<unknown> =>
    new Promise((resolve) => permission(wc, name, resolve, { mediaTypes }));
  const streams = (frame: object | null): Promise<unknown> =>
    new Promise((resolve) => display({ frame }, resolve));
  return { page, allowed, streams, options: () => options };
}

const SCREEN = { video: { id: 'screen:0:0', name: 'Screen 1' } };
const WINDOW = { video: { id: 'window:42:0', name: 'Notepad' } };

describe('sharing the screen where Loft has to ask', () => {
  it('shares what the user chose', async () => {
    const s = setUp({ askToShare: async () => WINDOW });
    const page = s.page();
    expect(await s.allowed(page)).toBe(true);
    expect(await s.streams(page.frame)).toEqual(WINDOW);
  });

  it('refuses the permission when the user cancels, and shares nothing', async () => {
    const s = setUp({ askToShare: async () => undefined });
    const page = s.page();
    expect(await s.allowed(page)).toBe(false);
    expect(await s.streams(page.frame)).toBeNull();
  });

  it('refuses when asking failed', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const s = setUp({ askToShare: async () => { throw new Error('no picker'); } });
    expect(await s.allowed(s.page())).toBe(false);
    expect(error).toHaveBeenCalled();
    error.mockRestore();
  });

  it('uses a choice once, and only for the page it was made for', async () => {
    const answers = [SCREEN, WINDOW];
    const s = setUp({ askToShare: async () => answers.shift() });
    const [one, two] = [s.page(), s.page()];
    await s.allowed(one);
    await s.allowed(two);
    expect(await s.streams(two.frame)).toEqual(WINDOW);
    expect(await s.streams(one.frame)).toEqual(SCREEN);
    expect(await s.streams(one.frame)).toBeNull();
    expect(await s.streams(null)).toBeNull();
  });

  it('says whether the page wants sound', async () => {
    const ask = vi.fn<AskToShare>(async () => SCREEN);
    const s = setUp({ askToShare: ask });
    const page = s.page();
    await s.allowed(page);
    await s.allowed(page, 'display-capture', ['video', 'audio']);
    expect(ask.mock.calls).toEqual([[page, false], [page, true]]);
  });

  it('asks about nothing else', async () => {
    const ask = vi.fn<AskToShare>(async () => undefined);
    const s = setUp({ askToShare: ask });
    expect(await s.allowed(s.page(), 'media')).toBe(true);
    expect(await s.allowed(s.page(), 'geolocation')).toBe(false);
    expect(ask).not.toHaveBeenCalled();
  });
});

describe('sharing the screen where the desktop asks', () => {
  it('allows it straight away and leaves the choice to the desktop', async () => {
    const s = setUp({});
    expect(await s.allowed(s.page())).toBe(true);
    expect(s.options()).toEqual({ useSystemPicker: true });
  });
});

describe('the microphone and the camera where the system has a say', () => {
  it('asks for what the page wants, and gives the page the answer', async () => {
    let answer = true;
    const ask = vi.fn(async () => answer);
    const s = setUp({ askForDevices: ask });
    expect(await s.allowed(s.page(), 'media', ['audio'])).toBe(true);
    answer = false;
    expect(await s.allowed(s.page(), 'media', ['audio', 'video'])).toBe(false);
    expect(ask.mock.calls).toEqual([[['microphone']], [['microphone', 'camera']]]);
  });

  it('asks about nothing else', async () => {
    const ask = vi.fn(async () => false);
    const s = setUp({ askForDevices: ask });
    expect(await s.allowed(s.page())).toBe(true);
    expect(await s.allowed(s.page(), 'notifications')).toBe(true);
    expect(await s.allowed(s.page(), 'geolocation')).toBe(false);
    expect(ask).not.toHaveBeenCalled();
  });
});
