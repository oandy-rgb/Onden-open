#!/usr/bin/env bash
# public-push.sh <private ref> <branch on Onden-open> [--fullstack] : the tree of <ref> without the paths in removed-paths.json (docs images,
# the scan reports, the deploy log), as one commit. Run in a clean worktree of the private repo.
# A branch other than main is always one commit on top of public main, replacing what the public branch held (force push): stacked on
# the branch's old public commit, its base stayed an older main and the guard lane counted everything main gained since as this
# branch's change (false "docs covered" and ratchet reds, 2026-11-22). So <ref> must contain private main: merge main into it first.
# --fullstack writes `ci-fullstack: true` into the commit, and the run this push starts includes the full-stack e2e (ci.yml), instead of
# a second, manual run that cancels it.
# Look branches (look/*, acc-look-*) do not start a public run while a distributed one is queued or running: scripts/public-mirror/ciPriority.sh.
# --yield-override "<reason>" pushes anyway and prints the reason.
set -euo pipefail
ref=$1; branch=$2; here=$(dirname "$0"); shift 2
fullstack=""; yield_reason=""
while [ $# -gt 0 ]; do
  case "$1" in
    --fullstack) fullstack="ci-fullstack: true" ;;
    --yield-override) [ -n "${2:-}" ] || { echo "NOT pushed: --yield-override needs a reason"; exit 1; }; yield_reason=$2; shift ;;
    *) echo "unknown argument: $1"; exit 1 ;;
  esac
  shift
done
[ -z "$(git status --porcelain)" ] || { echo "worktree not clean"; exit 1; }
sha=$(git rev-parse "$ref"); back=$(git rev-parse --abbrev-ref HEAD); [ "$back" != HEAD ] || back=$(git rev-parse HEAD)
source "$here/ciPriority.sh"
[ "$branch" = main ] || ci_yield_check "$branch" "$yield_reason" || exit 1
git fetch -q open
# A branch goes up only while public main IS private main: a stale public main is two repos that differ, and a check that
# runs against an old base. Whoever finds it stale brings it up to date first (the same script, with `origin/main main`).
if [ "$branch" != main ]; then
  git fetch -q origin main
  bash "$here/verify.sh" "$(git rev-parse origin/main)" > /dev/null \
    || { echo "NOT pushed: public main is not private main. First: bash scripts/public-mirror/public-push.sh origin/main main"; exit 1; }
  git merge-base --is-ancestor origin/main "$sha" \
    || { echo "NOT pushed: $ref does not contain private main. Merge main into it first (the public commit is built on public main)."; exit 1; }
fi
# The tools and the list of what the mirror leaves out are taken from THIS checkout (the one the script was started
# from) before the tree is swapped: after `git checkout` "$here" holds <ref>'s files, and a ref's own, older or absent,
# version of the list must not decide what gets published.
tools=$(mktemp -d); trap 'rm -rf "$tools"' EXIT
mkdir -p "$tools/scripts/public-mirror"
cp "$here/removedPaths.mjs" "$here/removed-paths.json" "$here/strip_links.py" "$tools/scripts/public-mirror/"
cp "$here/../prCardLib.mjs" "$here/../publishCheck.mjs" "$here/../uiChangeLib.mjs" "$here/../prLines.mjs" "$here/../changesLib.mjs" "$tools/scripts/"
removed="$tools/scripts/public-mirror/removedPaths.mjs"
git checkout -q --detach "$sha"
# What the mirror leaves out is one piece of data (removed-paths.json): docs images, the scan reports, the deploy log
# (owner, 2026-11-16: backup and rollback names, disk use). public-push.sh, verify.sh and the docs checker all read it.
git ls-files -z | node "$removed" --filter -z | xargs -0 -r git rm -q
python3 "$tools/scripts/public-mirror/strip_links.py"
node scripts/check-md-links.mjs | tail -1
git add -A
[ -z "$(git ls-files -z | node "$removed" --filter -z | tr -d '\0')" ] || { echo "strip failed"; exit 1; }
tree=$(git write-tree)
# main stacks on public main; every other branch is rebuilt on it (see the top).
parent=$(git rev-parse open/main)
# Last look before anything becomes public: what this push ADDS compared with what is already public.
# Stops on a new binary/media/archive file anywhere, a file over 1 MiB, or added text that looks like a key or token. The check is
# scripts/publishCheck.mjs, the same one the guard lane runs on every PR.
# PUBLIC_PUSH_ALLOW=1 skips it; use only after reading the list yourself.
problems=$(node "$tools/scripts/publishCheck.mjs" added "$parent" --cached 2>&1 >/dev/null || true)
if [ -n "$problems" ] && [ "${PUBLIC_PUSH_ALLOW:-}" != "1" ]; then
  printf 'NOT pushed. This push would make public:\n%s\n' "$problems"
  git reset -q --hard; git checkout -q "$back"; exit 1
