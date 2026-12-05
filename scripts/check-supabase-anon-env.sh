#!/usr/bin/env bash
# Checks that NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_ANON_KEY in the
# environment are a Supabase https URL and the project's PUBLIC key, so a
# service_role (or sb_secret_) key can never be built into the app.
#
# Accepted keys: a JWT whose payload has role "anon" (and, for a
# <ref>.supabase.co/.in URL, a "ref" claim equal to that ref), or a new-style
# sb_publishable_ key. Everything else is refused. Needs jq 1.6 or later.
#
# Prints no value: only OK or the reason it refused. Exits 1 on refusal.
# The key is passed to jq on stdin, never on a command line.
set -euo pipefail
set +x

fail() {
  echo "supabase values: $*" >&2
  exit 1
}

command -v jq >/dev/null 2>&1 || fail "jq is required"
[ "$(jq -nr '"YQ==" | @base64d' 2>/dev/null)" = a ] || fail "jq 1.6 or later is required (no @base64d)"

url=${NEXT_PUBLIC_SUPABASE_URL-}
key=${NEXT_PUBLIC_SUPABASE_ANON_KEY-}

[ -n "$url" ] || fail "NEXT_PUBLIC_SUPABASE_URL is not set"
[ -n "$key" ] || fail "NEXT_PUBLIC_SUPABASE_ANON_KEY is not set"
[[ $url != *[[:space:]]* ]] \
  || fail "NEXT_PUBLIC_SUPABASE_URL contains whitespace (a trailing newline?); save it again without it"
[[ $key != *[[:space:]]* ]] \
  || fail "NEXT_PUBLIC_SUPABASE_ANON_KEY contains whitespace (a trailing newline?); save it again without it"
[[ $url =~ ^https://[A-Za-z0-9.-]+(:[0-9]+)?/?$ ]] \
  || fail "NEXT_PUBLIC_SUPABASE_URL is not an https URL made of only a host"
[[ $key =~ ^[A-Za-z0-9._-]+$ ]] \
  || fail "NEXT_PUBLIC_SUPABASE_ANON_KEY has characters a Supabase key never has"

host=${url#https://}
host=${host%/}
host=${host%%:*}
host=$(printf '%s' "$host" | tr '[:upper:]' '[:lower:]')
project_ref=
if [[ $host =~ ^([a-z0-9]{20})\.supabase\.(co|in)$ ]]; then
  project_ref=${BASH_REMATCH[1]}
fi

case "$key" in
  sb_secret_*)
    fail "NEXT_PUBLIC_SUPABASE_ANON_KEY is a secret key (sb_secret_), refusing to build it into the app"
    ;;
  sb_publishable_*)
    echo "supabase values: OK (https URL, publishable key)"
    exit 0
    ;;
  *.*.*) ;;
  *)
    fail "NEXT_PUBLIC_SUPABASE_ANON_KEY is neither a JWT nor an sb_publishable_ key"
    ;;
esac

# Decode only the JWT payload and keep only the two claims checked here.
claims=$(printf '%s' "$key" | jq -Rr '
  split(".")[1]
  | gsub("-"; "+") | gsub("_"; "/")
  | . + ("=" * ((4 - (length % 4)) % 4) // "")
  | @base64d | fromjson
  | [(.role // "" | tostring), (.ref // "" | tostring)] | @tsv
' 2>/dev/null) || fail "NEXT_PUBLIC_SUPABASE_ANON_KEY has a payload that is not JSON"
role=${claims%%$'\t'*}
ref=${claims#*$'\t'}

if [ "$role" != "anon" ]; then
  if [[ $role =~ ^[a-z_]{1,32}$ ]]; then
    fail "NEXT_PUBLIC_SUPABASE_ANON_KEY has role \"$role\", not \"anon\"; refusing to build it into the app"
  fi
  fail "NEXT_PUBLIC_SUPABASE_ANON_KEY has no \"anon\" role claim; refusing to build it into the app"
fi
if [ -n "$project_ref" ] && [ "$ref" != "$project_ref" ]; then
  fail "NEXT_PUBLIC_SUPABASE_ANON_KEY is not a key of the project in NEXT_PUBLIC_SUPABASE_URL (its ref claim is missing or different)"
fi

echo "supabase values: OK (https URL, anon key)"
