#!/usr/bin/env bash
# Does this change touch the Lean model or the merge core it is compared with? (ci.yml `lean-changed`; formal/lean/README.md 「CI」)
# Prints `run=true` or `run=false` to $GITHUB_OUTPUT (and to stdout), with the files that decided it in the step summary.
#   A branch: the files changed since its merge-base with origin/main or origin/sync/next, whichever is nearer.
#   main or sync/next itself: the files the last merge changed (first parent).
# The paths: the models and their proofs, the merge core, the paragraph merge (services/noteMerge), the replay engine, and the test side of the comparison (the differential harness, the reference model,
# the differential test and its config, the backend vitest config and package.json it reuses, the props seed, and ci.yml itself). When the base cannot be found, it says run=true: a missing history never skips the check.
set -uo pipefail
cd "$(dirname "$0")/../.."
PATHS='^(formal/|packages/markdown/src/replay/|packages/backend/src/spine/stampedMerge/|packages/backend/src/services/noteMerge/|packages/backend/src/test/helpers/(leanDifferential\.ts|permanentDeleteRef/)|packages/backend/src/test/[^/]*\.lean\.test\.ts$|packages/backend/vitest(\.lean)?\.config\.ts$|packages/backend/src/test/helpers/propsConfig\.ts$|packages/backend/package\.json$|\.github/workflows/ci\.yml$|scripts/ci/leanTouched\.sh$)'
out=${GITHUB_OUTPUT:-/dev/null}
say() { echo "$1" | tee -a "${GITHUB_STEP_SUMMARY:-/dev/null}"; }

branch=${GITHUB_REF:-}
branch=${branch#refs/heads/}
[ -n "$branch" ] || branch=$(git rev-parse --abbrev-ref HEAD 2>/dev/null || true)
base=
if [ "$branch" = main ] || [ "$branch" = sync/next ]; then
  base=$(git rev-parse -q --verify 'HEAD^1' 2>/dev/null || true)
else
  # the nearer of the two long-lived branches: a branch made off sync/next compares with sync/next, not with all of sync/next since main
  best=
  for b in main sync/next; do
    git fetch -q origin "$b" --depth=1000 2>/dev/null || true
    mb=$(git merge-base HEAD "origin/$b" 2>/dev/null) || continue
    n=$(git rev-list --count "$mb..HEAD")
    if [ -z "$best" ] || [ "$n" -lt "$best" ]; then best=$n; base=$mb; fi
  done
fi
if [ -z "$base" ]; then
  say "Lean：找不到比較的基準，照樣跑。"
  echo "run=true" | tee -a "$out"; exit 0
fi
touched=$(git diff --name-only "$base" HEAD | grep -E "$PATHS" || true)
if [ -n "$touched" ]; then
  say "Lean：這次改了模型或合併核心，編譯證明並跑差分測試。"
  echo "$touched" | sed 's/^/- /' | head -20 | tee -a "${GITHUB_STEP_SUMMARY:-/dev/null}"
  echo "run=true" | tee -a "$out"
else
  say "Lean：這次沒改 formal/ 或合併核心，略過（每週排程仍跑完整的一輪）。"
  echo "run=false" | tee -a "$out"
fi
