#!/usr/bin/env bash
# Merge only what the public CI passed (docs/agents/mistakes.md: 2026-11-16 「紅燈修完沒有重跑完整檢查就合併」 and
# 「審查放行了明知有缺口的修正」; 2026-11-18 「只跑自己挑的測試檔就回報『受影響的都過了』」).
#   scripts/ci/mergeGate.sh <tested-ref> <PR>...           check only
#   scripts/ci/mergeGate.sh --merge <tested-ref> <PR>...   check, then merge the PRs in the order given
# <tested-ref> is the private commit pushed to the public mirror (scripts/public-mirror/public-push.sh) and tested there:
# a merge train, or the PR's own head. It passes only when all of these hold:
#  1. a finished ci.yml run on the public mirror has the tree public-push made from <tested-ref> (its commit says
#     「同步：私人庫 <sha>」) with every required job green (scripts/ci/greenRunLib.sh, the receipt job's own judgement); or, when
#     some are red, every red is a test on the known-red list (scripts/ci/known-red-on-main.json) with the entry's failure signature,
#     the train touches none of those entries' areas, and nothing else is red (scripts/ci/knownRedGate.mjs; the receipt still
#     counts only a real green). Either way no entry of the list may have expired: an expired one stops every train;
#  2. each PR's base is main (a PR stacked on another PR's branch would be merged into that branch, not main: #2272);
#     each PR's head on GitHub is a commit <tested-ref> contains: nobody pushed after the tested push; and each PR carries only its
#     own commits: none whose subject starts with `train:`, no other open PR's head unless that PR is earlier in the list (stacked);
#  3. merging the PR heads onto today's origin/main gives <tested-ref>'s tree, apart from files only main changed since (a file
#     both sides changed must match: merged without a conflict it was still never tested) and
#     the generated files (entrypoints catalog, notices; the guard lane checks those are fresh);
#  4. each PR's newest comment with a 「審查結論：」 line says 可合併, and its 「已知缺口：」 line says 無 or names the owner's
#     approval (「擁有者放行：」 with a link to where the owner said so).
#  4b. a PR that changes what the app draws (scripts/uiChangeLib.mjs; opened from SCREENS_REQUIRED_FROM on) also has: the tested run's
#     「Screens — before/after」 job green (scripts/ci/screensGate.sh: the PR's screen scripts on main's build and its own), and a newest
#     comment with a 「畫面已看：」 line whose every point says 通過 (someone looked at the before/after pictures; one 不通過 stops it).
# Two tiers (owner 2026-12-10; scripts/ci/guardTiers.json, rules in scripts/ci/mustFixLib.mjs): a red that is a must-fix check (the
# guard lane's must-fix reds, read from its guard-lane-tiers artifact; a must-fix test file or step red in a CI job) does not stop
# check 1, it is collected. Check 1b: when an entry of the MUST-FIX ledger (scripts/ci/must-fix-on-main.json on origin/main) is past
# due, only a single PR whose run shows an overdue check passing, with no new must-fix red, may merge.
# After --merge, main's generated files are made the tested ones (check 5): one more PR, opened and merged by the gate; then the
# ledger (check 6): checks that passed leave it, new must-fix reds come in with an issue each and a due date 3 days on, as one more
# PR the gate opens and merges. The ledger grows only this way (the guard lane refuses an entry a branch adds). If check 6 fails
# after the merge, the next train's run still shows the red and records it then.
# The full-stack e2e is not a required job (it has a known-red baseline): read it before merging a train.
# Check 1 can also answer 「every red of this run is main's own」 (scripts/ci/mainsOwnLib.mjs, replays by ci.yml's mains-own job);
# it is switched off (MAINS_OWN_ACCEPTS) and then only says what it would accept. When on, check 7 writes those reds down.
# A local Claude Code hook refuses a bare `gh pr merge`, so this script is the way PRs get merged.
# When GitHub refuses a merge that git can do (it happens with mistakes.md insertions), --merge merges origin/main into the
# PR's branch, pushes, and merges again; only a merge with no conflict at all is done this way, anything else stops.
set -uo pipefail
cd "$(dirname "$0")/../.."
. scripts/ci/greenRunLib.sh
PRIVATE=oandy-rgb/Onden PUBLIC=oandy-rgb/Onden-open
GENERATED='^(docs/agents/entrypoints-catalog\.md|THIRD_PARTY_NOTICES\.md)$'
merge=false; [ "${1:-}" = --merge ] && { merge=true; shift; }
[ $# -ge 2 ] || { echo "usage: $0 [--merge] <tested-ref> <PR>..." >&2; exit 2; }
tested=$(git rev-parse --verify "$1^{commit}") || exit 2; shift
prs=("$@")
fail() { echo "不能合併：$*" >&2; exit 1; }
work=$(mktemp -d) || exit 2
trap 'rm -rf "$work"' EXIT
git fetch -q origin main || fail "拿不到 origin/main"

# The guard lane's tiers verdict of run $1 (ci.yml uploads it as guard-lane-tiers): $work/lane/guard-lane.json.
lane_verdict() {
  local id
  id=$(gh api "repos/$PUBLIC/actions/runs/$1/artifacts?per_page=100&name=guard-lane-tiers" --jq '.artifacts[0].id // empty' 2>/dev/null | head -1)
  [ -n "$id" ] || fail "run $1 的 Guard lane 沒有上傳分級結果（guard-lane-tiers）：看不出有沒有 MUST-FIX 的紅，不能合併"
  mkdir -p "$work/lane"
  { gh api "repos/$PUBLIC/actions/artifacts/$id/zip" > "$work/lane.zip" 2>/dev/null && unzip -q -o "$work/lane.zip" -d "$work/lane"; } \
    || fail "下載不到 run $1 的 Guard lane 分級結果"
  [ -f "$work/lane/guard-lane.json" ] || fail "run $1 的 Guard lane 分級結果裡沒有 guard-lane.json"
}
mustfix=$work/must-fix.json

# 1. The public run.
line="同步：私人庫 ${tested:0:9}"
ptree=$(gh api "repos/$PUBLIC/actions/workflows/ci.yml/runs?per_page=60" \
  --jq ".workflow_runs[] | select(.head_commit.message | startswith(\"$line\")) | .head_commit.tree_id" 2>/dev/null | head -1)
[ -n "$ptree" ] || fail "公開庫沒有跑過 ${tested:0:9} 這一版（先 public-push.sh 推上去跑）"
run=$(green_run_for_tree "$PUBLIC" "$ptree")
if [ -n "$run" ]; then
  echo "ok 1  公開 CI 綠：run $run（同一棵樹）"
  lane_verdict "$run"
  green=true
else
  green=false
  # Not all green: only the known-red list may let it through (docs/agents/testing.md). The newest finished run of this tree,
  # its jobs with their steps, and the per-test results its vitest jobs uploaded (test-results-*) go to the judgement.
  run=$(gh api "repos/$PUBLIC/actions/workflows/ci.yml/runs?per_page=100" \
    --jq '.workflow_runs[] | select(.status == "completed") | "\(.id) \(.head_sha) \(.head_commit.tree_id)"' 2>/dev/null | awk -v t="$ptree" '$3 == t { print $1; exit }')
  [ -n "$run" ] || fail "${tested:0:9} 在公開 CI 還沒有一次必要工作全綠的 run（還在跑，或還沒跑完）"
  gh api "repos/$PUBLIC/actions/runs/$run/jobs?per_page=100&filter=latest" > "$work/jobs.json" 2>/dev/null || fail "讀不到 run $run 的工作"
  mkdir -p "$work/results"
  arts=$(gh api "repos/$PUBLIC/actions/runs/$run/artifacts?per_page=100" \
    --jq '.artifacts[] | select(.name | startswith("test-results-")) | "\(.id) \(.name)"' 2>/dev/null) || fail "讀不到 run $run 的 artifact 清單"
  while read -r aid aname; do
    [ -n "${aid:-}" ] || continue
    { gh api "repos/$PUBLIC/actions/artifacts/$aid/zip" > "$work/$aname.zip" 2>/dev/null && unzip -q -o "$work/$aname.zip" -d "$work/results/$aname"; } \
      || fail "下載不到 run $run 的逐則結果 $aname"
  done <<< "$arts"
  lane_verdict "$run"
  # The replays on the merge base (ci.yml job mains-own), when the run made them. Missing or unreadable only means no proof.
  pid=$(gh api "repos/$PUBLIC/actions/runs/$run/artifacts?per_page=100&name=mains-own" --jq '.artifacts[0].id // empty' 2>/dev/null | head -1)
  [ -z "$pid" ] || { gh api "repos/$PUBLIC/actions/artifacts/$pid/zip" > "$work/mains-own.zip" 2>/dev/null && unzip -q -o "$work/mains-own.zip" -d "$work/mains-own"; } \
    || echo "    下載不到重放證明（mains-own），當作沒有" >&2
  psha=$(gh api "repos/$PUBLIC/actions/runs/$run" --jq .head_sha 2>/dev/null) || psha=''
  judged=$(MAINS_OWN_SHA=$psha MAINS_OWN_PROOF=$work/mains-own/mains-own.json MAINS_OWN_RUN=$run MAINS_OWN_OUT=$work/record.json GREEN_RUN_REQUIRED=$GREEN_RUN_REQUIRED GREEN_RUN_WANT=$GREEN_RUN_WANT MUST_FIX_LANE=$work/lane/guard-lane.json MUST_FIX_OUT=$mustfix \
    node scripts/ci/knownRedGate.mjs "$tested" "$work/jobs.json" "$work/results" 2>&1) \
    || fail "${tested:0:9} 在公開 CI 的 run $run 不是必要工作全綠，main 已知紅清單與 MUST-FIX 分級也不能放行：
$judged"
  echo "ok 1  公開 CI：run $run（同一棵樹）不是全綠，每一則紅都靠 main 已知紅清單或 MUST-FIX 分級放行："
  printf '%s\n' "$judged" | sed 's/^/      /'
fi
# An expired entry stops every train, green or red, until it is fixed or the owner extends it once. On a green run this call also
# writes the guard lane's must-fix reds (the run's only possible ones) to $mustfix.
if $green; then expired=$(MUST_FIX_LANE=$work/lane/guard-lane.json MUST_FIX_OUT=$mustfix node scripts/ci/knownRedGate.mjs "$tested" 2>&1)
else expired=$(node scripts/ci/knownRedGate.mjs "$tested" 2>&1); fi || fail "main 已知紅清單有到期的條目：
$expired"
[ -f "$mustfix" ] || fail "沒有算出這次 run 的 MUST-FIX 紅（$mustfix）"
reds=$(node -e 'for (const f of JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"))) console.log(`${f.check}`)' "$mustfix") || fail "讀不到 $mustfix"
[ -z "$reds" ] || { echo "    MUST-FIX 的紅（不擋合併；合併後記進 scripts/ci/must-fix-on-main.json，3 天內要修）："; printf '%s\n' "$reds" | sed 's/^/      /'; }
# 1b. The MUST-FIX ledger's freeze: an overdue entry stops every PR but one that fixes it.
frozen=$(node scripts/ci/knownRedGate.mjs freeze "$mustfix" "${prs[@]}" 2>&1) || fail "MUST-FIX 帳本凍結中：
$frozen"
echo "ok 1b $(printf '%s\n' "$frozen" | tail -1)"
printf '%s\n' "$frozen" | sed '$d' | sed 's/^/      /'

# 2. Each PR head is still what was tested.
heads=()
for n in "${prs[@]}"; do
  hb=$(gh pr view "$n" -R "$PRIVATE" --json headRefOid,state,baseRefName --jq 'select(.state == "OPEN") | "\(.headRefOid) \(.baseRefName)"') || fail "#$n 讀不到"
  [ -n "$hb" ] || fail "#$n 不是開著的 PR"
  h=${hb%% *} base_ref=${hb#* }
  # Merged into another PR's branch, the PR would be "merged" while main never gets it (#2272).
  [ "$base_ref" = main ] || fail "#$n 的 base 是 $base_ref，不是 main：閘門只把 PR 合進 main，先把 base 改成 main（疊起來的 PR 兩張都以 main 為 base、依序列出）"
  # A draft is refused by GitHub's merge; the fallback below would read that as "main must come in first" and push a merge commit,
  # which moves the head off the tested one. Refused here instead, before anything is pushed.
  [ "$(gh pr view "$n" -R "$PRIVATE" --json isDraft --jq .isDraft)" = false ] || fail "#$n 還是草稿：審查過了就先 gh pr ready $n"
  git fetch -q origin "+pull/$n/head:refs/gate/pr$n" || fail "#$n 拿不到 head"
  git merge-base --is-ancestor "$h" "$tested" || fail "#$n 的 head ${h:0:9} 不在測過的 ${tested:0:9} 裡：測完之後又推了東西，要重測"
  heads+=("$h")
done
echo "ok 2  每個 PR 的 base 都是 main，head 都是測過的那一版"

# 2b. Each PR carries only its own commits. A PR branch pushed from the wrong checkout (a train branch, another PR's branch) passes
# check 3, since the tested tree has the same commits, and would put them into main without their own review. Refused before
# anything is merged or pushed: a commit whose subject starts with `train:`, or the head of another open PR, unless that PR is
# also in this run's list and comes earlier (stacked PRs, which go in order). An older version of another PR that is not its
# current head is not seen here; the `train:` subject is what catches a whole train.
open=$(page=1; while :; do
  p=$(gh api "repos/$PRIVATE/pulls?state=open&per_page=100&page=$page" --jq '.[] | "\(.number) \(.head.sha)"') || exit 1
  [ -n "$p" ] || break; printf '%s\n' "$p"; page=$((page + 1)); done) || fail "讀不到開著的 PR 清單，無法確認有沒有夾帶別的 PR"
for i in "${!prs[@]}"; do
  n=${prs[$i]} h=${heads[$i]}
  # The log is read whole before grep: `git log | grep -m1` under pipefail fails with SIGPIPE once the log outgrows the pipe,
  # and that failure would skip the refusal.
  log=$(git log --format='%h %s' "origin/main..$h") || fail "#$n 讀不到 origin/main 之後的 commit"
  t=$(grep -m1 -E '^[0-9a-f]+ train:' <<< "$log") \
    && fail "#$n 夾帶了 merge train 的 commit（$t）：PR 分支只能有這張 PR 自己的 commit，從 origin/main 重開分支、只放自己的 commit"
  while read -r m mh; do
    [ -n "${m:-}" ] && [ "$m" != "$n" ] || continue
    git merge-base --is-ancestor "$mh" "$h" 2>/dev/null || continue
    git merge-base --is-ancestor "$mh" origin/main 2>/dev/null && continue
    earlier=false; for ((j = 0; j < i; j++)); do [ "${prs[$j]}" = "$m" ] && earlier=true; done
    $earlier || fail "#$n 夾帶了 #$m 的 commit（#$m 的 head ${mh:0:9} 在 #$n 裡）：疊起來的 PR 要兩張都在清單裡、#$m 排在前面；不是疊起來的就從 origin/main 重開分支"
  done <<< "$open"
done
echo "ok 2b 每個 PR 只帶自己的 commit（疊起來的 PR 依序都在清單裡）"

# 3. Today's main plus these heads is the tested tree.
# The files allowed to differ from the tested tree: those main changed since the tested commit's base (a merge commit's own
# changes included) that the tested commit did not change. A file both sides changed is not allowed: merged without a
# conflict, the result was still never tested. Computed once from the base, so the check after merging needs no count of
# commits and stays right when someone else merges meanwhile.
base=$(git merge-base "$tested" origin/main)
testedfiles=$(git diff --name-only "$base" "$tested")
allowed() { git diff --name-only "$base" origin/main | grep -vxF -f <(printf '%s\n' "$testedfiles" | sed '/^$/d'; echo /dev/null) || true; }
cur=$(git rev-parse origin/main)
for h in "${heads[@]}"; do
  t=$(git merge-tree --write-tree --name-only "$cur" "$h" 2>/dev/null); code=$?
  tree=$(printf '%s\n' "$t" | head -1)
  if [ $code -ne 0 ]; then
    bad=$(printf '%s\n' "$t" | sed '1d;/^$/,$d' | grep -vE "$GENERATED" || true)
    [ -z "$bad" ] || fail "和今天的 main 有衝突：$(echo $bad)"
  fi
  cur=$(git commit-tree "$tree" -p "$cur" -p "$h" -m gate)
done
mainonly=$(allowed)
odd=$(git diff --name-only "$cur" "$tested" | grep -vE "$GENERATED" | grep -vxF -f <(printf '%s\n' "$mainonly" | sed '/^$/d'; echo /dev/null) || true)
[ -z "$odd" ] || fail "今天的 main 加上這些 PR 和測過的不一樣（不是 main 自己改的檔）：$(echo $odd)"
echo "ok 3  今天的 main 加上這些 PR = 測過的那一份（main 之後自己改的檔除外）"

# 4. The review says it may merge, with no open known gap.
# newest_comment_with <PR> <label>: the body of the PR's newest comment that has a line starting with 「<label>：」 (empty when none).
newest_comment_with() {
  gh api "repos/$PRIVATE/issues/$1/comments?per_page=100" --paginate \
    --jq "[.[] | select(.body | test(\"(^|\\\\n)\\\\s*$2：\"))] | last | .body // \"\"" 2>/dev/null | tail -c 20000
}
for n in "${prs[@]}"; do
  body=$(newest_comment_with "$n" 審查結論)
  verdict=$(printf '%s\n' "$body" | grep -m1 -E '^\s*審查結論：' | sed 's/^\s*審查結論：\s*//')
  gaps=$(printf '%s\n' "$body" | grep -m1 -E '^\s*已知缺口：' | sed 's/^\s*已知缺口：\s*//')
  [ -n "$verdict" ] || fail "#$n 沒有「審查結論：」留言"
  case "$verdict" in 可合併*) ;; *) fail "#$n 的審查結論是「$verdict」" ;; esac
  [ -n "$gaps" ] || fail "#$n 的審查結論沒有「已知缺口：」那一行"
  case "$gaps" in 無*) ;; *擁有者放行：*http*) ;; *) fail "#$n 有已知缺口、沒有擁有者放行：$gaps" ;; esac
