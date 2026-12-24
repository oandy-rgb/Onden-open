#!/usr/bin/env bash
# scripts/ci/mergeGate.sh against a fake `gh` and a throwaway git repository: each way it must refuse is shown to refuse,
# and the one good case is shown to pass. Run by the guard lane (scripts/guard-lane.sh).
#   bash scripts/merge-gate-selftest.sh
set -uo pipefail
here=$(cd "$(dirname "$0")/.." && pwd)
work=$(mktemp -d) || exit 1
trap 'rm -rf "$work"' EXIT
export GIT_AUTHOR_NAME=t GIT_AUTHOR_EMAIL=t@t GIT_COMMITTER_NAME=t GIT_COMMITTER_EMAIL=t@t GIT_CONFIG_GLOBAL=/dev/null

# origin: main, and one PR whose head is pull/7/head.
git init -q --bare "$work/origin.git"
git init -q -b main "$work/repo" && cd "$work/repo" || exit 1
mkdir -p scripts/ci && cp "$here/scripts/ci/mergeGate.sh" "$here/scripts/ci/greenRunLib.sh" "$here/scripts/ci/knownRedGate.mjs" "$here/scripts/ci/knownRedLib.mjs" \
  "$here/scripts/ci/mustFixLib.mjs" "$here/scripts/ci/mainsOwnLib.mjs" "$here/scripts/ci/guardTiers.json" "$here/scripts/ci/must-fix-on-main.json" scripts/ci/ \
  && cp "$here/scripts/ratchetLib.mjs" "$here/scripts/uiChangeLib.mjs" "$here/scripts/prLines.mjs" "$here/scripts/changesLib.mjs" scripts/
echo '{ "entries": [] }' > scripts/ci/known-red-on-main.json
echo a > a.txt && git add -A && git commit -qm base
git remote add origin "$work/origin.git" && git push -q origin main
git checkout -qb pr && echo b > b.txt && git add b.txt && git commit -qm pr
head=$(git rev-parse HEAD); git push -q origin "HEAD:refs/pull/7/head"
git checkout -qb train main && git merge -q --no-edit pr && tested=$(git rev-parse HEAD)
git checkout -q main

# The fake gh answers from files the cases write; --jq is ignored (the answers are already what the filter would give).
mkdir -p "$work/bin"
cat > "$work/bin/gh" <<'EOF'
#!/usr/bin/env bash
d=$FAKE_GH
case "$*" in
  # The MUST-FIX ledger's issues (scripts/ci/knownRedGate.mjs ledger): opened, commented on and closed; each call is recorded.
  "api --method POST repos/"*"/issues -f"*) echo "open" >> "$d/issues"; echo "https://github.com/oandy-rgb/Onden/issues/$((900 + $(wc -l < "$d/issues")))" ;;
  "api --method POST repos/"*"/comments"*) echo "comment" >> "$d/issues" ;;
  "api --method PATCH repos/"*) echo "close $(printf '%s\n' "$*" | awk '{print $4}')" >> "$d/issues" ;;
  # The guard lane's tiers verdict (artifact 21, guard-lane-tiers), unless a case removed it.
  *"artifacts?per_page=100&name=guard-lane-tiers"*) cat "$d/laneart" 2>/dev/null || true ;;
  *"actions/artifacts/21/zip"*) cat "$d/lane.zip" ;;
  # The replays on the merge base (artifact 31, mains-own), when a case made them.
  *"artifacts?per_page=100&name=mains-own"*) [ ! -f "$d/proof.zip" ] || echo 31 ;;
  *"actions/artifacts/31/zip"*) cat "$d/proof.zip" ;;
  # Open PRs: PR 7 alone unless a case wrote the list (number and head per line). One page; the second is empty.
  *"pulls?state=open&per_page=100&page=1 "*) if [ -f "$d/open" ]; then cat "$d/open"; else echo "7 $(cat "$d/head")"; fi ;;
  *"pulls?state=open"*) ;;
  # PR 5 is the lower one of a stack, in the cases that write head5.
  "pr view 5 "*"isDraft"*) echo false ;;
  "pr view 5 "*"headRefOid,state"*) echo "$(cat "$d/head5") main" ;;
  *"issues/5/comments"*) cat "$d/comment" ;;
  *"actions/workflows/ci.yml/runs"*"select(.head_commit.message"*) cat "$d/ptree" ;;
  *"actions/workflows/ci.yml/runs"*) echo "1 abc $(cat "$d/ptree")" ;;
  "api repos/"*"actions/runs/1 --jq .head_sha") echo pub ;;
  # The jobs with their steps (the known-red judgement) before the tab list (greenRunLib.sh).
  *"actions/runs/1/jobs?per_page=100&filter=latest"*) cat "$d/jobsjson" ;;
  *"actions/runs/1/jobs"*) cat "$d/jobs" ;;
  *"actions/runs/1/artifacts"*) cat "$d/artifacts" 2>/dev/null || true ;;
  *"actions/artifacts/"*"/zip"*) cat "$d/artifact.zip" ;;
  "pr view 7 "*"isDraft"*) cat "$d/draft" ;;
  "pr view 7 "*"createdAt"*) cat "$d/created" ;;
  "pr view 7 "*"headRefOid,state"*) echo "$(cat "$d/head") $(cat "$d/base")" ;;
  *"issues/7/comments"*) cat "$d/comment" ;;
  # A merge really merges on the fake origin (the gate runs from the repository): PR 7 is pull/7/head, any other one the branch
  # the last `pr create` named.
  "pr merge"*) echo merged >> "$d/merges"
    n=$(printf '%s\n' "$*" | awk '{print $3}'); ref=refs/pull/7/head; [ "$n" = 7 ] || ref="refs/heads/$(cat "$d/created")"
    git fetch -q origin main "+$ref:refs/fake/merging" && t=$(git merge-tree --write-tree origin/main refs/fake/merging) \
      && git push -q origin "$(git commit-tree "$t" -p origin/main -p refs/fake/merging -m "merge $n"):refs/heads/main" ;;
  "pr create"*) prev=; for a; do [ "$prev" = --head ] && echo "$a" > "$d/created"; prev=$a; done; echo "https://github.com/x/y/pull/8" ;;
  *) echo "fake gh: unexpected: $*" >&2; exit 1 ;;
