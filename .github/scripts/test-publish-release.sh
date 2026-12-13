#!/usr/bin/env bash
# Tests publish-release.sh against a fake gh on PATH: no network, no token.
# Run: bash .github/scripts/test-publish-release.sh
# shellcheck disable=SC2016 # check bodies are single-quoted on purpose; eval expands them later
set -euo pipefail

for tool in sha256sum jq git; do
  command -v "$tool" > /dev/null || { echo "this test needs $tool on PATH" >&2; exit 2; }
done

here=$(cd "$(dirname "$0")" && pwd)
script="$here/publish-release.sh"
notes_script="$here/release-notes-from-tag.sh"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
# The case repositories must not pick up this machine's git settings (signing, hooks).
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1
tgit() { git -c user.name=test -c user.email=test@example.invalid -c tag.gpgSign=false -c commit.gpgSign=false "$@"; }

mkdir -p "$work/bin"
cat > "$work/bin/gh" <<'FAKE'
#!/usr/bin/env bash
# Fake gh: logs each call, rejects flags the script should not use, and answers
# from FAKE_* variables. `release view` runs the script's real --jq program
# (with jq, which uses the same syntax as gh's built-in gojq) over
# FAKE_RELEASE_JSON.
printf '%s\n' "$*" >> "$FAKE_LOG"
die() { echo "fake gh: $*" >&2; exit 64; }
need_tag() { [[ "${1-}" == v* ]] || die "first argument must be the tag, got '${1-}'"; }
sub="$1 $2"; shift 2
case "$sub" in
  "release view")
    need_tag "$1"; shift
    jq_prog=
    while [ "$#" -gt 0 ]; do
      case "$1" in
        --repo) shift 2 ;;
        --json) [[ "$2" =~ ^(isDraft|body|author|assets)(,(isDraft|body|author|assets))*$ ]] || die "bad --json $2"; shift 2 ;;
        --jq) jq_prog=$2; shift 2 ;;
        *) die "release view: unknown flag $1" ;;
      esac
    done
    if [ -z "${FAKE_RELEASE_JSON-}" ]; then echo "release not found" >&2; exit 1; fi
    if [ "$FAKE_RELEASE_JSON" = broken ]; then echo "HTTP 502: Bad Gateway" >&2; exit 1; fi
    jq -r "$jq_prog" <<<"$FAKE_RELEASE_JSON" ;;
  "release create"|"release edit")
    need_tag "$1"; shift
    while [ "$#" -gt 0 ]; do
      case "$sub $1" in
        *" --repo") shift 2 ;;
        *" --notes-file") [ -f "$2" ] || die "notes file $2 missing"; printf 'NOTES:%s\n' "$(cat "$2")" >> "$FAKE_LOG"; shift 2 ;;
        *" --prerelease=true"|*" --prerelease=false") shift ;;
        "release create --draft"|"release create --verify-tag"|"release create --generate-notes") shift ;;
        "release create --title") shift 2 ;;
        "release edit --draft=false") shift ;;
        *) die "$sub: unknown flag $1" ;;
      esac
    done ;;
  "release upload")
    need_tag "$1"; shift
    [ "$1" = --repo ] && [ "$3" = --clobber ] || die "release upload: expected --repo R --clobber"
    shift 3
    for f in "$@"; do
      [ -f "$f" ] || die "upload: $f missing"
      [[ "$f" != *.aab ]] || die "upload: releases no longer carry an AAB, got $f"
    done ;;
  "api repos/"*)
    path=${sub#api }
    case "$path" in
      */git/ref/tags/*) echo "${FAKE_TAG_TYPE:-commit} ${FAKE_TAG_OBJ:-$FAKE_SHA}" ;;
      */git/tags/*) echo "commit ${FAKE_ANNOTATED_TARGET:-$FAKE_SHA}" ;;
      *) die "unexpected api path $path" ;;
    esac ;;
  "api -X")
    [ "$1" = POST ] && [[ "$2" == repos/*/releases/generate-notes ]] || die "unexpected api call"
    echo "generated notes for the tag" ;;
  *) die "unexpected gh call: $sub $*" ;;
esac
FAKE
chmod +x "$work/bin/gh"

pass=0
failures=0
sha=0123456789abcdef0123456789abcdef01234567

