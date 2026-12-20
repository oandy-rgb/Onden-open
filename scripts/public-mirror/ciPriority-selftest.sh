#!/usr/bin/env bash
# scripts/public-mirror/ciPriority.sh and its use in public-push.sh, against a fake `gh` (no real API) and a throwaway repository
# with no `open` remote: a push that gets past the yield check stops at `git fetch open`, which is how the cases tell "refused" from
# "let through". Run by the guard lane (scripts/guard-lane.sh).
#   bash scripts/public-mirror/ciPriority-selftest.sh
set -uo pipefail
# The fixture matches Git's literal "fatal" when the missing remote stops a push.
export LC_ALL=C
here=$(cd "$(dirname "$0")/../.." && pwd)
work=$(mktemp -d) || exit 1
trap 'rm -rf "$work"' EXIT
export GIT_AUTHOR_NAME=t GIT_AUTHOR_EMAIL=t@t GIT_COMMITTER_NAME=t GIT_COMMITTER_EMAIL=t@t GIT_CONFIG_GLOBAL=/dev/null
git init -q -b main "$work/repo" && cd "$work/repo" || exit 1
mkdir -p scripts/public-mirror && cp "$here"/scripts/public-mirror/{public-push.sh,ciPriority.sh} scripts/public-mirror/
echo a > a.txt && git add -A && git commit -qm base

# The fake gh prints the rows a case wrote for the asked status (--jq is ignored: the rows are what the filter would give).
mkdir -p "$work/bin" "$work/rows"
cat > "$work/bin/gh" <<'GH'
#!/usr/bin/env bash
[ -f "$FAKE_GH/fail" ] && exit 1
status=""; while [ $# -gt 0 ]; do [ "$1" = --status ] && status=$2; shift; done
[ -f "$FAKE_GH/$status" ] && cat "$FAKE_GH/$status"; exit 0
GH
chmod +x "$work/bin/gh"
export FAKE_GH="$work/rows" PATH="$work/bin:$PATH"

fails=0
# case <name> <expected: refused|through> <expected text> -- <public-push.sh args>
run_case() {
  local name=$1 want=$2 text=$3; shift 4
  local out; out=$(bash scripts/public-mirror/public-push.sh HEAD "$@" 2>&1)
  local got=through; [[ $out == *"NOT pushed"* ]] && got=refused
  if [ "$got" = "$want" ] && [[ $out == *"$text"* ]]; then echo "ok   $name"
  else echo "FAIL $name (wanted $want with \"$text\"), got $got:"; echo "$out" | sed 's/^/     /'; fails=$((fails+1)); fi
}
reset_rows() { rm -f "$work"/rows/*; }

reset_rows
printf '11\tacc-91-train-3\tin_progress\t2026-12-02T01:02:03Z\n' > "$work/rows/in_progress"
run_case "look/* refused while a distributed run is running" refused "run 11 on acc-91-train-3 (in_progress, since 2026-12-02T01:02:03Z)" -- look/theme
run_case "look/* refused: says how to wait and how to override" refused "--yield-override" -- look/theme
run_case "acc-look-* refused too" refused "run 11" -- acc-look-cards

reset_rows
printf '12\tacc-b3-sync\tqueued\t2026-12-02T02:00:00Z\n' > "$work/rows/queued"
run_case "look/* refused while a distributed run is queued" refused "run 12 on acc-b3-sync (queued" -- look/theme

reset_rows
printf '13\tacc-look-cards\tin_progress\t2026-12-02T03:00:00Z\n14\tfeat/other\tqueued\t2026-12-02T03:01:00Z\n' > "$work/rows/in_progress"
run_case "look/* goes ahead when only look and other runs are busy" through "fatal" -- look/theme

reset_rows
printf '11\tacc-91-train-3\tin_progress\t2026-12-02T01:02:03Z\n' > "$work/rows/in_progress"
run_case "override goes ahead and prints its reason" through "yield override for look/theme: owner asked for the card fix" -- look/theme --yield-override "owner asked for the card fix"
run_case "override without a reason is refused" refused "needs a reason" -- look/theme --yield-override
run_case "--fullstack and --yield-override together go ahead" through "yield override for look/theme: full e2e asked" -- look/theme --fullstack --yield-override "full e2e asked"
if out=$(bash scripts/public-mirror/public-push.sh HEAD look/theme --bogus 2>&1); then
  echo "FAIL an unknown argument is refused (exit 0):"; echo "$out" | sed 's/^/     /'; fails=$((fails+1))
elif [[ $out == *"unknown argument: --bogus"* ]]; then echo "ok   an unknown argument is refused"
else echo "FAIL an unknown argument is refused, got:"; echo "$out" | sed 's/^/     /'; fails=$((fails+1)); fi

run_case "distributed branch is not held back by its own kind" through "fatal" -- acc-91-train-4
run_case "acc-b3-* is not held back" through "fatal" -- acc-b3-sync
run_case "other branch is not held back" through "fatal" -- feat/other

run_case "lookalike names do not yield" through "fatal" -- lookalike/theme
run_case "bare acc-look does not yield" through "fatal" -- acc-look
run_case "ordinary merge trains do not yield" through "fatal" -- train/verify40-dec20

reset_rows
printf '21\tacc-b3\tqueued\t2026-12-20T00:00:00Z\n22\txacc-91-train\tqueued\t2026-12-20T00:00:01Z\n' > "$work/rows/queued"
run_case "near matches have no priority" through "fatal" -- look/theme
printf '23\tacc-91-trainG\tqueued\t2026-12-20T00:00:02Z\n' >> "$work/rows/queued"
run_case "acc-91-train suffix needs no hyphen" refused "run 23" -- acc-look-theme

touch "$work/rows/fail"
run_case "look/* refused when GitHub cannot be asked" refused "could not ask" -- look/theme
run_case "distributed branch does not ask GitHub at all" through "fatal" -- acc-91-train-4

[ "$fails" = 0 ] && echo "ciPriority-selftest: all passed" || { echo "ciPriority-selftest: $fails failed"; exit 1; }