esac
EOF
chmod +x "$work/bin/gh"
export PATH="$work/bin:$PATH" FAKE_GH="$work/gh"
mkdir -p "$FAKE_GH"
green() {
  { printf '%s\n' "Guard lane" "Pairing and relay — typecheck · unit" "Backend — lint · typecheck · PGlite"
    for n in $(seq 1 4); do echo "Backend — lint · typecheck · unit ($n/4)"; done
    for n in $(seq 1 12); do echo "Backend — real Postgres ($n/12)"; done
    printf '%s\n' "Frontend — lint · typecheck · unit · build" "Three-host parity" "Critical-path E2E" "Lean model (changed formal/ or merge core)" "Repeat changed tests (5 runs, random seeds)" "Eg-walker compare — official implementations"
  } | while IFS= read -r j; do printf 'success\t%s\n' "$j"; done
}
reset_base() {
  echo tree1 > "$FAKE_GH/ptree"; green > "$FAKE_GH/jobs"; echo "$head" > "$FAKE_GH/head"; echo false > "$FAKE_GH/draft"; echo main > "$FAKE_GH/base"
  rm -f "$FAKE_GH/artifacts" "$FAKE_GH/artifact.zip" "$FAKE_GH/issues" "$FAKE_GH/proof.zip"; jobsjson > "$FAKE_GH/jobsjson"
  printf '審查結論：可合併\n已知缺口：無\n' > "$FAKE_GH/comment"
  echo 2026-12-10T08:00:00Z > "$FAKE_GH/created"
  echo 21 > "$FAKE_GH/laneart"; lanezip '[]'
}
# lanezip <mustFix JSON array>: the guard lane's verdict in the run (scripts/ci/guardTiers.mjs lane writes guard-lane.json).
lanezip() {
  local d; d=$(mktemp -d); printf '{ "block": [], "mustFix": %s }\n' "$1" > "$d/guard-lane.json"
  (cd "$d" && zip -q lane.zip guard-lane.json) && mv "$d/lane.zip" "$FAKE_GH/lane.zip" && rm -rf "$d"
}
reset() { reset_base; }
# The same jobs as GitHub's jobs answer with steps (the known-red judgement reads it): `jobs` turned into JSON, each red job
# given the failed step a case names in `failedstep` (none: the job is red with no step named).
jobsjson() {
  node -e 'const [jobs, step] = process.argv.slice(1); console.log(JSON.stringify({ jobs: jobs.split("\n").filter(Boolean).map((l) => {
    const [conclusion, name] = l.split("\t"); const kept = name.startsWith("Is each red") ? [{ name: "Keep the verdicts", conclusion: process.env.KEPT || "success" }] : [];
    return { name, conclusion, steps: conclusion === "failure" && step ? [{ name: step, conclusion: "failure" }] : kept }; }) }))' \
    "$(cat "$FAKE_GH/jobs")" "$(cat "$FAKE_GH/failedstep" 2>/dev/null)"
}
failures=0
expect() { # expect <pass|refuse> <what> <words the refusal must say, or the output of a pass>
  local want=$1 what=$2 words=${3:-} out code
  # shellcheck disable=SC2086 # PRS is a list of PR numbers
  out=$(bash scripts/ci/mergeGate.sh "$tested" ${PRS:-7} 2>&1); code=$?
  if [ "$want" = pass ] && [ $code -eq 0 ] && { [ -z "$words" ] || printf '%s' "$out" | grep -q "$words"; }; then echo "ok   $what"; return; fi
  if [ "$want" = refuse ] && [ $code -eq 1 ] && printf '%s' "$out" | grep -q "$words"; then echo "ok   $what"; return; fi
  echo "FAIL $what (exit $code)"; printf '%s\n' "$out" | sed 's/^/     /'; failures=$((failures + 1))
}

reset; expect pass "tested, green, head unchanged, review says merge with no gap"
reset; : > "$FAKE_GH/ptree"; expect refuse "the tested commit never reached the public CI" "沒有跑過"
reset; sed -i '1s/^success/failure/' "$FAKE_GH/jobs"; expect refuse "a required job is red" "全綠"
# The run lists 11 of the 12 real-Postgres shards (a shard that never started, or was dropped from the matrix): the count of required jobs is
# 24, not 25, so the run is not green, and the known-red judgement refuses it too (it never sees the missing shard's failures).
reset; sed -i '/Backend — real Postgres (12\/12)/d' "$FAKE_GH/jobs"; jobsjson > "$FAKE_GH/jobsjson"
  expect refuse "one of the 12 real-Postgres shards is missing from the run: not green, not let through" "必跑工作有 24 個，應該是 25 個"
reset; sed -i '/unit (4\/4)/d' "$FAKE_GH/jobs"; jobsjson > "$FAKE_GH/jobsjson"
  expect refuse "one of the 4 backend unit shards is missing from the run: not green, not let through" "必跑工作有 24 個，應該是 25 個"
reset; sed -i 's/^success\(\tBackend — lint · typecheck · unit (3\/4)\)/failure\1/' "$FAKE_GH/jobs"; jobsjson > "$FAKE_GH/jobsjson"
  grep -q '^failure' "$FAKE_GH/jobs" || { echo "FAIL the red-shard case did not turn a shard red"; failures=$((failures + 1)); }
  expect refuse "one of the backend unit shards is red" "全綠"
