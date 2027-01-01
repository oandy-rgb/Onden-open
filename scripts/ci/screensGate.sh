#!/usr/bin/env bash
# The screens gate (owner, 2026-12-09): a branch that changes what the app draws shows it, before and after, in one CI run.
#   bash scripts/ci/screensGate.sh        (repository root, clean worktree; installs the dependencies and Chromium when there is no node_modules)
# Env: PR_BODY (the PR description, or on a push the commit message: public-push.sh carries one set of 「畫面要求／畫面腳本／畫面不變：#N」
# lines per PR, so a merge train's PRs are judged one by one),
# PR_CREATED_AT (set on a PR), SCREENS_OUT (default packages/frontend/e2e/screens/out), GITHUB_STEP_SUMMARY.
# 1. scripts/uiChangeLib.mjs plan decides, per PR: no UI change, some screens (run the scripts its 「## 畫面」 lists; refused when a PR
#    opened from 2026-12-10 on changes a screen and lists none), or a global style (run the style census's contact sheet). A train runs the
#    union of its PRs' scripts.
# 2. Builds the browser version twice — the merge-base ("before") and HEAD ("after") — in this one checkout.
# 3. Runs the branch's scripts (or the census) on both builds, then e2e/screens/tool/compare.mjs judges and writes the summary
#    and the side-by-side pictures (uploaded by ci.yml as the artifact screens-before-after; nothing is committed).
# What it cannot see: how it feels on a real phone or tablet (touch, pen latency, the on-screen keyboard). Those still need the
# owner's devices (AGENTS.md 交付紀律).
set -uo pipefail
cd "$(dirname "$0")/../.."
summary=${GITHUB_STEP_SUMMARY:-/dev/null}
out=$(realpath -m "${SCREENS_OUT:-packages/frontend/e2e/screens/out}")
say() { echo "$*"; echo "$*" >> "$summary"; }
[ -z "$(git status --porcelain --untracked-files=no)" ] || { echo "screensGate: the worktree has changes; run it on a clean checkout" >&2; exit 2; }
base=$(git merge-base origin/main HEAD) || { echo "screensGate: no origin/main to compare with (git fetch origin main)" >&2; exit 2; }
head=$(git rev-parse HEAD)
# What to run, per PR (a train carries several): scripts/uiChangeLib.mjs plan. It reads the lines public-push.sh carried into the commit
# (「畫面要求：#N 新|舊 <kind>」, 「畫面腳本：#N <path>」, 「畫面不變：#N <原因>」) or, without them, takes PR_BODY / PR_CREATED_AT as one PR.
plan_file=$(mktemp)
node scripts/uiChangeLib.mjs plan "$base" > "$plan_file"; planned=$?
field() { node -e 'const p = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")); const v = eval(process.argv[2]); console.log(Array.isArray(v) ? v.join("\n") : v)' "$plan_file" "$1"; }
[ -s "$plan_file" ] || { echo "screensGate: no plan (scripts/uiChangeLib.mjs plan failed)" >&2; exit 2; }
kind=$(field p.kind)
say "### 畫面前後對照"; say ""
say "$(field 'p.groups.map((g) => `- ${g.pr}：${g.required ? "要附腳本" : "這條規則之前開的，不要求"}；改到的：${{ none: "沒有畫面", screens: "畫面", global: "全域樣式" }[g.kind] ?? g.kind}；腳本：${g.scripts.length ? g.scripts.map((s) => s.split("/").pop()).join("、") : "沒有"}${g.unchanged ? `；畫面不變：${g.unchanged}` : ""}`)')"
say ""
if [ "$planned" -ne 0 ]; then say "**沒過**："; say "$(field 'p.problems.map((x) => `- ${x}`)')"; exit 1; fi
mapfile -t scripts < <(field 'p.scripts' | sed '/^$/d')
if [ "$kind" != global ] && [ ${#scripts[@]} -eq 0 ]; then
  [ "$kind" = none ] && say "沒有動到畫面（scripts/uiChangeLib.mjs），不用對照。" || say "改到畫面的 PR 都是這條規則之前開的，沒有要跑的腳本。"
  exit 0
fi
# Installed here and not by ci.yml: only the plan above knows whether anything runs. ci.yml used to decide it from the changed files alone,
# so a PR that changes no screen file but lists scripts was built without its dependencies (2027-01-01).
if [ ! -d node_modules ]; then
  { npm ci --no-audit --no-fund && (cd packages/frontend/e2e && npm ci --no-audit --no-fund && npx playwright install --with-deps chromium); } > /tmp/screens-install.log 2>&1 \
    || { tail -40 /tmp/screens-install.log; say "**沒過**：相依套件裝不起來"; exit 1; }
fi
# Per-PR judgement of "every picture unchanged": which pictures belong to which PR, and that PR's 「畫面不變：」.
groups=$(field 'JSON.stringify(p.groups.filter((g) => g.required && (g.scripts.length || g.kind === "global")).map((g) => ({ label: g.pr, scripts: g.kind === "global" ? ["聯絡表"] : g.scripts.map((s) => s.split("/").pop().replace(/\.mjs$/, "")), unchanged: g.unchanged })))')

build() {
  npm run -s build -w packages/markdown && npm run -s build -w packages/contract && npm run -s build -w packages/site && ONDEN_PEER_TRANSPORT=0 npm run -s build:browser
}
started=$SECONDS
work=$(mktemp -d)
trap 'git checkout -q --detach "$head" 2>/dev/null; rm -rf "$work" "$plan_file"' EXIT
# Before: the merge-base's own code, its own dependencies when the lockfile differs.
lock_differs=false; git diff --quiet "$base" "$head" -- package-lock.json || lock_differs=true
git checkout -q --detach "$base"
$lock_differs && npm ci --no-audit --no-fund > /dev/null
if build > "$work/build-before.log" 2>&1; then mv packages/frontend/dist-browser "$work/before-dist"
else echo "screensGate: main's build failed; every picture counts as new (log: $work/build-before.log)"; tail -20 "$work/build-before.log"; mkdir -p "$work/before-dist"; fi
git checkout -q --detach "$head"
$lock_differs && npm ci --no-audit --no-fund > /dev/null
build > "$work/build-after.log" 2>&1 || { tail -40 "$work/build-after.log"; say "**沒過**：這個分支的瀏覽器版建置失敗"; exit 1; }
echo "screensGate: two builds took $((SECONDS - started)) s"

mkdir -p "$out"
cd packages/frontend
if [ "$kind" = global ]; then
  # The contact sheet: every screen of the census × phone and desktop × light and dark (e2e/style-census/README.md).
  # Its pictures are not repeatable (it does not wait for the data, its clock is real), so "every picture identical" almost never
  # holds here: this path shows the pictures for the 「畫面已看：」 review more than it refuses (e2e/screens/README.md 擋不住什麼).
  census() { node e2e/style-census/run.mjs --dir "$1" --sheets "$2" --sizes 390,1440 --themes light,dark --allow-failures --date "screens-$3" > "$out/census-$3.log" 2>&1; }
  census "$work/before-dist" "$out/before" before
  census dist-browser "$out/after" after
  rm -f ../../docs/research/style-census-screens-*.md
  node e2e/screens/tool/compare.mjs sheets "$out/before" "$out/after" --out "$out/compare" --summary "$summary" --groups "$groups"
else
  SCREENS_STARTED=$(date -u +%Y-%m-%dT%H:%M:%SZ); export SCREENS_STARTED # one clock start for both runs (tool/run.mjs clockStart)
  # The two builds are walked at the same time (each its own site, port and browser): one after the other, a train of 25 scripts takes 40 minutes.
  { node e2e/screens/tool/run.mjs --dir "$work/before-dist" --out "$out/before" "${scripts[@]/#packages\/frontend\//}" 2>&1 || echo "some walks fail on main's build (a new screen does not exist there yet; not a failure)"; } | sed -u 's/^/before: /' &
  node e2e/screens/tool/run.mjs --dir dist-browser --out "$out/after" "${scripts[@]/#packages\/frontend\//}"
  wait
  node e2e/screens/tool/compare.mjs steps "$out/before" "$out/after" --out "$out/compare" --summary "$summary" --groups "$groups"
fi
code=$?
echo "screensGate: $((SECONDS - started)) s in all"
exit $code
