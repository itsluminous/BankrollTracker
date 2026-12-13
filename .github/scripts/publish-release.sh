#!/usr/bin/env bash
# Creates or updates the GitHub Release for a v* tag and uploads the signed
# APK and SHA256SUMS as its assets. Run only for a tag push; a manual
# run of the release workflow never publishes.
#
# Inputs (environment only, so no workflow expression is ever pasted into a
# shell command):
#   GITHUB_EVENT_NAME    must be "push"
#   GITHUB_REF_TYPE      must be "tag"
#   GITHUB_REF_NAME      the tag, e.g. v1.2.3 or v1.2.3-rc.1
#   GITHUB_REPOSITORY    owner/repo
#   GITHUB_SHA           the commit the release files were built from
#   RELEASE_VERSION      versionName from the build job; must equal the tag minus "v"
#   RELEASE_DIR          directory holding bankrolltracker-<version>.apk and SHA256SUMS
#   EXPECTED_SUMS_SHA256 SHA-256 of SHA256SUMS as the build job computed it
#   GH_TOKEN             token for gh (contents: write)
#
# Run it in a checkout that holds the tag with its annotation (the tag object).
# Notes: a new release gets the message of the annotated tag (read by
# release-notes-from-tag.sh from the very tag object GitHub has), or GitHub's
# generated notes for a lightweight tag or an empty message. An existing
# release keeps its notes; they are filled in only when they are empty.
# A new release is created as a draft, gets its assets, then is published.
# Assets with the same names are replaced (--clobber), so a re-run is safe.
# Releases no longer carry an AAB. One that already has an .aab asset (from a
# build before that change) keeps it: it is not deleted, and the run logs a
# notice that the new SHA256SUMS does not list it.
set -euo pipefail

version_re='^[0-9]+(\.[0-9]+){0,3}([-+][0-9A-Za-z.-]+)?$'

fail() { echo "::error::$*" >&2; exit 1; }

event=${GITHUB_EVENT_NAME-}
ref_type=${GITHUB_REF_TYPE-}
tag=${GITHUB_REF_NAME-}
repo=${GITHUB_REPOSITORY-}
sha=${GITHUB_SHA-}
version=${RELEASE_VERSION-}
dir=${RELEASE_DIR-}
expected_sums=${EXPECTED_SUMS_SHA256-}
here=$(cd "$(dirname "$0")" && pwd)

[ "$event" = "push" ] && [ "$ref_type" = "tag" ] \
  || fail "releases are published only for a tag push (event '$event', ref type '$ref_type')"
[[ "$version" =~ $version_re ]] && [ "${#version}" -le 64 ] || fail "release version is not of the form 1.2.3 or 1.2.3-rc.1"
[ "$tag" = "v$version" ] || fail "tag does not match the built version v$version"
# GitHub renames asset files containing '+', which would break SHA256SUMS and --clobber.
[[ "$version" != *+* ]] || fail "versions with +build metadata cannot be published as release assets"
[[ "$repo" =~ ^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$ ]] || fail "GITHUB_REPOSITORY is not owner/repo"
[[ "$sha" =~ ^[0-9a-f]{40}$ ]] || fail "GITHUB_SHA is not a commit SHA"
[[ "$expected_sums" =~ ^[0-9a-f]{64}$ ]] || fail "EXPECTED_SUMS_SHA256 is not a SHA-256"
[ -n "$dir" ] && [ -d "$dir" ] || fail "release directory '$dir' does not exist"

apk="bankrolltracker-$version.apk"
for f in "$apk" SHA256SUMS; do
  [ -f "$dir/$f" ] && [ ! -L "$dir/$f" ] || fail "missing release file $f"
done

# SHA256SUMS must be the file the build job wrote, list exactly the APK, and
# match it.
actual_sums=$(sha256sum "$dir/SHA256SUMS" | awk '{print $1}')
[ "$actual_sums" = "$expected_sums" ] || fail "SHA256SUMS differs from the one the build job produced"
listed=$(awk '{print $2}' "$dir/SHA256SUMS" | sed 's|^\*||; s|^\./||' | sort | tr '\n' ' ')
want=$(printf '%s\n' "$apk" | sort | tr '\n' ' ')
[ "$listed" = "$want" ] || fail "SHA256SUMS must list exactly $apk"
(cd "$dir" && sha256sum --check --strict SHA256SUMS) || fail "release files do not match SHA256SUMS"

# The tag must still point at the commit that was built, so a tag moved after
# the build cannot get these files.
ref_line=$(gh api "repos/$repo/git/ref/tags/$tag" --jq '.object.type + " " + .object.sha') \
  || fail "could not read tag $tag"