# A run from before the unit shards: one backend job, 21 required jobs, not 25.
reset; green | sed '/unit (/d' > "$FAKE_GH/jobs"; jobsjson > "$FAKE_GH/jobsjson"
  expect refuse "a run of the unsplit workflow is not a green run of the split one" "必跑工作有 21 個，應該是 25 個"
# The other way round: a gate from before the unit shards (WANT 20, the same pattern) judging a new run with one unit shard red.
# All five backend names match its `Backend — lint`, so it counts 25 and refuses; it never passes the run by not seeing the shard.
reset; sed -i 's/^success\(\tBackend — lint · typecheck · unit (3\/4)\)/failure\1/' "$FAKE_GH/jobs"; jobsjson > "$FAKE_GH/jobsjson"
  cp scripts/ci/greenRunLib.sh "$work/lib.bak" && sed -i 's/^GREEN_RUN_WANT=25/GREEN_RUN_WANT=20/' scripts/ci/greenRunLib.sh
  expect refuse "an older gate (20 required jobs) refuses a run of the split workflow with a red unit shard" "必跑工作有 25 個，應該是 20 個"
  cp "$work/lib.bak" scripts/ci/greenRunLib.sh
# A run of the four-shard days (the names ci.yml had before): 12 required jobs, not 25.
reset; { printf 'success\t%s\n' "Guard lane" "Pairing and relay — typecheck · unit" "Backend — lint · typecheck · unit" "Backend — real Postgres (1/4)" "Backend — real Postgres (2/4)" \
  "Backend — real Postgres (3/4)" "Backend — real Postgres (4/4)" "Frontend — lint · typecheck · unit · build" "Three-host parity" "Critical-path E2E" \
  "Lean model (changed formal/ or merge core)" "Repeat changed tests (5 runs, random seeds)"; } > "$FAKE_GH/jobs"; jobsjson > "$FAKE_GH/jobsjson"
  expect refuse "a run with the four-shard job names is not a green run of the twelve-shard workflow" "必跑工作有 12 個，應該是 25 個"
reset; git checkout -q pr && echo c > c.txt && git add c.txt && git commit -qm later && git push -q origin "HEAD:refs/pull/7/head" -f
  git rev-parse HEAD > "$FAKE_GH/head"; git checkout -q main
  expect refuse "the PR got a commit after the tested push" "又推了東西"
  git push -q origin "$head:refs/pull/7/head" -f
reset; echo d > b.txt && git add b.txt && git commit -qm "main writes the PR's file differently" && git push -q origin main
  expect refuse "today's main conflicts with the PR" "衝突"
  git reset -q --hard HEAD~1 && git push -q -f origin main
reset; echo acc/other-pr > "$FAKE_GH/base"; expect refuse "the PR's base is not main (it would be merged into another branch, not main: #2272)" "不是 main"
reset; echo true > "$FAKE_GH/draft"; expect refuse "the PR is still a draft (GitHub would refuse the merge and the fallback would push)" "草稿"
reset; printf '審查結論：退回\n已知缺口：無\n' > "$FAKE_GH/comment"; expect refuse "the review says send back" "退回"
reset; printf '審查結論：可合併\n已知缺口：舊資料沒有回填\n' > "$FAKE_GH/comment"; expect refuse "a known gap without the owner's approval" "已知缺口"
reset; printf '審查結論：可合併\n已知缺口：舊資料沒有回填（擁有者放行：https://github.com/x/y/pull/7#issuecomment-1）\n' > "$FAKE_GH/comment"
  expect pass "a known gap the owner approved"
reset; : > "$FAKE_GH/comment"; expect refuse "no review verdict at all" "審查結論"
reset; echo e > a.txt && git commit -qam "main moves on another file" && git push -q origin main
  expect pass "main moved on a file the PR does not touch"
  git reset -q --hard HEAD~1 && git push -q -f origin main
reset; git checkout -qb side main && echo s > s.txt && git add s.txt && git commit -qm side && git checkout -q main \
  && git merge -q --no-ff --no-commit side >/dev/null 2>&1 && echo m > m.txt && git add m.txt && git commit -qm "a merge that also changes a file of its own" && git push -q origin main
  expect pass "main moved through a merge commit that changes a file itself (not only through its branch's commits)"
  git reset -q --hard HEAD~1 && git push -q -f origin main && git branch -qD side
reset; printf 'one\n2\n3\n4\n5\nsix\n' > shared.txt && git add shared.txt && git commit -qm "a file with room" && git push -q origin main \
  && git checkout -q pr && git merge -q main >/dev/null 2>&1 && sed -i '1s/.*/ONE/' shared.txt && git commit -qam "the PR changes line 1" && git push -q -f origin "HEAD:refs/pull/7/head" \
  && git rev-parse HEAD > "$FAKE_GH/head" && git checkout -q -B train pr && t2=$(git rev-parse HEAD) && git checkout -q main \
  && sed -i '6s/.*/SIX/' shared.txt && git commit -qam "main changes line 6 of the same file" && git push -q origin main
  saved=$tested; tested=$t2
  expect refuse "main and the PR both changed one file without a conflict: the merged file was never tested" "不一樣"
  tested=$saved; git reset -q --hard HEAD~2 && git push -q -f origin main && git push -q -f origin "$head:refs/pull/7/head"
# Check 2b: a PR branch carrying commits that are not its own. Pushed from a train branch, the PR held the whole train; check 3
# could not see it (the tested tree has the same commits). Both refusals come before anything is merged.
reset; git checkout -q -B foreign pr && echo t > t.txt && git add t.txt && git commit -qm "train: #5 #7" \
  && git push -q -f origin "HEAD:refs/pull/7/head" && git rev-parse HEAD > "$FAKE_GH/head" \
  && git checkout -q -B train4 main && git merge -q --no-ff --no-edit foreign && t4=$(git rev-parse HEAD) && git checkout -q main
  saved=$tested; tested=$t4
  expect refuse "the PR carries a commit of a merge train" "夾帶了 merge train"
  tested=$saved; git push -q -f origin "$head:refs/pull/7/head"
