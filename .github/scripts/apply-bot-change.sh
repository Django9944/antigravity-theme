#!/usr/bin/env bash
# Apply a bot-generated change inside a job that holds write credentials.
#
# Usage: apply-bot-change.sh <change-dir> <allowed-path-regex>
#
# <change-dir> comes from a job that ran `pnpm install` and other dependency
# code, so its contents are untrusted:
#   - changes.patch  output of `git diff --cached --binary`
#   - files.txt      output of `git diff --cached --name-only`
# Only paths matching <allowed-path-regex> (POSIX ERE) may change, and the
# staged result must match files.txt exactly. Nothing is committed or pushed
# here; the caller does that only after this script succeeds.
#
# Exit codes: 0 applied, 1 rejected, 3 nothing to apply.
set -euo pipefail

change_dir="${1:?change dir required}"
allowed_re="${2:?allowed path regex required}"
patch_file="${change_dir}/changes.patch"
files_file="${change_dir}/files.txt"

if [ ! -s "$patch_file" ]; then
  echo "No generated changes to apply."
  exit 3
fi
[ -f "$files_file" ] || { echo "::error::Missing ${files_file}"; exit 1; }

check_allowed() {
  local path
  while IFS= read -r path; do
    [ -n "$path" ] || continue
    if ! printf '%s\n' "$path" | grep -Eq -- "$allowed_re"; then
      echo "::error::Refusing a generated change outside the allowlist: ${path}"
      return 1
    fi
  done
}

check_allowed < "$files_file"
git apply --index -- "$patch_file"

staged="$(git diff --cached --name-only | LC_ALL=C sort)"
expected="$(grep -v '^$' "$files_file" | LC_ALL=C sort || true)"
printf '%s\n' "$staged" | check_allowed
if [ "$staged" != "$expected" ]; then
  echo "::error::Staged files differ from the generator's file list."
  diff <(printf '%s\n' "$expected") <(printf '%s\n' "$staged") || true
  exit 1
fi
echo "Applied $(printf '%s\n' "$staged" | grep -c .) allowlisted file change(s)."
