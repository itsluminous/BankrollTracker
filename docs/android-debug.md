# Android debug build

The debug APK is the build to test on a phone.

- It signs in to the real Supabase project.
- It also has the debug-only HDFC login test screen (`android/app/src/debug`).
- Release builds never have that screen. For them, see [android-release](android-release.md).

## Build it locally

You need:

- Node.js, git and unzip
- `jq` 1.6 or later
- a JDK 21, in `JAVA_HOME` (on macOS the script finds one itself)
- the Android SDK, in `ANDROID_HOME` or Android Studio's default SDK folder.

From the repository root:

```bash
npm ci
npm run build:android:debug
```

The script is `scripts/android-debug-build.sh`.

- It takes only `supabase_url` and `supabase_key` from `automation/.secret`. jq parses the file but reads nothing else from it.
- It passes them to the build as `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_ANON_KEY`. They override any `.env` or `.env.local` file.
- It refuses to build unless the key is the public anon key: a JWT with role `anon` for the same project, or an `sb_publishable_` key. So a `service_role` key can never end up in the app.
- It never prints the values, writes them to a file or puts them on a command line.
- It checks that the build outputs it writes to are git-ignored, and that the APK has the URL.
- Before and after the build, it checks that no file git tracks, or would add, has the URL's host or the key.

Where the values come from:

- If both variables are set in the environment and no `--secret-file` is given, the script uses them and does not read the file.
- `--secret-file` takes precedence over the environment.
- A git worktree has no `automation/.secret`. There, pass the main checkout's file. A relative path counts from the directory you type the command in.

```bash
npm run build:android:debug -- --secret-file /path/to/BankrollTracker/automation/.secret
```

The APK lands at `android/app/build/outputs/apk/debug/app-debug.apk`.
The script prints its path and SHA-256.

## Install it

Connect the phone over USB with USB debugging on, or pair it with `adb pair`. Then:

```bash
adb devices
adb install -r android/app/build/outputs/apk/debug/app-debug.apk
```

- `-r` replaces an installed debug build and keeps its data.
- A debug build is signed with the debug key of the machine that built it (`~/.android/debug.keystore`).
- So Android refuses to install it over a release build, or over a debug build from another machine (`INSTALL_FAILED_UPDATE_INCOMPATIBLE`).
- Then uninstall the other build first with `adb uninstall com.itsluminous.bankroll`. This deletes the app's data.

The app id changed:

- Releases up to 0.1.8 used the app id `app.bankrolltracker`.
- Releases from 0.1.9, and every debug build since the rename, use `com.itsluminous.bankroll`.
- Android treats these as two apps. The new one installs next to the old one and starts empty, so sign in and unlock the vault again.
- Once the new app works, remove the old one in the phone's settings, or with `adb uninstall app.bankrolltracker`.

## From GitHub Actions

**Actions > Android debug APK > Run workflow** builds the same APK (`.github/workflows/android-debug.yml`).
GitHub shows the button only once the file is on `master`.

- It uploads the APK as an artifact `bankrolltracker-debug-<commit>`, with a `SHA256SUMS` file, kept for 7 days.
- It needs the repository secrets `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_ANON_KEY`, in **Settings > Secrets and variables > Actions > Repository secrets**.
- Secrets of the `android-release` environment are not visible to it.
- The anon key is public by design. But the debug APK has the HDFC test screen, and any signed-in GitHub user can download artifacts of a public repository. So the workflow runs only when started by hand.
- Delete the artifact once the APK is installed.

Each run signs with a new debug key, because the runner is fresh every time.

- So an APK from Actions never installs over the previous one, or over a local debug build.
- `adb install -r` fails with `INSTALL_FAILED_UPDATE_INCOMPATIBLE`, and you must uninstall the app first and lose its data.
- For repeated tests on one phone, build locally.

CI (`ci.yml`) builds the debug and release APKs with the same repository secrets when both are set.
Without them, as on a pull request from a fork, it uses placeholders.
It uploads no APK.