# A long branch with the train commit near the top: `grep -m1` stopping early must not let `git log` die of SIGPIPE under
# pipefail and so pass the train. 600 commits make the log far larger than a pipe buffer.
reset; git checkout -q -B foreign2 pr && c=$(git rev-parse HEAD) && tree=$(git rev-parse "HEAD^{tree}") \
  && for k in $(seq 600); do c=$(git commit-tree "$tree" -p "$c" -m "an ordinary commit number $k with a long enough subject line"); done \
  && git reset -q --hard "$c" && echo t > t.txt && git add t.txt && git commit -qm "train: #5 #7" && echo u > u.txt && git add u.txt \
  && git commit -qm "one more commit on top" && git push -q -f origin "HEAD:refs/pull/7/head" && git rev-parse HEAD > "$FAKE_GH/head" \
  && git checkout -q -B train6 main && git merge -q --no-ff --no-edit foreign2 && t6=$(git rev-parse HEAD) && git checkout -q main
  saved=$tested; tested=$t6
  expect refuse "a long PR branch with a merge train commit near the top" "夾帶了 merge train"
  tested=$saved; git push -q -f origin "$head:refs/pull/7/head"
# PR 7 is built on PR 5 (both open). Alone, or with #5 after it, #7 carries #5's commit; with #5 first in the list it is a stack.
reset; git checkout -q -B p5 main && echo five > five.txt && git add five.txt && git commit -qm "pr 5" && git push -q -f origin "HEAD:refs/pull/5/head" \
  && git rev-parse HEAD > "$FAKE_GH/head5" && git checkout -q -B p7 p5 && echo seven > seven.txt && git add seven.txt && git commit -qm "pr 7" \
  && git push -q -f origin "HEAD:refs/pull/7/head" && git rev-parse HEAD > "$FAKE_GH/head" \
  && printf '5 %s\n7 %s\n' "$(cat "$FAKE_GH/head5")" "$(cat "$FAKE_GH/head")" > "$FAKE_GH/open" \
  && git checkout -q -B train5 main && git merge -q --no-ff --no-edit p7 && t5=$(git rev-parse HEAD) && git checkout -q main
  saved=$tested; tested=$t5
  PRS=7 expect refuse "the PR carries the commit of another open PR that is not in the list" "夾帶了 #5"
  PRS="7 5" expect refuse "a stacked PR listed before the PR it is built on" "夾帶了 #5"
  PRS="5 7" expect pass "stacked PRs, both in the list, the lower one first"
  tested=$saved; rm -f "$FAKE_GH/open" "$FAKE_GH/head5"; git push -q -f origin "$head:refs/pull/7/head" && git push -q origin ":refs/pull/5/head"
# Check 4b: a PR that changes what the app draws (scripts/uiChangeLib.mjs). The tested run's 「Screens — before/after」 job must be green
# and the newest comment with a 「畫面已看：」 line must say 通過 for each point (owner 2026-12-09).
reset; git checkout -q -B ui main && mkdir -p packages/frontend/src/components && echo 'export const A = () => <b>新</b>;' > packages/frontend/src/components/A.tsx \
  && git add -A && git commit -qm "a UI change" && git push -q -f origin "HEAD:refs/pull/7/head" && uih=$(git rev-parse HEAD) \
  && git checkout -q -B trainui main && git merge -q --no-ff --no-edit ui && tui=$(git rev-parse HEAD) && git checkout -q main
  saved=$tested; tested=$tui
  screens_green() { printf 'success\tScreens — before/after\n' >> "$FAKE_GH/jobs"; }
  reset() { reset_base; echo "$uih" > "$FAKE_GH/head"; }
  reset; screens_green
  expect refuse "(d) a UI change, before/after green, but nobody wrote 畫面已看" "畫面已看"
  reset; screens_green; printf '審查結論：可合併\n已知缺口：無\n畫面已看：\n- 手機 390 搜尋結果：通過\n- 桌面 1440 點結果打開筆記：不通過，標題被蓋住\n' > "$FAKE_GH/comment"
  expect refuse "a UI change whose 畫面已看 has a point that did not pass" "不通過"
  reset; printf '審查結論：可合併\n已知缺口：無\n畫面已看：\n- 手機 390：通過\n- 桌面 1440：通過\n' > "$FAKE_GH/comment"
  expect refuse "a UI change whose run has no green before/after job" "Screens — before/after"
  reset; screens_green; printf '審查結論：可合併\n已知缺口：無\n畫面已看：\n- 手機 390：通過\n- 桌面 1440：通過\n' > "$FAKE_GH/comment"
  expect pass "a UI change, before/after green, every 畫面已看 point passed" "ok 4b"
  reset; echo 2026-12-01T08:00:00Z > "$FAKE_GH/created"
  expect pass "a UI change in a PR opened before the rule (not asked to go back)"
  tested=$saved; git push -q -f origin "$head:refs/pull/7/head"; reset() { reset_base; }
