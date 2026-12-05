#!/usr/bin/env bash
# Checks that a release APK contains none of the debug-only bank probe
# (android/app/src/debug), and no real Supabase project values in its web assets.
#
# Usage: check-release-gating.sh [--allow-real-supabase] <release.apk> [<debug.apk>]
# The optional debug APK is a positive control: it must contain the probe, so a
# broken check (wrong package name, empty dex dump) cannot pass silently.
# CI builds with placeholder Supabase values, so by default any supabase.co URL
# or JWT-shaped string in the web assets fails the check. The release workflow
# builds with the real public URL and anon key and passes --allow-real-supabase.
#
# Needs ANDROID_HOME with build-tools (dexdump, aapt2) and unzip.
set -euo pipefail

allow_real_supabase=0
if [ "${1-}" = "--allow-real-supabase" ]; then
  allow_real_supabase=1
  shift
fi
if [ "$#" -lt 1 ] || [ "$#" -gt 2 ]; then
  echo "usage: $0 [--allow-real-supabase] <release.apk> [<debug.apk>]" >&2
  exit 2
fi
release_apk=$1
debug_apk=${2-}

if [ -z "${ANDROID_HOME-}" ]; then
  echo "ANDROID_HOME is not set" >&2
  exit 2
fi
build_tools_version=$(find "$ANDROID_HOME/build-tools" -mindepth 1 -maxdepth 1 -type d -exec basename {} \; | sort -V | tail -1)
if [ -z "$build_tools_version" ]; then
  echo "no build-tools under $ANDROID_HOME/build-tools" >&2
  exit 2
fi
bt="$ANDROID_HOME/build-tools/$build_tools_version"
for tool in dexdump aapt2; do
  if [ ! -x "$bt/$tool" ]; then
    echo "missing $bt/$tool" >&2
    exit 2
  fi
done

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

probe_class_count() {
  local apk=$1 dir
  dir=$(mktemp -d "$work/dex.XXXXXX")
  unzip -q -o "$apk" 'classes*.dex' -d "$dir"
  local total=0 n dex
  for dex in "$dir"/classes*.dex; do
    [ -e "$dex" ] || continue
    n=$("$bt/dexdump" "$dex" | grep -c "Class descriptor  : 'Lapp/bankrolltracker/probe/" || true)
    total=$((total + n))
  done
  echo "$total"
}

total_class_count() {
  local apk=$1 dir
  dir=$(mktemp -d "$work/dex.XXXXXX")
  unzip -q -o "$apk" 'classes*.dex' -d "$dir"
  local total=0 n dex
  for dex in "$dir"/classes*.dex; do
    [ -e "$dex" ] || continue
    n=$("$bt/dexdump" "$dex" | grep -c "Class descriptor  :" || true)
    total=$((total + n))
  done
  echo "$total"
}

manifest() {
  "$bt/aapt2" dump xmltree --file AndroidManifest.xml "$1"
}

failures=0
fail() {
  echo "FAIL: $*"
  failures=$((failures + 1))
}

echo "build-tools: $build_tools_version"

echo "=== release: $release_apk ==="
[ -f "$release_apk" ] || { echo "no such file: $release_apk" >&2; exit 2; }
rel_manifest=$(manifest "$release_apk")
rel_classes=$(total_class_count "$release_apk")
rel_probe=$(probe_class_count "$release_apk")
rel_launchers=$(grep -c 'android.intent.category.LAUNCHER' <<<"$rel_manifest" || true)
rel_nsc=$(grep -c 'networkSecurityConfig' <<<"$rel_manifest" || true)
rel_debuggable=$(grep -c 'debuggable' <<<"$rel_manifest" || true)
rel_probe_components=$(grep -c -E 'BankProbe|app\.bankrolltracker\.probe' <<<"$rel_manifest" || true)
assets_dir=$(mktemp -d "$work/assets.XXXXXX")
unzip -q -o "$release_apk" 'assets/*' -d "$assets_dir" || true
# grep exits 1 when nothing matches; that is the passing case, not an error.
rel_supabase=$({ grep -r -l -I -F 'supabase.co' "$assets_dir" || true; } | wc -l | tr -d ' ')
rel_jwt=$({ grep -r -l -I -E 'eyJ[A-Za-z0-9_-]+\.eyJ' "$assets_dir" || true; } | wc -l | tr -d ' ')
rel_assets=$(find "$assets_dir" -type f | wc -l | tr -d ' ')

echo "classes: $rel_classes, probe classes: $rel_probe, LAUNCHER entries: $rel_launchers"
echo "networkSecurityConfig: $rel_nsc, debuggable: $rel_debuggable, probe components: $rel_probe_components"
echo "asset files: $rel_assets, files with supabase.co: $rel_supabase, files with JWT-shaped strings: $rel_jwt"

[ "$rel_classes" -gt 0 ] || fail "release APK has no classes (dex dump failed?)"
[ "$rel_probe" -eq 0 ] || fail "release APK contains $rel_probe probe classes"
[ "$rel_launchers" -eq 1 ] || fail "release APK has $rel_launchers LAUNCHER entries, expected 1"
[ "$rel_nsc" -eq 0 ] || fail "release APK sets networkSecurityConfig"
[ "$rel_debuggable" -eq 0 ] || fail "release APK sets debuggable"
[ "$rel_probe_components" -eq 0 ] || fail "release manifest names probe components"
[ "$rel_assets" -gt 0 ] || fail "release APK has no assets (web export missing?)"
if [ "$allow_real_supabase" -eq 0 ]; then
  [ "$rel_supabase" -eq 0 ] || fail "release assets contain supabase.co (real project values?)"
  [ "$rel_jwt" -eq 0 ] || fail "release assets contain a JWT-shaped string"
else
  echo "supabase asset checks skipped (--allow-real-supabase)"
fi

if [ -n "$debug_apk" ]; then
  echo "=== positive control (debug): $debug_apk ==="
  [ -f "$debug_apk" ] || { echo "no such file: $debug_apk" >&2; exit 2; }
  dbg_probe=$(probe_class_count "$debug_apk")
  dbg_launchers=$(manifest "$debug_apk" | grep -c 'android.intent.category.LAUNCHER' || true)
  echo "probe classes: $dbg_probe, LAUNCHER entries: $dbg_launchers"
  [ "$dbg_probe" -gt 0 ] || fail "debug APK has no probe classes, so this check cannot see the probe"
  [ "$dbg_launchers" -ge 2 ] || fail "debug APK has $dbg_launchers LAUNCHER entries, expected the probe's too"
fi

if [ "$failures" -gt 0 ]; then
  echo "release gating: FAILED ($failures)"
  exit 1
fi
echo "release gating: OK"
