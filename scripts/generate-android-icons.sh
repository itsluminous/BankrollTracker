#!/usr/bin/env bash
# Regenerates the Android launcher icons and splash images from the website
# icon, public/icon-512x512.svg, so the app and the website show the same
# picture.
#
# Usage: scripts/generate-android-icons.sh
#
# Writes, under android/app/src/main/res:
# - drawable/ic_launcher_foreground.xml: the adaptive-icon foreground, a
#   vector drawable built from the SVG's <path> elements, placed so the whole
#   picture sits inside the 66dp safe zone of the 108dp adaptive canvas (no
#   launcher mask, circle or squircle, crops it). mipmap-anydpi-v26 uses it as
#   the foreground and the monochrome (themed icon) layer, over the
#   ic_launcher_background colour (values/ic_launcher_background.xml).
# - mipmap-<density>/ic_launcher.png and ic_launcher_round.png for every
#   density, for Android 7.x (API 24-25), which has no adaptive icons.
# - drawable*/splash.png: the picture centred on white, at the sizes already
#   there, and for each one a dark copy in the matching -night folder
#   (drawable-night, drawable-port-night-xxhdpi, ...): the picture in the dark
#   theme's foreground on its background (src/app/globals.css .dark), shown
#   when the phone is in dark mode.
#
# The SVG must be what public/icon-512x512.svg is today: a 24x24 viewBox, a
# stroke-only drawing (fill="none", stroke="currentColor") made of <path>
# elements only. The script stops if it finds anything else, rather than
# producing an icon that does not match. currentColor is drawn as FG below,
# the colour a browser gives it in a favicon (black).
#
# Needs rsvg-convert (librsvg; on macOS `brew install librsvg`), cmp, awk, and
# sips (macOS) or file(1) to read the existing splash sizes. No npm dependency.
set -euo pipefail

repo_root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
svg="$repo_root/public/icon-512x512.svg"
res="$repo_root/android/app/src/main/res"

FG='#000000'  # stroke colour: currentColor in the website icon
BG='#FFFFFF'  # background: the web manifest's background_color
EDGE='#E0E0E0' # thin outline so the white legacy icon shows on a white wallpaper
NIGHT_FG='#FAFAFA' # dark theme --foreground (0 0% 98%)
NIGHT_BG='#171A1C' # dark theme --background (210 10% 10%), values-night/colors.xml

command -v rsvg-convert >/dev/null || { echo "rsvg-convert is required (brew install librsvg)" >&2; exit 2; }
for tool in awk cmp; do command -v "$tool" >/dev/null || { echo "$tool is required" >&2; exit 2; }; done
[ -f "$svg" ] || { echo "missing $svg" >&2; exit 2; }

# --- Read and check the SVG -------------------------------------------------
# One line, XML comments and the <?xml ?> declaration removed, so a <path>
# inside a comment is neither drawn nor counted.
svg_text=$(tr '\n' ' ' < "$svg" | sed -e 's/<!--[^>]*-->//g' -e 's/<?xml[^>]*?>//')
root=$(printf '%s' "$svg_text" | grep -o '<svg [^>]*>' | head -1 || true)
[ -n "$root" ] || { echo "no <svg> root element in $svg" >&2; exit 1; }
# Prints the root's value for attribute $1, or nothing when it is absent.
attr() { printf '%s' "$root" | grep -o " $1=\"[^\"]*\"" | head -1 | sed 's/^[^"]*"//; s/"$//' || true; }
[ "$(attr viewBox)" = "0 0 24 24" ] || { echo "expected viewBox=\"0 0 24 24\" in $svg" >&2; exit 1; }
[ "$(attr fill)" = "none" ] || { echo "expected fill=\"none\" on the <svg> root in $svg" >&2; exit 1; }
[ "$(attr stroke)" = "currentColor" ] || { echo "expected stroke=\"currentColor\" in $svg" >&2; exit 1; }
stroke_width=$(attr stroke-width); stroke_width=${stroke_width:-1}
linecap=$(attr stroke-linecap); linecap=${linecap:-butt}
linejoin=$(attr stroke-linejoin); linejoin=${linejoin:-miter}
other=$(printf '%s' "$svg_text" | grep -o '<[!?a-zA-Z][a-zA-Z0-9:-]*' | sort -u | grep -v -x -e '<svg' -e '<path' || true)
[ -z "$other" ] || { echo "unsupported elements in $svg: $other" >&2; exit 1; }
paths=$(printf '%s' "$svg_text" | grep -o '<path [^>]*>' || true)
[ -n "$paths" ] || { echo "no <path> in $svg" >&2; exit 1; }
if printf '%s\n' "$paths" | grep -q -e ' style=' -e ' transform=' -e ' fill=' -e ' stroke'; then
  echo "a <path> in $svg sets its own style, transform, fill or stroke; this script only handles the root's" >&2
  exit 1
