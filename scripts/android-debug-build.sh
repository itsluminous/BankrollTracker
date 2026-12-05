#!/usr/bin/env bash
# Builds the Android debug APK with the real (public) Supabase URL and anon key,
# so the debug build can sign in. Release builds do not use this script; they
# take the values from the release workflow's secrets (docs/android-release.md).
#
# Usage: scripts/android-debug-build.sh [--secret-file <path>]
#        npm run build:android:debug [-- --secret-file <path>]
#
# Where the two values come from:
# - NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_ANON_KEY, if both are
#   already set in the environment (CI);
# - otherwise the supabase_url and supabase_key fields of the automation secret
#   file (default automation/.secret in this checkout; a git worktree has none,
#   so pass --secret-file, which also takes precedence over the environment).
#   jq parses the file, but only those two fields are extracted from it.
#
# The values are never printed, written to a file or put on a command line;
# they only live in the environment of `npm run build`, `npx cap sync android`
# and Gradle. The script refuses to run if either is missing or the key is not
# the public anon key (scripts/check-supabase-anon-env.sh), and checks
# afterwards that the APK uses the URL and that no file git tracks or would
# pick up contains it.
#
# Output: android/app/build/outputs/apk/debug/app-debug.apk (see docs/android-debug.md).
set -euo pipefail
set +x

script_path=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/$(basename "${BASH_SOURCE[0]}")
repo_root=$(cd "$(dirname "$script_path")/.." && pwd)

secret_file=
while [ "$#" -gt 0 ]; do
  case "$1" in
    --secret-file)
      secret_file=${2-}
      [ -n "$secret_file" ] || { echo "--secret-file needs a path" >&2; exit 2; }
      shift 2
      ;;
    -h|--help)
      awk 'NR > 1 && !/^#/ { exit } NR > 1 { sub(/^# ?/, ""); print }' "$script_path"
      exit 0
      ;;
    *)
      echo "unknown argument: $1 (see --help)" >&2
      exit 2
      ;;
  esac
