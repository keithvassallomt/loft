#!/usr/bin/env bash
# Rasterise the icon variants, and Loft's own icons for the Mac, to the PNGs that are needed.
#
# .desktop Icon=, the SNI tray pixmap and org.freedesktop.Notifications all want a real
# PNG on disk, and Electron's nativeImage cannot load SVG — so this runs at build time
# and its output is committed. Contributors only need ImageMagick when they CHANGE an
# icon, never to build Loft.
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd)"
dir="$root/assets/icons/variants"
command -v magick >/dev/null || { echo "magick (ImageMagick) not found" >&2; exit 1; }

for svg in "$dir"/*.svg; do
  png="${svg%.svg}.png"
  # -density before the input: ImageMagick rasterises the SVG at that DPI and only then
  # resizes, so edges stay clean instead of being upscaled from the default 96dpi.
  # -depth 8 to match the bundled brand PNGs — a third the size of the 16-bit default,
  # visually identical for these flat icons.
  magick -background none -density 384 "$svg" -resize 512x512 -depth 8 "$png"
  echo "  $(basename "$png")"
done
echo "Rasterised $(ls -1 "$dir"/*.png | wc -l) icon variants"

# The Mac's menu bar icon, drawn from its shape alone (platform/macos/tray.ts).
magick -background none -density 384 "$root/assets/icons/loft-symbolic.svg" -resize 128x128 -depth 8 \
  "$root/assets/icons/loft-symbolic.png"

# The Mac app icon. Every icon there is a rounded square of this size in a 1024 pixel picture, and
# macOS 26 and later puts any other shape on a grey one of its own. So the logo gets its own, dark
# with a warm glow like Ari's icon. On a pale one the roof can hardly be seen.
magick -background none "$root/assets/icons/mac-plate.svg" \
  \( -background none -density 768 "$root/assets/icons/loft.svg" -resize 640x640 \
     \( +clone -background black -shadow 55x16+0+14 \) +swap -background none -layers merge +repage \) \
  -gravity center -geometry +0+6 -composite -depth 8 "$root/build/icon-mac.png"
echo "Rasterised the Mac icons"
