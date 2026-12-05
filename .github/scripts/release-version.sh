#!/usr/bin/env bash
# Works out ANDROID_VERSION_NAME and ANDROID_VERSION_CODE for the release build.
#
# Inputs (environment only, so no workflow expression is ever pasted into a
# shell command):
#   GITHUB_REF_TYPE    "tag" for a tag push, "branch" for a manual run
#   GITHUB_REF_NAME    the tag, e.g. v1.2.3 or v1.2.3-rc.1
#   INPUT_VERSION_NAME optional versionName for a manual run (e.g. 1.2.3)
#   GITHUB_RUN_NUMBER  becomes ANDROID_VERSION_CODE
#   GITHUB_ENV         when set, the two values are appended to it
#
# A tag must look like v<version>. A manual run uses INPUT_VERSION_NAME, or
# 0.0.0-dev.<run number> when it is empty.
set -euo pipefail

version_re='^[0-9]+(\.[0-9]+){0,3}([-+][0-9A-Za-z.-]+)?$'

ref_type=${GITHUB_REF_TYPE-}
ref_name=${GITHUB_REF_NAME-}
input_name=${INPUT_VERSION_NAME-}
run_number=${GITHUB_RUN_NUMBER-}

if ! [[ "$run_number" =~ ^[0-9]{1,10}$ ]] || [ "$run_number" -lt 1 ] || [ "$run_number" -gt 2100000000 ]; then
  echo "::error::GITHUB_RUN_NUMBER is not a usable versionCode"
  exit 1
fi

if [ "$ref_type" = "tag" ] && [ -n "$input_name" ]; then
  echo "::error::a run on a tag takes its version from the tag; leave version_name empty"
  exit 1
fi

if [ "$ref_type" = "tag" ]; then
  if [[ "$ref_name" != v* ]]; then
    echo "::error::release tags must start with v (for example v1.2.3)"
    exit 1
  fi
  name=${ref_name#v}
elif [ -n "$input_name" ]; then
  name=$input_name
else
  name="0.0.0-dev.$run_number"
fi

if ! [[ "$name" =~ $version_re ]] || [ "${#name}" -gt 64 ]; then
  echo "::error::version name is not of the form 1.2.3 or 1.2.3-rc.1"
  exit 1
fi

echo "ANDROID_VERSION_NAME=$name"
echo "ANDROID_VERSION_CODE=$run_number"
if [ -n "${GITHUB_ENV-}" ]; then
  {
    echo "ANDROID_VERSION_NAME=$name"
    echo "ANDROID_VERSION_CODE=$run_number"
  } >> "$GITHUB_ENV"
fi