done
echo "ok 4  審查結論都是可合併，沒有未放行的已知缺口"

# 4b. A PR that changes the screens: the before/after job of the tested run is green, and someone wrote what they saw.
for i in "${!prs[@]}"; do
  n=${prs[$i]} h=${heads[$i]}
  kind=$(node scripts/uiChangeLib.mjs kind origin/main "$h" | node -e 'process.stdin.on("data", (d) => console.log(JSON.parse(d).kind))') || fail "#$n 判斷不了有沒有動到畫面"
  [ "$kind" != none ] || continue
  created=$(gh pr view "$n" -R "$PRIVATE" --json createdAt --jq .createdAt) || fail "#$n 讀不到開 PR 的時間"
  node --input-type=module -e 'import { screensRequired } from "./scripts/uiChangeLib.mjs"; process.exit(screensRequired(process.argv[1]) ? 0 : 1)' "$created" || continue
  job=$(gh api "repos/$PUBLIC/actions/runs/$run/jobs?per_page=100" --jq '.jobs[] | "\(.conclusion)\t\(.name)"' 2>/dev/null | awk -F'\t' '$2 == "Screens — before/after" { print $1; exit }')
  [ "$job" = success ] || fail "#$n 動到畫面，公開 CI run $run 的「Screens — before/after」是「${job:-沒有這個工作}」：先讓改前改後的對照通過（packages/frontend/e2e/screens/README.md）"
  seen=$(newest_comment_with "$n" 畫面已看 | node scripts/uiChangeLib.mjs seen 2>&1) || fail "#$n 動到畫面：$seen"
