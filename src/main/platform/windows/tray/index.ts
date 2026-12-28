import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { Menu, nativeImage, screen, Tray as TrayIcon, type NativeImage } from 'electron';
import { assetsDir, bundledIconsDir } from '../../../assets';
import { iconsDir } from '../../../paths';
import type { OverlayKind } from '../../../tray/overlay';
import { seedTrayModel, trayHandle } from '../../../tray/model';
import type { Tray, TrayDeps } from '../../../tray/types';
import { drawTrayOverlay, trayIconSize } from './icon';
import { trayMenuTemplate } from './menu';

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
  model.onChange = refresh;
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

/** Drawn at the exact size Windows shows, because scaling a finished icon blurs the mark. */
function trayImage(kind: OverlayKind): NativeImage {
  const size = trayIconSize(screen.getPrimaryDisplay().scaleFactor);
  const logo = nativeImage.createFromPath(join(assetsDir, 'loft.png'));
  const pixels = logo.resize({ width: size, height: size, quality: 'best' }).toBitmap();
  drawTrayOverlay(pixels, size, kind);
  return nativeImage.createFromBitmap(pixels, { width: size, height: size });
}

/** An account's icon at menu size, sharp on a scaled display too. */
function serviceIcon(id: string): NativeImage | undefined {
  const file = [join(iconsDir(), `${id}.png`), join(bundledIconsDir, `${id}.png`)].find((p) => existsSync(p));
  const full = file ? nativeImage.createFromPath(file) : nativeImage.createEmpty();
  if (full.isEmpty()) return undefined;
  const icon = nativeImage.createEmpty();
  for (const scaleFactor of [1, 2]) {
    const size = 16 * scaleFactor;
    icon.addRepresentation({
      scaleFactor, dataURL: full.resize({ width: size, height: size, quality: 'best' }).toDataURL(),
    });
  }
  return icon;
}
