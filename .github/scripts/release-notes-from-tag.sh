#!/usr/bin/env bash
# Writes the release notes for a v* tag: the message of the annotated tag,
# without its signature. The notes live in the tag, not in the repository.
#
# Usage: release-notes-from-tag.sh <tag> <out-file> [<expected-tag-object>]
#   <tag>                  the tag, e.g. v1.2.3 or v1.2.3-rc.1
#   <out-file>             gets the message; it is empty for a lightweight tag
#                          or an empty message
#   <expected-tag-object>  optional: the SHA of the annotated tag object that
#                          GitHub has. The local tag must be that object, or
#                          the run fails.
#
# Run it in a git checkout that holds the tag with its annotation, the tag
# object itself (release.yml checks out with fetch-depth: 0). Git writes the
# message to the file itself, so the text never passes through a shell
# command line. Only its size is printed, never its text.
#
# Git treats the last line that starts with a signature marker such as
# -----BEGIN PGP SIGNATURE----- as the start of a signature, so the notes stop
# there even on an unsigned tag. Empty lines at the start of a message are
# dropped. Both match `git tag -n` and `git for-each-ref`. `git show` prints
# the whole message.
#
# To preview the notes of a local tag before pushing it:
#   bash .github/scripts/release-notes-from-tag.sh v1.2.3 /tmp/notes.md
set -euo pipefail

fail() { echo "::error::$*" >&2; exit 1; }

[ "$#" -ge 2 ] && [ "$#" -le 3 ] || fail "usage: $0 <tag> <out-file> [<expected-tag-object>]"
tag=$1
out=$2
expected=${3-}

tag_re='^v[0-9]+(\.[0-9]+){0,3}([-+][0-9A-Za-z.-]+)?$'
[[ "$tag" =~ $tag_re ]] && [ "${#tag}" -le 65 ] || fail "tag is not of the form v1.2.3 or v1.2.3-rc.1"
git check-ref-format "refs/tags/$tag" || fail "tag is not a valid ref name"
if [ -n "$expected" ]; then
  [[ "$expected" =~ ^[0-9a-f]{40}([0-9a-f]{24})?$ ]] || fail "expected tag object is not a SHA"
fi
[ -n "$out" ] && [ ! -L "$out" ] && [ ! -d "$out" ] || fail "output file must be a plain path"

ref="refs/tags/$tag"
obj=$(git rev-parse --verify --quiet "$ref") \
  || fail "tag $tag is not in this checkout; fetch it with its annotation"
if [ -n "$expected" ] && [ "$obj" != "$expected" ]; then
  fail "tag $tag in this checkout is $obj, not the tag object $expected that GitHub has (was it fetched as a lightweight tag?)"
fi

if [ "$(git cat-file -t "$obj")" != tag ]; then
  # A lightweight tag has no message. Its contents would be the commit message.
  : > "$out"
  echo "Tag $tag is a lightweight tag: no message."
  exit 0
fi

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

# for-each-ref matches the ref by path, so check it read exactly this object.
[ "$(git for-each-ref --count=1 --format='%(objectname)' "$ref")" = "$obj" ] \
  || fail "could not read tag $tag"

# %(contents) is the whole message, signature included. %(contents:signature)
# is the signature alone, and the message ends with it. for-each-ref adds one
# newline after each, so the length difference is the message without it.
git for-each-ref --count=1 --format='%(contents)' "$ref" > "$work/all"
git for-each-ref --count=1 --format='%(contents:signature)' "$ref" > "$work/sig"
all_len=$(wc -c < "$work/all" | tr -d ' ')
sig_len=$(wc -c < "$work/sig" | tr -d ' ')
[ "$sig_len" -ge 1 ] && [ "$all_len" -ge "$sig_len" ] || fail "could not read the message of tag $tag"
tail -c "$sig_len" "$work/all" | cmp -s - "$work/sig" || fail "could not separate the signature of tag $tag"
msg_len=$((all_len - sig_len))
if [ "$msg_len" -gt 0 ]; then
  head -c "$msg_len" "$work/all" > "$out"
else
  : > "$out"
fi

if [ "$sig_len" -gt 1 ]; then
  echo "Tag $tag: $msg_len bytes of message, signature left out."
else
  echo "Tag $tag: $msg_len bytes of message."
fi
