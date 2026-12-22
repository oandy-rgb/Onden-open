#!/usr/bin/env bash
# Deploy a commit to the production VPS, the steps of docs/agents/deploy.md in one command. Run on the laptop, in the repo.
#
#   scripts/deploy-vps.sh build    <commit> [--backend]   upload the commit and build its images; prod is not touched
#   scripts/deploy-vps.sh switch   <commit> [--backend]   lock, backup, rollback tags, switch, checks, browser boot probe,
#                                                         then the browser version and the desktop app (deploy-clients.sh)
#   scripts/deploy-vps.sh deploy   <commit> [--backend]   build, then switch
#   scripts/deploy-vps.sh rollback <before-tag> [--backend]
#   scripts/deploy-vps.sh status
#
# Frontend only by default; --backend builds and switches the backend too (its migrations run when it starts).
# `build` writes onden-vps-<svc>:pre-<tree>-<commit>, never :latest, so it can run while the tests do: an untested
# build is never what a restart picks up. `switch` takes the build whose tree equals the commit's, so a build of the
# tested merge stack serves main after the stack is merged (same tree, other commit). The page and the backend then
# report the stack commit as their build id (X-Onden-Build); current/REVISION is the main commit.
# Each remote script is one { … } < /dev/null block: parsed whole before it runs, with stdin closed, because what it
# starts (backup.sh) would otherwise read the rest of the script from ssh's stdin and the run would stop there.
# ssh joins its arguments into one command line, so "backend frontend" would arrive as two words: lists go over comma-joined.
set -euo pipefail

HOST=${ONDEN_VPS_HOST:-100.84.227.77}
URL=${ONDEN_VPS_URL:-https://oandy-vps.tail9249f1.ts.net}
ROOT=/srv/onden
REPO=$(cd "$(dirname "$0")/.." && pwd)

die() { echo "deploy-vps: $*" >&2; exit 1; }
vps() { ssh -o BatchMode=yes "$HOST" "$@"; }

# Runs on the VPS (sent ahead of the build and the switch scripts): keep the $1 newest rollback images per service that
# differ from what now runs, newest by when their release arrived; untag the rest. A tag on the running image costs
# nothing and stays.
#   before a build: 1 (owner, 2026-11-17: 「只留最新一組」 — a build needs up to 12% of the disk at its peak, and asking
#     him which set to delete had become a step of every deploy);
#   after a switch: 2 (owner, 2026-11-15) — the one just made and the one the build kept.
KEEP_ROLLBACK_FN=$(cat <<'FN'
keep_rollback() {
  local keep=$1 svc live t
  for svc in backend frontend; do
    live=$(docker image inspect -f '{{.Id}}' "onden-vps-$svc:latest")
    for t in $(docker images "onden-vps-$svc" --format '{{.Tag}}' | grep '^before-' || true); do
      echo "$(stat -c %Y "/srv/onden/releases/${t#before-}"* 2> /dev/null | head -1 || echo 0) $(docker image inspect -f '{{.Id}}' "onden-vps-$svc:$t") $t"
    done | sort -rn | awk -v live="$live" -v keep="$keep" '$2 != live && !($2 in seen) { seen[$2] = 1; n++ } $2 != live && n > keep { print $3 }' |
      sed "s|^|onden-vps-$svc:|" | xargs -r docker rmi > /dev/null || true
  done
}
FN
)

# Runs on the VPS after each `docker builder prune`. A prune has been suspected of taking image content with it
# (docs/agents/deploy.md): prove each image that runs or can be rolled back to still makes a container. Prints
# IMAGE DAMAGED AFTER PRUNE for each one that does not and returns 1; the caller decides whether to stop.
CHECK_IMAGES_FN=$(cat <<'FN'
images_still_run() {
  local img c bad=0
  for img in $(docker images 'onden-vps-*' --format '{{.Repository}}:{{.Tag}}' | grep -E ':(latest|before-[0-9a-f]+)$'); do
    c=$(docker create "$img" true 2> /dev/null) && docker rm "$c" > /dev/null || { echo "IMAGE DAMAGED AFTER PRUNE: $img (rebuild it from its release directory)"; bad=1; }
  done
  return $bad
}
FN
)

cmd=${1:-}; shift || true
target=""; svcs="frontend"
for a in "$@"; do
  case "$a" in
    --backend) svcs="backend frontend" ;;
    -*) die "unknown option $a" ;;
    *) [ -z "$target" ] || die "one commit only"; target=$a ;;
  esac
