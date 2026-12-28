import { join } from 'node:path';
import {
  BrowserWindow, desktopCapturer, nativeTheme, screen, type DesktopCapturerSource, type Rectangle, type Streams,
} from 'electron';
import type { PickerSource } from '../shared/pickerTypes';
import type { AskToShare } from './session';

/** How often the list of windows is brought up to date while the picker is open. */
const REFRESH = 2_000;
const PICTURE = { width: 320, height: 180 };
const SIZE = { width: 760, height: 600 };

/**
 * Over the middle of the window that asked, and on the same screen. Left alone, it would open in
 * the middle of the main one.
 */
export function pickerPosition(asking: Rectangle, area: Rectangle): { x: number; y: number } {
  const middle = (at: number, length: number, own: number, from: number, room: number): number =>
    Math.round(Math.max(from, Math.min(at + (length - own) / 2, from + room - own)));
  return {
    x: middle(asking.x, asking.width, SIZE.width, area.x, area.width),
    y: middle(asking.y, asking.height, SIZE.height, area.y, area.height),
  };
}

/** What the picker draws, in the order it draws it. */
export function pickerSources(
  found: ReadonlyArray<Pick<DesktopCapturerSource, 'id' | 'name' | 'thumbnail' | 'appIcon'>>,
  ownId: string,
): PickerSource[] {
  // `window:<handle>:<0 or 1>`, where the last part is not the same in every list.
  const handle = (id: string): string => id.split(':', 2).join(':');
  const all = found
    .filter((s) => handle(s.id) !== handle(ownId))
    .map((s): PickerSource => ({
      id: s.id,
      kind: s.id.startsWith('screen:') ? 'screen' : 'window',
      name: s.name,
      picture: s.thumbnail.isEmpty() ? '' : s.thumbnail.toDataURL(),
      icon: s.appIcon && !s.appIcon.isEmpty() ? s.appIcon.toDataURL() : undefined,
    }))
    // Programs have windows that are never on screen, and most of those have no name.
    .filter((s) => s.kind === 'screen' || s.name.trim() !== '');
  return [...all.filter((s) => s.kind === 'screen'), ...all.filter((s) => s.kind === 'window')];
}

/**
 * Loft's own "what do you want to share?", for systems where the desktop doesn't ask. In Chrome
 * the browser shows this dialog, and Electron leaves it to the app.
 */
export function createScreenPicker(): AskToShare {
  let open: BrowserWindow | undefined;

  return async (asker, sound) => {
    // One question at a time. A second page asking meanwhile gets a no, as if cancelled.
    if (open) { open.focus(); return undefined; }

    // The window the call is in, which is its own pop-up in some services.
    const parent = BrowserWindow.fromWebContents(asker) ?? undefined;
    const picker = new BrowserWindow({
      parent, modal: parent !== undefined,
      ...SIZE, minWidth: 460, minHeight: 360,
      ...(parent && pickerPosition(parent.getBounds(), screen.getDisplayMatching(parent.getBounds()).workArea)),
      minimizable: false, maximizable: false, fullscreenable: false,
      show: false, title: 'Choose what to share',
      backgroundColor: nativeTheme.shouldUseDarkColors ? '#1e1e20' : '#ffffff',
      webPreferences: { preload: join(__dirname, '../preload/picker.js') },
    });
    open = picker;
    const cancel = (): void => { if (!picker.isDestroyed()) picker.close(); };
    // Nobody is waiting for the answer once the page has gone or moved on.
    const moved = (details: { isMainFrame: boolean; isSameDocument: boolean }): void => {
      if (details.isMainFrame && !details.isSameDocument) cancel();
    };
    asker.once('destroyed', cancel);
    asker.on('did-start-navigation', moved);

    let sources: DesktopCapturerSource[] = [];
    let timer: NodeJS.Timeout | undefined;
    const send = (): void => {
      if (picker.isDestroyed()) return;
      picker.webContents.send('picker:state', { sources: pickerSources(sources, picker.getMediaSourceId()), sound });
    };
    const find = (types: Array<'screen' | 'window'>): Promise<DesktopCapturerSource[]> =>
      desktopCapturer.getSources({ types, thumbnailSize: PICTURE, fetchWindowIcons: true });

    const refresh = async (): Promise<void> => {
      // Only the windows. The picker is on the screen now, so a new picture of that would
      // show the picker.
      const windows = await find(['window']).catch(() => undefined);
      if (picker.isDestroyed()) return;
      if (windows) sources = [...sources.filter((s) => s.id.startsWith('screen:')), ...windows];
      send();
      timer = setTimeout(() => void refresh(), REFRESH);
    };

    try {
      return await new Promise<Streams | undefined>((resolve, reject) => {
        picker.once('closed', () => resolve(undefined));
        picker.webContents.ipc.on('picker:cancel', cancel);
        picker.webContents.ipc.on('picker:share', (_e, id: unknown, withSound: unknown) => {
          const chosen = sources.find((s) => s.id === id);
          if (!chosen) return; // closed since the list was drawn; the next one leaves it out
          const whole = chosen.id.startsWith('screen:');
          resolve({
            video: { id: chosen.id, name: chosen.name },
            // It is the sound of the whole computer, so it isn't offered with one window. Loft's
            // own is left out, or the others in the call would hear themselves. Electron's types
            // don't have that name, but it passes any name on to Chromium.
            ...(sound && whole && withSound === true ? { audio: 'loopbackWithoutChrome' as 'loopback' } : {}),
          });
          cancel();
        });
        void (async () => {
          const loaded = picker.loadFile(join(__dirname, '../renderer/picker/index.html'));
          [sources] = await Promise.all([find(['screen', 'window']), loaded]);
          if (picker.isDestroyed()) return;
          send();
          picker.show();
          timer = setTimeout(() => void refresh(), REFRESH);
        })().catch(reject);
      });
    } finally {
      clearTimeout(timer);
      open = undefined;
      if (!asker.isDestroyed()) {
        asker.off('destroyed', cancel);
        asker.off('did-start-navigation', moved);
      }
      cancel();
    }
  };
}
