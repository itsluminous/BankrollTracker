# Android debug build

The debug APK is the build to test on a phone: it signs in to the real Supabase
project and also contains the debug-only HDFC login test screen
(`android/app/src/debug`). Release builds never contain that screen; see
[android-release.md](android-release.md) for them.

## Build it locally

Needs Node.js, `jq`, a JDK 21 and the Android SDK (`ANDROID_HOME`, or the
default SDK folder of Android Studio). From the repository root:

```bash
npm ci
npm run build:android:debug
```

The script (`scripts/android-debug-build.sh`) reads only `supabase_url` and
`supabase_key` from `automation/.secret` and passes them to the build as
`NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_ANON_KEY`. They override
any `.env` or `.env.local` file. The script:

- refuses to build unless the key is the public anon key (a JWT with role
  `anon` for the same project, or an `sb_publishable_` key), so a
  `service_role` key can never end up in the app;
- never prints the values, writes them to a file or puts them on a command line;
- checks that the build outputs it writes to are git-ignored, that the APK
  contains the URL, and that no file git tracks or would add contains it.

If both variables are already set in the environment, the script uses them and
does not read the file. In a git worktree, which has no `automation/.secret`,
pass the main checkout's file:

```bash
npm run build:android:debug -- --secret-file /path/to/BankrollTracker/automation/.secret
```

The APK lands at `android/app/build/outputs/apk/debug/app-debug.apk`; the script
prints its path and SHA-256.

## Install it

With the phone connected over USB (USB debugging on) or paired with
`adb pair`:

```bash
adb devices
adb install -r android/app/build/outputs/apk/debug/app-debug.apk
```

`-r` replaces an installed debug build and keeps its data. A debug build is
signed with this machine's debug key, so Android refuses to install it over a
release build (or a debug build from another machine): uninstall that first
with `adb uninstall app.bankrolltracker`, which deletes the app's data.

## From GitHub Actions

**Actions > Android debug APK > Run workflow** (`.github/workflows/android-debug.yml`)
builds the same APK and uploads it as an artifact `bankrolltracker-debug-<commit>`
with a `SHA256SUMS` file, kept for 7 days. It needs the repository secrets
`NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_ANON_KEY` (**Settings >
Secrets and variables > Actions > Repository secrets**); secrets of the
`android-release` environment are not visible to it. The anon key is public by
design, but the debug APK contains the HDFC test screen and any signed-in GitHub
user can download artifacts of a public repository, so the workflow only runs
when started by hand. Delete the artifact once the APK is installed.

CI (`ci.yml`) builds the debug and release APKs with the same repository secrets
when both are set, and with placeholders when they are not (a pull request from
a fork gets no secrets). It uploads no APK.
