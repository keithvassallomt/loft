#!/usr/bin/env bash
# Rasterise the icon variants, Loft's own icons for the Mac and the Microsoft Store, and the picture in
# the DMG's window, to the PNGs that are needed.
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

# The picture in the DMG's window, at the two sizes that a Mac wants. Finder cuts off as much of the
# bottom as its title bar is high, about 30 pixels, so the sky is moved up by that.
mkdir -p "$root/build/dmg"
for scale in 1 2; do
  size="$(( 660 * scale ))x$(( 438 * scale ))"
  magick "$root/assets/dmg/sky.webp" -resize "$(( 660 * scale ))x" -gravity north -crop "$size+0+0" +repage \
    -virtual-pixel edge -distort SRT "0,$(( 30 * scale )) 1 0 0,0" \
    \( -background none -density $(( 96 * scale )) "$root/assets/dmg/flight.svg" -resize "$size!" \) -composite \
    -depth 8 -strip "$root/build/dmg/background$([ $scale = 1 ] || echo @2x).png"
done
echo "Rasterised the picture for the DMG"

# The pictures in the Microsoft Store package. Windows picks a file by what its name says after the
# first dot. Start, the taskbar and search use the "targetsize" ones, at exactly these sizes. It wants
# each of them three times, plain, for dark and for light, and draws a plate behind the icon if the
# last two are missing.
store="$root/build/appx"
mkdir -p "$store"
rm -f "$store"/*.png
picture() { # width, height, size of the logo in it, file
  magick -background none -density 768 "$root/assets/icons/loft.svg" -resize "$3x$3" \
    -gravity center -extent "$1x$2" -depth 8 -strip "$store/$4.png"
}
for size in 16 20 24 30 32 36 40 48 60 64 72 80 96 256; do
  picture $size $size $size "Square44x44Logo.targetsize-$size"
  cp "$store/Square44x44Logo.targetsize-$size.png" "$store/Square44x44Logo.targetsize-${size}_altform-unplated.png"
  cp "$store/Square44x44Logo.targetsize-$size.png" "$store/Square44x44Logo.targetsize-${size}_altform-lightunplated.png"
done
for scale in 100 200 400; do
  px() { echo $(( $1 * scale / 100 )); }
  picture "$(px 44)" "$(px 44)" "$(px 40)" "Square44x44Logo.scale-$scale"
  picture "$(px 50)" "$(px 50)" "$(px 50)" "StoreLogo.scale-$scale"
  picture "$(px 150)" "$(px 150)" "$(px 90)" "Square150x150Logo.scale-$scale"
  picture "$(px 310)" "$(px 150)" "$(px 90)" "Wide310x150Logo.scale-$scale"
done
echo "Rasterised $(ls -1 "$store"/*.png | wc -l) pictures for the Microsoft Store package"

# The logos on Loft's page in the Microsoft Store, uploaded by hand in Partner Center. The Mac icon's
# plate again, without the empty border it has there. The Store may write over the bottom third of the
# two large ones, so the logo sits above it.
listing="$root/data/microsoft-store/logos"
mkdir -p "$listing"
for size in 300 150 71; do
  magick "$root/build/icon-mac.png" -crop 824x824+100+100 +repage -resize "${size}x${size}" -depth 8 -strip \
    "$listing/tile-${size}x${size}.png"
done
art() { # width, height, size of the logo in it, how far above the middle, file
  magick -size "$1x$2" -define gradient:center="$(( $1 / 2 )),$(( $2 / 2 - $4 ))" \
    radial-gradient:'#5c2418'-'#150d14' \
    \( -background none -density 1536 "$root/assets/icons/loft.svg" -resize "$3x$3" \
       \( +clone -background black -shadow 55x24+0+22 \) +swap -background none -layers merge +repage \) \
    -gravity center -geometry "+0-$4" -composite -depth 8 -strip "$listing/$5.png"
}
art 1440 2160 1000 330 poster-1440x2160
art 2160 2160 1150 330 box-2160x2160
echo "Rasterised the logos for the Microsoft Store page"