fi
# The ratchet check reads `ratchet-override:` lines from the commits between main and HEAD (scripts/ratchetLib.mjs). The branch
# arrives as one commit, so the lines the private commits carry go into its message, or the guard lane on the public CI would refuse
# an addition the owner agreed to.
# origin/main is fetched first: against a stale one the range reaches back into commits that are already on main, and an override
# copied from one of those would open the ratchet for this branch without anyone having agreed to it here.
# The public CI also starts by itself on every push (ci.yml, 2026-11-20), where there is no PR description to pass: the
# guard lane's two written exemptions — 「不需要更新說明」 (scripts/changesLib.mjs) and 「文件不需要更新：<原因>」
# (scripts/check-md-links.mjs) — ride along the same way, from the private commits and from the branch's PR description.
# The screens job (scripts/ci/screensGate.sh) gets one set of lines per PR this push carries — the branch's own PR, or for a train every
# open PR whose head is in <ref> and not in main: 「畫面要求：#N 新|舊 <kind>」 (opened before the rule or not, and what that PR alone
# changes), its 「畫面腳本：#N <path>」 and 「畫面不變：#N <原因>」 (scripts/uiChangeLib.mjs carry; only GitHub's REST API).
# The lines become public text, and the look above reads only the diff, so they get the same key/token look; keep reasons free of
# server details and of counts of the owner's data.
git fetch -q origin main
# The branch's PR (a ref given as origin/<branch> names the same PR).
pr_json=$(gh pr view "${ref#origin/}" --repo oandy-rgb/Onden --json body,createdAt 2>/dev/null || true)
pr_body=$(printf '%s' "$pr_json" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{process.stdout.write(JSON.parse(s).body||"")}catch{}})')
# A train (main and several PRs merged, a branch with no PR of its own) states an exemption only when every PR it carries states it:
# the guard lane sees one diff for the whole train, so one PR's 「不需要更新說明」 or 「文件不需要更新：」 must not cover another PR's
# missing note or document. A PR is carried when its head is in <ref> and not yet in main.
# `ratchet-override:` never comes along from a PR description in a train: the ratchet check widens the whole range for it, and the
# owner's agreement is given to one PR, not to the others it was merged with. In a train it rides only in commit messages.
# Each carried PR is one line `<head> b:<base64 body>`: the prefix keeps an empty body from being an empty field, which would leave
# that PR out of the "every one states it" check and the count.
# A PR that pushed again after the train was built has a head outside <ref>, so it is not carried, yet its older commits are still
# in the train's diff. Exemptions therefore come along only when every non-merge commit between main and <ref> sits under a
# carried head; any commit no open carried PR accounts for (a PR that moved on, a closed one) keeps them out.
# What a PR states is in its description or its own commit messages; not in those of another carried PR it is stacked on.
# `grep -c` reads the whole text: `grep -q` would stop early and, under pipefail, a SIGPIPE on a long one would read as "not stated".
docs_line='^[[:space:]]*文件不需要更新：[[:space:]]*[^[:space:]]'
states_skip=(node "$tools/scripts/changesLib.mjs" stated)
train=""; exempt=""
if [ -z "$pr_json" ]; then
  carried=$(gh pr list --repo oandy-rgb/Onden --state open --limit 300 --json number,headRefOid,body 2>/dev/null | node -e '
    let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{for(const p of JSON.parse(s||"[]"))process.stdout.write(`${p.headRefOid} b:${Buffer.from(p.body||"").toString("base64")}\n`)})' |
    while read -r head body; do
      git merge-base --is-ancestor "$head" "$sha" 2>/dev/null && ! git merge-base --is-ancestor "$head" origin/main 2>/dev/null && printf '%s %s\n' "$head" "$body"
    done || true)
  if [ -n "$carried" ]; then
    train=1; pr_body=""
    heads=$(printf '%s\n' "$carried" | awk '{print $1}')
    unclaimed=$(git rev-list --no-merges "$sha" ^origin/main $(printf '^%s ' $heads) | wc -l)
    if [ "$unclaimed" -ne 0 ]; then
      echo "a train: exemptions not carried — $unclaimed commit(s) belong to no open PR whose head is in this branch (one pushed again or closed after the train was built)"
    else
      # says <head> <b:body>: the text one carried PR states things in.
      says() {
        printf '%s' "${2#b:}" | base64 -d; echo
        local other under=()
        for other in $heads; do
          [ "$other" != "$1" ] && git merge-base --is-ancestor "$other" "$1" && under+=("^$other")
        done
        git log --format=%B "$1" ^origin/main ${under[@]+"${under[@]}"}
      }
      # every_states <command…>: the command succeeds on what each carried PR says.
      every_states() { printf '%s\n' "$carried" | while read -r head body; do says "$head" "$body" | sed 's/\r$//' | "$@" > /dev/null || exit 1; done; }
      # The train's own merge commits speak for the whole train.
      exempt=$(git log --format=%B "$sha" ^origin/main $(printf '^%s ' $heads))
      if every_states "${states_skip[@]}"; then exempt="$exempt
