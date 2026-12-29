import { describe, it, expect, vi } from 'vitest';

// Same approach as gridDetachPrune.test.ts: mock the Electron surface loftWindow touches. Here
// the window can be destroyed, after which it throws as Electron's does, and each view keeps
// its listeners so a test can finish a load by hand.
const electron = vi.hoisted(() => ({ gone: false, finishLoad: [] as (() => void)[] }));

vi.mock('electron', () => {
  class WebContentsView {
    webContents = {
      id: 1,
      on: (event: string, fn: () => void) => { if (event === 'did-finish-load') electron.finishLoad.push(fn); },
      send: () => {},
      loadFile: () => Promise.resolve(),
      setWindowOpenHandler: () => {},
      isDestroyed: () => false,
      close: () => {},
    };
    setBounds(): void {}
    setVisible(): void {}
    setBackgroundColor(): void {}
  }
  const alive = <T>(value: T): T => {
    if (electron.gone) throw new TypeError('Object has been destroyed');
    return value;
  };
  class BrowserWindow {
    contentView = { addChildView: (): void => {}, removeChildView: (): void => {} };
    on(): this { return this; }
    getContentSize(): number[] { return alive([1100, 800]); }
    getSize(): number[] { return alive([1100, 800]); }
    getPosition(): number[] { return alive([0, 0]); }
    setTitle(): void { alive(undefined); }
    isVisible(): boolean { return alive(false); }
    isDestroyed(): boolean { return electron.gone; }
  }
  return {
    BrowserWindow, WebContentsView, Menu: {},
    session: { fromPartition: () => ({}) }, shell: {},
  };
});

import { createLoftWindow, type LoftWindowDeps } from '../src/main/loftWindow';

describe('a view that finishes loading after the Loft window has closed', () => {
  it('is ignored, instead of showing the user an error as Loft quits', () => {
    createLoftWindow({
      cfg: { services: {} },
      services: () => [],
      onQuit: () => true,
      place: { buttons: 'close', workAreas: () => [] },
      recording: {},
      badge: () => 0,
      problem: () => null,
      iconEpoch: () => 0,
      detached: () => false,
      hasConversation: () => false,
      loadedElsewhere: () => false,
      buildServiceMenu: () => [],
      buildGridAddMenu: () => [],
      onActiveChanged: () => {},
      onServiceLoad: () => {},
      ensureAttached: () => {},
      railPreload: '', railHtml: '', gridPreload: '', gridHtml: '', overlayHtml: '',
      titlebarPreload: '', titlebarHtml: '', managerPreload: '', managerHtml: '', iconPath: '',
    } satisfies LoftWindowDeps);
    expect(electron.finishLoad.length).toBeGreaterThanOrEqual(3); // the rail, titlebar and grid

    electron.gone = true;
    for (const finish of electron.finishLoad) expect(finish).not.toThrow();
  });
});