done

resolve() {
  [ -n "$target" ] || die "$cmd needs a commit"
  git -C "$REPO" fetch -q origin
  sha=$(git -C "$REPO" rev-parse --verify "$target^{commit}") || die "no commit $target"
  tree=$(git -C "$REPO" rev-parse "$sha^{tree}" | cut -c1-12)
}

upload() {
  if vps "test -f $ROOT/releases/$sha/REVISION"; then return; fi
  echo "== upload $sha"
  vps "mkdir -p $ROOT/releases/$sha.part"
  # Foreground: an ssh command left in the background gets /dev/null as stdin and the archive never arrives.
  git -C "$REPO" archive "$sha" | vps "tar -x -C $ROOT/releases/$sha.part && echo $sha > $ROOT/releases/$sha.part/REVISION && mv -T $ROOT/releases/$sha.part $ROOT/releases/$sha"
}

build() {
  # What goes live comes from a main the public repo also has (scripts/public-mirror/README.md). DEPLOY_WITHOUT_MIRROR=1 skips
  # this when the public repo cannot be reached; say so in the deploy log.
  if [ "${DEPLOY_WITHOUT_MIRROR:-}" = 1 ]; then echo "!! building WITHOUT checking that public main is private main"
  else (cd "$REPO" && bash scripts/public-mirror/verify.sh "$(git rev-parse origin/main)") \
    || die "public main is not private main. First: bash scripts/public-mirror/public-push.sh origin/main main"
  fi
  upload
  echo "== build $svcs at tree $tree"
  { printf '%s\n' "$KEEP_ROLLBACK_FN" "$CHECK_IMAGES_FN"; cat <<'REMOTE'; } | vps bash -s -- "$sha" "$tree" "${svcs// /,}" "${ONDEN_STOP_NIGHTLY:-0}"
{
set -euo pipefail
ROOT=/srv/onden; sha=$1; tree=$2; svcs=${3//,/ }
# The peer test centre (docs/agents/peer-test-centre.md) builds on the same host, which has no swap: not both at once.
# Its nightly drill (a restored copy, node, PGlite: up to ~3 GB) counts as a build here, unless its process is gone (a stale lock,
# e.g. after a reboot) or ONDEN_STOP_NIGHTLY=1 stops it (its units, then its cleanup; waits for the lock to go).
owner=$(cat /srv/onden-peertest/lock/owner 2>/dev/null || true)
case "$owner" in
  build*) echo "the peer test centre is building ($owner); try again after it (scripts/peer-test-centre.sh status)"; exit 3 ;;
  nightly*)
    pid=${owner##* pid }
    if ! kill -0 "$pid" 2> /dev/null; then echo "the test centre's lock names a nightly drill whose process is gone ($owner): going on"
    elif [ "$4" = 1 ]; then
      echo "ONDEN_STOP_NIGHTLY=1: stopping the nightly drill ($owner)"
      # A systemd stop ends the unit's whole cgroup (the run, its watchdog and steps); a run started otherwise gets a TERM, on which
      # it stops its watchdog and its step's session, removes its containers and gives the lock back (nightly.sh stop_children).
      systemctl --user stop 'onden-peertest-nightly*.service' 2> /dev/null || true
      kill -TERM "$pid" 2> /dev/null || true
      for _ in $(seq 60); do kill -0 "$pid" 2> /dev/null || [ -e /srv/onden-peertest/lock ] || break; sleep 1; done
      bash /srv/onden-peertest/nightly/nightly.sh cleanup || true
      [ ! -e /srv/onden-peertest/lock ] || { echo "the nightly drill's lock is still there ($(cat /srv/onden-peertest/lock/owner 2>/dev/null)); not building"; exit 3; }
    else
      echo "the peer test centre's nightly drill is running ($owner); try again after it (a few minutes), or stop it: ONDEN_STOP_NIGHTLY=1 scripts/deploy-vps.sh build …"; exit 3
    fi ;;
esac
keep_rollback 1
echo "rollback sets kept for this build: $(docker images 'onden-vps-backend' --format '{{.Tag}}' | grep '^before-' | tr '\n' ' ')"
# Reclaim build cache before the disk guard. A build can temporarily need several GB, and
# the post-switch prune is too late when the host is already near the limit. Prod is still running here, so a
# damaged running or rollback image stops the build before anything else changes.
echo "-- prune build cache before disk check"
docker builder prune -f 2>&1 | tail -1 || true
images_still_run || { echo "an image that runs or can be rolled back to was damaged by the prune: not building"; exit 1; }
used=$(df --output=pcent / | tail -1 | tr -dc 0-9)
if [ "$used" -ge 90 ]; then
  echo "disk $used% used: drop the oldest before-* tags first (docs/agents/deploy.md)"; docker images 'onden-vps-*' --format '{{.Repository}}:{{.Tag}} {{.CreatedSince}}' | grep before-; exit 1
fi
todo=""
for svc in $svcs; do
  if docker images "onden-vps-$svc" --format '{{.Tag}}' | grep "^pre-$tree-" > /dev/null; then echo "$svc: already built for this tree"; else todo="$todo $svc"; fi
done
[ -n "$todo" ] || exit 0
log=$ROOT/build-${sha:0:12}.log
cd "$ROOT/releases/$sha"
start=$(date +%s)
if ! ONDEN_VERSION="pre-$tree-$sha" ONDEN_BUILD_ID="$sha" docker compose -p onden-vps --env-file "$ROOT/shared/.env" -f compose.yaml build $todo > "$log" 2>&1; then
  tail -40 "$log"; echo "build failed, log $log"; exit 1
fi
echo "built$todo in $(( $(date +%s) - start ))s, log $log"
} < /dev/null
REMOTE
}

