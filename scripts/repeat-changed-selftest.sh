#!/usr/bin/env bash
# Proves scripts/repeat-changed-tests.sh works (ci.yml `repeat-changed` job runs this first). Three claims:
#   1. a test file whose tests depend on each other turns it red, and the message names the file, the run and the seed;
#   2. an order-independent file passes, and each run uses a different seed;
#   3. above MAX_FILES it runs the biggest changes and LISTS the rest, never skipping silently;
#   4. past REPEAT_BUDGET_SECONDS it starts no new run, LISTS the runs left (files with no run apart) and passes;
#   5. a changed file the package's vitest config excludes (a fuzz or Lean test) is skipped by name, not run into
#      "No test files found", while an ordinary changed file next to it still runs;
#   6. a file that never finishes is stopped at REPEAT_RUN_LIMIT_SECONDS, or earlier at REPEAT_END_SECONDS, and is red with
#      its name, its seeds and its last lines.
# The fixtures are in scripts/ci/fixtures (no suite collects them); they are copied into packages/markdown as *.test.ts for the
# run (the excluded one into packages/backend as a *.lean.test.ts, which that config leaves to vitest.lean.config.ts) and removed on exit.
set -uo pipefail
cd "$(dirname "$0")/.."
dir=packages/markdown/src/test
bad=$dir/zzRepeatSelftestDependent.test.ts
good=$dir/zzRepeatSelftestIndependent.test.ts
endless=$dir/zzRepeatSelftestNeverEnds.test.ts
excluded=packages/backend/src/test/zzRepeatSelftestExcluded.lean.test.ts
out=$(mktemp)
trap 'rm -f "$bad" "$good" "$endless" "$excluded" "$out"' EXIT
cp scripts/ci/fixtures/orderDependent.fixture.ts "$bad"
cp scripts/ci/fixtures/orderIndependent.fixture.ts "$good"
cp scripts/ci/fixtures/orderIndependent.fixture.ts "$excluded"
cp scripts/ci/fixtures/neverEnds.fixture.ts "$endless"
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
REPEAT_FILES="$excluded" bash scripts/repeat-changed-tests.sh 1 > "$out" 2>&1 || fail "a changed file the vitest config excludes turned it red"
grep -q "skip $excluded (its vitest config excludes it" "$out" || fail "an excluded changed file must be named as skipped"
[ "$(grep -c '^== ' "$out")" -eq 0 ] || fail "an excluded changed file must not be run"
REPEAT_FILES="$excluded $good" bash scripts/repeat-changed-tests.sh 1 > "$out" 2>&1 || fail "an excluded file next to an ordinary one turned it red"
grep -q "^== $good  run 1/1" "$out" && [ "$(grep -c '^== ' "$out")" -eq 1 ] || fail "the ordinary changed file must still run, and only it"
hangs() { # $1: the limit the run must be stopped at; the rest: env settings
  local limit=$1; shift
  # the outer `timeout`, where there is one, keeps a broken limit from hanging this self-test
  if env REPEAT_FILES="$endless" "$@" $(command -v timeout >/dev/null && echo timeout 180) bash scripts/repeat-changed-tests.sh 2 > "$out" 2>&1; then fail "a file that never finishes passed"; fi
  grep -q "FAILED: $endless on run 1 of 2, seed [0-9]* did not finish within ${limit}s (PROPS_SEED=[0-9]*;" "$out" || fail "a run past its limit must be red and name the file and both seeds (limit ${limit}s)"
  sed -n "/^TIMED OUT after ${limit}s/,\$p" "$out" | grep -q "about to hang" || fail "the last lines of a stopped run must be printed again"
}
hangs 20 REPEAT_RUN_LIMIT_SECONDS=20
hangs 25 REPEAT_RUN_LIMIT_SECONDS=600 REPEAT_ELAPSED_SECONDS=100 REPEAT_END_SECONDS=125
echo "repeat-changed-tests self-test passed"
