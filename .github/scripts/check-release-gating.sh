#!/usr/bin/env bash
# Checks that a release APK contains none of the debug-only bank probe
# (android/app/src/debug), and no real Supabase project values in its web assets.
#
# Usage: check-release-gating.sh [--allow-real-supabase] [--aab <release.aab>] <release.apk> [<debug.apk>]
# --aab also checks the release bundle's dex files for probe classes.
# The optional debug APK is a positive control: it must contain the probe, so a
# broken check (wrong package name, empty dex dump) cannot pass silently.
# With placeholder Supabase values (CI without the repository secrets, as on a
# pull request from a fork) any supabase.co URL or JWT-shaped string in the web
# assets fails the check. Builds with the real public URL and anon key (the
# release workflow, and CI when the repository secrets are set) pass
# --allow-real-supabase with NEXT_PUBLIC_SUPABASE_URL and
# NEXT_PUBLIC_SUPABASE_ANON_KEY set: then every supabase.co URL in the assets
# must be that URL's host and every JWT-shaped string must be that key, so a
# hard-coded project or a service_role key still fails. An sb_secret_ key fails
# in both modes. If NEXT_PUBLIC_SUPABASE_URL is set, its host must appear in the
# assets, proving the build that was checked used that value (the host is
# printed only for the CI placeholder, never for the real project; values reach
# grep through a pipe, never on a command line).
#
# Needs ANDROID_HOME with build-tools (dexdump, aapt2) and unzip.
set -euo pipefail

allow_real_supabase=0
release_aab=
while [ "$#" -gt 0 ]; do
  case "$1" in
    --allow-real-supabase) allow_real_supabase=1; shift ;;
    --aab) release_aab=${2-}; [ -n "$release_aab" ] || { echo "--aab needs a file" >&2; exit 2; }; shift 2 ;;
    --) shift; break ;;
    -*) echo "unknown option $1" >&2; exit 2 ;;
    *) break ;;
  esac
done
if [ "$#" -lt 1 ] || [ "$#" -gt 2 ]; then
  echo "usage: $0 [--allow-real-supabase] [--aab <release.aab>] <release.apk> [<debug.apk>]" >&2
  exit 2
fi
release_apk=$1
debug_apk=${2-}

if [ -z "${ANDROID_HOME-}" ]; then
  echo "ANDROID_HOME is not set" >&2
  exit 2
fi
if [ ! -d "$ANDROID_HOME/build-tools" ]; then
  echo "no build-tools under $ANDROID_HOME/build-tools" >&2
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

