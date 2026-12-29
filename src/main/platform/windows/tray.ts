import { join } from 'node:path';
import { app, Menu, nativeImage, screen, Tray as TrayIcon, type NativeImage } from 'electron';
import { assetsDir } from '../../assets';
import { loftDataDir } from '../../paths';
import { drawTrayOverlay } from '../../tray/draw';
import { trayMenuTemplate } from '../../tray/menu';
import { seedTrayModel, trayHandle } from '../../tray/model';
import type { OverlayKind } from '../../tray/overlay';
import { serviceIcon, serviceIconFile } from '../../tray/serviceIcon';
import type { Tray, TrayDeps } from '../../tray/types';
import { storeCommand } from './basics';
import { createIconFiles, startTaskbar } from './taskbar';

const TOOLTIPS: Record<OverlayKind, string> = {
  none: 'Loft',
  unread: 'Loft: unread messages',
  dnd: 'Loft: Do Not Disturb',
};

/** The Loft icon next to the clock: a left click opens Loft, a right click shows the menu. */
export function startTray(deps: TrayDeps): Tray {
  const model = seedTrayModel(deps);
  const tray = new TrayIcon(trayImage(model.iconOverlay()));

  // Only when it would look different: the model also changes for things that show in the menu
  // alone, and Windows redraws the icon every time it is set.
  let drawn = '';
  const refresh = (): void => {
    const kind = model.iconOverlay();
    const next = `${kind} ${screen.getPrimaryDisplay().scaleFactor}`;
    if (next === drawn) return;
    drawn = next;
    tray.setImage(trayImage(kind));
    tray.setToolTip(TOOLTIPS[kind]);
  };
  refresh();
  // Not for a development run, whose program is a bare Electron.
  const refreshTaskbar = app.isPackaged
    ? startTaskbar(app, process.windowsStore ? storeCommand() : process.execPath, model, createIconFiles(
      join(loftDataDir(), 'taskbar'), (id) => serviceIconFile(id) ?? join(assetsDir, 'loft.png'),
      (file, size) => nativeImage.createFromPath(file).resize({ width: size, height: size, quality: 'best' }).toPNG(),
    ))
    : () => {};
  model.onChange = () => { refresh(); refreshTaskbar(); };
  screen.on('display-metrics-changed', refresh);

  tray.on('click', () => deps.onShowWindow());
  // Built for each click, so an open menu is never swapped for a new one under the pointer.
  let menu: Menu | undefined; // kept, or it can be collected while it is open
  tray.on('right-click', () => {
    menu = Menu.buildFromTemplate(trayMenuTemplate(model.menuModel(), deps, serviceIcon));
    tray.popUpContextMenu(menu);
  });

  return trayHandle(model);
}

/** How much bigger than 16 pixels Windows draws tray icons at this display scale. */
export const trayIconSize = (scaleFactor: number): number => Math.round(16 * scaleFactor);

/** Drawn at the exact size Windows shows, because scaling a finished icon blurs the mark. */
function trayImage(kind: OverlayKind): NativeImage {
  const size = trayIconSize(screen.getPrimaryDisplay().scaleFactor);
  const logo = nativeImage.createFromPath(join(assetsDir, 'loft.png'));
  const pixels = logo.resize({ width: size, height: size, quality: 'best' }).toBitmap();
  drawTrayOverlay(pixels, size, kind);
  return nativeImage.createFromBitmap(pixels, { width: size, height: size });
}