# --merge: the PR goes in, then the train's regenerated catalog reaches main as one more PR (check 5). Each PR carries its own
# catalog, so without check 5 main keeps the PR's copy (2026-11-23: main's guard lane red on a stale catalog).
reset; mkdir -p docs/agents && echo v0 > docs/agents/entrypoints-catalog.md && git add -A && git commit -qm catalog && git push -q origin main \
  && git checkout -q -B pr2 main && echo g > g.txt && echo v-pr > docs/agents/entrypoints-catalog.md && git add -A && git commit -qm pr2 \
  && git push -q -f origin "HEAD:refs/pull/7/head" && git rev-parse HEAD > "$FAKE_GH/head" \
  && git checkout -q -B train2 main && git merge -q --no-edit pr2 && echo v-train > docs/agents/entrypoints-catalog.md && git commit -qam regen \
  && t3=$(git rev-parse HEAD) && git checkout -q main
  out=$(bash scripts/ci/mergeGate.sh --merge "$t3" 7 2>&1); code=$?; git fetch -q origin main
  if [ $code -eq 0 ] && [ "$(git show origin/main:g.txt)" = g ] && [ "$(git show origin/main:docs/agents/entrypoints-catalog.md)" = v-train ] \
    && printf '%s' "$out" | grep -q "ok 5"; then echo "ok   --merge brings the train's regenerated catalog to main after the PR"
  else echo "FAIL --merge brings the train's regenerated catalog to main after the PR (exit $code)"; printf '%s\n' "$out" | sed 's/^/     /'; failures=$((failures + 1)); fi