done
# A relative --secret-file is relative to the directory the command was typed
# in (npm runs scripts from the repository root but exports INIT_CWD).
case "$secret_file" in
  ''|/*) ;;
  *) secret_file=${INIT_CWD:-$PWD}/$secret_file ;;
esac
cd "$repo_root"

die() {
  echo "android-debug-build: $*" >&2
  exit 1
}

command -v jq >/dev/null 2>&1 || die "jq is required"
command -v git >/dev/null 2>&1 || die "git is required"

# --- 1. Supabase values -----------------------------------------------------
env_url=${NEXT_PUBLIC_SUPABASE_URL-}
env_key=${NEXT_PUBLIC_SUPABASE_ANON_KEY-}
if [ -z "$secret_file" ] && [ -n "$env_url" ] && [ -n "$env_key" ]; then
  echo "supabase values: from the environment"
elif [ -z "$secret_file" ] && { [ -n "$env_url" ] || [ -n "$env_key" ]; }; then
  die "only one of NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_ANON_KEY is set; set both, or neither to read the secret file"
else
  secret_file=${secret_file:-$repo_root/automation/.secret}
  [ -f "$secret_file" ] || die "no secret file at $secret_file (in a git worktree, pass --secret-file <main checkout>/automation/.secret)"
  [ -r "$secret_file" ] || die "cannot read $secret_file"
  # Only these two fields are read; jq errors are dropped so no file content
  # can reach the terminal.
  NEXT_PUBLIC_SUPABASE_URL=$(jq -er '.supabase_url | strings | select(length > 0)' < "$secret_file" 2>/dev/null) \
    || die "supabase_url is missing or empty in $secret_file (or the file is not JSON)"
  NEXT_PUBLIC_SUPABASE_ANON_KEY=$(jq -er '.supabase_key | strings | select(length > 0)' < "$secret_file" 2>/dev/null) \
    || die "supabase_key is missing or empty in $secret_file"
  echo "supabase values: from $secret_file (supabase_url, supabase_key)"
fi
unset env_url env_key
export NEXT_PUBLIC_SUPABASE_URL NEXT_PUBLIC_SUPABASE_ANON_KEY
"$repo_root/scripts/check-supabase-anon-env.sh" || die "refusing to build"

supabase_host=${NEXT_PUBLIC_SUPABASE_URL#https://}
supabase_host=${supabase_host%/}
supabase_host=${supabase_host%%:*}

# Patterns reach grep through a pipe (-f), so no value is ever on a command line.
host_pattern() { printf '%s\n' "$supabase_host"; }
value_patterns() { printf '%s\n%s\n' "$supabase_host" "$NEXT_PUBLIC_SUPABASE_ANON_KEY"; }
# Files git tracks, or would add because they are not ignored, that hold the
# URL's host or the key (case-insensitive).
repo_leaks() {
  { git grep --untracked -i -l -I -F -f <(value_patterns) || true; } | wc -l | tr -d ' '
}

# --- 2. Where the values will be written must be git-ignored -----------------
# File paths, not directories: a directory-only ignore rule cannot match a
# directory that does not exist yet.
for path in out/index.html .next/build-manifest.json \
  android/app/src/main/assets/public/index.html \
  android/app/src/main/assets/capacitor.config.json \
  android/app/build/outputs/apk/debug/app-debug.apk; do
  git check-ignore -q "$path" || die "$path is tracked or not git-ignored, so the build could put the Supabase values in a file git keeps"
done
[ "$(repo_leaks)" -eq 0 ] \
  || die "a file git tracks or would add already holds the Supabase host or key; remove it before building"

# --- 3. Toolchain -------------------------------------------------------------
if [ -z "${ANDROID_HOME-}" ] && [ -z "${ANDROID_SDK_ROOT-}" ] && [ ! -f android/local.properties ]; then
  if [ -d "$HOME/Library/Android/sdk" ]; then
    export ANDROID_HOME="$HOME/Library/Android/sdk"
  elif [ -d "$HOME/Android/Sdk" ]; then
    export ANDROID_HOME="$HOME/Android/Sdk"
  else
    die "set ANDROID_HOME to the Android SDK"
  fi
fi
if [ -z "${JAVA_HOME-}" ] && [ -x /usr/libexec/java_home ]; then
  JAVA_HOME=$(/usr/libexec/java_home -v 21 2>/dev/null) || die "set JAVA_HOME to a JDK 21"
  export JAVA_HOME
fi

# --- 4. Build -------------------------------------------------------------------
# Values in the environment override any .env or .env.local file.
export NEXT_TELEMETRY_DISABLED=1
echo "=== npm run build ==="
npm run build
[ -f out/index.html ] || die "out/index.html was not produced"
echo "=== npx cap sync android ==="
npx cap sync android
echo "=== gradle assembleDebug ==="
(cd android && ./gradlew --no-daemon assembleDebug)

apk=android/app/build/outputs/apk/debug/app-debug.apk
[ -f "$apk" ] || die "$apk was not produced"

# --- 5. Checks after the build (counts only, never the values) -----------------
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
unzip -q -o "$apk" 'assets/public/*' -d "$work" || die "could not read the web assets in $apk"
apk_hits=$({ grep -r -l -I -F -f <(host_pattern) "$work" || true; } | wc -l | tr -d ' ')
echo "APK asset files with the Supabase host: $apk_hits"
[ "$apk_hits" -gt 0 ] || die "the APK does not contain the Supabase URL; the build did not use it"

repo_hits=$(repo_leaks)
echo "files git tracks or would add that contain the Supabase host or key: $repo_hits"
[ "$repo_hits" -eq 0 ] || die "the Supabase host or key is in a file git tracks or would add; do not commit it"

echo "debug APK: $repo_root/$apk"
if command -v shasum >/dev/null 2>&1; then
  shasum -a 256 "$apk"
else
  sha256sum "$apk"
fi
echo "install: adb install -r $apk"