# Prints "<total classes> <probe classes>" for the dex files in an APK or AAB.
# Fails if any dex file cannot be dumped or has no classes, so a dexdump error
# can never read as "no probe classes".
dex_counts() {
  local archive=$1 pattern=$2 dir dex dump n total=0 probe=0 files=0
  dir=$(mktemp -d "$work/dex.XXXXXX")
  unzip -q -o "$archive" "$pattern" -d "$dir" || return 1
  while IFS= read -r dex; do
    files=$((files + 1))
    dump="$dex.txt"
    if ! "$bt/dexdump" "$dex" > "$dump" 2>"$dump.err"; then
      echo "dexdump failed on $(basename "$dex")" >&2
      return 1
    fi
    n=$(grep -c "Class descriptor  :" "$dump" || true)
    if [ "$n" -eq 0 ]; then
      echo "no classes in $(basename "$dex")" >&2
      return 1
    fi
    total=$((total + n))
    probe=$((probe + $(grep -c "Class descriptor  : 'Lapp/bankrolltracker/probe/" "$dump" || true)))
  done < <(find "$dir" -type f -name '*.dex')
  if [ "$files" -eq 0 ]; then
    echo "no dex files matching $pattern in $archive" >&2
    return 1
  fi
  echo "$total $probe"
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
read -r rel_classes rel_probe < <(dex_counts "$release_apk" 'classes*.dex') || { echo "could not read dex files in $release_apk" >&2; exit 2; }
rel_launchers=$(grep -c 'android.intent.category.LAUNCHER' <<<"$rel_manifest" || true)
rel_nsc=$(grep -c 'networkSecurityConfig' <<<"$rel_manifest" || true)
rel_debuggable=$(grep -c 'debuggable' <<<"$rel_manifest" || true)
rel_probe_components=$(grep -c -E 'BankProbe|app\.bankrolltracker\.probe' <<<"$rel_manifest" || true)
assets_dir=$(mktemp -d "$work/assets.XXXXXX")
unzip -q -o "$release_apk" 'assets/*' -d "$assets_dir" || true
# grep exits 1 when nothing matches; that is the passing case, not an error.
# A real project URL is https://<20-char ref>.supabase.co (or .supabase.in).
rel_supabase=$({ grep -r -l -I -i -E 'https://[a-z0-9]{20}\.supabase\.(co|in)' "$assets_dir" || true; } | wc -l | tr -d ' ')
rel_jwt=$({ grep -r -l -I -E 'eyJ[A-Za-z0-9_-]+\.eyJ' "$assets_dir" || true; } | wc -l | tr -d ' ')
rel_sb_secret=$({ grep -r -l -I -E 'sb_secret_[A-Za-z0-9_-]{20,}' "$assets_dir" || true; } | wc -l | tr -d ' ')
rel_assets=$(find "$assets_dir" -type f | wc -l | tr -d ' ')

echo "classes: $rel_classes, probe classes: $rel_probe, LAUNCHER entries: $rel_launchers"
echo "networkSecurityConfig: $rel_nsc, debuggable: $rel_debuggable, probe components: $rel_probe_components"
echo "asset files: $rel_assets, files with a Supabase project URL: $rel_supabase, files with JWT-shaped strings: $rel_jwt"

[ "$rel_classes" -gt 0 ] || fail "release APK has no classes (dex dump failed?)"
[ "$rel_probe" -eq 0 ] || fail "release APK contains $rel_probe probe classes"
[ "$rel_launchers" -eq 1 ] || fail "release APK has $rel_launchers LAUNCHER entries, expected 1"
[ "$rel_nsc" -eq 0 ] || fail "release APK sets networkSecurityConfig"
[ "$rel_debuggable" -eq 0 ] || fail "release APK sets debuggable"
[ "$rel_probe_components" -eq 0 ] || fail "release manifest names probe components"
[ "$rel_assets" -gt 0 ] || fail "release APK has no assets (web export missing?)"
[ "$rel_sb_secret" -eq 0 ] || fail "release assets contain an sb_secret_ key"
if [ "$allow_real_supabase" -eq 0 ]; then
  [ "$rel_supabase" -eq 0 ] || fail "release assets contain a Supabase project URL (real project values?)"
  [ "$rel_jwt" -eq 0 ] || fail "release assets contain a JWT-shaped string"
else
  # Every project URL must be the expected host and every JWT the anon key.
  if [ -z "${NEXT_PUBLIC_SUPABASE_URL-}" ] || [ -z "${NEXT_PUBLIC_SUPABASE_ANON_KEY-}" ]; then
    fail "--allow-real-supabase needs NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_ANON_KEY set"
  else
    real_host=${NEXT_PUBLIC_SUPABASE_URL#*://}
    real_host=${real_host%%/*}
    real_host=$(printf '%s' "${real_host%%:*}" | tr '[:upper:]' '[:lower:]')
    other_urls=$({ grep -r -h -o -I -i -E 'https://[a-z0-9]{20}\.supabase\.(co|in)' "$assets_dir" || true; } \
      | sed 's#^[Hh][Tt][Tt][Pp][Ss]://##' | tr '[:upper:]' '[:lower:]' | sort -u | { grep -v -x -F -f <(printf '%s\n' "$real_host") || true; } | wc -l | tr -d ' ')
    other_jwts=$({ grep -r -h -o -I -E 'eyJ[A-Za-z0-9_-]+\.eyJ[A-Za-z0-9_-]*(\.[A-Za-z0-9_-]*)?' "$assets_dir" || true; } \
      | sort -u | { grep -v -x -F -f <(printf '%s\n' "$NEXT_PUBLIC_SUPABASE_ANON_KEY") || true; } | wc -l | tr -d ' ')
    echo "Supabase project URLs other than NEXT_PUBLIC_SUPABASE_URL: $other_urls, JWT-shaped strings other than NEXT_PUBLIC_SUPABASE_ANON_KEY: $other_jwts"
    [ "$other_urls" -eq 0 ] || fail "release assets contain a Supabase project URL other than NEXT_PUBLIC_SUPABASE_URL"
    [ "$other_jwts" -eq 0 ] || fail "release assets contain a JWT-shaped string that is not exactly NEXT_PUBLIC_SUPABASE_ANON_KEY"
  fi
fi
# Positive proof the build used the expected Supabase URL.
if [ -n "${NEXT_PUBLIC_SUPABASE_URL-}" ]; then
  expected_host=${NEXT_PUBLIC_SUPABASE_URL#*://}
  expected_host=${expected_host%%/*}
  rel_expected=$({ grep -r -l -I -F -f <(printf '%s\n' "$expected_host") "$assets_dir" || true; } | wc -l | tr -d ' ')
  if [ "$allow_real_supabase" -eq 0 ]; then
    echo "files with the placeholder host $expected_host: $rel_expected"
  else
    echo "files with the NEXT_PUBLIC_SUPABASE_URL host: $rel_expected"
  fi
  [ "$rel_expected" -gt 0 ] || fail "release assets do not contain the NEXT_PUBLIC_SUPABASE_URL host"
elif [ "$allow_real_supabase" -eq 1 ]; then
  fail "--allow-real-supabase needs NEXT_PUBLIC_SUPABASE_URL set to check the build used it"
fi

if [ -n "$release_aab" ]; then
  echo "=== release bundle: $release_aab ==="
  [ -f "$release_aab" ] || { echo "no such file: $release_aab" >&2; exit 2; }
  read -r aab_classes aab_probe < <(dex_counts "$release_aab" 'base/dex/*.dex') || { echo "could not read dex files in $release_aab" >&2; exit 2; }
  echo "classes: $aab_classes, probe classes: $aab_probe"
  [ "$aab_probe" -eq 0 ] || fail "release bundle contains $aab_probe probe classes"
fi

if [ -n "$debug_apk" ]; then
  echo "=== positive control (debug): $debug_apk ==="
  [ -f "$debug_apk" ] || { echo "no such file: $debug_apk" >&2; exit 2; }
  read -r _ dbg_probe < <(dex_counts "$debug_apk" 'classes*.dex') || { echo "could not read dex files in $debug_apk" >&2; exit 2; }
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