不需要更新說明"; fi
      if every_states grep -cE "$docs_line"; then
        exempt="$exempt
$(printf '%s\n' "$carried" | while read -r head body; do says "$head" "$body" | sed 's/\r$//' | grep -E "$docs_line" || true; done)"
      fi
    fi
    echo "a train: $(printf '%s\n' "$carried" | wc -l) open PR(s) carried; 「不需要更新說明」 and 「文件不需要更新：」 come along only when every one states it and they account for every commit; ratchet-override: only from commit messages"
  fi
fi
# Every PR is pushed here to be checked, so this is where its 驗收卡 (the five lines the owner reads, scripts/prCardLib.mjs) is
# required: a PR opened from 2026-11-21 on without a complete card is not pushed (PUBLIC_PUSH_ALLOW=1 overrides, as above).
if [ -n "$pr_json" ] && ! PR_JSON="$pr_json" node "$tools/scripts/prCardLib.mjs" $(git diff --name-only "$(git merge-base origin/main "$sha")" "$sha") \
   && [ "${PUBLIC_PUSH_ALLOW:-}" != "1" ]; then
  echo "NOT pushed: complete the PR's 驗收卡 first."
  git reset -q --hard; git checkout -q "$back"; exit 1
fi
said=$( { git log --format=%B "$(git merge-base origin/main "$sha")..$sha"; printf '%s\n' "$pr_body"; } | sed 's/\r$//')
# Outside a train the exemptions are read from all of that; in a train only from what was gathered above.
[ -n "$train" ] || exempt=$said
# The phrase travels as one line of its own (scripts/changesLib.mjs statesSkip reads it so), not the sentence it was in.
overrides=$( { printf '%s\n' "$said" | grep -iE '^ratchet-override:[[:space:]]*[^[:space:]]|^[[:space:]]*公開前已看過：[[:space:]]*[^[:space:]]';
  printf '%s\n' "$exempt" | grep -E "$docs_line";
  node "$tools/scripts/uiChangeLib.mjs" carry "$sha" "${ref#origin/}" || echo "screens: could not read which PRs $ref carries; the screens job will treat the push as one PR" >&2;
  printf '%s\n' "$exempt" | "${states_skip[@]}" && echo '不需要更新說明'; } | sed 's/\r$//' | sort -u || true)
if ! printf '%s' "$overrides" | node "$tools/scripts/publishCheck.mjs" messages >/dev/null 2>&1 && [ "${PUBLIC_PUSH_ALLOW:-}" != "1" ]; then
  echo "NOT pushed. A carried line (ratchet-override / exemption) that would become public looks like it holds a key or an address:"; printf '%s\n' "$overrides"
  git reset -q --hard; git checkout -q "$back"; exit 1
fi
c=$(git commit-tree "$tree" -p "$parent" -m "同步：私人庫 ${sha:0:9}（$ref）
${overrides:+
$overrides}

Co-Authored-By: Claude <noreply@anthropic.com>
${fullstack:+$fullstack
}${PUBLIC_PUSH_TRAILER:-}")
git reset -q --hard; git checkout -q "$back"
if [ "$branch" = main ]; then git push -q open "$c:refs/heads/main"; else git push -q --force open "$c:refs/heads/$branch"; fi
echo "pushed $c to Onden-open/$branch"
