#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

MAIN_ROOT="$ROOT"
if common_dir="$(git rev-parse --path-format=absolute --git-common-dir 2>/dev/null)" &&
  [[ "${common_dir##*/}" == .git ]]; then
  MAIN_ROOT="${common_dir%/*}"
fi

zero_dep_tests=()
shopt -s nullglob
for f in test/*.test.ts; do
  case "$f" in
    test/architecture.test.ts | test/check-diff.test.ts) ;;
    *) zero_dep_tests+=("$f") ;;
  esac
done
shopt -u nullglob

cpus="$(nproc 2>/dev/null || echo 1)"
[[ "$cpus" =~ ^[1-9][0-9]*$ ]] || cpus=1
concurrency="$cpus"
((concurrency <= 4)) || concurrency=4

node --test --test-concurrency="$concurrency" \
  "${zero_dep_tests[@]}" \
  'src/*.test.ts' \
  'src/shared/*.test.ts' \
  'src/shared/*/*.test.ts' \
  'src/slices/*/*.test.ts'

if [[ -x "$ROOT/node_modules/.bin/biome" || -x "$MAIN_ROOT/node_modules/.bin/biome" ]] ||
  command -v biome >/dev/null 2>&1; then
  node --test --test-concurrency="$concurrency" test/architecture.test.ts test/check-diff.test.ts
else
  node --test --test-concurrency="$concurrency" --test-skip-pattern='^Rule 9:' test/architecture.test.ts
  node --test --test-concurrency="$concurrency" \
    --test-skip-pattern='^(checkBooleanLiteralComparisons|a Biome run without a report|checkBareJsonParse reports|the Biome step passes)' \
    test/check-diff.test.ts
  echo "SKIP: Biome-backed checks (Rule 9 in test/architecture.test.ts, Biome tests in test/check-diff.test.ts) skipped because biome is not installed. Fix: run 'npm ci --ignore-scripts'." >&2
fi

tsc_bin=""
if [[ -x "$ROOT/node_modules/.bin/tsc" ]]; then
  tsc_bin="$ROOT/node_modules/.bin"
elif [[ "$ROOT" == "$MAIN_ROOT/"* && -x "$MAIN_ROOT/node_modules/.bin/tsc" ]]; then
  tsc_bin="$MAIN_ROOT/node_modules/.bin"
fi

if [[ -n "$tsc_bin" ]]; then
  PATH="$tsc_bin:$PATH" npm run typecheck
  node scripts/check-diff.ts
else
  echo "SKIP: npm run typecheck and node scripts/check-diff.ts skipped because tsc is not installed in node_modules/.bin. Fix: run 'npm ci --ignore-scripts'." >&2
fi
