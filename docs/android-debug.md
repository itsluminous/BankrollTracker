# Android debug build

The debug APK is the build to test on a phone: it signs in to the real Supabase
project and also contains the debug-only HDFC login test screen
(`android/app/src/debug`). Release builds never contain that screen; see
[android-release.md](android-release.md) for them.

## Build it locally

Needs Node.js, git, unzip, `jq` 1.6 or later, a JDK 21 (`JAVA_HOME`; on macOS
the script finds one itself) and the Android SDK (`ANDROID_HOME`, or the
default SDK folder of Android Studio). From the repository root:

```bash
npm ci
npm run build:android:debug
```

The script (`scripts/android-debug-build.sh`) takes only `supabase_url` and
`supabase_key` from `automation/.secret` (jq parses the file but extracts
nothing else) and passes them to the build as
`NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_ANON_KEY`. They override
any `.env` or `.env.local` file. The script:

- refuses to build unless the key is the public anon key (a JWT with role
  `anon` for the same project, or an `sb_publishable_` key), so a
  `service_role` key can never end up in the app;
- never prints the values, writes them to a file or puts them on a command line;
- checks that the build outputs it writes to are git-ignored, that the APK
  contains the URL, and, before and after the build, that no file git tracks
  or would add contains the URL's host or the key.

If both variables are already set in the environment and no `--secret-file` is
given, the script uses them and does not read the file; `--secret-file` takes
precedence over the environment. In a git worktree, which has no
`automation/.secret`, pass the main checkout's file (a relative path is taken
from the directory the command is typed in):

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
signed with the debug key of the machine that built it (`~/.android/debug.keystore`),
so Android refuses to install it over a release build or a debug build from
another machine (`INSTALL_FAILED_UPDATE_INCOMPATIBLE`): uninstall that first
with `adb uninstall com.itsluminous.bankroll`, which deletes the app's data.

Releases up to 0.1.8 used the app id `app.bankrolltracker`. Releases from
0.1.9, and every debug build since the rename, use `com.itsluminous.bankroll`.
Android treats that as a different app: it installs next to the old one and
starts empty (sign in and unlock the vault again). Once the new app works,
remove the old one from the phone's settings or with
`adb uninstall app.bankrolltracker`.

## From GitHub Actions

**Actions > Android debug APK > Run workflow** (`.github/workflows/android-debug.yml`;
GitHub shows the button only once the file is on `master`) builds the same APK and uploads it as an artifact `bankrolltracker-debug-<commit>`
with a `SHA256SUMS` file, kept for 7 days. It needs the repository secrets
`NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_ANON_KEY` (**Settings >
Secrets and variables > Actions > Repository secrets**); secrets of the
`android-release` environment are not visible to it. The anon key is public by
design, but the debug APK contains the HDFC test screen and any signed-in GitHub
user can download artifacts of a public repository, so the workflow only runs
when started by hand. Delete the artifact once the APK is installed.

Each run is signed with a new debug key (the runner is fresh every time), so an
APK from Actions never installs over the previous one, nor over a local debug
build: `adb install -r` fails with `INSTALL_FAILED_UPDATE_INCOMPATIBLE`, and the
app must be uninstalled first, losing its data. For repeated testing on one
phone, build locally.

CI (`ci.yml`) builds the debug and release APKs with the same repository secrets
when both are set, and with placeholders when they are not (a pull request from
a fork gets no secrets). It uploads no APK.
