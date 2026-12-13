# Android release

The release workflow (`.github/workflows/release.yml`) builds a signed APK.
For a tag, it also publishes the APK on the GitHub Release (see [Release page](#release-page)).

- It runs on a pushed `v*` tag, from the tagged commit.
- It also runs from **Actions > Release > Run workflow**. GitHub shows that button only once `release.yml` is on `master`.
- A release fails until the six secrets below exist.
- CI (`ci.yml`) needs no signing secrets. It builds an unsigned release APK and checks that it has no debug probe.
  - CI uses the real Supabase values when the repository secrets `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_ANON_KEY` are set, and placeholders otherwise.
- For the debug APK used for testing, see [android-debug](android-debug.md).

## Environment to create

The release job runs in a GitHub environment named `android-release`, so only allowed refs can use the signing key.

1. Open **Settings > Environments > New environment** and create `android-release`.
2. Under **Deployment branches and tags**, choose **Selected branches and tags**.
3. Add the branch `master` and the tag pattern `v*`.
4. Add yourself as a required reviewer. Each release then waits for your approval before it can read the signing key.
5. A `v*` tag on any commit matches the tag rule. So also limit who may create `v*` tags with a tag ruleset: **Settings > Rules > Rulesets > New tag ruleset**, target `v*`, restrict creations.

Without this setup, GitHub creates the environment on the first run with no restrictions.

## Secrets to create

Create these as secrets of the `android-release` environment, in **Settings > Environments > android-release > Add environment secret**.
You can also use `gh secret set NAME -e android-release -R itsluminous/BankrollTracker`.

- Names must match exactly.
- Repository secrets with the same names also work, but then any branch's workflow can read them.

| Secret | Value |
|---|---|
| `SIGNING_KEYSTORE_BASE64` | The keystore file (`.jks` or `.p12`), base64-encoded on one line |
| `SIGNING_KEYSTORE_PASSWORD` | The keystore (store) password |
| `SIGNING_KEY_ALIAS` | The alias of the signing key inside the keystore |
| `SIGNING_KEY_PASSWORD` | The key password. For a PKCS12 keystore (`.p12`, or a modern `keytool` default), it is the same as the store password |
| `NEXT_PUBLIC_SUPABASE_URL` | The Supabase project URL, as in the Vercel settings |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | The Supabase anon (public) key, as in the Vercel settings |

- The two Supabase values are public, because they already ship in the web bundle.
- The release APK needs the real ones to sign in, so the workflow refuses to build without them.
- The workflow also refuses a key that is not the anon key.

Keep the keystore outside the repository. The examples use `~/keys/bankrolltracker.keystore`.
Set every secret without writing the base64 or a password to a file.
Each `gh secret set` without a pipe asks for the value:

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

- Back up the keystore and both passwords somewhere safe.
- Android installs an update only when it is signed with the same key. If you lose the key, you must uninstall the app, and lose its data, before you install a build signed with a new key.
- Never commit a keystore.
- Only `android/.gitignore` ignores `*.jks`, `*.keystore`, `*.p12` and `*.b64`. So do not keep a keystore anywhere else in the repository.

## App Links and the signing key

Links to `https://my-balance-tracker.vercel.app` open the app because of `public/.well-known/assetlinks.json`.
Vercel serves that file with the web app. It names the SHA-256 fingerprint of the release key.

- The file and the key must match. A release signed with another key installs, but Android stops opening links in it.
- To read the fingerprint of a release APK:

  ```bash
  apksigner verify --print-certs app-release.apk | grep SHA-256
  ```

- If the key ever changes:
  1. Update the fingerprint in `assetlinks.json`.
  2. Update the constant in `assetlinks.test.ts` (`src/lib/app-links/__tests__`).
  3. Deploy the web app before you ship the APK.
- Debug builds use a different key. On a debug build, links open the app only after you allow the site under "Open by default" in the app's Android settings.

## Cutting a release

From a tag:

1. Write the release notes in a Markdown file, for example `notes.md`.
2. Create an annotated tag with those notes as its message:

   ```bash
   git tag -a v1.2.3 --cleanup=verbatim -F notes.md
   ```

   - Use `--cleanup=verbatim`. Git's default cleanup deletes every line that starts with `#`, so Markdown headings would be lost.
   - Do not put a line that starts with `-----BEGIN` in the notes. Git reads `-----BEGIN PGP SIGNATURE-----`, `-----BEGIN SSH SIGNATURE-----`, `-----BEGIN PGP MESSAGE-----` and `-----BEGIN SIGNED MESSAGE-----` as the start of a signature, and the notes stop there.
   - A one-line message, such as "Balance Tracker 1.2.3", becomes the whole release text.
3. Check the notes the release will get:

   ```bash
   bash .github/scripts/release-notes-from-tag.sh v1.2.3 /tmp/notes-preview.md
   ```

4. Push the tag: `git push origin v1.2.3`.

- versionName becomes `1.2.3`. A tag `v1.2.3-rc.1` gives `1.2.3-rc.1`.
- The run builds the files, then publishes them on the GitHub Release for the tag.

From a manual run:

- Use **Actions > Release > Run workflow** on `master`, with an optional version name.
- Without a version name, the version is `0.0.0-dev.<run number>`.
- A manual run on a tag must leave the version name empty.
- A manual run never creates or changes a GitHub Release. Its files are only in the workflow artifact.

versionCode:

- versionCode is the workflow run number, so every new release run gets a higher one.
- A re-run keeps its run number, so it rebuilds the same version.
- Renaming `release.yml` restarts the count at 1. Updates would then stop installing over older builds.

## Release page

After the build job signs and checks the files, a tag run starts a second job, `publish-release`.

- It holds no signing secrets.
- It is the only job whose `GITHUB_TOKEN` can write to the repository (`contents: write`).
- It checks out the tagged commit with the tag's annotation, so the script can read the tag message.
- It runs `.github/scripts/publish-release.sh`.

The script does this:

1. It checks that:
   - the tag is `v<version>` for the version that was built
   - the tag still points at the commit that was built
   - `SHA256SUMS` is the one the build job wrote, lists only the APK, and matches it.
2. It reads the release notes from the tag message with `release-notes-from-tag.sh`.
   - The checked-out tag must be the same tag object that GitHub has, or the run fails.
   - The signature of a signed tag is left out.
   - A lightweight tag, or an empty or blank message, gets GitHub's generated notes instead. Those list the merged pull requests and new contributors since the previous release.
3. If the tag has no release yet, it creates one:
   - titled with the tag, with the notes from step 2
   - as a draft first, so it is never public without its files
   - then it uploads the files and publishes it.
4. If a release exists already (one made by hand included), it updates it:
   - It keeps the title and any notes the release has.
   - It fills in the notes only when they are empty. A tag message that comes later is not applied, and the run logs a notice. To change the notes of a release, edit it on GitHub.
   - A draft someone made by hand gets the files but stays a draft until it is published on GitHub.
   - A draft made with the workflow token, left by an earlier failed run, is published.
5. It marks the release as a prerelease when the version has a pre-release part (`v1.2.3-rc.1`).
   - For a version without one (`v1.2.3`), a new release is not a prerelease, and an existing release keeps its flag.
6. It uploads `bankrolltracker-<version>.apk` and `SHA256SUMS` as release assets.
   - Assets with the same name are replaced, so re-running a failed run is safe.

APK only:

- Releases carry the APK only. The workflow no longer builds an AAB.
- Releases published before that change keep their `.aab` files.
- A re-run of an old tag's run uses the workflow and scripts from that tag, so it still builds and uploads its AAB.
- If a newer run updates a release that has an `.aab`, the `.aab` stays and the run logs a notice. The new `SHA256SUMS` lists only the APK.

Limits:

- A version with build metadata (`v1.2.3+build.1`) builds but is not published, because GitHub renames asset files that contain `+`.
- With immutable releases on, files can no longer be added to or replaced on a published release. The run then fails for a release made by hand and published before its tag run. Leave such a release as a draft, or let the run create it.

Publishing again:

- Release assets are public on a public repository, and they stay until deleted.
- To publish again for a tag, re-run that tag's workflow run with **Re-run all jobs**. It keeps its versionCode.
- Deleting and pushing the tag again starts a new run with a new versionCode.
- Deleting a tag turns its release back into a draft. The new run publishes it again only if this workflow created it.

## Workflow artifact

Every run also uploads an artifact `bankrolltracker-release-<version>`, kept for 30 days, with the APK and `SHA256SUMS`.

- On a public repository, any signed-in GitHub user can download artifacts, so the APK is public too.
- The APK has no secrets beyond the public Supabase values, and no debug probe. The run checks this.

To check a download:

```bash
shasum -a 256 -c SHA256SUMS
$ANDROID_HOME/build-tools/<version>/apksigner verify --print-certs bankrolltracker-<version>.apk
```

## Local builds

- With no signing variables, `./gradlew assembleRelease` (in `android/`) builds an unsigned `app-release-unsigned.apk`.
- To sign locally, set all four signing variables. Setting only some of them fails.
- `ANDROID_SIGNING_STORE_FILE` takes an absolute path.

```bash
export ANDROID_SIGNING_STORE_FILE=~/keys/bankrolltracker.keystore ANDROID_SIGNING_KEY_ALIAS=bankrolltracker
read -rs ANDROID_SIGNING_STORE_PASSWORD; export ANDROID_SIGNING_STORE_PASSWORD
export ANDROID_SIGNING_KEY_PASSWORD="$ANDROID_SIGNING_STORE_PASSWORD"   # PKCS12
./gradlew --no-daemon assembleRelease
```

`ANDROID_VERSION_NAME` and `ANDROID_VERSION_CODE` default to `1.0` and `1`.