fi
path_data=$(printf '%s\n' "$paths" | grep -o ' d="[^"]*"' | sed 's/^ d="//; s/"$//' || true)
[ "$(printf '%s\n' "$path_data" | wc -l)" -eq "$(printf '%s\n' "$paths" | wc -l)" ] || { echo "a <path> in $svg has no d" >&2; exit 1; }

# The glyph in the 108-unit adaptive canvas: the 24-unit viewBox scaled by
# SCALE with the viewBox centre (12,12) on the canvas centre, as the website
# draws it in its own frame. The wallet's ink spans x 2..23, y 2..22, so at
# 2.25 it is 47.25 x 45 units; its rounded corners keep every drawn pixel
# within 30 units of the centre, inside the 66-unit (radius 33) safe circle.
# The safe-zone check below verifies that on the render, so a future SVG that
# reaches further out stops the script instead of producing a cropped icon.
SCALE=2.25
OFFSET=$(awk -v s="$SCALE" 'BEGIN { print 54 - 12 * s }')

# --- Raster renders -----------------------------------------------------------
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

glyph() { # glyph <x> <y> <size> [colour]: the website SVG as a nested element
  printf '<svg x="%s" y="%s" width="%s" height="%s" viewBox="0 0 24 24" fill="none" stroke="%s" stroke-width="%s" stroke-linecap="%s" stroke-linejoin="%s">%s</svg>' \
    "$1" "$2" "$3" "$3" "${4:-$FG}" "$stroke_width" "$linecap" "$linejoin" "$(printf '%s' "$paths" | tr '\n' ' ')"
}

render() { # render <svg-file> <out.png> <width> <height>
  rsvg-convert --width "$3" --height "$4" --format png --output "$2" "$1"
}

# Safe-zone check: the foreground layer clipped to the 66-unit safe circle
# must render the same as the layer clipped to the whole canvas, i.e. no ink
# lies outside the circle. Both renders go through a clip, so they round alike.
layer() { # layer <clip radius>
  printf '<svg xmlns="http://www.w3.org/2000/svg" width="108" height="108" viewBox="0 0 108 108"><defs><clipPath id="c"><circle cx="54" cy="54" r="%s"/></clipPath></defs><g clip-path="url(#c)">%s</g></svg>' \
    "$1" "$(glyph "$OFFSET" "$OFFSET" "$(awk -v s="$SCALE" 'BEGIN { print 24 * s }')")"
}
layer 77 > "$tmp/layer.svg"
layer 33 > "$tmp/layer-safe.svg"
render "$tmp/layer.svg" "$tmp/layer.png" 432 432
render "$tmp/layer-safe.svg" "$tmp/layer-safe.png" 432 432
cmp -s "$tmp/layer.png" "$tmp/layer-safe.png" || {
  echo "the picture reaches outside the adaptive-icon safe zone at SCALE=$SCALE; lower SCALE" >&2
  exit 1
}

