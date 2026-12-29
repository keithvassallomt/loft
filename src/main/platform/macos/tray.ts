import { join } from 'node:path';
import { app, BrowserWindow, Menu, nativeImage, Tray as TrayIcon, type NativeImage } from 'electron';
import { bundledIconsDir } from '../../assets';
import { drawTrayOverlay } from '../../tray/draw';
import { trayMenuTemplate } from '../../tray/menu';
import { seedTrayModel, trayHandle } from '../../tray/model';
import type { OverlayKind } from '../../tray/overlay';
import { serviceIcon } from '../../tray/serviceIcon';
import type { Tray, TrayDeps } from '../../tray/types';
import { startDock, watchDockIcon } from './dock';

/** As tall as macOS lets a menu bar icon be without touching the edges. */
const SIZE = 18;

/** The icon in the menu bar, whose menu opens on any click, and Loft's side of the Dock. */
export function startTray(deps: TrayDeps): Tray {
  const model = seedTrayModel(deps);
  const dock = startDock(app, deps, model, (items) => Menu.buildFromTemplate(items));
  watchDockIcon(app, () => BrowserWindow.getAllWindows(), dock.iconBack);

  let drawn: OverlayKind = model.iconOverlay();
  const icon = new TrayIcon(menuBarImage(drawn));
  icon.setToolTip('Loft');

  // The menu belongs to the icon, so that macOS opens it on mouse down and with the keyboard, as
  // it does for its own. It must not be swapped while it is open, nor in the moment afterwards,
  // when the click that closed it is still on its way.
  let open = false;
  let timer: NodeJS.Timeout | undefined;
  const setMenu = (): void => {
    timer = undefined;
    const menu = Menu.buildFromTemplate(trayMenuTemplate(model.menuModel(), deps, serviceIcon));
    menu.on('menu-will-show', () => { open = true; clearTimeout(timer); timer = undefined; });
    menu.on('menu-will-close', () => { open = false; setMenuSoon(); });
    icon.setContextMenu(menu);
  };
  const setMenuSoon = (): void => { if (!open) timer ??= setTimeout(setMenu, 250); };
  setMenu();

  model.onChange = () => {
    const kind = model.iconOverlay();
    if (kind !== drawn) {
      drawn = kind;
      icon.setImage(menuBarImage(kind));
    }
    setMenuSoon();
    dock.refresh();
  };
  return trayHandle(model);
}

/**
 * Loft's shape in one colour, which macOS turns black, white or tinted to suit the menu bar. The
 * marks can't have a colour either, so unread messages and Do Not Disturb go by their shape: a
 * dot and a dash.
 */
function menuBarImage(kind: OverlayKind): NativeImage {
  const logo = nativeImage.createFromPath(join(bundledIconsDir, 'loft-symbolic.png'));
  const image = nativeImage.createEmpty();
  for (const scaleFactor of [1, 2]) {
    const size = SIZE * scaleFactor;
    const pixels = logo.resize({ width: size, height: size, quality: 'best' }).toBitmap();
    drawTrayOverlay(pixels, size, kind, [0, 0, 0]);
    image.addRepresentation({
      scaleFactor, dataURL: nativeImage.createFromBitmap(pixels, { width: size, height: size }).toDataURL(),
    });
  }
  image.setTemplateImage(true);
  return image;
}