# The known-red list (scripts/ci/known-red-on-main.json; the judgement is scripts/ci/knownRedGate.mjs). trainL's shape (public run
# 46929062659): real Postgres shard 4 red only in localDayAgreement, listed under #2286; the train (#2292, #2294) changed ci.yml, a
# sync test helper and the deploy log, none of them in that test's import closure. Each refusal below changes one thing of it.
T=packages/backend/src/test/properties/localDayAgreement.property.integration.test.ts
ID="$T > calendar day: SQL = JS = frontend > S1"
SIG="expected \\\\{ sqlDay: '2027-03-1\\\\d'"
day() { node -e 'console.log(new Date(Date.now() + 8 * 36e5 + Number(process.argv[1]) * 864e5).toISOString().slice(0, 10))' -- "$1"; } # day <days from today in Taipei, as the gate counts>
writelist() { # writelist <until> [test id]
  printf '{ "entries": [{ "test": "%s", "jobs": ["Backend — real Postgres"], "issue": "https://github.com/oandy-rgb/Onden/issues/2286", "area": [], "signature": "%s", "evidence": "https://github.com/oandy-rgb/Onden-open/actions/runs/46841169509", "added": "%s", "until": "%s" }] }\n' \
    "${2:-$ID}" "$SIG" "$(day -1)" "$1" > scripts/ci/known-red-on-main.json
}
redrun() { # redrun <failing test id> <failure message>: shard 4 red in its suite step, with that one failed test in its results
  sed -i 's/^success\tBackend — real Postgres (4\/12)$/failure\tBackend — real Postgres (4\/12)/' "$FAKE_GH/jobs"
  echo "Suite on real Postgres (shard 4 of 12)" > "$FAKE_GH/failedstep"; jobsjson > "$FAKE_GH/jobsjson"
  local id=$1 file=${1%% > *} rest=${1#* > } d; d=$(mktemp -d)
  node -e 'const [id, file, rest, msg] = process.argv.slice(1); const titles = rest.split(" > ");
    console.log(JSON.stringify({ numFailedTestSuites: titles.length, testResults: [{ name: "/home/runner/work/Onden-open/Onden-open/" + file, message: "",
      assertionResults: [{ ancestorTitles: titles.slice(0, -1), title: titles.at(-1), status: "failed", failureMessages: [msg] }] }],
      onden: { reason: "failed", unhandledErrors: 0, unexpectedSkips: 0 } }))' "$id" "$file" "$rest" "$2" > "$d/backend-postgres.json"
  (cd "$d" && zip -q artifact.zip backend-postgres.json) && mv "$d/artifact.zip" "$FAKE_GH/artifact.zip" && rm -rf "$d"
  echo "11 test-results-backend-postgres-4" > "$FAKE_GH/artifacts"
}
git fetch -q origin main && git checkout -q main && git reset -q --hard origin/main && pre=$(git rev-parse HEAD)
MSG="AssertionError: expected { sqlDay: '2027-03-14', jsDay: '2027-03-13' } to deeply equal { sqlDay: '2027-03-13' }"
mkdir -p packages/backend/src/test/properties && echo '{}' > packages/backend/package.json \
  && echo 'import { localDayId } from "../../localDay.js";' > "$T" && echo 'export const localDayId = 1;' > packages/backend/src/localDay.ts \
  && writelist "$(day 5)" && git add -A && git commit -qm "a test red on main, on the list" && git push -q origin main
  mainkr=$(git rev-parse HEAD)
trainl() { # trainl <extra file the PR changes, or nothing>: PR 7 in trainL's shape, then the train; sets $tested
  git checkout -q -B kr7 "$mainkr" && mkdir -p .github/workflows packages/backend/src/test/helpers/stampedSim docs \
    && echo ci > .github/workflows/ci.yml && echo sim > packages/backend/src/test/helpers/stampedSim/tree.ts && echo row > docs/deploy-log.md \
    && { [ -z "${1:-}" ] || echo changed >> "$1"; } && git add -A && git commit -qm "pr 7 in trainL's shape" \
    && git push -q -f origin "HEAD:refs/pull/7/head" && git rev-parse HEAD > "$FAKE_GH/head" \
    && git checkout -q -B krtrain "$mainkr" && git merge -q --no-ff --no-edit kr7 && tested=$(git rev-parse HEAD) && git checkout -q main
}
saved=$tested
reset; trainl; redrun "$ID" "$MSG"
  expect pass "trainL: the only red is a listed test with its signature, and the train touches none of its area" "靠清單放行：.*issues/2286"
reset; trainl; redrun "$T > calendar day: SQL = JS = frontend > S2" "$MSG"
  expect refuse "a red test that is not on the list" "不在 main 已知紅清單上"
reset; trainl packages/backend/src/localDay.ts; redrun "$ID" "$MSG"
  expect refuse "a listed red, but the train changes a file in the test's import closure" "改到 .* 的範圍"
reset; trainl; redrun "$ID" "TypeError: Cannot read properties of undefined (reading 'rows')"
  expect refuse "a listed red that fails another way than its signature" "signature 不同"
reset; trainl; redrun "$ID" "$MSG"; rm "$FAKE_GH/artifacts"
  expect refuse "a listed red, but the job's per-test results are missing" "沒有逐則結果"
reset; trainl; sed -i 's/^success\tFrontend — lint · typecheck · unit · build$/failure\tFrontend — lint · typecheck · unit · build/' "$FAKE_GH/jobs"
  echo Build > "$FAKE_GH/failedstep"; jobsjson > "$FAKE_GH/jobsjson"
  expect refuse "a red job whose failed step is not a test (the build): no per-test results" "不是測試步驟"
reset; trainl; sed -i 's/^success\tBackend — real Postgres (2\/12)$/timed_out\tBackend — real Postgres (2\/12)/' "$FAKE_GH/jobs"; jobsjson > "$FAKE_GH/jobsjson"
  expect refuse "a required job that timed out" "timed_out"
git checkout -q main && writelist "$(day -2)" && git commit -qam "the entry is past its term" && git push -q origin main && mainkr=$(git rev-parse HEAD)
reset; trainl
  expect refuse "an expired entry stops every train, even a green one" "到期"
tested=$saved; rm -f "$FAKE_GH/failedstep"; git checkout -q main && git reset -q --hard "$pre" && git push -q -f origin main && git push -q -f origin "$head:refs/pull/7/head"
# 「Is every red main's own?」 (scripts/ci/mainsOwnLib.mjs): a random-seed test red on main, not on the list, replayed by CI on the
# merge base. Switched off the gate says what it would accept and refuses; switched on it merges and writes the red into the list.
P=packages/backend/src/test/receivedDerivation.integration.test.ts
PID="$P > received > derives"
PMSG=$'AssertionError: expected 3 to equal 4\n    at /home/runner/work/x/x/packages/backend/src/test/receivedDerivation.integration.test.ts:12:5'
git checkout -q main && git reset -q --hard "$pre" && mkdir -p packages/backend/src/test && echo '{}' > packages/backend/package.json \
  && echo 'import { x } from "../x.js";' > "$P" && echo 'export const x = 1;' > packages/backend/src/x.ts && git add -A && git commit -qm "a random-seed test red on main" \
  && git push -q -f origin main && mainp=$(git rev-parse HEAD)
own_train() { # own_train [file the PR changes]: PR 7 on that main, then the train; sets $tested
  git checkout -q -- scripts/ci/mainsOwnLib.mjs && git checkout -q -B own7 "$mainp" && echo n > n.txt && { [ -z "${1:-}" ] || echo "// changed" >> "$1"; } && git add -A && git commit -qm "pr 7" \
    && git push -q -f origin "HEAD:refs/pull/7/head" && git rev-parse HEAD > "$FAKE_GH/head" \
    && git checkout -q -B owntrain "$mainp" && git merge -q --no-ff --no-edit own7 && tested=$(git rev-parse HEAD) && git checkout -q main
  [ "$on" = false ] || switch_on
}
own_red() { # own_red <message of the two replays> [replayed status]
  [ "${3:-success}" = none ] || printf '%s\tIs each red main'\''s own? — replay on the merge base\n' "${3:-success}" >> "$FAKE_GH/jobs"
  redrun "$PID" "$PMSG"
  local d; d=$(mktemp -d)
  (cd "$d" && unzip -q "$FAKE_GH/artifact.zip" && node -e 'const fs = require("fs"); const r = JSON.parse(fs.readFileSync("backend-postgres.json"));
    Object.assign(r.onden, { runId: "1", sha: process.env.FORGED || "pub", seeds: { props: 1750571127, order: 7 }, db: "pglite" }); fs.writeFileSync("backend-postgres.json", JSON.stringify(r))' \
    && zip -q again.zip backend-postgres.json) && mv "$d/again.zip" "$FAKE_GH/artifact.zip"
  node -e 'const [test, msg, status, base] = process.argv.slice(1); const run = { status, broken: false, messages: status === "failed" ? [msg] : [] };
    console.log(JSON.stringify({ runId: "1", sha: process.env.FORGED || "pub", base: { sha: "publicbase", subject: "同步：私人庫 " + base.slice(0, 9) + "（origin/main）" },
      reds: [{ job: "Backend — real Postgres (4/12)", test, seed: 1750571127, order: 7, db: "pglite", testFileSame: true, runs: [run, run] }] }))' \
    "$PID" "$1" "${2:-failed}" "$mainp" > "$d/mains-own.json"
  (cd "$d" && zip -q proof.zip mains-own.json) && mv "$d/proof.zip" "$FAKE_GH/proof.zip" && rm -rf "$d"
}
switch_on() { sed -i 's/^export const MAINS_OWN_ACCEPTS = false;/export const MAINS_OWN_ACCEPTS = true;/' scripts/ci/mainsOwnLib.mjs; }
# The switch is a tracked file: the cases flip it in the work tree only, after the train's commits are made.
saved=$tested; on=false
reset; own_train; own_red "$PMSG"
  expect refuse "(f) switched off: a red that main has too is still refused, and the gate says it would accept it" "會放行：$P"
on=true
reset; own_train; own_red "$PMSG"
  expect pass "(f) switched on: the red main has too is let through" "main 自己的紅，放行"
reset; own_train; own_red "$PMSG"; rm "$FAKE_GH/proof.zip"
  expect refuse "(f) switched on, no replay proof in the run" "沒有重放證明"
reset; own_train; own_red "$PMSG" failed failure
  expect refuse "(f) switched on, a proof whose job did not end green (someone else's artifact of that name)" "沒有重放證明"
reset; own_train; KEPT=skipped own_red "$PMSG"
  expect refuse "(f) switched on, the replay job uploaded nothing: an artifact of that name is someone else's" "沒有重放證明"
reset; own_train; FORGED=other own_red "$PMSG"
  expect refuse "(f) switched on, results and proof agree on a commit that is not the run's head (the symlink forgery)" "同一個 commit"
reset; own_train scripts/ci/mustFixLib.mjs; own_red "$PMSG"
  expect refuse "(f) switched on, the batch changes a script the replay program imports" "CI、守門規則或測試輔助檔"
reset; own_train; own_red "$PMSG" passed
  expect refuse "(f) switched on, main is green on replay" "main is green"
reset; own_train; own_red "TypeError: x is not a function"
  expect refuse "(f) switched on, main is red another way" "cannot tell"
reset; own_train packages/backend/src/x.ts; own_red "$PMSG"
  expect refuse "(f) switched on, but the batch touches the test's area" "改到它的範圍"
reset; own_train "$P"; own_red "$PMSG"
  expect refuse "(f) switched on, but the test file differs from main's" "不一樣"
reset; own_train; own_red "$PMSG"
  out=$(bash scripts/ci/mergeGate.sh --merge "$tested" 7 2>&1); code=$?; git fetch -q origin main
  if [ $code -eq 0 ] && printf '%s' "$out" | grep -q "ok 7" && grep -q '^open' "$FAKE_GH/issues" 2>/dev/null \
    && git show origin/main:scripts/ci/known-red-on-main.json | grep -q 'PROPS_SEED=1750571127' && git show origin/main:scripts/ci/known-red-on-main.json | grep -q 'actions/runs/1 '; then
    echo "ok   (f) --merge writes the let-through red into main's known-red list, with seed, run link and issue"
  else echo "FAIL (f) --merge writes the let-through red into main's known-red list (exit $code)"; printf '%s\n' "$out" | sed 's/^/     /'; failures=$((failures + 1)); fi
on=false; git checkout -q -- scripts/ci/mainsOwnLib.mjs
tested=$saved; rm -f "$FAKE_GH/failedstep" "$FAKE_GH/proof.zip"; git checkout -q main && git reset -q --hard "$pre" && git push -q -f origin main && git push -q -f origin "$head:refs/pull/7/head"
# The two tiers (owner 2026-12-10; scripts/ci/guardTiers.json, scripts/ci/mustFixLib.mjs). The PR is PR 7 as at the start (b.txt).
LEDGER=scripts/ci/must-fix-on-main.json
FE="Frontend — lint · typecheck · unit · build"
DUP=packages/frontend/src/test/guards/dup.guard.test.ts
redjob() { # redjob <failed step> [<test file> <message>]: the frontend job red in that step; a test step gets one failed test of that file
  sed -i "s/^success\t$FE\$/failure\t$FE/" "$FAKE_GH/jobs"
  echo "$1" > "$FAKE_GH/failedstep"; jobsjson > "$FAKE_GH/jobsjson"
  [ -n "${2:-}" ] || return 0
  local d; d=$(mktemp -d)
  node -e 'const [file, msg] = process.argv.slice(1);
    console.log(JSON.stringify({ numFailedTestSuites: 1, testResults: [{ name: "/home/runner/work/Onden-open/Onden-open/" + file, message: "",
      assertionResults: [{ ancestorTitles: ["guard"], title: "holds", status: "failed", failureMessages: [msg] }] }],
      onden: { reason: "failed", unhandledErrors: 0, unexpectedSkips: 0 } }))' "$2" "$3" > "$d/frontend-unit.json"
  (cd "$d" && zip -q artifact.zip frontend-unit.json) && mv "$d/artifact.zip" "$FAKE_GH/artifact.zip" && rm -rf "$d"
  echo "12 test-results-frontend" > "$FAKE_GH/artifacts"
}
ledgerhas() { git fetch -q origin main && git show "origin/main:$LEDGER" | node -e 'const e = JSON.parse(require("fs").readFileSync(0, "utf8")).entries;
  process.exit(e.some((x) => x.check === process.argv[1] && (process.argv[2] === "any" || x.due === process.argv[2])) ? 0 : 1)' "$1" "${2:-any}"; }
mergecase() { # mergecase <what> <check that must be in main's ledger after, or -> <check that must not be, or ->
  local what=$1 want=$2 gone=$3 out code ok=true
  out=$(bash scripts/ci/mergeGate.sh --merge "$tested" 7 2>&1); code=$?
  [ $code -eq 0 ] && printf '%s' "$out" | grep -q "ok 6" || ok=false
  if $ok && [ "$want" != - ]; then ledgerhas "$want" "$(day 3)" && grep -q '^open' "$FAKE_GH/issues" 2>/dev/null || ok=false; fi
  if $ok && [ "$gone" != - ]; then ! ledgerhas "$gone" && grep -q '^close' "$FAKE_GH/issues" 2>/dev/null || ok=false; fi
  if $ok; then echo "ok   $what"; else echo "FAIL $what (exit $code)"; printf '%s\n' "$out" | sed 's/^/     /'; failures=$((failures + 1)); fi
  git checkout -q main && git reset -q --hard "$pre" && git push -q -f origin main && git push -q -f origin "$head:refs/pull/7/head"
}
git checkout -q main && git reset -q --hard "$pre" && git push -q -f origin main
# Earlier cases moved main (the catalog) and the local `pr` branch: the train here is PR 7's own head on today's main.
git checkout -q -B trainT "$pre" && git merge -q --no-edit "$head" && saved=$tested && tested=$(git rev-parse HEAD) && git checkout -q main
# (a) Only must-fix reds: the gate merges and the ledger gets the entry, due in 3 days, with an issue.
reset; lanezip '[{ "check": "guard lane › change notes", "detail": "沒有更新說明" }]'
  expect pass "(a) a green run whose guard lane has only a must-fix red: may merge, and says the ledger will record it" "guard lane › change notes"
  mergecase "(a) --merge: merged, and main's ledger has the must-fix red, due in 3 days, with an issue" "guard lane › change notes" -
reset; redjob "Unit tests (no database)" "$DUP" "AssertionError: 2 new duplicates"
  expect pass "(a) a CI job red only in a must-fix guard test file: may merge as a must-fix red" "$DUP"
reset; redjob "Boot bundle budget"
  expect pass "(a) a CI job red only in its must-fix step (the boot JS budget): may merge as a must-fix red" "$FE › Boot bundle budget"
# (b) A block red is refused, and so is a run without the guard lane's verdict.
reset; redjob "Unit tests (no database)" packages/frontend/src/test/i18n.test.tsx "AssertionError: expected 快速記下"
  expect refuse "(b) a red behaviour test (block): refused" "不在 main 已知紅清單上"
reset; redjob "Build"
  expect refuse "(b) a red build (block) next to the must-fix budget step: refused" "不是測試步驟"
reset; rm "$FAKE_GH/laneart"
  expect refuse "(b) a run whose guard lane uploaded no tiers verdict: refused (a must-fix red could not be recorded)" "guard-lane-tiers"
# (c) An overdue ledger entry stops every PR, green ones too; (d) the PR whose run shows it passing goes in and the entry goes.
overdue() { # overdue <check>: main's ledger holds that check, added 4 days ago, so past due
  node -e 'const [check, added, due] = process.argv.slice(1); const lib = process.argv[4];
    import(lib).then((m) => process.stdout.write(m.ledgerText([{ check, prs: [1], detail: "紅", issue: "https://github.com/oandy-rgb/Onden/issues/950", added, due }])))' \
    "$1" "$(day -4)" "$(day -1)" "$PWD/scripts/ci/mustFixLib.mjs" > "$LEDGER" && git commit -qam "an overdue ledger entry" && git push -q origin main
}
git checkout -q main && overdue "guard lane › change notes" && pre_overdue=$(git rev-parse HEAD)
  git checkout -q -B trainF "$pre_overdue" && git merge -q --no-edit "$head" && tested=$(git rev-parse HEAD) && git checkout -q main
reset; lanezip '[{ "check": "guard lane › change notes", "detail": "沒有更新說明" }]'
  expect refuse "(c) an overdue entry still red in this run: every PR refused" "停掉所有合併"
reset; lanezip '[{ "check": "guard lane › unused code", "detail": "1 個沒人用的匯出" }]'
  expect refuse "(c) an overdue entry fixed, but a new must-fix red comes with it: refused while frozen" "凍結期間不收新的"
reset
  expect pass "(d) the PR whose run shows the overdue check passing: allowed" "修好過期的帳本條目"
  pre_saved=$pre; pre=$pre_overdue
  mergecase "(d) --merge: merged, the overdue entry leaves main's ledger and its issue is closed" - "guard lane › change notes"
  pre=$pre_saved; tested=$saved; git checkout -q main && git reset -q --hard "$pre" && git push -q -f origin main
# (e) A guard nobody classified: the tiers check (guard lane step, scripts/ci/guardTiers.mjs check) is red; classified, green.
tiers=$work/tiers; git init -q --bare "$work/tiers-origin.git" && git init -q -b main "$tiers" && (
  cd "$tiers" || exit 1
  mkdir -p scripts/ci .github/workflows
  cp "$here/scripts/ci/guardTiers.mjs" "$here/scripts/ci/mustFixLib.mjs" "$here/scripts/ci/knownRedLib.mjs" "$here/scripts/ci/mainsOwnLib.mjs" "$here/scripts/ci/guardTiers.json" "$here/scripts/ci/must-fix-on-main.json" scripts/ci/
  cp "$here/scripts/ratchetLib.mjs" "$here/scripts/guard-lane.sh" scripts/ && cp "$here"/.github/workflows/*.yml .github/workflows/
  node -e 'for (const f of Object.keys(require(process.argv[1]).guardTests)) { require("fs").mkdirSync(require("path").dirname(f), { recursive: true }); require("fs").writeFileSync(f, ""); }' "$PWD/scripts/ci/guardTiers.json"
  git add -A && git commit -qm base && git remote add origin "$work/tiers-origin.git" && git push -q origin main
) || { echo "FAIL (e) could not build the tiers repository"; failures=$((failures + 1)); }
tierscase() { # tierscase <pass|refuse> <what> [words]
  local out code; out=$(cd "$tiers" && node scripts/ci/guardTiers.mjs check 2>&1); code=$?
  if { [ "$1" = pass ] && [ $code -eq 0 ]; } || { [ "$1" = refuse ] && [ $code -ne 0 ] && printf '%s' "$out" | grep -q "$3"; }; then echo "ok   $2"; return; fi
  echo "FAIL $2 (exit $code)"; printf '%s\n' "$out" | sed 's/^/     /'; failures=$((failures + 1))
}
tierscase pass "(e) every guard classified: the tiers check passes"
mkdir -p "$tiers/packages/x/src/test/guards" && : > "$tiers/packages/x/src/test/guards/brandNew.guard.test.ts"
tierscase refuse "(e) a new guard test nobody classified: the tiers check is red" "brandNew.guard.test.ts」沒有分級"
rm "$tiers/packages/x/src/test/guards/brandNew.guard.test.ts" && printf 'step "a new lane step" true\n' >> "$tiers/scripts/guard-lane.sh"
tierscase refuse "(e) a new guard lane step nobody classified: the tiers check is red" "a new lane step」沒有分級"
[ "$failures" -eq 0 ] && echo "merge gate self-test passed" || { echo "merge gate self-test: $failures case(s) wrong"; exit 1; }