# --- Adaptive foreground (vector drawable) ----------------------------------
fg_xml="$res/drawable/ic_launcher_foreground.xml"
{
  echo '<?xml version="1.0" encoding="utf-8"?>'
  echo '<!-- Generated by scripts/generate-android-icons.sh from public/icon-512x512.svg. Do not edit. -->'
  echo '<vector xmlns:android="http://schemas.android.com/apk/res/android"'
  echo '    android:width="108dp"'
  echo '    android:height="108dp"'
  echo '    android:viewportWidth="108"'
  echo '    android:viewportHeight="108">'
  echo "    <group android:translateX=\"$OFFSET\" android:translateY=\"$OFFSET\" android:scaleX=\"$SCALE\" android:scaleY=\"$SCALE\">"
  printf '%s\n' "$path_data" | while IFS= read -r d; do
    echo '        <path'
    echo "            android:pathData=\"$d\""
    echo '            android:fillColor="#00000000"'
    echo "            android:strokeColor=\"$FG\""
    echo "            android:strokeWidth=\"$stroke_width\""
    echo "            android:strokeLineCap=\"$linecap\""
    echo "            android:strokeLineJoin=\"$linejoin\"/>"
  done
  echo '    </group>'
  echo '</vector>'
} > "$fg_xml"

# Legacy icons in a 48-unit canvas: a white rounded square (or circle) of 44
# with the glyph's 24-unit box at 26, so the drawing itself is ~22 units.
cat > "$tmp/legacy.svg" <<EOF
<svg xmlns="http://www.w3.org/2000/svg" width="48" height="48" viewBox="0 0 48 48">
<rect x="2.25" y="2.25" width="43.5" height="43.5" rx="6" fill="$BG" stroke="$EDGE" stroke-width="0.5"/>
$(glyph 11 11 26)
</svg>
EOF
cat > "$tmp/legacy_round.svg" <<EOF
<svg xmlns="http://www.w3.org/2000/svg" width="48" height="48" viewBox="0 0 48 48">
<circle cx="24" cy="24" r="21.75" fill="$BG" stroke="$EDGE" stroke-width="0.5"/>
$(glyph 11 11 26)
</svg>
EOF

for pair in mdpi:48 hdpi:72 xhdpi:96 xxhdpi:144 xxxhdpi:192; do
  density=${pair%%:*}; px=${pair##*:}
  dir="$res/mipmap-$density"
  mkdir -p "$dir"
  render "$tmp/legacy.svg" "$dir/ic_launcher.png" "$px" "$px"
  render "$tmp/legacy_round.svg" "$dir/ic_launcher_round.png" "$px" "$px"
done

# Splash: the glyph centred on white, its 24-unit box a quarter of the short
# side, at each existing splash image's size.
png_size() {
  if command -v sips >/dev/null; then
    sips -g pixelWidth -g pixelHeight "$1" | awk '/pixelWidth/ {w=$2} /pixelHeight/ {h=$2} END {print w, h}'
  else
    file "$1" | sed -E 's/.*, ([0-9]+) x ([0-9]+),.*/\1 \2/'
  fi
}
splash_svg() { # splash_svg <w> <h> <background> <foreground>
  local w=$1 h=$2 short size
  short=$(( w < h ? w : h ))
  size=$(( short / 4 ))
  cat <<EOF
<svg xmlns="http://www.w3.org/2000/svg" width="$w" height="$h" viewBox="0 0 $w $h">
<rect width="$w" height="$h" fill="$3"/>
$(glyph $(( (w - size) / 2 )) $(( (h - size) / 2 )) "$size" "$4")
</svg>
EOF
}
# The -night folder for a splash folder: the night qualifier goes after the
# orientation and before the density (Android's qualifier order).
night_dir() {
  local name
  name=$(basename "$1")
  case "$name" in
    drawable) echo drawable-night ;;
    drawable-port-*|drawable-land-*) echo "${name%-*}-night-${name##*-}" ;;
    *) echo "drawable-night-${name#drawable-}" ;;
  esac
}
find "$res" -path '*/drawable*' -name splash.png ! -path '*-night*' | sort | while IFS= read -r splash; do
  read -r w h <<<"$(png_size "$splash")"
  splash_svg "$w" "$h" "$BG" "$FG" > "$tmp/splash.svg"
  render "$tmp/splash.svg" "$splash" "$w" "$h"
  night="$res/$(night_dir "$(dirname "$splash")")"
  mkdir -p "$night"
  splash_svg "$w" "$h" "$NIGHT_BG" "$NIGHT_FG" > "$tmp/splash-night.svg"
  render "$tmp/splash-night.svg" "$night/splash.png" "$w" "$h"
done

echo "Android icons regenerated from $svg"
