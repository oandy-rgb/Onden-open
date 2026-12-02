#!/usr/bin/env bash
# Proves scripts/repeat-changed-tests.sh works (ci.yml `repeat-changed` job runs this first). Three claims:
#   1. a test file whose tests depend on each other turns it red, and the message names the file, the run and the seed;
#   2. an order-independent file passes, and each run uses a different seed;
#   3. above MAX_FILES it runs the biggest changes and LISTS the rest, never skipping silently;
#   4. past REPEAT_BUDGET_SECONDS it starts no new run, LISTS the runs left (files with no run apart) and passes.
# The fixtures are in scripts/ci/fixtures (no suite collects them); they are copied into packages/markdown as *.test.ts for the
# run and removed on exit.
set -uo pipefail
cd "$(dirname "$0")/.."
dir=packages/markdown/src/test
bad=$dir/zzRepeatSelftestDependent.test.ts
good=$dir/zzRepeatSelftestIndependent.test.ts
out=$(mktemp)
trap 'rm -f "$bad" "$good" "$out"' EXIT
cp scripts/ci/fixtures/orderDependent.fixture.ts "$bad"
cp scripts/ci/fixtures/orderIndependent.fixture.ts "$good"
fail() { echo "SELF-TEST FAILED: $1" >&2; sed 's/^/  | /' "$out" | tail -40 >&2; exit 1; }

if REPEAT_FILES="$bad" bash scripts/repeat-changed-tests.sh 5 > "$out" 2>&1; then fail "an order-dependent file passed 5 shuffled runs"; fi
grep -q "AssertionError\|expected" "$out" && grep -q "FAILED: $bad on run [0-9]* of 5, seed [0-9]*" "$out" || fail "the failure message must name the file, the run and the seed"

REPEAT_FILES="$good" bash scripts/repeat-changed-tests.sh 3 > "$out" 2>&1 || fail "an order-independent file went red"
# only the run headers (`== <file>  run k/3  seed S`): the seed source also prints the known-class tests' listed seeds, the same on every run
[ "$(grep -E '^== .* run [0-9]+/3 +seed [0-9]+$' "$out" | grep -oE '[0-9]+$' | sort -u | wc -l)" -eq 3 ] || fail "three runs must use three different seeds"

REPEAT_FILES="$bad $good" MAX_FILES=1 bash scripts/repeat-changed-tests.sh 1 > "$out" 2>&1
grep -q "NOT repeated" "$out" && grep -q "$good\|$bad" "$out" || fail "files over MAX_FILES must be listed, not dropped silently"
[ "$(grep -c '^== ' "$out")" -eq 1 ] || fail "MAX_FILES=1 must run exactly one file"
# The budget already spent (timing-free: a run's length depends on the machine): no run starts, and every file is listed as not run once.
REPEAT_FILES="$good $bad" REPEAT_BUDGET_SECONDS=100 REPEAT_ELAPSED_SECONDS=100 bash scripts/repeat-changed-tests.sh 3 > "$out" 2>&1 || fail "a spent time budget must not turn it red"
grep -q "NOT repeated (time budget" "$out" || fail "runs left over the time budget must be listed, not dropped silently"
[ "$(grep -c '^== ' "$out")" -eq 0 ] || fail "with the budget already spent no run starts"
for f in zzRepeatSelftestIndependent zzRepeatSelftestDependent; do
  sed -n '/not run even once/,$p' "$out" | grep -q "$f" || fail "a file the budget left with no run at all must be listed as such ($f)"
done
echo "repeat-changed-tests self-test passed"
