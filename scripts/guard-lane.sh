#!/usr/bin/env bash
# The guard lane: the cheap checks every merge must pass, whatever else it ran (docs/agents/deploy.md).
#   scripts/guard-lane.sh
# Runs, one at a time: the markdown package's tests (its guards scan frontend and backend source), the site
# package's tests, the backend lint (the promise rules and the route-input rule only fail a PR here), the backend and frontend guard folders, the unused-code check (scripts/unusedCode.mjs: a production file nobody imports,
# an export nobody uses; about two seconds), the licence check (scripts/thirdPartyNotices.mjs: every shipped package and every third-party file kept in the repo is under an allowed licence, our own packages say AGPL-3.0-only, and THIRD_PARTY_NOTICES.md matches),
# the ratchet and change-note checks, the checks before anything is public (scripts/publishCheck.mjs), the known-red list (scripts/ci/knownRed.mjs check), the dependency-advisory check (scripts/audit.mjs), and the docs check (links, status lines, code references: scripts/check-md-links.mjs,
# in the markdown tests above; and, per PR, that a change to code a document declares it covers touched that document).
# A PR that ran only its own package's suite can still break these: on 2026-11-10 main carried a stale generated
# types file, five red markdown guards and a red site test, each merged by a PR whose own suite was green.
# Not a replacement for the full suites: it checks that nobody's rules were broken, not that the change works.
# Two tiers (owner 2026-12-10; scripts/ci/guardTiers.json, rules in scripts/ci/mustFixLib.mjs): at the end, scripts/ci/guardTiers.mjs lane
# sorts the failed steps. A must-fix red (a must-fix step, or a vitest step whose only reds are must-fix test files) prints as a
# warning and the lane passes; the merge gate writes it into scripts/ci/must-fix-on-main.json. A block red fails the lane. Each
# step's output and, for a vitest step, its per-test results (ONDEN_TEST_RESULTS) go to GUARD_LANE_RESULTS (a temporary folder when
# unset; ci.yml uploads it as the guard-lane-tiers artifact the merge gate reads).
set -uo pipefail
cd "$(dirname "$0")/.."
out=${GUARD_LANE_RESULTS:-$(mktemp -d)}
mkdir -p "$out" && out=$(cd "$out" && pwd) && rm -f "$out"/*.json "$out"/*.log "$out"/*.rc && : > "$out/steps.tsv" || exit 2
failed=()
n=0
step() {
  local name=$1; shift
  n=$((n + 1)); local id; id=$(printf 'step%02d' "$n")
  echo "== $name"
  local started=$SECONDS status=passed
  # The braces run in a subshell (a pipeline), so the export stays inside this step.
  { export ONDEN_TEST_RESULTS="$out/$id.json"; "$@"; echo $? > "$out/$id.rc"; } 2>&1 | tee "$out/$id.log"
  [ "$(cat "$out/$id.rc" 2>/dev/null)" = 0 ] || status=failed
  printf '%s\t%s\t%s\n' "$name" "$status" "$id" >> "$out/steps.tsv"
  if [ $status = passed ]; then echo "-- $name: passed ($((SECONDS - started))s)"; else echo "-- $name: FAILED ($((SECONDS - started))s)"; failed+=("$name"); fi
}
in_package() { local dir=$1; shift; (cd "packages/$dir" && "$@"); }
step "markdown tests + cross-package guards" in_package markdown npx vitest run
step "site tests" in_package site npx vitest run
step "pairing typecheck + tests" in_package pairing sh -c "npx tsc --noEmit && npx vitest run"
step "relay typecheck + tests" in_package relay sh -c "npx tsc --noEmit && npx vitest run"
step "ai-answerer typecheck + tests" in_package ai-answerer sh -c "npx tsc --noEmit && npx vitest run"
step "backend lint" in_package backend npm run -s lint
# The guard folders need no database: say so, or the skip gate (scripts/lib/skipGateReporter.mjs) fails the run.
NO_DB=ONDEN_TESTS_WITHOUT_DATABASE=1
step "backend guards (no-database run)" in_package backend env $NO_DB npx vitest run src/test/guards src/test/readGuard.test.ts src/test/spineGate.test.ts
step "frontend guards (no-database run)" in_package frontend env $NO_DB npx vitest run src/test/guards
# The import layers (eslint.boundaries.config.js): about 30 s, and before 2026-11-22 no job ran it at all.
step "frontend import boundaries" in_package frontend npm run -s lint:boundaries
step "unused code" npm run -s unused:check
step "licences and third-party notices" npm run -s notices:check
step "ratchet" npm run -s ratchet:check
step "change notes" npm run -s changes:check
# What public-push.sh alone used to check, kept here so it outlives the mirror (issue #2425): the PR's 驗收卡, what the branch would
# make public (new media/archive/database/key files, new files over 1 MiB, added text that looks like a key; paths the mirror leaves
# out do not count) and an address or a key in the lines carried into the public commit. scripts/publishCheck.mjs; public-push.sh calls the same file.
step "before it is public" node scripts/publishCheck.mjs guard
# The known-red list (scripts/ci/known-red-on-main.json, scripts/ci/knownRedLib.mjs): every entry has its issue, failure signature
# and evidence, ends at most 7 days after it was added (one extension, with the owner's link), at most 5; ci.yml uploads the
# per-test results the merge gate reads. Compared with origin/main's copy, like the ratchet.
step "known-red list" node scripts/ci/knownRed.mjs check
# The real-Postgres shards (ci.yml `backend-postgres`): the files are dealt out by recorded duration (scripts/ci/pgShardLib.mjs), and every
# file vitest selects must land in exactly one shard, none empty, whatever the durations file says (a new file runs on a default duration).
step "real-Postgres shard plan" node scripts/ci/pgShardPlan.mjs check
# Every lane step, CI job and guard test has a tier, and the MUST-FIX ledger only lost entries on this branch (only the merge gate adds).
step "guard tiers and must-fix ledger" node scripts/ci/guardTiers.mjs check
# The merge gate (scripts/ci/mergeGate.sh) against a fake gh: each refusal refuses, the good case passes.
step "merge gate self-test" bash scripts/merge-gate-selftest.sh
# The public CI's yield rule (scripts/public-mirror/ciPriority.sh) against a fake gh: look branches wait for distributed runs.
step "public CI priority self-test" bash scripts/public-mirror/ciPriority-selftest.sh
# Security advisories on the shipped packages only go down (scripts/audit.mjs; needs the npm registry). Critical and high block;
# moderate, low and a stale baseline entry are must-fix.
step "dependency advisories (critical/high)" npm run -s audit:check -- --severity critical,high
step "dependency advisories (moderate/low)" npm run -s audit:check -- --severity moderate,low,info --stale
# docs:covered compares this branch with origin/main and reads the PR text and commit messages, so it only means something in
# the private repo (CI there fetches full history). Where it cannot find a base (exit 2: the public repo's branches are one commit on
# public main, with no PR text), it says so and counts as skipped: neither a failure nor a silent pass.
docs_covered() {
  npm run -s docs:covered; local rc=$?
  if [ "$rc" -eq 2 ]; then echo "docs:covered skipped: no base to compare with (only meaningful in the private repo)"; return 0; fi
  return "$rc"
}
step "docs covered by changes" docs_covered
if [ ${#failed[@]} -gt 0 ]; then
  if node scripts/ci/guardTiers.mjs lane "$out"; then
    echo "guard lane passed with MUST-FIX warnings: ${failed[*]}（${out}/guard-lane.json）"; exit 0
  fi
  echo "guard lane FAILED: ${failed[*]}"; exit 1
fi
node scripts/ci/guardTiers.mjs lane "$out" || { echo "guard lane FAILED: guard tiers and must-fix ledger"; exit 1; }
echo "guard lane passed"
