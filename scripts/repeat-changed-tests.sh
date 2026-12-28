#!/usr/bin/env bash
# Run every test file this branch added or changed ALONE, N times in a row, and stop at the first failure.
#   scripts/repeat-changed-tests.sh [N]          # N defaults to 5 (or $REPEAT)
#   BASE=origin/main scripts/repeat-changed-tests.sh 10
# Finds *.test.ts(x) files that differ from `git merge-base HEAD $BASE` (committed, staged, unstaged or untracked)
# in packages/{backend,frontend,markdown,site,contract}. A flaky test passes some runs and fails others, so one
# green run proves little; this catches it before merge (docs/agents/testing.md).
# Backend tests need a database: DATABASE_URL must name a *_test database; with ONDEN_DB_DRIVER unset the script
# uses PGlite, like the cloud verification runs.
# Needs bash 4 (mapfile). Skipped on purpose, and named in the output: files the package's vitest config excludes (*.fuzz.test.ts,
# *.lean.test.ts: they run under their own config; scripts/lib/vitestCollects.mjs asks vitest), and anything outside packages/{backend,frontend,markdown,site,contract}. packages/frontend/test-astro
# files run with their own config (vitest.astro.config.ts). vitest filters by substring, so `a.test.ts` also runs a
# sibling `a.test.tsx`; the script says so when that happens.
# Every run gets its own random shuffle seed (--sequence.seed), printed before the run and again when it fails, so a red
# order can be replayed: `cd packages/<pkg> && npx vitest run <file> --sequence.seed=<seed>`. Tests that depend on each
# other (one shared note, a counter) fail on some orders only; a fixed seed would keep running the one order that passes.
# MAX_FILES=N (CI sets it): when more than N test files changed, run the N with the most changed lines and LIST the rest
# (stdout, and $GITHUB_STEP_SUMMARY when set) - never skipped silently. Unset = run all.
# REPEAT_BUDGET_SECONDS=N (CI sets it below the job's timeout): runs go round by round (every file once, then every file a
# second time, ...), and no new run starts when the longest run so far would end past N seconds; the runs left are LISTED like
# MAX_FILES's (files that ran not even once listed apart), and the exit is 0 if every run that did start passed.
# REPEAT_ELAPSED_SECONDS=N: seconds already spent before this script started (counted against the budget). Without it, many heavy changed files were cut off by the job's timeout (cancelled, no list).
# Every run has a time limit of its own, REPEAT_RUN_LIMIT_SECONDS (default 1500: the slowest file, noteMergeNodes, takes ~600 s on a CI runner and ~1060 s on 2 slow cores).
# A run past it is killed and is RED, naming the file and both seeds and reprinting the last 200 lines. A run that
# never ends otherwise takes the whole job with it, and a cancelled job leaves no record of which file it was.
# REPEAT_END_SECONDS=N (CI sets it below the job's timeout, counted like the budget): no run is allowed past N seconds, so a
# run started late gets less than the limit and still ends, with its record, before the job does.
# Each run's PROPS_SEED (the randomized tests' seed, scripts/lib/testSeed.mjs) is picked here, unless set, so the failure
# line can name it: the one vitest prints at the start of a run may be far above the last lines.
# REPEAT_FILES="a b" replaces the git lookup (used by scripts/repeat-changed-selftest.sh only).
set -uo pipefail
(( BASH_VERSINFO[0] >= 4 )) || { echo "bash 4 or newer is needed (mapfile); on macOS: brew install bash" >&2; exit 2; }
cd "$(dirname "$0")/.."
runs=${1:-${REPEAT:-5}}
[[ "$runs" =~ ^[1-9][0-9]*$ ]] || { echo "usage: $0 [runs>=1]" >&2; exit 2; }
base_ref=${BASE:-origin/main}
base=$(git merge-base HEAD "$base_ref") || { echo "no merge base with $base_ref (git fetch origin?)" >&2; exit 2; }

if [ -n "${REPEAT_FILES:-}" ]; then
  read -r -a files <<< "$REPEAT_FILES"