obj_type=${ref_line%% *}
obj_sha=${ref_line#* }
# The object the tag ref names: an annotated tag object, or the commit itself.
tag_obj_type=$obj_type
tag_obj_sha=$obj_sha
depth=0
while [ "$obj_type" = "tag" ]; do
  depth=$((depth + 1))
  [ "$depth" -le 5 ] || fail "tag $tag is nested too deeply"
  ref_line=$(gh api "repos/$repo/git/tags/$obj_sha" --jq '.object.type + " " + .object.sha') \
    || fail "could not read annotated tag $tag"
  obj_type=${ref_line%% *}
  obj_sha=${ref_line#* }
done
[ "$obj_type" = "commit" ] && [ "$obj_sha" = "$sha" ] \
  || fail "tag $tag points at $obj_type $obj_sha, not the built commit $sha"

# A version with a pre-release part (1.2.3-rc.1) is a prerelease.
if [[ "$version" == *-* ]]; then prerelease=true; else prerelease=false; fi

view_err=$(mktemp)
generated=$(mktemp)
notes_file=$(mktemp)
trap 'rm -f "$view_err" "$generated" "$notes_file"' EXIT

# The notes are the message of the annotated tag. The checked-out tag must be
# the same tag object GitHub has, which points at the built commit (checked
# above), so the message cannot come from a tag that moved.
have_notes=0
if [ "$tag_obj_type" = "tag" ]; then
  "$here/release-notes-from-tag.sh" "$tag" "$notes_file" "$tag_obj_sha" \
    || fail "could not read the message of tag $tag from the checkout"
  if grep -q '[^[:space:]]' "$notes_file"; then
    have_notes=1
  else
    echo "::notice::the message of tag $tag is blank; using GitHub's generated notes instead"
  fi
else
  echo "::notice::tag $tag is a lightweight tag with no message; using GitHub's generated notes instead"
fi

# Releases made with a workflow's GITHUB_TOKEN are authored by the Actions bot;
# in this repository only this workflow makes them. Such a draft (left by a run
# that failed after creating it) is published at the end; a draft someone made
# stays a draft.
bot_login='github-actions[bot]'
publish=0

if state=$(gh release view "$tag" --repo "$repo" --json isDraft,body,author,assets \
      --jq '(.isDraft | tostring) + " " + ((.body // "") | gsub("\\s"; "") | length | tostring) + " " + ([(.assets // [])[] | (.name // "") | ascii_downcase | select(endswith(".aab"))] | length | tostring) + " " + (.author.login // "")' 2>"$view_err"); then
  read -r is_draft body_len old_aabs author <<<"$state"
  echo "Release $tag exists (draft: $is_draft); updating it."
  if [ "$old_aabs" != "0" ]; then
    echo "::notice::release $tag keeps its .aab asset from an earlier build; releases now ship the APK only, and the new SHA256SUMS lists only $apk"
  fi
  # A pre-release version is always marked prerelease; otherwise the flag is
  # left as it is on a release someone made.
  edit_args=()
  [ "$prerelease" = false ] || edit_args+=(--prerelease=true)
  if [ "$body_len" = "0" ]; then
    if [ "$have_notes" -eq 1 ]; then
      echo "Its notes are empty; using the message of tag $tag."
      edit_args+=(--notes-file "$notes_file")
    else
      echo "Its notes are empty; using GitHub's generated notes."
      gh api -X POST "repos/$repo/releases/generate-notes" -f tag_name="$tag" --jq .body > "$generated"
      edit_args+=(--notes-file "$generated")
    fi
  else
    echo "Keeping its existing notes."
    if [ "$have_notes" -eq 1 ]; then
      echo "::notice::the message of tag $tag was not applied because release $tag already has notes"
    fi
  fi
  if [ "${#edit_args[@]}" -gt 0 ]; then
    gh release edit "$tag" --repo "$repo" "${edit_args[@]}" > /dev/null
  fi
  if [ "$is_draft" = "true" ]; then
    if [ "$author" = "$bot_login" ]; then
      publish=1
    else
      echo "::notice::release $tag is a draft made by $author; it stays a draft until it is published on GitHub"
    fi
  fi
elif grep -qi 'release not found' "$view_err"; then
  echo "Creating draft release $tag (prerelease: $prerelease)."
  create_args=(--repo "$repo" --draft --verify-tag --title "$tag" --prerelease="$prerelease")
  if [ "$have_notes" -eq 1 ]; then
    echo "Notes: the message of tag $tag."
    create_args+=(--notes-file "$notes_file")
  else
    echo "Notes: GitHub's generated notes."
    create_args+=(--generate-notes)
  fi
  gh release create "$tag" "${create_args[@]}" > /dev/null
  publish=1
else
  cat "$view_err" >&2
  fail "could not read release $tag"
fi

# Assets go on while a new release is still a draft, so it is never public
# without its files (and an immutable-releases repository still accepts them).
gh release upload "$tag" --repo "$repo" --clobber "$dir/$apk" "$dir/SHA256SUMS"
echo "Uploaded $apk and SHA256SUMS to release $tag."
if [ "$publish" -eq 1 ]; then
  gh release edit "$tag" --repo "$repo" --draft=false > /dev/null
  echo "Published release $tag."
fi
