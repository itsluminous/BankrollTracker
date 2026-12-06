# Release notes

When a `v*` tag is pushed, the release workflow (`.github/workflows/release.yml`)
publishes the GitHub Release for that tag, with the signed APK
(`bankrolltracker-<version>.apk`) and `SHA256SUMS` as its files. New releases
have no `.aab`, so new notes should not mention one (the 0.1.1 and 0.1.2 notes
do, because those releases keep theirs). For a new release it uses the notes in
this folder named after the version, without the leading `v`:

| Tag | Notes file |
|---|---|
| `v0.1.1` | `docs/release-notes/0.1.1.md` |
| `v1.2.3-rc.1` | `docs/release-notes/1.2.3-rc.1.md` |

The file is read from the tagged commit, so commit it before you tag. It must be
a regular file (a symlink fails the run). Write it in Markdown; its text becomes
the release body, which GitHub renders.

Without a file (or with a blank one), the release gets GitHub's generated
notes (the merged pull requests and new contributors since the previous
release).

If the release already exists (for example one made by hand on GitHub), the
workflow does not replace notes it already has, so a file added later is not
applied (the run logs a notice). It fills the notes in, from the file or
generated, only when they are empty or blank. To change the notes of a release,
edit it on GitHub.