else
  mapfile -t files < <({ git diff --name-only --diff-filter=AMR "$base"; git ls-files --others --exclude-standard; } \
    | grep -E '^packages/(backend|frontend|markdown|site|contract)/.*\.test\.tsx?$' | sort -u | while read -r f; do [ -f "$f" ] && echo "$f"; done)
fi

# Keep only the files the package's vitest config collects (scripts/lib/vitestCollects.mjs reads its include and exclude):
# `vitest run <excluded file>` finds no test file and exits 1. One question per package and config, not per file.
vitest_config() { [[ "${1#packages/*/}" == test-astro/* ]] && echo vitest.astro.config.ts; }
declare -A groups=()
for f in "${files[@]}"; do
  pkg=${f#packages/}; pkg=${pkg%%/*}
  key="$pkg|$(vitest_config "$f")"
  groups[$key]+="${f#packages/$pkg/}"$'\n'
done
kept=()
for key in "${!groups[@]}"; do
  pkg=${key%%|*}; cfg=${key#*|}
  mapfile -t rels < <(printf '%s' "${groups[$key]}")
  collected=$(cd "packages/$pkg" && node ../../scripts/lib/vitestCollects.mjs ${cfg:+--config "$cfg"} "${rels[@]}") \
    || { echo "could not read packages/$pkg's vitest config to see which changed files it collects" >&2; exit 2; }
  for rel in "${rels[@]}"; do
    if grep -qxF "$rel" <<< "$collected"; then kept+=("packages/$pkg/$rel")
    else echo "skip packages/$pkg/$rel (its vitest config excludes it: a fuzz or Lean test, run under its own config)"; fi
  done
done
mapfile -t files < <(printf '%s\n' "${kept[@]+"${kept[@]}"}" | grep . | sort)

if [ ${#files[@]} -eq 0 ]; then echo "No test files changed since $base_ref; nothing to repeat."; exit 0; fi

# Changed lines per file (added + removed; an untracked file counts its length), for choosing under MAX_FILES.
changed_lines() {
  local n; n=$(git diff --numstat "$base" -- "$1" | awk '{ s += $1 + $2 } END { print s + 0 }')
  [ "$n" -gt 0 ] || n=$(wc -l < "$1")
  echo "$n"
}
max_files=${MAX_FILES:-0}
if [[ "$max_files" =~ ^[1-9][0-9]*$ ]] && [ ${#files[@]} -gt "$max_files" ]; then
  mapfile -t ranked < <(for f in "${files[@]}"; do printf '%s\t%s\n' "$(changed_lines "$f")" "$f"; done | sort -t$'\t' -k1,1nr -k2,2)
  kept=(); left_out=()
  for i in "${!ranked[@]}"; do
    f=${ranked[$i]#*$'\t'}
    if [ "$i" -lt "$max_files" ]; then kept+=("$f"); else left_out+=("$f"); fi
  done
  files=("${kept[@]}")
  note="NOT repeated (more than MAX_FILES=$max_files test files changed; the ones with the most changed lines were run): ${#left_out[@]} file(s)"
  echo "$note"; printf '  %s\n' "${left_out[@]}"
  if [ -n "${GITHUB_STEP_SUMMARY:-}" ]; then
    { echo "### Repeat changed tests: ${#left_out[@]} file(s) were not repeated"
      echo "More than $max_files test files changed, so only the $max_files with the most changed lines ran $runs times. Not repeated:"
      printf -- '- `%s`\n' "${left_out[@]}"; } >> "$GITHUB_STEP_SUMMARY"
  fi
fi
echo "Repeating ${#files[@]} changed test file(s) $runs times each (base ${base:0:9})"

export ONDEN_DB_DRIVER=${ONDEN_DB_DRIVER:-pglite}
export DATABASE_URL=${DATABASE_URL:-postgres://x@localhost/onden_cloud_test}
budget=${REPEAT_BUDGET_SECONDS:-0}
[[ "$budget" =~ ^[0-9]+$ ]] || { echo "REPEAT_BUDGET_SECONDS must be a whole number of seconds" >&2; exit 2; }
run_limit=${REPEAT_RUN_LIMIT_SECONDS:-1500}; end=${REPEAT_END_SECONDS:-0}
[[ "$run_limit" =~ ^[1-9][0-9]*$ && "$end" =~ ^[0-9]+$ ]] || { echo "REPEAT_RUN_LIMIT_SECONDS (at least 1) and REPEAT_END_SECONDS must be whole numbers of seconds" >&2; exit 2; }
for f in "${files[@]}"; do [ -f "${f}x" ] && echo "note: ${f#packages/*/} also runs ${f#packages/*/}x (vitest matches by substring)"; done
SECONDS=${REPEAT_ELAPSED_SECONDS:-0}; longest=0
for ((i = 1; i <= runs; i++)); do
  for k in "${!files[@]}"; do
    f=${files[$k]}
    if [ "$budget" -gt 0 ] && [ $((SECONDS + longest)) -ge "$budget" ]; then
      left=$(( (runs - i) * ${#files[@]} + ${#files[@]} - k ))
      never=(); [ "$i" -eq 1 ] && never=("${files[@]:$k}")
      note="NOT repeated (time budget ${budget}s; ${SECONDS}s spent, the longest run took ${longest}s): $left run(s) left after $((i - 1)) full round(s)"
      echo "$note"
      if [ ${#never[@]} -gt 0 ]; then echo "  not run even once (${#never[@]}):"; printf '    %s\n' "${never[@]}"; fi
      if [ "$i" -gt 1 ]; then echo "  ran $((i - 1)) time(s) instead of $runs:"; printf '    %s\n' "${files[@]:$k}"; fi
      if [ -n "${GITHUB_STEP_SUMMARY:-}" ]; then
        { echo "### Repeat changed tests: $left run(s) were not started (time budget ${budget}s)"
          echo "Every run that started passed. Rounds finished: $((i - 1)) of $runs."
          if [ ${#never[@]} -gt 0 ]; then echo "**Not run even once:**"; printf -- '- `%s`\n' "${never[@]}"; fi
          if [ "$i" -gt 1 ]; then echo "Ran $((i - 1)) time(s) instead of $runs:"; printf -- '- `%s`\n' "${files[@]:$k}"; fi; } >> "$GITHUB_STEP_SUMMARY"
      fi
      exit 0
    fi
    started=$SECONDS
    pkg=${f#packages/}; pkg=${pkg%%/*}; rel=${f#packages/$pkg/}
    config=()
    [[ "$rel" == test-astro/* ]] && config=(--config vitest.astro.config.ts)
    seed=$(( (RANDOM << 15 | RANDOM) + 1 ))
    props=${PROPS_SEED:-$(( (RANDOM << 15 | RANDOM) % 2147483646 + 1 ))}
    limit=$run_limit
    [ "$end" -gt 0 ] && [ $((end - SECONDS)) -lt "$limit" ] && limit=$((end - SECONDS))
    [ "$limit" -ge 1 ] || limit=1
    echo "== $f  run $i/$runs  seed $seed"
    status=0
    (cd "packages/$pkg" && PROPS_SEED=$props node ../../scripts/lib/runWithTimeLimit.mjs "$limit" npx vitest run "${config[@]+"${config[@]}"}" "$rel" --sequence.seed="$seed") || status=$?
    if [ "$status" -ne 0 ]; then
      why=""; [ "$status" -eq 124 ] && why=" did not finish within ${limit}s"
      echo "FAILED: $f on run $i of $runs, seed $seed$why (PROPS_SEED=$props; passed $((i - 1)) before it) - replay: cd packages/$pkg && PROPS_SEED=$props npx vitest run $rel --sequence.seed=$seed" >&2
      echo "A hanging, flaky or order-dependent test needs its cause found, not a rerun." >&2
      exit 1
    fi
    took=$((SECONDS - started)); [ "$took" -gt "$longest" ] && longest=$took
  done
done
echo "All ${#files[@]} changed test file(s) passed $runs times each."