# Sets up a case directory, a git checkout with release files for $1
# (version), and runs the script there with the remaining VAR=value pairs.
# Leaves the exit code in rc.
# The checkout gets the tag v<version>: annotated, with the message in ANNOTATE,
# when ANNOTATE is set (even to ""), else lightweight. SETUP may replace it.
# For an annotated tag the fake GitHub API answers with that tag object
# (FAKE_TAG_TYPE=tag, FAKE_TAG_OBJ=<its SHA>) unless the case passes its own values.
run_case() {
  local version=$1; shift
  local tag_env=()
  case_dir=$(mktemp -d "$work/case.XXXXXX")
  mkdir -p "$case_dir/out"
  tgit -C "$case_dir" init -q
  tgit -C "$case_dir" commit -q --allow-empty -m "release commit"
  if [ -n "${ANNOTATE+set}" ]; then
    printf '%s' "$ANNOTATE" > "$work/tag-message"
    tgit -C "$case_dir" tag -a "v$version" --cleanup=verbatim -F "$work/tag-message"
  else
    tgit -C "$case_dir" tag "v$version"
  fi
  printf 'apk %s\n' "$version" > "$case_dir/out/bankrolltracker-$version.apk"
  (cd "$case_dir/out" && sha256sum ./* > SHA256SUMS)
  [ -z "${SETUP-}" ] || (cd "$case_dir" && eval "$SETUP")
  # GitHub has the tag the checkout has, unless the case passes its own FAKE_TAG_*.
  if [ "$(git -C "$case_dir" cat-file -t "refs/tags/v$version" 2>/dev/null)" = tag ]; then
    tag_env=(FAKE_TAG_TYPE=tag "FAKE_TAG_OBJ=$(git -C "$case_dir" rev-parse "refs/tags/v$version")")
  fi
  # The hash the build job would pass on, taken after SETUP may have rewritten SHA256SUMS.
  sums=$(sha256sum "$case_dir/out/SHA256SUMS" | awk '{print $1}')
  : > "$case_dir/gh.log"
  set +e
  (
    cd "$case_dir"
    export PATH="$work/bin:$PATH" FAKE_LOG="$case_dir/gh.log" FAKE_SHA="$sha"
    export GITHUB_EVENT_NAME=push GITHUB_REF_TYPE=tag GITHUB_REF_NAME="v$version" GITHUB_REPOSITORY=itsluminous/BankrollTracker
    export GITHUB_SHA="$sha" RELEASE_VERSION="$version" RELEASE_DIR=out EXPECTED_SUMS_SHA256="$sums"
    export GH_TOKEN=fake-token
    for kv in ${tag_env[@]+"${tag_env[@]}"} "$@"; do export "${kv?}"; done
    "$script"
  ) > "$case_dir/out.txt" 2>&1
  rc=$?
  set -e
  log=$(cat "$case_dir/gh.log")
}

check() {
  local name=$1; shift
  if "$@"; then
    pass=$((pass + 1)); echo "ok   - $name"
  else
    failures=$((failures + 1)); echo "FAIL - $name"
    sed 's/^/       out: /' "$case_dir/out.txt"; sed 's/^/       gh:  /' "$case_dir/gh.log"
  fi
}
has() { grep -qF -- "$1" <<<"$log"; }
lacks() { ! grep -qF -- "$1" <<<"$log"; }
ok() { [ "$rc" -eq 0 ]; }
failed() { [ "$rc" -ne 0 ]; }
# Exactly one upload, of exactly the APK and SHA256SUMS (no .aab).
uploaded() {
  local uploads
  uploads=$(grep -F "release upload" <<<"$log" || true)
  [ "$uploads" = "release upload v$1 --repo itsluminous/BankrollTracker --clobber out/bankrolltracker-$1.apk out/SHA256SUMS" ]
}
said() { grep -qF -- "$1" "$case_dir/out.txt"; }
line_of() { grep -nF -- "$1" <<<"$log" | head -1 | cut -d: -f1; }
published_after_upload() {
  local up pub
  up=$(line_of "release upload"); pub=$(line_of "release edit v$1 --repo itsluminous/BankrollTracker --draft=false")
  [ -n "$up" ] && [ -n "$pub" ] && [ "$pub" -gt "$up" ]
}
human='{"isDraft":false,"body":"Notes kupraki wrote","author":{"login":"kupraki"}}'


# New release from an annotated tag: its message is the notes, Markdown headings
# included (git tag --cleanup=verbatim keeps lines that start with #).
ANNOTATE=$'## What is new\n\n- Hand-written 0.1.1 notes\n' run_case 0.1.1
check "new release is a draft with the tag message as notes" eval 'ok && has "release create v0.1.1 --repo itsluminous/BankrollTracker --draft --verify-tag --title v0.1.1 --prerelease=false --notes-file" && has "NOTES:## What is new" && has "- Hand-written 0.1.1 notes" && lacks "--generate-notes"'
check "new release uploads the APK and SHA256SUMS with --clobber" eval 'ok && uploaded 0.1.1'
check "new release is published only after its files are uploaded" eval 'ok && published_after_upload 0.1.1'
check "annotated tag is checked against GitHub's tag object" eval 'ok && has "api repos/itsluminous/BankrollTracker/git/tags/"'

# New release from a lightweight tag: no message, so generated notes.
SETUP='' run_case 0.1.1
check "new release from a lightweight tag uses generated notes" eval 'ok && has "--generate-notes" && lacks "--notes-file" && said "lightweight tag" && uploaded 0.1.1 && published_after_upload 0.1.1'

# Empty or blank tag messages fall back to generated notes.
ANNOTATE='' run_case 0.1.1
check "an empty tag message falls back to generated notes" eval 'ok && has "--generate-notes" && lacks "NOTES:" && said "is blank"'
ANNOTATE=$'  \n\n\t\n' run_case 0.1.1
check "a blank tag message falls back to generated notes" eval 'ok && has "--generate-notes" && lacks "NOTES:" && said "is blank"'

# Git reads a signature marker line as the start of a signature, so the notes stop there.
ANNOTATE=$'Notes before\n-----BEGIN PGP SIGNATURE-----\n\nAAAA\n-----END PGP SIGNATURE-----\n' run_case 0.1.1
check "a signature marker line ends the notes" eval 'ok && has "NOTES:Notes before" && lacks "BEGIN PGP SIGNATURE" && lacks "AAAA"'

# A really signed tag (SSH signature): the notes are the message without the signature.
# The test key lives in $work, and the signing never asks the user's ssh-agent.
sign_tag() { env -u SSH_AUTH_SOCK git -c user.name=test -c user.email=test@example.invalid -c gpg.format=ssh -c user.signingkey="$work/signing-key" "$@"; }
can_sign=0
probe_err="$work/sign-probe.err"
: > "$probe_err"
if command -v ssh-keygen > /dev/null && ssh-keygen -q -t ed25519 -N '' -C test -f "$work/signing-key" < /dev/null > /dev/null 2>> "$probe_err"; then
  probe_dir=$(mktemp -d "$work/probe.XXXXXX")
  if tgit -C "$probe_dir" init -q && tgit -C "$probe_dir" commit -q --allow-empty -m probe \
      && sign_tag -C "$probe_dir" tag -s v0.0.1 -m probe > /dev/null 2>> "$probe_err"; then
    can_sign=1
  fi
fi
if [ "$can_sign" -eq 1 ]; then
  printf '## Signed release\n\n- one\n' > "$work/signed-message"
  SETUP='git tag -d v0.1.1 > /dev/null && sign_tag tag -s v0.1.1 --cleanup=verbatim -F "$work/signed-message"' \
    run_case 0.1.1
  check "a signed tag publishes only its message" eval 'ok && [ "$(sed -n "/^NOTES:/,\$p" "$case_dir/gh.log" | head -3 | tr "\n" "|")" = "NOTES:## Signed release||- one|" ] && lacks "SSH SIGNATURE" && said "signature left out"'
elif [ -n "${CI-}" ]; then
  # CI runners can sign, so a skip there means the test itself broke.
  failures=$((failures + 1)); echo "FAIL - a signed tag publishes only its message: could not make an SSH-signed tag"
  sed 's/^/       err: /' "$probe_err"
else
  echo "skip - a signed tag publishes only its message (this host cannot make an SSH-signed tag)"
  sed 's/^/       err: /' "$probe_err"
fi

# Shell text in the message is data: it reaches the notes file as written and never runs.
ANNOTATE=$'Notes $(touch pwned-subst) `touch pwned-tick` ${HOME} \'"; touch pwned-quote; "\n' run_case 0.1.1
check "shell text in the tag message is copied, never run" eval 'ok && has "NOTES:Notes \$(touch pwned-subst) \`touch pwned-tick\` \${HOME}" && [ ! -e "$case_dir/pwned-subst" ] && [ ! -e "$case_dir/pwned-tick" ] && [ ! -e "$case_dir/pwned-quote" ] && [ ! -e pwned-subst ]'

# Prerelease detection, and +build metadata (GitHub renames such asset files).
SETUP='' run_case 1.2.3-rc.1
check "v1.2.3-rc.1 is marked prerelease" eval 'ok && has "--prerelease=true" && uploaded 1.2.3-rc.1'
SETUP='' run_case 1.2.3
check "v1.2.3 is not a prerelease" eval 'ok && has "--prerelease=false" && lacks "--prerelease=true"'
SETUP='' run_case 1.2.3+build.1
check "v1.2.3+build.1 is refused before any release call" eval 'failed && [ -z "$log" ] && said "+build metadata"'

# Existing published release with notes a person wrote: notes are left alone.
ANNOTATE='tag notes' run_case 0.1.1 FAKE_RELEASE_JSON="$human"
check "existing release keeps its notes and its prerelease flag" eval 'ok && lacks "release edit" && lacks "release create" && uploaded 0.1.1'
check "existing release with notes reports the unused tag message" said "the message of tag v0.1.1 was not applied because release v0.1.1 already has notes"
check "existing published release is not re-published" eval 'ok && lacks "--draft=false"'

# Existing release with empty or whitespace-only notes: filled from the tag message, else generated.
ANNOTATE='tag notes' run_case 0.1.1 FAKE_RELEASE_JSON='{"isDraft":false,"body":" \n\t ","author":{"login":"kupraki"}}'
check "existing release with blank notes gets the tag message" eval 'ok && has "NOTES:tag notes" && lacks "release create" && uploaded 0.1.1'
SETUP='' run_case 0.1.1 FAKE_RELEASE_JSON='{"isDraft":false,"body":"","author":{"login":"kupraki"}}'
check "existing release with empty notes and a lightweight tag gets generated notes" eval 'ok && has "api -X POST repos/itsluminous/BankrollTracker/releases/generate-notes -f tag_name=v0.1.1" && has "NOTES:generated notes for the tag" && uploaded 0.1.1'

SETUP='' run_case 1.2.3-rc.1 FAKE_RELEASE_JSON='{"isDraft":false,"body":"rc notes","author":{"login":"kupraki"}}'
check "existing release for an rc tag is marked prerelease" eval 'ok && has "release edit v1.2.3-rc.1 --repo itsluminous/BankrollTracker --prerelease=true" && lacks "NOTES:" && uploaded 1.2.3-rc.1'
SETUP='' run_case 0.1.1 FAKE_RELEASE_JSON='{"isDraft":false,"body":null,"author":null}'
check "existing release with null notes and author gets generated notes" eval 'ok && has "NOTES:generated notes for the tag" && lacks "--draft=false" && uploaded 0.1.1'

# Drafts: one this workflow left behind is published; one a person made is not.
SETUP='' run_case 0.1.1 FAKE_RELEASE_JSON='{"isDraft":true,"body":"generated","author":{"login":"github-actions[bot]"}}'
check "draft left by an earlier run is published after upload" eval 'ok && uploaded 0.1.1 && published_after_upload 0.1.1 && lacks "release create"'
SETUP='' run_case 0.1.1 FAKE_RELEASE_JSON='{"isDraft":true,"body":"wip","author":{"login":"kupraki"}}'
check "a person's draft gets the files but stays a draft" eval 'ok && uploaded 0.1.1 && lacks "--draft=false" && said "stays a draft"'

# Annotated tag resolving to the built commit.
ANNOTATE='notes' run_case 0.1.1
check "annotated tag on the built commit publishes" eval 'ok && has "NOTES:notes" && uploaded 0.1.1'

# Refusals: none of these may create, edit or upload anything.
untouched() { lacks "release create" && lacks "release edit" && lacks "release upload"; }
SETUP='' run_case 0.1.1 GITHUB_REF_TYPE=branch
check "a manual run on a branch publishes nothing" eval 'failed && [ -z "$log" ]'
SETUP='' run_case 0.1.1 GITHUB_EVENT_NAME=workflow_dispatch
check "a manual run on a tag publishes nothing" eval 'failed && [ -z "$log" ]'
SETUP='' run_case 0.1.1 GITHUB_REF_NAME=v0.1.2
check "tag not matching the built version is refused" eval 'failed && [ -z "$log" ]'
SETUP='' run_case 0.1.1 FAKE_TAG_OBJ=1111111111111111111111111111111111111111
check "tag moved off the built commit is refused" eval 'failed && untouched'
SETUP='' run_case 0.1.1 FAKE_TAG_TYPE=tag FAKE_TAG_OBJ=fedcba9876543210fedcba9876543210fedcba98 FAKE_ANNOTATED_TARGET=2222222222222222222222222222222222222222
check "annotated tag on another commit is refused" eval 'failed && untouched'
SETUP='' run_case 0.1.1 EXPECTED_SUMS_SHA256=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
check "SHA256SUMS not from the build job is refused" eval 'failed && [ -z "$log" ]'
SETUP='printf "tampered\n" > out/bankrolltracker-0.1.1.apk' run_case 0.1.1
check "APK not matching SHA256SUMS is refused" eval 'failed && [ -z "$log" ]'
SETUP='rm out/bankrolltracker-0.1.1.apk' run_case 0.1.1
check "missing APK is refused" eval 'failed && [ -z "$log" ]'
# The checked-out tag must be the tag object GitHub has.
ANNOTATE='notes' run_case 0.1.1 FAKE_TAG_OBJ=fedcba9876543210fedcba9876543210fedcba98
check "a checked-out tag that differs from GitHub's is refused" eval 'failed && untouched && said "not the tag object fedcba9876543210fedcba9876543210fedcba98"'
SETUP='' run_case 0.1.1 FAKE_TAG_TYPE=tag FAKE_TAG_OBJ=fedcba9876543210fedcba9876543210fedcba98
check "an annotated tag checked out as a lightweight tag is refused" eval 'failed && untouched && said "lightweight"'
SETUP='git tag -d v0.1.1 > /dev/null' run_case 0.1.1 FAKE_TAG_TYPE=tag FAKE_TAG_OBJ=fedcba9876543210fedcba9876543210fedcba98
check "an annotated tag missing from the checkout is refused" eval 'failed && untouched && said "is not in this checkout"'
SETUP='' run_case 0.1.1 FAKE_RELEASE_JSON=broken
check "an unreadable release is not re-created" eval 'failed && untouched'
SETUP='' run_case 0.1.1 GITHUB_SHA=not-a-sha
check "malformed commit SHA is refused" eval 'failed && [ -z "$log" ]'
SETUP='rm out/bankrolltracker-0.1.1.apk; printf x > elsewhere; ln -s ../elsewhere out/bankrolltracker-0.1.1.apk' run_case 0.1.1
check "symlinked release file is refused" eval 'failed && [ -z "$log" ]'
SETUP='' run_case 0.1.1 GITHUB_REPOSITORY='a/b;touch pwned'
check "malformed repository name is refused" eval 'failed && [ -z "$log" ]'

# An existing release that already has an .aab from an earlier build: the run
# does not fail, does not delete it, and says the new SHA256SUMS omits it.
old_aab='{"isDraft":false,"body":"0.1.1 notes","author":{"login":"github-actions[bot]"},"assets":[{"name":"bankrolltracker-0.1.1.apk"},{"name":"bankrolltracker-0.1.1.aab"},{"name":"SHA256SUMS"}]}'
SETUP='' run_case 0.1.1 FAKE_RELEASE_JSON="$old_aab"
check "existing release with an old .aab is updated with the APK only" eval 'ok && uploaded 0.1.1 && lacks "release create" && lacks "delete"'
check "existing release with an old .aab logs that SHA256SUMS omits it" said "keeps its .aab asset from an earlier build"
SETUP='' run_case 0.1.1 FAKE_RELEASE_JSON="$human"
check "existing release without an .aab logs no .aab notice" eval 'ok && ! said ".aab"'
SETUP='' run_case 0.1.1 FAKE_RELEASE_JSON='{"isDraft":false,"body":"notes","author":{"login":"kupraki"},"assets":null}'
check "existing release with null assets logs no .aab notice" eval 'ok && uploaded 0.1.1 && ! said ".aab"'
SETUP='' run_case 0.1.1 FAKE_RELEASE_JSON='{"isDraft":false,"body":"notes","author":{"login":"kupraki"},"assets":[{"name":null},{"name":"SHA256SUMS"}]}'
check "existing release with a nameless asset logs no .aab notice" eval 'ok && uploaded 0.1.1 && ! said ".aab"'
SETUP='' run_case 0.1.1 FAKE_RELEASE_JSON='{"isDraft":true,"body":"","author":null,"assets":[{"name":"bankrolltracker-0.1.1.AAB"}]}'
check "an upper-case .AAB asset and no author still parse" eval 'ok && uploaded 0.1.1 && said "keeps its .aab asset" && lacks "--draft=false"'

# A SHA256SUMS that also lists another file (its hash is still the one passed on).
SETUP='printf x > out/extra; (cd out && sha256sum ./bankrolltracker-* ./extra > SHA256SUMS)' run_case 0.1.1
check "SHA256SUMS listing another file is refused" eval 'failed && [ -z "$log" ] && said "must list exactly"'
# A build in the old shape (APK and AAB) is refused rather than half-published.
SETUP='printf "aab\n" > out/bankrolltracker-0.1.1.aab; (cd out && sha256sum ./bankrolltracker-* > SHA256SUMS)' run_case 0.1.1
check "SHA256SUMS listing an .aab too is refused" eval 'failed && [ -z "$log" ] && said "must list exactly bankrolltracker-0.1.1.apk"'
# A stray .aab next to the APK that SHA256SUMS does not list is never uploaded.
SETUP='printf "aab\n" > out/bankrolltracker-0.1.1.aab' run_case 0.1.1
check "an unlisted .aab in the release directory is not uploaded" eval 'ok && uploaded 0.1.1'

# release-notes-from-tag.sh on its own, as the release worker previews a tag.
helper_dir=$(mktemp -d "$work/helper.XXXXXX")
tgit -C "$helper_dir" init -q
tgit -C "$helper_dir" commit -q --allow-empty -m "commit message, not notes"
printf '## Notes\n\n- one\n' > "$work/helper-message"
tgit -C "$helper_dir" tag -a v2.0.0 --cleanup=verbatim -F "$work/helper-message"
tgit -C "$helper_dir" tag v2.0.1
helper() { (cd "$helper_dir" && "$notes_script" "$@") > "$helper_dir/out.txt" 2>&1; }
hcheck() {
  local name=$1; shift
  if "$@"; then
    pass=$((pass + 1)); echo "ok   - $name"
  else
    failures=$((failures + 1)); echo "FAIL - $name"; sed 's/^/       out: /' "$helper_dir/out.txt"
  fi
}
# hrc is read inside the eval'd checks, where shellcheck cannot see it.
# shellcheck disable=SC2034
{
set +e
helper v2.0.0 "$helper_dir/n1"; hrc=$?
hcheck "helper copies an annotated tag's message exactly" eval '[ "$hrc" -eq 0 ] && cmp -s "$helper_dir/n1" "$work/helper-message"'
helper v2.0.1 "$helper_dir/n2"; hrc=$?
hcheck "helper writes nothing for a lightweight tag, not the commit message" eval '[ "$hrc" -eq 0 ] && [ -f "$helper_dir/n2" ] && [ ! -s "$helper_dir/n2" ]'
helper 'v2.0.0;touch pwned' "$helper_dir/n3"; hrc=$?
hcheck "helper refuses a tag name that is not v<version>" eval '[ "$hrc" -ne 0 ] && [ ! -e "$helper_dir/n3" ] && [ ! -e "$helper_dir/pwned" ]'
ln -s "$work/elsewhere" "$helper_dir/n4"
helper v2.0.0 "$helper_dir/n4"; hrc=$?
hcheck "helper refuses to write through a symlink" eval '[ "$hrc" -ne 0 ] && [ ! -e "$work/elsewhere" ]'
helper v9.9.9 "$helper_dir/n5"; hrc=$?
hcheck "helper fails for a tag that is not in the checkout" eval '[ "$hrc" -ne 0 ] && grep -q "is not in this checkout" "$helper_dir/out.txt"'
set -e
}

echo "$pass passed, $failures failed"
[ "$failures" -eq 0 ]
