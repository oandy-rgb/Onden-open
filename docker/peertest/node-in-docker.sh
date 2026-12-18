#!/usr/bin/env bash
# node, npx and npm for the nightly drill on oandy-vps (docs/agents/peer-test-centre.md「每夜演練」): the host has no node, so
# scripts/join-dry-run.sh and scripts/restore-drill.sh find this on PATH (as node / npx / npm) and each call runs the same
# command in a throwaway node container, same paths, same working directory, under a memory cap.
#
# The container never has a way out:
#   • a call with DATABASE_URL (the drill database the script started: 127.0.0.1[:<port>]/o<suffix>_drill, in the container
#     onden-join-dry-run-<suffix> or onden-drill-<suffix>) joins that database container's network namespace. The nightly starts
#     that container on NIGHTLY_NET, an internal network (no route off the host); any other network it is on is disconnected
#     first. Node reaches the database at 127.0.0.1:5432 and nothing outside the host;
# --oom-score-adj 1000: under memory pressure the kernel kills this, not production.
#   • any other call runs with --network none (the PGlite half, the package builds).
# Only NIGHTLY_MOUNTS (colon-separated directories: the code and the scratch directory) are mounted, at the same paths.
set -euo pipefail

tool=$(basename "$0")
case $tool in node|npx|npm) ;; *) echo "node-in-docker: call me as node, npx or npm (got $tool)" >&2; exit 2 ;; esac
: "${NIGHTLY_IMAGE:?node-in-docker: NIGHTLY_IMAGE is not set}" "${NIGHTLY_MOUNTS:?}" "${NIGHTLY_NODE_MEMORY:?}"

net=(--network none)
db_url=${DATABASE_URL:-}
if [[ -n $db_url && ${ONDEN_DB_DRIVER:-} != pglite ]]; then
  re='^(postgres(ql)?://[^@/]+@)(127\.0\.0\.1|localhost):[0-9]*/o([0-9a-f]{12})_drill$'
  [[ $db_url =~ $re ]] || { echo "node-in-docker: DATABASE_URL is not a drill database this run started; refusing" >&2; exit 2; }
  prefix=${BASH_REMATCH[1]} suffix=${BASH_REMATCH[4]} pg=
  for c in "onden-join-dry-run-$suffix" "onden-drill-$suffix"; do
    docker inspect "$c" >/dev/null 2>&1 && { pg=$c; break; }
  done
  [[ -n $pg ]] || { echo "node-in-docker: no drill database container for o${suffix}_drill; refusing" >&2; exit 2; }
  # The nightly starts it on NIGHTLY_NET (internal: no route off the host) through ONDEN_DRILL_RUN_ARGS; anything else (a bridge)
  # is disconnected first. Only then does node join its namespace.
  for n in $(docker inspect -f '{{range $k, $v := .NetworkSettings.Networks}}{{$k}} {{end}}' "$pg"); do
    [[ $n == "${NIGHTLY_NET:-}" ]] || docker network disconnect "$n" "$pg"
  done
  nets=$(docker inspect -f '{{range $k, $v := .NetworkSettings.Networks}}{{$k}}{{end}}' "$pg")
  [[ -z $nets || $nets == "${NIGHTLY_NET:-}" ]] || { echo "node-in-docker: $pg is still on $nets; refusing" >&2; exit 2; }
  [[ -z $nets ]] || [[ $(docker network inspect -f '{{.Internal}}' "$nets") == true ]] \
    || { echo "node-in-docker: $nets is not an internal network; refusing" >&2; exit 2; }
  db_url="${prefix}127.0.0.1:5432/o${suffix}_drill"
  net=(--network "container:$pg")
  # the same URL passed as an argument (drillInvariants.ts --database-url) is rewritten too
  args=()
  for a in "$@"; do args+=("${a//"$DATABASE_URL"/"$db_url"}"); done
  set -- "${args[@]}"
fi

mounts=()
IFS=: read -ra dirs <<<"$NIGHTLY_MOUNTS"
for d in "${dirs[@]}"; do mounts+=(-v "$d:$d"); done
envs=()
for v in LOG_LEVEL ONDEN_DB_DRIVER ONDEN_PGLITE_DIR NODE_ENV NODE_OPTIONS ONDEN_DRILL_HASH_SALT; do
  [[ -z ${!v+x} ]] || envs+=(-e "$v=${!v}")
done
[[ -z $db_url ]] || envs+=(-e "DATABASE_URL=$db_url")

# --rm and --init: the container goes with the process; a TERM to this script (the watchdog, a stop) reaches node through
# docker's signal proxy. Leftovers carry the label, which the runner's cleanup removes.
exec docker run --rm -i --init --label onden-peertest-nightly=1 --name "onden-peertest-nightly-node-$$-$RANDOM" \
  "${net[@]}" --memory "$NIGHTLY_NODE_MEMORY" --memory-swap "$NIGHTLY_NODE_MEMORY" --cpus "${NIGHTLY_CPUS:-2}" --cpu-shares 256 --pids-limit 512 \
  --oom-score-adj 1000 --blkio-weight 100 \
  --user "$(id -u):$(id -g)" -e HOME=/tmp -e TMPDIR=/tmp --tmpfs /tmp:rw,size=256m,exec \
  "${mounts[@]}" "${envs[@]}" -w "$PWD" "$NIGHTLY_IMAGE" "$tool" "$@"