done
echo "ok 4b 動到畫面的 PR：改前改後的對照是綠的，也有人看過、逐點通過"

$merge || { echo "可以合併（加 --merge 才會真的合${reds:+；合併後 MUST-FIX 帳本會記上面那些紅}）"; exit 0; }
for i in "${!prs[@]}"; do
  n=${prs[$i]} h=${heads[$i]}
  if gh pr merge "$n" -R "$PRIVATE" --merge --match-head-commit "$h" >/dev/null 2>&1; then echo "merged #$n"; continue; fi
  # GitHub said no although git can: bring main into the branch (no conflict allowed), push, merge that.
  git fetch -q origin main
  # Main first, the PR second: the same direction the train merged in, so two insertions at one place land in the same order as in
  # the tested tree (2026-11-23: the other direction put #1953's two mistakes.md entries in a different order).
  t=$(git merge-tree --write-tree origin/main "$h" 2>/dev/null) || fail "#$n GitHub 拒絕合併，帶入 main 也有衝突：要手動處理"
  m=$(git commit-tree "$t" -p "$h" -p origin/main -m "Merge main into #$n (GitHub refused a merge git can do)")
  b=$(gh pr view "$n" -R "$PRIVATE" --json headRefName --jq .headRefName)
  git push -q origin "$m:refs/heads/$b" || fail "#$n 推不上去"
  sleep 10
  gh pr merge "$n" -R "$PRIVATE" --merge --match-head-commit "$m" >/dev/null || fail "#$n 帶入 main 之後仍合不進去"
  echo "merged #$n（先帶入 main）"