switch() {
  upload
  echo "== switch to $sha ($svcs)"
  out=$({ printf '%s\n' "$KEEP_ROLLBACK_FN" "$CHECK_IMAGES_FN"; cat <<'REMOTE'; } | vps bash -s -- "$sha" "$tree" "${svcs// /,}" "${USER:-?}@$(hostname -s)" | tee /dev/stderr
{
set -euo pipefail
ROOT=/srv/onden; sha=$1; tree=$2; svcs=${3//,/ }; who=$4
compose() { docker compose -p onden-vps --env-file "$ROOT/shared/.env" -f compose.yaml "$@"; }
mkdir "$ROOT/deploy.lock" 2>/dev/null || { echo "deploy.lock is held: $(cat "$ROOT/deploy.lock/owner" 2>/dev/null)"; exit 3; }
trap 'rm -rf "$ROOT/deploy.lock"' EXIT
echo "$who $sha $(date -u +%FT%TZ)" > "$ROOT/deploy.lock/owner"

prev=$(cat "$ROOT/current/REVISION")
declare -A tag
for svc in $svcs; do
  tag[$svc]=$(docker images "onden-vps-$svc" --format '{{.Tag}}' | grep "^pre-$tree-" | head -1 || true)
  [ -n "${tag[$svc]}" ] || { echo "no $svc build for tree $tree: run build first"; exit 1; }
done
build_id=${tag[frontend]##*-}

echo "-- backup"
backup=$(bash "$ROOT/shared/backup.sh" 2>&1 | grep -oE 'manual-[0-9]+' | tail -1)
[ -n "$backup" ] || { echo "backup failed"; exit 1; }
# Rollback tags of what runs now, before anything moves :latest.
for svc in backend frontend; do
  docker image inspect "onden-vps-$svc:before-${prev:0:7}" > /dev/null 2>&1 || docker tag "onden-vps-$svc:latest" "onden-vps-$svc:before-${prev:0:7}"
done
for svc in $svcs; do docker tag "onden-vps-$svc:${tag[$svc]}" "onden-vps-$svc:latest"; done

echo "-- switch"
cd "$ROOT/releases/$sha"
echo "$build_id" > BUILD_ID
since=$(date -u +%FT%TZ)
# Both always: the backend reports the build id the page compares (X-Onden-Build).
ONDEN_BUILD_ID="$build_id" compose up -d --no-build --no-deps backend frontend 2>&1 | grep -v '^ *Container .* \(Starting\|Started\|Waiting\|Healthy\|Running\)' || true
ln -sfn "$ROOT/releases/$sha" "$ROOT/current.new" && mv -T "$ROOT/current.new" "$ROOT/current"
docker exec onden-vps-nginx-1 nginx -s reload 2>&1 | grep -v 'duplicate extension\|signal process started' || true

echo "-- checks"
ok=1
for _ in $(seq 60); do
  docker exec onden-vps-backend-1 node -e 'fetch("http://127.0.0.1:8787/health").then(r=>process.exit(r.ok?0:1),()=>process.exit(1))' 2> /dev/null && { ok=0; break; }
  sleep 1
done
[ $ok -eq 0 ] && echo "health ok" || echo "HEALTH FAILED"
served=$(curl -s -D - -o /dev/null http://127.0.0.1:5180/api/site | tr -d '\r' | awk -F': ' 'tolower($1)=="x-onden-build"{print $2}')
[ "$served" = "$build_id" ] && echo "X-Onden-Build $served" || { echo "X-ONDEN-BUILD MISMATCH: '$served', want $build_id"; ok=1; }
docker logs --since "$since" onden-vps-backend-1 2>&1 | grep -E '\[migrate\] applied' || echo "no migration applied"
docker logs --since "$since" onden-vps-backend-1 2>&1 | grep -iE '"level":("error"|50)|\berror\b' | head -5 || true
# Builds made for other trees were never switched to: drop them (the image just used keeps its :latest tag).
for svc in backend frontend; do
  docker images "onden-vps-$svc" --format '{{.Tag}}' | grep '^pre-' | grep -v "^pre-$tree-" | sed "s|^|onden-vps-$svc:|" | xargs -r docker rmi > /dev/null || true
done
# Rollback images: the 2 newest that differ from what now runs stay (keep_rollback, above).
keep_rollback 2
# Build cache only (owner, 2026-11-14: after every deploy): two builds regrow it by ~18% of the disk. Images, the
# before-* rollback tags and the release directories are not touched; the next build is slower by the cold cache.
docker builder prune -f 2>&1 | tail -1 || true
# A loss does not undo this deploy; it has to be seen.
images_still_run || true
echo "PREV=$prev"
echo "BUILD_ID=$build_id"
echo "BACKUP=$backup"
echo "ROLLBACK=before-${prev:0:7}"
echo "WORKER=$(docker exec onden-vps-frontend-1 ls /app/packages/frontend/dist/client/_astro | grep -m1 '^localDbWorker-.*\.js$')"
echo "DISK=$(df --output=pcent / | tail -1 | tr -d ' ')"
[ $ok -eq 0 ] || { echo "checks failed: roll back with scripts/deploy-vps.sh rollback before-${prev:0:7}"; exit 1; }
} < /dev/null
REMOTE
  ) || die "switch failed (prod may be on the new release; see above)"
  val() { sed -n "s/^$1=//p" <<< "$out" | tail -1; }
  prev=$(val PREV); [ -n "$prev" ] || die "the switch printed no summary"

  echo "== browser boot probe"
  LANG=en_US.UTF-8 node "$REPO/scripts/deployBootProbe.mjs" "$URL/" "$(val WORKER)" || die "boot probe failed: roll back with scripts/deploy-vps.sh rollback $(val ROLLBACK)"

  # Prod is on the commit and checked; the browser version and the desktop app follow it. A failure here leaves prod
  # as it is (deployed): the row below says so, and deploy-clients.sh prints what to rerun.
  echo "== browser version and desktop app"
  clients="瀏覽器版與桌面版已更新到同一版"
  "$REPO/scripts/deploy-clients.sh" "$sha" || clients="瀏覽器版或桌面版沒有更新成功（要重跑 scripts/deploy-clients.sh）"

  prs=$(git -C "$REPO" log --merges --format=%s "$prev..$sha" | sed -nE 's/^Merge pull request (#[0-9]+).*/\1/p' | tac | paste -sd' ')
  migrations=$(git -C "$REPO" diff --name-only --diff-filter=A "$prev" "$sha" -- packages/backend/db/migrations | sed -E 's|.*/([0-9]+)_.*|\1|' | paste -sd' ')
  scope=$([ "$svcs" = frontend ] && echo "只有前端" || echo "前端＋後端")
  echo
  echo "deploy-log row (docs/deploy-log.md; fill in the note):"
  echo "| $(date -u '+%F %H:%M') | \`${sha:0:8}\` | ${prs:-—} | ${migrations:-無} | \`$(val ROLLBACK)\` | \`$(val BACKUP)\` | $scope：…。部署後：\`/health\` 200、\`X-Onden-Build\` 為 $(val BUILD_ID | cut -c1-8)、瀏覽器開機檢查無錯誤、worker 載入正常。$clients。磁碟 $(val DISK)。 |"
}

rollback() {
  [[ "$target" == before-* ]] || die "rollback needs a before-<sha> tag (scripts/deploy-vps.sh status lists them)"
  vps bash -s -- "$target" "${svcs// /,}" <<'REMOTE'
{
set -euo pipefail
ROOT=/srv/onden; to=$1; svcs=${2//,/ }
compose() { docker compose -p onden-vps --env-file "$ROOT/shared/.env" -f compose.yaml "$@"; }
mkdir "$ROOT/deploy.lock" 2>/dev/null || { echo "deploy.lock is held: $(cat "$ROOT/deploy.lock/owner" 2>/dev/null)"; exit 3; }
trap 'rm -rf "$ROOT/deploy.lock"' EXIT
echo "rollback $to $(date -u +%FT%TZ)" > "$ROOT/deploy.lock/owner"
cur=$(cat "$ROOT/current/REVISION")
rel=$(ls -d "$ROOT/releases/${to#before-}"* | head -1)
[ -d "$rel" ] || { echo "no release directory for $to"; exit 1; }
for svc in $svcs; do
  docker image inspect "onden-vps-$svc:$to" > /dev/null || exit 1
  docker tag "onden-vps-$svc:latest" "onden-vps-$svc:broken-${cur:0:7}"
  docker tag "onden-vps-$svc:$to" "onden-vps-$svc:latest"
done
build_id=$(cat "$rel/BUILD_ID" 2> /dev/null || cat "$rel/REVISION")
cd "$rel"
ONDEN_BUILD_ID="$build_id" compose up -d --no-build --no-deps backend frontend
ln -sfn "$rel" "$ROOT/current.new" && mv -T "$ROOT/current.new" "$ROOT/current"
docker exec onden-vps-nginx-1 nginx -s reload 2>&1 | grep -v 'duplicate extension\|signal process started' || true
echo "rolled back $svcs to $to ($(cat "$rel/REVISION")); the broken images are tagged broken-${cur:0:7}"
} < /dev/null
REMOTE
}

status() {
  vps 'ROOT=/srv/onden; echo "live    $(cat $ROOT/current/REVISION)"; echo "lock    $(cat $ROOT/deploy.lock/owner 2>/dev/null || echo free)"
    echo "disk    $(df --output=pcent / | tail -1 | tr -d " ")"
    docker images "onden-vps-*" --format "{{.Repository}}:{{.Tag}}  {{.CreatedSince}}" | grep -E ":(pre|before|broken)-" | sort'
}

# The peer test centre's nightly drill (docs/agents/peer-test-centre.md「每夜演練」) restores production's newest backup every
# night and runs the join dry run and the restore drill on it with sync/next's code. Printed before every build and switch;
# a --backend switch stops here when the last night FAILED (a script found problems in the data: exit 1; a broken drill is ERROR
# and never reaches LAST), that result is at most NIGHTLY_GATE_DAYS (3) days old, AND the commit being deployed contains the code
# that failed (the nightly code is its ancestor): the backend's migrations and join code are what those drills exercise. Any other
# case (older, other code, a commit this checkout does not have) is printed loudly and goes on.
# ONDEN_IGNORE_NIGHTLY=1 goes on anyway (the commit fixes what failed, or the failure is not in what ships; say so in the deploy log).
nightly_gate() { # print | gate   (after resolve: $sha is the commit being deployed)
  local out last attempt
  out=$(vps 'cat /srv/onden-peertest/reports/LAST 2>/dev/null; echo "--"; cat /srv/onden-peertest/reports/LAST-ATTEMPT 2>/dev/null' || true)
  last=$(sed -n '1{/^--$/!p}' <<< "$out"); attempt=$(sed -n '/^--$/,$p' <<< "$out" | sed 1d)
  if [ -z "$last" ]; then echo "nightly drill: no result yet"; return 0; fi
  echo "nightly drill: $last"
  [ -z "$attempt" ] || [ "$attempt" = "$last" ] || echo "  newest attempt: $attempt"
  local days code n max=${NIGHTLY_GATE_DAYS:-3}
  days=$(( ( $(date +%s) - $(date -d "${last%% *}" +%s) ) / 86400 ))
  [ "$days" -le 1 ] || echo "  !! the last result is $days days old (scripts/peer-test-centre.sh status)"
  code=$(sed -n 's/.* code=\([0-9a-f]*\).*/\1/p' <<< "$last")
  if n=$(git -C "$REPO" rev-list --count "$code..origin/sync/next" 2>/dev/null); then echo "  its code ${code:0:12} is $n commits behind origin/sync/next"; fi
  case "$last" in *" result=FAIL "*) ;; *) return 0 ;; esac
  [ "$1" = gate ] && [ "$svcs" != frontend ] || return 0
  if [ "$days" -gt "$max" ]; then
    echo "  !! the last night FAILED, but $days days ago (more than $max): not stopping this deploy. Run one: scripts/peer-test-centre.sh nightly"; return 0
  fi
  if ! git -C "$REPO" cat-file -e "$code^{commit}" 2> /dev/null; then
    echo "  !! the last night FAILED with code ${code:0:12}, which this checkout does not have (git fetch?): cannot tell whether $sha contains it; not stopping"; return 0
  fi
  if ! git -C "$REPO" merge-base --is-ancestor "$code" "$sha"; then
    echo "  !! the last night FAILED with code ${code:0:12}, which ${sha:0:12} does not contain: not stopping (read it: scripts/peer-test-centre.sh report)"; return 0
  fi
  [ "${ONDEN_IGNORE_NIGHTLY:-}" = 1 ] && { echo "  !! ONDEN_IGNORE_NIGHTLY=1: switching the backend after a failed nightly drill (write why in the deploy-log row)"; return 0; }
  die "the last nightly drill FAILED on production's data with code ${code:0:12}, which ${sha:0:12} contains (scripts/peer-test-centre.sh report). A --backend switch waits for a passing night (scripts/peer-test-centre.sh nightly-code ${sha:0:12}, then nightly), or: ONDEN_IGNORE_NIGHTLY=1 with the reason in the deploy-log row"
}

case "$cmd" in
  build) resolve; nightly_gate print; build ;;
  switch) resolve; nightly_gate gate; switch ;;
  deploy) resolve; nightly_gate gate; build; switch ;;
  rollback) rollback ;;
  status) status ;;
  *) sed -n '2,10p' "$0" | sed 's/^# \{0,1\}//'; exit 1 ;;
esac
