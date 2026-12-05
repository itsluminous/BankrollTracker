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
#   so pass --secret-file). No other field of that file is read.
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

repo_root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
cd "$repo_root"

secret_file=
while [ "$#" -gt 0 ]; do
  case "$1" in
    --secret-file)
      secret_file=${2-}
      [ -n "$secret_file" ] || { echo "--secret-file needs a path" >&2; exit 2; }
      shift 2
      ;;
    -h|--help)
      sed -n '2,24p' "$0" | sed 's/^# \{0,1\}//'
      exit 0
      ;;
    *)
      echo "unknown argument: $1 (see --help)" >&2
      exit 2
      ;;
  esac
done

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

# --- 2. Where the values will be written must be git-ignored -----------------
# File paths, not directories: a directory-only ignore rule cannot match a
# directory that does not exist yet.
for path in out/index.html .next/build-manifest.json \
  android/app/src/main/assets/public/index.html \
  android/app/src/main/assets/capacitor.config.json \
  android/app/build/outputs/apk/debug/app-debug.apk; do
  git check-ignore -q "$path" || die "$path is not git-ignored, so the build could put the Supabase values in a tracked file"
done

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
# Patterns go to grep through a pipe (-f), so the host is never on a command line.
pattern() { printf '%s\n' "$supabase_host"; }

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
unzip -q -o "$apk" 'assets/public/*' -d "$work" || die "could not read the web assets in $apk"
apk_hits=$({ grep -r -l -I -F -f <(pattern) "$work" || true; } | wc -l | tr -d ' ')
echo "APK asset files with the Supabase host: $apk_hits"
[ "$apk_hits" -gt 0 ] || die "the APK does not contain the Supabase URL; the build did not use it"

# --untracked also searches files git does not track but would add (not ignored).
repo_hits=$({ git grep --untracked -l -I -F -f <(pattern) || true; } | wc -l | tr -d ' ')
echo "files git tracks or would add that contain the Supabase host: $repo_hits"
[ "$repo_hits" -eq 0 ] || die "the Supabase host is in a file git tracks or would add; do not commit it"

echo "debug APK: $repo_root/$apk"
if command -v shasum >/dev/null 2>&1; then
  shasum -a 256 "$apk"
else
  sha256sum "$apk"
fi
echo "install: adb install -r $apk"