done
git fetch -q origin main
mainonly=$(allowed)
odd=$(git diff --name-only origin/main "$tested" | grep -vE "$GENERATED" | grep -vxF -f <(printf '%s\n' "$mainonly" | sed '/^$/d'; echo /dev/null) || true)
[ -z "$odd" ] || fail "合完之後 main 和測過的不一樣：$(echo $odd)"
echo "main $(git rev-parse --short origin/main) = 測過的那一份（main 之後自己改的檔除外）"

# 5. The generated files. Each PR carries its own copy, so merged one by one main keeps one PR's version, while the train
# regenerated them over all its PRs and its guard lane checked that (2026-11-23: main's catalog said 121 where the code has
# 122, and main's guard lane went red). Bring the tested copies to main as one more PR, when nothing else on main changed.
gen=$(git diff --name-only origin/main "$tested" | grep -E "$GENERATED" || true)
if [ -n "$gen" ]; then
  [ -z "$mainonly" ] || fail "main 的生成檔和測過的不一樣，而 main 另外改過 $(echo $mainonly)：在今天的 main 上跑 node scripts/catalog.mjs 與 npm run notices，開 PR 補上"
  idx=$work/index
  GIT_INDEX_FILE=$idx git read-tree origin/main
  for f in $gen; do GIT_INDEX_FILE=$idx git update-index --cacheinfo "$(git ls-tree "$tested" -- "$f" | awk '{print $1","$3}')","$f"; done
  m=$(git commit-tree "$(GIT_INDEX_FILE=$idx git write-tree)" -p origin/main -m "生成檔跟上合併（測過的 ${tested:0:9} 那一份）：$(echo $gen)")
  b="gate/generated-${tested:0:9}"
  git push -q origin "$m:refs/heads/$b" || fail "生成檔的分支推不上去"
  url=$(gh pr create -R "$PRIVATE" --base main --head "$b" --title "生成檔跟上合併（${tested:0:9}）" \
    --body "合併閘門開的：$(echo $gen) 換成測過的 ${tested:0:9} 那一份（那一批的守門檢查過它和程式一致）。不需要更新說明") || fail "生成檔的 PR 開不起來"
  gh pr merge "${url##*/}" -R "$PRIVATE" --merge --delete-branch --match-head-commit "$m" >/dev/null || fail "生成檔的 PR 合不進去：$url"
  git fetch -q origin main
  echo "merged ${url##*/}（生成檔：$(echo $gen)）"
