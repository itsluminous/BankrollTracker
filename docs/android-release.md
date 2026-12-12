# Android release

The release workflow (`.github/workflows/release.yml`) builds a signed APK,
and for a tag also publishes it on the GitHub Release (see
[Release page](#release-page)). It runs on a pushed `v*` tag (from the tagged
commit) or from **Actions > Release > Run workflow**, which GitHub shows only
once `release.yml` is on `master`. Neither workflow runs until the change is
pushed, and a release fails until the six secrets below exist. CI (`ci.yml`)
needs no signing secrets: it builds an unsigned release APK and checks that it
contains no debug probe, with the real Supabase values when the repository
secrets `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_ANON_KEY` are set
and placeholders otherwise. For the debug APK used for testing, see
[android-debug.md](android-debug.md).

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

## App Links and the signing key

Links to `https://my-balance-tracker.vercel.app` open the app because
`public/.well-known/assetlinks.json` (served by the web app on Vercel) names the
release key's SHA-256 fingerprint. The file and the key must match: a release
signed with another key installs, but Android stops opening links in it. To read
the fingerprint of a release APK:

```bash
apksigner verify --print-certs app-release.apk | grep SHA-256
```

If the key ever changes, update the fingerprint in `assetlinks.json` (and the
constant in `src/lib/app-links/__tests__/assetlinks.test.ts`) and deploy the web
app before shipping the APK. Debug builds use a different key, so on a debug
build links open the app only after the site is allowed under "Open by default"
in the app's Android settings.

## Cutting a release

- Tag: optionally commit `docs/release-notes/1.2.3.md` first, then
  `git tag v1.2.3 && git push origin v1.2.3`. versionName becomes `1.2.3`
  (`v1.2.3-rc.1` gives `1.2.3-rc.1`). The run builds the files and then
  publishes them on the GitHub Release for the tag.
- Manual: Actions > Release > Run workflow on `master`, optionally with a
  version name; without one it is `0.0.0-dev.<run number>`. A manual run on a
  tag must leave the version name empty. A manual run never creates or changes a
  GitHub Release; its files are only in the workflow artifact.

versionCode is the workflow run number, so every new release run gets a higher
one. Re-running a run keeps its number, so a re-run rebuilds the same version.
Renaming `release.yml` restarts the count at 1, which would stop updates
installing over older builds.

## Release page

After the build job has signed and checked the files, a tag run starts a second
job, `publish-release`, which holds no signing secrets and is the only job whose
`GITHUB_TOKEN` can write to the repository (`contents: write`). It runs
`.github/scripts/publish-release.sh`, which:

- checks that the tag is `v<version>` for the version that was built, that the
  tag still points at the commit that was built, and that `SHA256SUMS` is the one
  the build job wrote, lists only the APK and matches it;
- creates the GitHub Release for the tag if there is none, titled with the tag,
  with the notes from `docs/release-notes/<version>.md` in the tagged commit, or
  GitHub's generated notes when that file does not exist
  ([docs/release-notes/README.md](release-notes/README.md)); it is created as a
  draft, gets its files, and is then published, so it is never public without
  them;
- otherwise updates the existing release (one made by hand included): it keeps
  its title and any notes it has, and fills in the notes only when they are
  empty. A draft someone made by hand gets the files but stays a draft until
  it is published on GitHub; a draft made with the workflow token (one an
  earlier failed run left) is published;
- marks the release as a prerelease when the version has a pre-release part
  (`v1.2.3-rc.1`); for a version without one (`v1.2.3`) a new release is not a
  prerelease and an existing release keeps the flag it has;
- uploads `bankrolltracker-<version>.apk` and `SHA256SUMS` as release assets,
  replacing assets of the same name, so re-running a failed run is safe.

Releases carry the APK only; the workflow no longer builds an AAB. Releases
published before that change keep their `.aab` files. A
re-run of an old tag's run uses the workflow and scripts from that tag, so it
still builds and uploads its AAB. If a newer run updates a release that already
has an `.aab`, the `.aab` is left in place and the run logs a notice, because the
new `SHA256SUMS` lists only the APK.

A version with build metadata (`v1.2.3+build.1`) builds but is not published,
because GitHub renames asset files that contain `+`. If the repository turns on
immutable releases, files can no longer be added to or replaced on a published
release, so the run fails for a release made by hand and published before its
tag run; leave such a release as a draft, or let the run create it.

Release assets are public on a public repository and stay until deleted. To
publish again for a tag, re-run the workflow run for that tag (**Re-run all
jobs**), which keeps its versionCode. Deleting and pushing the tag again starts a
new run with a new versionCode; deleting a tag turns its release back into a
draft, which that run publishes again only if this workflow created it.

## Workflow artifact

Every run also uploads an artifact `bankrolltracker-release-<version>` (kept 30 days)
with the APK and `SHA256SUMS`. If the repository is public, any signed-in
GitHub user can download artifacts, so the APK is public too; it contains no
secrets beyond the public Supabase values and no debug probe (the run checks
the APK). To check a download:

```bash
shasum -a 256 -c SHA256SUMS
$ANDROID_HOME/build-tools/<version>/apksigner verify --print-certs bankrolltracker-<version>.apk
```

## Local builds

With no signing variables, `./gradlew assembleRelease` (in `android/`) builds an
unsigned `app-release-unsigned.apk`. To sign locally, set all four variables
(`ANDROID_SIGNING_STORE_FILE` takes an absolute path); setting only some fails:

```bash
export ANDROID_SIGNING_STORE_FILE=~/keys/bankrolltracker.keystore ANDROID_SIGNING_KEY_ALIAS=bankrolltracker
read -rs ANDROID_SIGNING_STORE_PASSWORD; export ANDROID_SIGNING_STORE_PASSWORD
export ANDROID_SIGNING_KEY_PASSWORD="$ANDROID_SIGNING_STORE_PASSWORD"   # PKCS12
./gradlew --no-daemon assembleRelease
```

`ANDROID_VERSION_NAME` and `ANDROID_VERSION_CODE` default to `1.0` and `1`.
