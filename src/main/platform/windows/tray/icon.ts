import type { OverlayKind } from '../../../tray/overlay';

/** How much bigger than 16 pixels Windows draws tray icons at this display scale. */
export const trayIconSize = (scaleFactor: number): number => Math.round(16 * scaleFactor);

/** Red for unread messages and grey for Do Not Disturb, the same as on Linux. */
const COLOURS = { unread: [0xe0, 0x1b, 0x24], dnd: [0x88, 0x88, 0x88] } as const;

/**
 * Draw the unread dot or the Do Not Disturb dash in the bottom right corner.
 *
 * Windows draws tray icons far smaller than most Linux panels do, so the marks take up more
 * of the icon here, and a clear gap around them keeps them apart from the logo.
 *
 * `pixels` is what `nativeImage.toBitmap()` returns: blue, green, red, alpha, with the colours
 * already multiplied by alpha. Changed in place.
 */
export function drawTrayOverlay(pixels: Buffer, size: number, kind: OverlayKind): void {
  if (kind === 'none') return;
  const radius = size * 0.25;
  const cx = size - radius;
  const cy = size - radius;
  // The dash is a pill: the same shape as the dot, but its centre is a line.
  const halfHeight = kind === 'dnd' ? size * 0.11 : radius;
  const halfLine = kind === 'dnd' ? radius - halfHeight : 0;
  const gap = Math.max(1, size / 16);
  const [r, g, b] = COLOURS[kind];

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const px = x + 0.5;
      const py = y + 0.5;
      const nearest = Math.min(Math.max(px, cx - halfLine), cx + halfLine);
      const distance = Math.hypot(px - nearest, py - cy);
      const cut = coverage(halfHeight + gap - distance);
      if (cut === 0) continue;
      const mark = coverage(halfHeight - distance);
      const o = (y * size + x) * 4;
      pixels[o] = Math.round(pixels[o] * (1 - cut) + b * mark);
      pixels[o + 1] = Math.round(pixels[o + 1] * (1 - cut) + g * mark);
      pixels[o + 2] = Math.round(pixels[o + 2] * (1 - cut) + r * mark);
      pixels[o + 3] = Math.round(pixels[o + 3] * (1 - cut) + 255 * mark);
    }
  }
}

/** How much of a pixel lies inside an edge that is `depth` pixels past its middle. */
const coverage = (depth: number): number => Math.min(1, Math.max(0, depth + 0.5));