fi
left=$(git diff --name-only origin/main "$tested" | grep -E "$GENERATED" || true)
[ -z "$left" ] || fail "合完之後 main 的生成檔和測過的不一樣：$(echo $left)"
echo "ok 5  main 的生成檔 = 測過的那一份"

# 6. The MUST-FIX ledger: checks that passed on the tested tree leave it, must-fix reds come in (an issue each, due in 3 days). As one
# more PR the gate opens and merges, like check 5. A failure here is loud; the next train's run still shows the red and records it.
LEDGER=scripts/ci/must-fix-on-main.json
GATE_REPO=$PRIVATE node scripts/ci/knownRedGate.mjs ledger "$mustfix" "$work/ledger.json" "${prs[@]}" \
  || fail "已經合併了，但 MUST-FIX 帳本沒寫成：下一班車會再記一次；現在先手動看 $mustfix"
if [ "$(git show "origin/main:$LEDGER" 2>/dev/null)" != "$(cat "$work/ledger.json")" ]; then
  idx=$work/ledger-index
  GIT_INDEX_FILE=$idx git read-tree origin/main
  GIT_INDEX_FILE=$idx git update-index --add --cacheinfo "100644,$(git hash-object -w "$work/ledger.json"),$LEDGER"
  m=$(git commit-tree "$(GIT_INDEX_FILE=$idx git write-tree)" -p origin/main -m "合併閘門：MUST-FIX 帳本（#$(echo "${prs[@]}" | sed 's/ /、#/g') 合併後）")
  b="gate/must-fix-${tested:0:9}"
  git push -q origin "$m:refs/heads/$b" || fail "帳本的分支推不上去（已經合併了）"
  url=$(gh pr create -R "$PRIVATE" --base main --head "$b" --title "MUST-FIX 帳本（${tested:0:9} 合併後）" \
    --body "合併閘門開的：依測過的 ${tested:0:9} 那一次 run 更新 $LEDGER（通過的刪掉、新的 MUST-FIX 紅加上，期限 3 天）。不需要更新說明") || fail "帳本的 PR 開不起來（已經合併了）"
  gh pr merge "${url##*/}" -R "$PRIVATE" --merge --delete-branch --match-head-commit "$m" >/dev/null || fail "帳本的 PR 合不進去：$url"
  git fetch -q origin main
  echo "merged ${url##*/}（MUST-FIX 帳本）"
