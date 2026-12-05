# Android release

The release workflow (`.github/workflows/release.yml`) builds a signed APK and AAB.
It runs on a pushed `v*` tag (from the tagged commit) or from **Actions > Release
> Run workflow**, which GitHub shows only once `release.yml` is on `master`. Neither
workflow runs until the change is pushed, and a release fails until the six
secrets below exist. CI (`ci.yml`) needs no signing secrets: it builds an unsigned
release APK and checks that it contains no debug probe, with the real Supabase
values when the repository secrets `NEXT_PUBLIC_SUPABASE_URL` and
`NEXT_PUBLIC_SUPABASE_ANON_KEY` are set and placeholders otherwise. For the debug
APK used for testing, see [android-debug.md](android-debug.md).

## Environment to create

The release job runs in a GitHub environment named `android-release`, so only
allowed refs can use the signing key. In **Settings > Environments > New
environment**, create `android-release`, and under **Deployment branches and
tags** choose **Selected branches and tags** and add the branch `master` and the
tag pattern `v*`, and add yourself as a required reviewer, so each release
waits for your approval before it can read the signing key. A `v*` tag on any
commit matches the tag rule, so also restrict who may create `v*` tags with a
tag ruleset (**Settings > Rules > Rulesets > New tag ruleset**, target `v*`,
restrict creations). Without this setup GitHub creates the environment on the
first run with no restrictions.

## Secrets to create

Create these as secrets of the `android-release` environment (**Settings >
Environments > android-release > Add environment secret**), or with
`gh secret set NAME -e android-release -R itsluminous/BankrollTracker`. Names
must match exactly. Repository secrets with the same names also work, but then
any branch's workflow can read them.

| Secret | Value |
|---|---|
| `SIGNING_KEYSTORE_BASE64` | The keystore file (`.jks` or `.p12`), base64-encoded on one line |
| `SIGNING_KEYSTORE_PASSWORD` | The keystore (store) password |
| `SIGNING_KEY_ALIAS` | The alias of the signing key inside the keystore |
| `SIGNING_KEY_PASSWORD` | The key password; for a PKCS12 keystore (`.p12`, or a modern `keytool` default) it is the same as the store password |
| `NEXT_PUBLIC_SUPABASE_URL` | The Supabase project URL, as in the Vercel settings |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | The Supabase anon (public) key, as in the Vercel settings |

The two Supabase values are public (they already ship in the web bundle), but the
release APK needs the real ones to sign in, so the workflow refuses to build without them.

Keep the keystore outside the repository (the examples use
`~/keys/bankrolltracker.keystore`). Encode it and set every secret without
writing the base64 or a password to a file; each `gh secret set` without a pipe
prompts for the value:

```bash
base64 -i ~/keys/bankrolltracker.keystore | tr -d '\n' \
  | gh secret set SIGNING_KEYSTORE_BASE64 --env android-release --repo itsluminous/BankrollTracker
gh secret set SIGNING_KEYSTORE_PASSWORD --env android-release --repo itsluminous/BankrollTracker
gh secret set SIGNING_KEY_ALIAS --env android-release --repo itsluminous/BankrollTracker
gh secret set SIGNING_KEY_PASSWORD --env android-release --repo itsluminous/BankrollTracker
gh secret set NEXT_PUBLIC_SUPABASE_URL --env android-release --repo itsluminous/BankrollTracker
gh secret set NEXT_PUBLIC_SUPABASE_ANON_KEY --env android-release --repo itsluminous/BankrollTracker
```

On Linux, replace `base64 -i FILE | tr -d '\n'` with `base64 -w0 FILE`.

## No certificate yet?

Generate one once, outside the repository, and keep it:

```bash
mkdir -p ~/keys && chmod 700 ~/keys
keytool -genkeypair -keystore ~/keys/bankrolltracker.keystore -storetype PKCS12 \
  -alias bankrolltracker -keyalg RSA -keysize 4096 -validity 10000 \
  -dname "CN=Balance Tracker"
```

Back up the keystore and both passwords somewhere safe. Android only installs an
update signed with the same key, so losing it means uninstalling the app (and its
data) before installing a build signed with a new key. Never commit a keystore; only
`android/.gitignore` ignores `*.jks`, `*.keystore`, `*.p12` and `*.b64`, so do not
keep one anywhere else in the repository.

## Cutting a release

- Tag: `git tag v1.2.3 && git push origin v1.2.3`. versionName becomes `1.2.3`
  (`v1.2.3-rc.1` gives `1.2.3-rc.1`).
- Manual: Actions > Release > Run workflow on `master`, optionally with a
  version name; without one it is `0.0.0-dev.<run number>`. A manual run on a
  tag must leave the version name empty.

versionCode is the workflow run number, so every new release run gets a higher
one. Re-running a run keeps its number, so a re-run rebuilds the same version.
Renaming `release.yml` restarts the count at 1, which would stop updates
installing over older builds.

The run uploads an artifact `bankrolltracker-release-<version>` (kept 30 days)
with the APK, the AAB and `SHA256SUMS`. If the repository is public, any signed-in
GitHub user can download artifacts, so the APK is public too; it contains no
secrets beyond the public Supabase values and no debug probe (the run checks
both the APK and the AAB). To check a download:

```bash
shasum -a 256 -c SHA256SUMS
$ANDROID_HOME/build-tools/<version>/apksigner verify --print-certs bankrolltracker-<version>.apk
jarsigner -verify bankrolltracker-<version>.aab   # must print "jar verified."
```

## Local builds

With no signing variables, `./gradlew assembleRelease` (in `android/`) builds an
unsigned `app-release-unsigned.apk`. To sign locally, set all four variables
(`ANDROID_SIGNING_STORE_FILE` takes an absolute path); setting only some fails:

```bash
export ANDROID_SIGNING_STORE_FILE=~/keys/bankrolltracker.keystore ANDROID_SIGNING_KEY_ALIAS=bankrolltracker
read -rs ANDROID_SIGNING_STORE_PASSWORD; export ANDROID_SIGNING_STORE_PASSWORD
export ANDROID_SIGNING_KEY_PASSWORD="$ANDROID_SIGNING_STORE_PASSWORD"   # PKCS12
./gradlew --no-daemon assembleRelease bundleRelease
```

`ANDROID_VERSION_NAME` and `ANDROID_VERSION_CODE` default to `1.0` and `1`.
