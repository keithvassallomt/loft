import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { nativeImage, type NativeImage } from 'electron';
import { bundledIconsDir } from '../assets';
import { iconsDir } from '../paths';

/** Where an account's icon is. */
export const serviceIconFile = (id: string): string | undefined =>
  [join(iconsDir(), `${id}.png`), join(bundledIconsDir, `${id}.png`)].find((p) => existsSync(p));

/** An account's icon at menu size, sharp on a scaled display too. */
export function serviceIcon(id: string): NativeImage | undefined {
  const file = serviceIconFile(id);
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