fi
echo "ok 6  MUST-FIX 帳本跟上這次合併"

# 7. Reds let through as main's own (scripts/ci/mainsOwnLib.mjs; only when its switch is on): into main's known-red list, with seed,
# run link, issue and the list's own deadline. One more PR, like check 6. If it fails, the next run is still red and proves it again.
LIST=scripts/ci/known-red-on-main.json
if [ -f "$work/record.json" ] && [ "$(tr -d ' \n' < "$work/record.json")" != "[]" ]; then
  GATE_REPO=$PRIVATE node scripts/ci/knownRedGate.mjs record "$work/record.json" "$work/known-red.json" "${prs[@]}" \
    || fail "已經合併了，但放行的紅沒記進 main 已知紅清單：手動照 run $run 的 mains-own 記一筆"
  idx=$work/red-index
  GIT_INDEX_FILE=$idx git read-tree origin/main
  GIT_INDEX_FILE=$idx git update-index --add --cacheinfo "100644,$(git hash-object -w "$work/known-red.json"),$LIST"
  m=$(git commit-tree "$(GIT_INDEX_FILE=$idx git write-tree)" -p origin/main -m "合併閘門：main 已知紅清單（#$(echo "${prs[@]}" | sed 's/ /、#/g') 合併後）")
  b="gate/known-red-${tested:0:9}"
  git push -q origin "$m:refs/heads/$b" || fail "清單的分支推不上去（已經合併了）"
  url=$(gh pr create -R "$PRIVATE" --base main --head "$b" --title "main 已知紅清單（${tested:0:9} 合併後）" \
    --body "合併閘門開的：放行的紅在 main 上本來就紅，記進 $LIST（種子、run、issue、期限）。不需要更新說明") || fail "清單的 PR 開不起來（已經合併了）"
  gh pr merge "${url##*/}" -R "$PRIVATE" --merge --delete-branch --match-head-commit "$m" >/dev/null || fail "清單的 PR 合不進去：$url"
  git fetch -q origin main
  echo "merged ${url##*/}（main 已知紅清單）"
  echo "ok 7  放行的紅都記進 main 已知紅清單"
fi
