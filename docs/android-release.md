# Android release

The release workflow (`.github/workflows/release.yml`) builds a signed APK and AAB.
It runs on a pushed `v*` tag or from **Actions > Release > Run workflow**. It only
runs once this branch is pushed to GitHub, and it fails until the six repository
secrets below exist. CI (`ci.yml`) needs no secrets: it builds an unsigned release
APK with placeholder Supabase values and checks that it contains no debug probe.

## Secrets to create

Create these under **Settings > Secrets and variables > Actions > New repository
secret** (or with `gh secret set NAME`). Names must match exactly.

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

Encode the keystore and set it without writing the base64 to a file:

```bash
base64 -i release.keystore | tr -d '\n' | gh secret set SIGNING_KEYSTORE_BASE64
gh secret set SIGNING_KEYSTORE_PASSWORD   # prompts for the value
gh secret set SIGNING_KEY_ALIAS
gh secret set SIGNING_KEY_PASSWORD
gh secret set NEXT_PUBLIC_SUPABASE_URL
gh secret set NEXT_PUBLIC_SUPABASE_ANON_KEY
```

On Linux use `base64 -w0 release.keystore` instead of `base64 -i ... | tr -d '\n'`.

## No certificate yet?

Generate one once, outside the repository, and keep it:

```bash
keytool -genkeypair -keystore release.keystore -storetype PKCS12 \
  -alias bankrolltracker -keyalg RSA -keysize 4096 -validity 10000 \
  -dname "CN=Balance Tracker"
```

Back up the keystore and both passwords somewhere safe. Android only installs an
update signed with the same key, so losing it means uninstalling the app (and its
data) before installing a build signed with a new key. Never commit a keystore;
`android/.gitignore` ignores `*.jks`, `*.keystore`, `*.p12` and `*.b64`.

## Cutting a release

- Tag: `git tag v1.2.3 && git push origin v1.2.3`. versionName becomes `1.2.3`
  (`v1.2.3-rc.1` gives `1.2.3-rc.1`).
- Manual: Actions > Release > Run workflow, optionally with a version name;
  without one it is `0.0.0-dev.<run number>`.

versionCode is the workflow run number, so every release run gets a higher one.
Renaming `release.yml` restarts the count at 1, which would stop updates
installing over older builds.

The run uploads an artifact `bankrolltracker-release-<version>` (kept 30 days)
with the APK, the AAB and `SHA256SUMS`. If the repository is public, anyone can
download artifacts, so the APK is public too; it contains no secrets beyond the
public Supabase values. To check a download:

```bash
shasum -a 256 -c SHA256SUMS
$ANDROID_HOME/build-tools/<version>/apksigner verify --print-certs bankrolltracker-<version>.apk
```

## Local builds

With no signing variables, `./gradlew assembleRelease` (in `android/`) builds an
unsigned `app-release-unsigned.apk`. To sign locally, set all four variables
(`ANDROID_SIGNING_STORE_FILE` takes an absolute path); setting only some fails:

```bash
export ANDROID_SIGNING_STORE_FILE=/path/to/release.keystore
export ANDROID_SIGNING_STORE_PASSWORD=... ANDROID_SIGNING_KEY_ALIAS=... ANDROID_SIGNING_KEY_PASSWORD=...
./gradlew --no-daemon assembleRelease bundleRelease
```

`VERSION_NAME` and `VERSION_CODE` default to `1.0` and `1`.
