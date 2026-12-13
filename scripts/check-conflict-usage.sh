#!/bin/bash
set -euo pipefail

printf '%s\n' 'Checking for raw conflict string usage...'
for tool in git grep; do
  command -v "$tool" >/dev/null 2>&1 || { printf "Missing prerequisite: %s\n" "$tool" >&2; exit 2; }
done
root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P) || { printf '%s\n' 'Cannot resolve repository root' >&2; exit 2; }
[[ -f "$root/package.json" ]] || { printf '%s\n' 'Invalid repository root' >&2; exit 2; }
source_root="$root/apps/backend/src"
[[ -d "$source_root" && -r "$source_root" ]] || { printf "Missing source root: %s\n" "$source_root" >&2; exit 2; }
scan_file=$(mktemp) || exit 2
trap 'rm -f "$scan_file"' EXIT
set +e
grep -RIn "'DUPLICATE_EVENT'\|'MERGE'\|'IGNORE'\|'RETRY'\|'FAIL'" "$source_root" > "$scan_file"
scan_status=$?
set -e
if (( scan_status > 1 )); then
  printf "Conflict scan failed: exit %s\n" "$scan_status" >&2
  exit 2
fi
set +e
violations=$(grep -v 'conflict.types.ts' "$scan_file")
filter_status=$?
set -e
if (( filter_status > 1 )); then
  printf 'Conflict filter failed: exit %s\n' "$filter_status" >&2
  exit 2
fi
if [[ -n "$violations" ]]; then
  printf '%s\n' 'Raw conflict string violations:' >&2
  printf "%s\n" "$violations" >&2
  exit 1
fi
printf '%s\n' 'No raw conflict string violations found'
