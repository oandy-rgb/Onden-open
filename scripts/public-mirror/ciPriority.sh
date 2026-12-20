#!/usr/bin/env bash
# Which branches count as "distributed" work and which ones yield to it on the public CI. The only place the two lists are written.
# Owner confirmed these four patterns only on 2026-12-20:
# https://github.com/oandy-rgb/Onden/pull/2258#issuecomment-7877854428
# Only a new public push by a yielding branch waits for a listed distributed run.
# Sourced by public-push.sh; ciPriority-selftest.sh exercises the branch boundaries.
# Branch patterns are bash globs.
CI_DISTRIBUTED_BRANCHES=('acc-91-train*' 'acc-b3-*')
CI_YIELDING_BRANCHES=('look/*' 'acc-look-*')
CI_PUBLIC_REPO=${CI_PUBLIC_REPO:-oandy-rgb/Onden-open}

_ci_matches() { local b=$1; shift; local p; for p in "$@"; do [[ $b == $p ]] && return 0; done; return 1; }

# ci_yield_check <branch> [override reason]
# Returns 0 to go ahead, 1 to refuse (the message says which run and how to wait). Branches that are not yielding ones (distributed
# ones included) go ahead without asking GitHub.
ci_yield_check() {
  local branch=$1 reason=${2:-}
  _ci_matches "$branch" "${CI_YIELDING_BRANCHES[@]}" || return 0
  if [ -n "$reason" ]; then
    echo "yield override for $branch: $reason"; return 0
  fi
  local rows status
  rows=""
  for status in queued in_progress; do
    local part
    part=$(gh run list -R "$CI_PUBLIC_REPO" --status "$status" --limit 100 --json databaseId,headBranch,status,createdAt,startedAt \
      --jq '.[] | [.databaseId, .headBranch, .status, (.startedAt // .createdAt)] | @tsv') \
      || { echo "NOT pushed: could not ask $CI_PUBLIC_REPO which runs are $status, so cannot tell whether a distributed run is waiting. Try again, or pass --yield-override \"<reason>\"."; return 1; }
    rows="$rows$part"$'\n'
  done
  local id br st since busy=""
  while IFS=$'\t' read -r id br st since; do
    [ -n "$id" ] || continue
    _ci_matches "$br" "${CI_DISTRIBUTED_BRANCHES[@]}" && busy="$busy  run $id on $br ($st, since $since)"$'\n'
  done <<< "$rows"
  [ -z "$busy" ] && return 0
  printf 'NOT pushed: %s is look work and yields to the distributed train (owner decision 2026-12-20, #2258). Still running or queued on %s:\n%s' \
    "$branch" "$CI_PUBLIC_REPO" "$busy"
  echo "Wait until those runs finish (gh run list -R $CI_PUBLIC_REPO --status in_progress), then push again."
  echo "To start a run anyway: add --yield-override \"<reason>\" (the reason is printed)."
  return 1
}
