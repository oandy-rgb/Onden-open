#!/usr/bin/env bash
# Deploy a commit to the production VPS, the steps of docs/agents/deploy.md in one command. Run on the laptop, in the repo.
#
#   scripts/deploy-vps.sh build    <commit> [--backend]   upload the commit and build its images; prod is not touched
#   scripts/deploy-vps.sh switch   <commit> [--backend]   lock, backup, rollback tags, switch, checks, browser boot probe,
#                                                         then the browser version and the desktop app (deploy-clients.sh)
#   scripts/deploy-vps.sh deploy   <commit> [--backend]   build, then switch
#   scripts/deploy-vps.sh rollback <before-tag> [--backend]  put the images back; never touches the database (see below)
#   scripts/deploy-vps.sh check    <commit|before-tag>    does the server answer, and as that version? changes no data
#   scripts/deploy-vps.sh status
#   scripts/deploy-vps.sh install  <commit>              first install on a NEW machine (ONDEN_VPS_HOST must say which):
#                                                         upload, shared/.env with new secrets, build all images; nothing
#                                                         is started. ONDEN_VPS_APP_URL: the address people will use.
#                                                         scripts/rescue.sh runs this before putting a backup back.
#
# Frontend only by default; --backend builds and switches the backend too (its migrations run when it starts).
# `build` writes onden-vps-<svc>:pre-<tree>-<commit>, never :latest, so it can run while the tests do: an untested
# build is never what a restart picks up. `switch` takes the build whose tree equals the commit's, so a build of the
# tested merge stack serves main after the stack is merged (same tree, other commit). The page and the backend then
# report the stack commit as their build id (X-Onden-Build); current/REVISION is the main commit.
# Going back past a migration: an older backend refuses a newer database, so `rollback` switches the image FIRST (it will not
# start yet), then prints the restore command for the person to type (scripts/restore-vps.sh … --yes), then `check`. The
# other order does not work: the newer backend that restore-vps.sh starts again would migrate the restored database again.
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

# Runs on the VPS: the one lock of everything that changes images or what runs, taken by build, switch and rollback (restore-vps.sh takes
# the same folder). $1 says who holds it. Given back when the script ends; held by another: exit 3, nothing done.
LOCK_FN=$(cat <<'FN'
take_lock() {
  mkdir /srv/onden/deploy.lock 2> /dev/null || { echo "deploy.lock is held: $(cat /srv/onden/deploy.lock/owner 2> /dev/null)"; exit 3; }
  trap 'rm -rf /srv/onden/deploy.lock' EXIT
  echo "$1" > /srv/onden/deploy.lock/owner
}
FN
)

# Runs on the VPS: the folder of the release whose commit starts with $1, or nothing. Only a finished upload (a 40-hex name) is a
# release: a cut-off one stays as <sha>.part and holds only some of the files.
RELEASE_DIR_FN=$(cat <<'FN'
release_dir() {
  ls -d "/srv/onden/releases/$1"* 2> /dev/null | grep -E '/[0-9a-f]{40}$' | head -1 || true
}
FN
)

# Runs on the VPS (sent ahead of the build and the switch scripts): keep the $1 newest rollback images per service that
# differ from what now runs, newest by when their release was last switched to; untag the rest. A tag on the running image costs
# nothing and stays. That time is its BUILD_ID's, written at every switch: not the upload's (releases are not always switched to in
# the order they arrived) nor the folder's own, which KEEP.txt changes. A tag with no readable BUILD_ID is left and takes no place.
#   before a build: 1 (owner, 2026-11-17: 「只留最新一組」 — a build needs up to 12% of the disk at its peak, and asking
#     him which set to delete had become a step of every deploy);
#   after a switch: 2 (owner, 2026-11-15) — the one just made and the one the build kept.
KEEP_ROLLBACK_FN=$(cat <<'FN'
keep_rollback() {
  local keep=$1 svc live t at
  for svc in backend frontend; do
    live=$(docker image inspect -f '{{.Id}}' "onden-vps-$svc:latest")
    for t in $(docker images "onden-vps-$svc" --format '{{.Tag}}' | grep '^before-' || true); do
      at=$(stat -c %Y "/srv/onden/releases/${t#before-}"*/BUILD_ID 2> /dev/null | sed -n 1p) || true
      [ -z "$at" ] || echo "$at $(docker image inspect -f '{{.Id}}' "onden-vps-$svc:$t") $t"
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

# Runs on the VPS after a switch or a rollback, in the release that is now current: nginx serves with that release's config. Its container
# mounts nginx.conf out of ONE release directory, so a new release's config is not read until the container is made again (2026-12-23: the
# AI sign-in addresses were 404 after a deploy that said all was well). Unchanged and running: a reload, which looks up the new containers.
# Changed, its release gone (the next start of the host would leave the site down), or not running (a recreate that failed before mounts
# the new config already): tried in a throwaway container, then nginx is made again. Returns 1 whenever nginx is not left serving the new
# config; a refused config still gets a reload, so the old one reaches the backend and frontend that were just made again.
# Each step checks its own status: callers run this as `nginx_follows … || …`, where `set -e` does not stop inside it.
NGINX_FOLLOWS_FN=$(cat <<'FN'
nginx_reload() {
  local out
  out=$(docker exec onden-vps-nginx-1 nginx -s reload 2>&1) || { printf '%s\n' "$out"; echo "NGINX RELOAD FAILED"; return 1; }
  printf '%s\n' "$out" | grep -v 'duplicate extension\|signal process started' || true
}
nginx_running() {
  [ "$(docker inspect -f '{{.State.Running}}' onden-vps-nginx-1 2> /dev/null)" = true ]
}
nginx_follows() {
  local new=$1/docker/nginx/nginx.conf mounted image out
  mounted=$(docker inspect -f '{{range .Mounts}}{{if eq .Destination "/etc/nginx/nginx.conf"}}{{.Source}}{{end}}{{end}}' onden-vps-nginx-1 2> /dev/null) || mounted=
  if [ -n "$mounted" ] && cmp -s "$mounted" "$new" && nginx_running; then
    nginx_reload
    return
  fi
  image=$(docker inspect -f '{{.Config.Image}}' onden-vps-nginx-1) || { echo "NGINX NOT FOUND: no onden-vps-nginx-1 to take the image from"; return 1; }
  if ! docker run --rm --network onden-vps_default -v "$new:/etc/nginx/nginx.conf:ro" "$image" nginx -t > /tmp/onden-nginx-t.log 2>&1; then
    tail -5 /tmp/onden-nginx-t.log
    echo "NGINX CONFIG REFUSED: nginx keeps the old one"
    nginx_reload || true
    return 1
  fi
  out=$(cd "$1" && docker compose -p onden-vps --env-file /srv/onden/shared/.env -f compose.yaml up -d --no-deps --no-build --force-recreate nginx 2>&1) ||
    { printf '%s\n' "$out" | tail -5; echo "NGINX NOT MADE AGAIN from $1"; return 1; }
  printf '%s\n' "$out" | tail -1
  nginx_running || { echo "NGINX NOT RUNNING after it was made again from $1"; return 1; }
  echo "nginx config changed: nginx made again from $1"
}
FN
)

# Runs on the VPS after a switch: the 3 newest releases stay, and any that is still needed: the current one, each one a container of the
# project mounts a file from (nginx's config, postgres's schema.sql, backup's run.sh: a container whose mount is gone does not start again),
# each a rollback image (before-*) names, and each with a KEEP.txt in it. Any of those lookups failing removes nothing: a list that came
# back short would delete what is still in use. Only finished uploads (a 40-hex name with a REVISION, whose time is when it arrived) count
# and can be removed; an interrupted <sha>.part takes no place among the 3, and neither does one with a KEEP.txt. The newest are read to the end of the
# list: `head` closes the pipe early, and with many releases pipefail then reads that as a failed lookup. What is about to go is listed in full before the first one goes.
KEEP_RELEASES_FN=$(cat <<'FN'
keep_releases() {
  local root=/srv/onden/releases current containers mounts images all newest needed d sha kept doomed=
  current=$(readlink /srv/onden/current) && [[ $current =~ /releases/[0-9a-f]{40}$ ]] &&
    containers=$(docker ps -aq --filter label=com.docker.compose.project=onden-vps) && [ -n "$containers" ] &&
    mounts=$(docker inspect -f '{{range .Mounts}}{{.Source}}{{"\n"}}{{end}}' $containers) &&
    images=$(docker images 'onden-vps-*' --format '{{.Tag}}') &&
    all=$(cd "$root" && ls -1t */REVISION | sed -nE 's|^([0-9a-f]{40})/REVISION$|\1|p') &&
    newest=$(for d in $all; do [ -e "$root/$d/KEEP.txt" ] || echo "$d"; done | sed -n 1,3p) &&
    needed=$({ printf '%s\n' "$current" "$mounts"
      printf '%s\n' "$images" | sed -n 's|^before-|/releases/|p'
      printf '%s\n' "$newest" | sed 's|^|/releases/|'; } | sed -nE 's|.*/releases/([0-9a-f]{7,40}).*|\1|p' | sort -u) && [ -n "$needed" ] ||
    { echo "RELEASES NOT CLEANED: could not list what is still in use"; return 1; }
  for d in $all; do
    kept=no
    [ ! -e "$root/$d/KEEP.txt" ] || kept=yes
    for sha in $needed; do [[ $d != "$sha"* ]] || kept=yes; done
    [ $kept = yes ] || doomed="$doomed $d"
  done
  for d in $doomed; do echo "release ${d:0:8} to be removed"; done
  for d in $doomed; do
    rm -rf "${root:?}/$d" && echo "release ${d:0:8} removed" || echo "release ${d:0:8} NOT removed"
  done
}
FN
)

# Runs on the VPS: the one answer to "is it up, and is it the version asked for?", for switch, rollback and check.
# serves <build id> <release dir> returns 0 only when the backend answers /health, what nginx serves carries that
# X-Onden-Build, AND the app page answers 200 with the Content-Security-Policy that release's nginx.conf adds (a release
# from before the policy adds none, so going back to it asks for none). Without the header nginx is serving another config
# (2026-12-03: it did for days, and no report arriving looked like nothing to report). nginx puts it on its 502 page too.
SERVES_FN=$(cat <<'FN'
# one question to the backend, no waiting
answers() {
  docker exec onden-vps-backend-1 node -e 'fetch("http://127.0.0.1:8787/health").then(r=>process.exit(r.ok?0:1),()=>process.exit(1))' 2> /dev/null
}
app_page() {
  local rel=$1 headers= status= i
  for i in $(seq 30); do
    headers=$(curl -s -D - -o /dev/null http://127.0.0.1:5180/ | tr -d '\r') || headers=
    status=$(awk 'NR==1{print $2}' <<< "$headers")
    [ "$status" != 200 ] || break
    sleep 1
  done
  [ "$status" = 200 ] || { echo "APP PAGE DOWN: 127.0.0.1:5180/ answers '${status:-nothing}', not 200"; return 1; }
  grep -qE '^[[:space:]]*add_header Content-Security-Policy' "$rel/docker/nginx/nginx.conf" || return 0
  grep -qiE '^content-security-policy(-report-only)?:' <<< "$headers" && { echo "CSP header ok"; return 0; }
  echo "NO CSP HEADER: the app page (127.0.0.1:5180/) comes without the Content-Security-Policy that $rel/docker/nginx/nginx.conf adds"
  return 1
}
serves() {
  local want=$1 rel=$2 up= served= i
  for i in $(seq 60); do
    answers && { up=1; break; }
    sleep 1
  done
  if [ -z "$up" ]; then
    echo "SERVER DOWN: the backend does not answer /health. Its last lines:"
    docker logs --tail 5 onden-vps-backend-1 2>&1 || true
    return 1
  fi
  echo "health ok"
  # A few tries: a reloading nginx can still hand one request to the container it had. `|| served=`: with nginx down curl
  # fails, and under `set -e` the script would stop here without saying anything.
  for i in 1 2 3 4 5; do
    served=$(curl -s -D - -o /dev/null http://127.0.0.1:5180/api/site | tr -d '\r' | awk -F': ' 'tolower($1)=="x-onden-build"{print $2}') || served=
    [ "$served" != "$want" ] || { echo "X-Onden-Build $served"; app_page "$rel"; return; }
    sleep 1
  done
  if [ -z "$served" ]; then echo "SERVER DOWN: the backend answers, but nginx (127.0.0.1:5180) serves no X-Onden-Build"
  else echo "X-ONDEN-BUILD MISMATCH: '$served', want $want"; fi
  return 1
}
FN
)

# Runs on the VPS: the migrations applied in the running database, one per line; fails when postgres does not answer.
APPLIED_FN=$(cat <<'FN'
applied_migrations() {
  docker exec onden-vps-postgres-1 psql -U onden -d onden -XAt -c 'SELECT version FROM schema_migrations'
}
FN
)

# Runs on the VPS after a rollback. A backend refuses a database that holds a migration it has no file for (db.ts
# DatabaseNewerThanCodeError). needs_restore is the ONE condition under which a rollback mentions a restore, and way_back
# prints it. Both read only: the restore is a command the person types.
WAY_BACK_FN=$(cat <<'FN'
# the migrations a release has files for, one per line, sorted
known_migrations() {
  ls "$1/packages/backend/db/migrations" | sed -n 's/\.sql$//p' | LC_ALL=C sort
}
# the migrations applied in the database a manual-<ts>/ backup holds; non-zero when the backup cannot be read
backup_migrations() {
  local out
  out=$(docker exec -i onden-vps-postgres-1 pg_restore -a -t schema_migrations -f - < "$1/database.dump" 2> /dev/null) || return 1
  printf '%s\n' "$out" | awk '/^COPY public\.schema_migrations /{f=1;next} f && /^\\\.$/{done=1; f=0} f{print $1} END{exit done ? 0 : 1}' | LC_ALL=C sort
}
# needs_restore <tag> <release> <services of this rollback>: succeeds, printing the migrations that version does not know, only
# when ALL are positively true: the backend does not answer /health (one that opens the database needs no restore, whatever
# the release folder says: it can be older than the image tagged for it); its container runs the <tag> image because this
# rollback takes the backend back; and the database was read and holds a migration <release> has no file for. Anything that
# cannot be established is a no.
needs_restore() {
  local tag=$1 rel=$2 runs want known applied unknown
  ! answers || return 1
  # (a frontend-only deploy leaves before- on the running backend image, so the image below does not tell this)
  [[ " $3 " == *" backend "* ]] || return 1
  runs=$(docker inspect -f '{{.Image}}' onden-vps-backend-1 2> /dev/null) &&
    want=$(docker image inspect -f '{{.Id}}' "onden-vps-backend:$tag") && [ -n "$want" ] && [ "$runs" = "$want" ] || return 1
  known=$(known_migrations "$rel") && [ -n "$known" ] &&
    applied=$(applied_migrations) && [ -n "$applied" ] || {
    echo "the database's migrations could not be read (is postgres running? docker logs onden-vps-postgres-1)" >&2
    return 1
  }
  unknown=$(LC_ALL=C comm -23 <(printf '%s\n' "$applied" | LC_ALL=C sort) <(printf '%s\n' "$known"))
  [ -n "$unknown" ] && echo $unknown
}
# way_back <release> <release before> <ssh host> <tag> <the unknown migrations>
way_back() {
  local rel=$1 from=$2 host=$3 tag=$4 unknown=$5 root=/srv/onden known b has pick= scripts= d forward
  known=$(known_migrations "$rel")
  forward="scripts/deploy-vps.sh deploy <the commit you came from, docs/deploy-log.md> --backend"
  [ "$from" = "$rel" ] || forward="scripts/deploy-vps.sh deploy $(cat "$from/REVISION") --backend"
  echo
  echo "THE DATABASE IS NEWER THAN $tag: it has migrations that version does not know ($unknown), so that backend will not start."
  # newest first: manual-<UTC time> as backup.sh names them, so the name is the order; a folder named any other way is someone's
  # own and has no place in that order. Only a finished backup has a SHA256SUMS with something in it (restore.sh refuses the rest).
  for b in $(ls -1d "$root"/backups/manual-* 2> /dev/null | grep -E '/manual-[0-9]{14}$' | LC_ALL=C sort -r); do
    [ -s "$b/SHA256SUMS" ] && [ -f "$b/database.dump" ] || continue
    has=$(backup_migrations "$b") && [ -n "$has" ] || {
      echo "skipped $(basename "$b"): its database.dump could not be read (pg_restore failed or lists no migrations). It is newer than any offered below."
      continue
    }
    [ -z "$(LC_ALL=C comm -23 <(printf '%s\n' "$has") <(printf '%s\n' "$known"))" ] || continue
    pick=$b; break
  done
  # the restore scripts of the newest upload that has them: they are at least as new as anything that wrote the backup
  for d in $(cd "$root/releases" && ls -1t */REVISION | sed -nE 's|^([0-9a-f]{40})/REVISION$|\1|p'); do
    [ ! -f "$root/releases/$d/scripts/restore-vps.sh" ] || { scripts=$root/releases/$d/scripts; break; }
  done
  if [ -z "$pick" ] || [ -z "$scripts" ]; then
    echo "NO BACKUP THAT $tag CAN OPEN in $root/backups/manual-* (backup.sh keeps them 24 hours). Nothing in the database was changed."
    echo "The way forward, without restoring anything:"
    echo "  $forward"
    echo "An older copy may still be in $root/backups/scheduled or on another computer: docs/agents/deploy.md「回滾」."
    return 0
  fi
  echo "Nothing in the database was changed. The order that works (the image is already switched):"
  echo "  1. done: the images are $tag's. That backend does not start on today's database; this is expected."
  echo "  2. restore the backup made before the deploy. You type it; --yes is your consent:"
  echo "       ssh $host bash $scripts/restore-vps.sh $pick --yes --with-content"
  echo "     Everything written after $(basename "$pick" | sed 's/^manual-//') (UTC) leaves the server. The replaced database is kept as a renamed copy;"
  echo "     uploads made since are deleted (leave out --with-content to keep today's files). Joined devices stop syncing:"
  echo "     docs/agents/deploy.md「回滾」says what to do on each."
  echo "  3. check:  scripts/deploy-vps.sh check $tag"
  echo "Or restore nothing and go forward again:  $forward"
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
# what a rollback of this deploy has to be given too
backend_flag=""
[ "$svcs" = frontend ] || backend_flag=--backend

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
  { printf '%s\n' "$LOCK_FN" "$KEEP_ROLLBACK_FN" "$CHECK_IMAGES_FN"; cat <<'REMOTE'; } | vps bash -s -- "$sha" "$tree" "${svcs// /,}" "${ONDEN_STOP_NIGHTLY:-0}" "${USER:-?}@$(hostname -s)"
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
# before anything is removed: a switch or a rollback uses the images and the cache that the next lines clean
take_lock "build $5 $sha $(date -u +%FT%TZ)"
keep_rollback 1
echo "rollback sets kept for this build: $(docker images 'onden-vps-backend' --format '{{.Tag}}' | grep '^before-' | tr '\n' ' ')"
# Reclaim build cache before the disk guard. `-a`: without it layers that count as shared with an
# image are skipped (2026-12-30: 45 MB of 23 GB went; with it, 20 GB of the disk came back). A build can temporarily need several GB, and
# the post-switch prune is too late when the host is already near the limit. Prod is still running here, so a
# damaged running or rollback image stops the build before anything else changes.
echo "-- prune build cache before disk check"
docker builder prune -af 2>&1 | tail -1 || true
images_still_run || { echo "an image that runs or can be rolled back to was damaged by the prune: not building"; exit 1; }
todo=""
for svc in $svcs; do
  if docker images "onden-vps-$svc" --format '{{.Tag}}' | grep "^pre-$tree-" > /dev/null; then echo "$svc: already built for this tree"; else todo="$todo $svc"; fi
done
[ -n "$todo" ] || exit 0
# Room for a build, in MB and not in percent: both images take over 6 GB while they are made (2026-12-25: 89% used was let through and the
# build filled the disk that production's Postgres writes to).
room_mb=8192
free_mb=$(df -BM --output=avail / | tail -1 | tr -dc 0-9)
if [ "$free_mb" -lt "$room_mb" ]; then
  echo "disk: $free_mb MB free, a build needs $room_mb: remove old copies first (docs/agents/deploy.md「清理與磁碟」). The build cache was already pruned."
  echo "rollback images:"
  docker images 'onden-vps-*' --format '{{.Repository}}:{{.Tag}} {{.CreatedSince}}' | grep before- || true
  echo "database copies left by restores:"
  docker exec onden-vps-postgres-1 psql -U onden -d postgres -XAt -F ' ' -c "SELECT datname, pg_size_pretty(pg_database_size(datname)) FROM pg_database WHERE starts_with(datname, 'onden_before_restore_') ORDER BY datname" ||
    echo "(could not be listed)"
  echo "NOTHING DEPLOYED: not enough disk for the build"
  exit 4
fi
log=$ROOT/build-${sha:0:12}.log
cd "$ROOT/releases/$sha"
start=$(date +%s)
if ! ONDEN_VERSION="pre-$tree-$sha" ONDEN_BUILD_ID="$sha" docker compose -p onden-vps --env-file "$ROOT/shared/.env" -f compose.yaml build $todo > "$log" 2>&1; then
  # What it left would keep the disk full: the images of this release that no container runs, and the cache only they used.
  # Before anything is printed: when the connection is gone, the first line written ends this script.
  for svc in $todo; do docker rmi "onden-vps-$svc:pre-$tree-$sha" > /dev/null 2>&1 || true; done
  docker builder prune -af > /dev/null 2>&1 || true
  tail -40 "$log"; echo "build failed, log $log"
  images_still_run || true # says which one; the build has failed either way
  echo "disk after removing what the failed build left: $(df -BM --output=avail / | tail -1 | tr -d ' ') free"; exit 1
fi
echo "built$todo in $(( $(date +%s) - start ))s, log $log"
} < /dev/null
REMOTE
}

switch() {
  upload
  echo "== switch to $sha ($svcs)"
  out=$({ printf '%s\n' "$LOCK_FN" "$KEEP_ROLLBACK_FN" "$CHECK_IMAGES_FN" "$NGINX_FOLLOWS_FN" "$KEEP_RELEASES_FN" "$SERVES_FN" "$APPLIED_FN"; cat <<'REMOTE'; } | vps bash -s -- "$sha" "$tree" "${svcs// /,}" "${USER:-?}@$(hostname -s)" "$backend_flag" | tee /dev/stderr
{
set -euo pipefail
ROOT=/srv/onden; sha=$1; tree=$2; svcs=${3//,/ }; who=$4
compose() { docker compose -p onden-vps --env-file "$ROOT/shared/.env" -f compose.yaml "$@"; }
take_lock "$who $sha $(date -u +%FT%TZ)"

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
applied_before=$(applied_migrations) || applied_before=

echo "-- switch"
cd "$ROOT/releases/$sha"
echo "$build_id" > BUILD_ID
since=$(date -u +%FT%TZ)
# Both always: the backend reports the build id the page compares (X-Onden-Build).
ONDEN_BUILD_ID="$build_id" compose up -d --no-build --no-deps backend frontend 2>&1 | grep -v '^ *Container .* \(Starting\|Started\|Waiting\|Healthy\|Running\)' || true
ln -sfn "$ROOT/releases/$sha" "$ROOT/current.new" && mv -T "$ROOT/current.new" "$ROOT/current"
nginx_ok=0; nginx_follows "$ROOT/releases/$sha" || nginx_ok=1

echo "-- checks"
ok=0; serves "$build_id" "$ROOT/releases/$sha" || ok=1
[ $nginx_ok -eq 0 ] || ok=1
docker logs --since "$since" onden-vps-backend-1 2>&1 | grep -E '\[migrate\] applied' || echo "no migration applied"
# What this switch applied is what the database holds now and did not before: the commits say nothing when what ran was a hotfix.
if [ -n "$applied_before" ] && applied_after=$(applied_migrations) && [ -n "$applied_after" ]; then
  new=$(LC_ALL=C comm -13 <(LC_ALL=C sort <<< "$applied_before") <(LC_ALL=C sort <<< "$applied_after") | sed 's/_.*//' | sort -n | paste -sd' ')
  echo "MIGRATIONS=${new:-無}"
else
  echo "MIGRATIONS=讀不到（看 docker logs onden-vps-backend-1 的 [migrate] applied）"
fi
docker logs --since "$since" onden-vps-backend-1 2>&1 | grep -iE '"level":("error"|50)|\berror\b' | head -5 || true
# Builds made for other trees were never switched to: drop them (the image just used keeps its :latest tag).
for svc in backend frontend; do
  docker images "onden-vps-$svc" --format '{{.Tag}}' | grep '^pre-' | grep -v "^pre-$tree-" | sed "s|^|onden-vps-$svc:|" | xargs -r docker rmi > /dev/null || true
done
# Rollback images: the 2 newest that differ from what now runs stay (keep_rollback, above).
keep_rollback 2
keep_releases || true
# Build cache only (owner, 2026-11-14: after every deploy): two builds regrow it by ~18% of the disk. Images, the
# before-* rollback tags are not touched; the next build is slower by the cold cache.
docker builder prune -af 2>&1 | tail -1 || true
# A loss does not undo this deploy; it has to be seen.
images_still_run || true
echo "PREV=$prev"
echo "BUILD_ID=$build_id"
echo "BACKUP=$backup"
echo "ROLLBACK=before-${prev:0:7}"
echo "WORKER=$(docker exec onden-vps-frontend-1 ls /app/packages/frontend/dist/client/_astro | grep -m1 '^localDbWorker-.*\.js$')"
echo "DISK=$(df --output=pcent / | tail -1 | tr -d ' ')"
[ $ok -eq 0 ] || { echo "checks failed: roll back with scripts/deploy-vps.sh rollback before-${prev:0:7}${5:+ $5}"; exit 1; }
} < /dev/null
REMOTE
  ) || die "switch failed (prod may be on the new release; see above)"
  val() { sed -n "s/^$1=//p" <<< "$out" | tail -1; }
  prev=$(val PREV); [ -n "$prev" ] || die "the switch printed no summary"

  echo "== browser boot probe"
  LANG=en_US.UTF-8 node "$REPO/scripts/deployBootProbe.mjs" "$URL/" "$(val WORKER)" || die "boot probe failed: roll back with scripts/deploy-vps.sh rollback $(val ROLLBACK)${backend_flag:+ $backend_flag}"

  # Prod is on the commit and checked; the browser version and the desktop app follow it. A failure here leaves prod
  # as it is (deployed): the row below says so, and deploy-clients.sh prints what to rerun.
  echo "== browser version and desktop app"
  # One run per client, so the row names the one that failed.
  local part name failed=""
  for part in browser desktop; do
    name=$([ "$part" = browser ] && echo "瀏覽器版" || echo "桌面版")
    "$REPO/scripts/deploy-clients.sh" "$sha" "$part" || failed="$failed${failed:+；}$name沒有更新成功（要重跑 scripts/deploy-clients.sh ${sha:0:12} $part）"
  done
  clients=${failed:-瀏覽器版與桌面版已更新到同一版}

  prs=$(git -C "$REPO" log --merges --format=%s "$prev..$sha" | sed -nE 's/^Merge pull request (#[0-9]+).*/\1/p' | tac | paste -sd' ')
  scope=$([ "$svcs" = frontend ] && echo "只有前端" || echo "前端＋後端")
  echo
  echo "deploy-log row (docs/deploy-log.md; fill in the note):"
  echo "| $(date -u '+%F %H:%M') | \`${sha:0:8}\` | ${prs:-—} | $(val MIGRATIONS) | \`$(val ROLLBACK)\` | \`$(val BACKUP)\` | $scope：…。部署後：\`/health\` 200、\`X-Onden-Build\` 為 $(val BUILD_ID | cut -c1-8)、瀏覽器開機檢查無錯誤、worker 載入正常。$clients。磁碟 $(val DISK)。 |"
}

# What build, switch and rollback take for granted on the machine: the folders, shared/.env, shared/backup.sh, images named
# onden-vps-<svc>:latest and `current`. Safe to run again after a failure: what is there is kept (the database password above all).
first_install() {
  [ -n "${ONDEN_VPS_HOST:-}" ] || die "install needs ONDEN_VPS_HOST (the new machine); it never defaults to production"
  [ -n "$target" ] || die "install needs a commit"
  local url=${ONDEN_VPS_APP_URL:-}
  [[ -z $url || $url =~ ^https?://[A-Za-z0-9.-]+(:[0-9]+)?$ ]] || die "ONDEN_VPS_APP_URL must look like https://name or http://host:port, not $url"
  sha=$(git -C "$REPO" rev-parse --verify "$target^{commit}") || die "no commit $target"
  tree=$(git -C "$REPO" rev-parse "$sha^{tree}" | cut -c1-12)
  upload
  echo "== first install of ${sha:0:12} (the first build takes several minutes)"
  { cat <<'REMOTE'; } | vps bash -s -- "$sha" "$tree" "$url"
{
set -euo pipefail
umask 077
ROOT=/srv/onden; sha=$1; tree=$2; url=${3:-}
# Only onto a machine with no Onden, or one a rescue is in the middle of and has not started yet: an install writes
# .env, backup.sh and the images, none of which may happen to a server in use. "Started" is rescue.opened with something
# in it, as rescue.sh reads it: an empty one is a write cut off before the start.
if [ ! -e "$ROOT/rescue.state" ] || [ -s "$ROOT/rescue.opened" ]; then
  volumes=$(docker volume ls -q)
  if [ -e "$ROOT/current" ] || grep -qxE 'onden-vps_(postgres|content)_data' <<< "$volumes"; then
    echo "Onden is already installed here: use deploy, not install"; exit 3
  fi
fi
mkdir -p "$ROOT/shared" "$ROOT/backups/scheduled"
rand() { od -An -N32 -tx1 /dev/urandom | tr -d ' \n'; }
env=$ROOT/shared/.env
if [ ! -e "$env" ]; then
  printf '%s\n' "POSTGRES_PASSWORD=$(rand)" "BETTER_AUTH_SECRET=$(rand)" "ONDEN_SECRET_KEY=$(rand)" ONDEN_IMAGE=onden-vps \
    APP_PORT=127.0.0.1:5180 ONDEN_BACKUP_DIR=$ROOT/backups/scheduled BACKUP_KEEP=7 > "$env.new"
  url=${url:-http://localhost:5180}
  mv "$env.new" "$env"
fi
if [ -n "$url" ]; then
  { grep -vE '^(APP_URL|CORS_ORIGIN)=' "$env" || true; printf '%s\n' "APP_URL=$url" "CORS_ORIGIN=$url,http://localhost:5180"; } > "$env.new"
  mv "$env.new" "$env"
fi
cd "$ROOT/releases/$sha"
cp scripts/backup-vps.sh "$ROOT/shared/backup.sh"
todo=""
for svc in postgres backend frontend; do
  docker image inspect "onden-vps-$svc:pre-$tree-$sha" > /dev/null 2>&1 || todo="$todo $svc"
done
if [ -n "$todo" ]; then
  log=$ROOT/build-${sha:0:12}.log
  if ! ONDEN_VERSION="pre-$tree-$sha" ONDEN_BUILD_ID="$sha" docker compose -p onden-vps --env-file "$env" -f compose.yaml build $todo > "$log" 2>&1; then
    tail -40 "$log"; echo "build failed, the whole log is $log on the server"; exit 1
  fi
fi
for svc in postgres backend frontend; do docker tag "onden-vps-$svc:pre-$tree-$sha" "onden-vps-$svc:latest"; done
echo "$sha" > BUILD_ID
chmod -R a+rX . # the containers read the mounted config files as their own users
ln -sfn "$ROOT/releases/$sha" "$ROOT/current.new" && mv -T "$ROOT/current.new" "$ROOT/current"
echo "installed; not started"
} < /dev/null
REMOTE
}

rollback() {
  [[ "$target" == before-* ]] || die "rollback needs a before-<sha> tag (scripts/deploy-vps.sh status lists them)"
  { printf '%s\n' "$LOCK_FN" "$RELEASE_DIR_FN" "$NGINX_FOLLOWS_FN" "$SERVES_FN" "$APPLIED_FN" "$WAY_BACK_FN"; cat <<'REMOTE'; } | vps bash -s -- "$target" "${svcs// /,}" "$HOST"
{
set -euo pipefail
ROOT=/srv/onden; to=$1; svcs=${2//,/ }; host=$3
compose() { docker compose -p onden-vps --env-file "$ROOT/shared/.env" -f compose.yaml "$@"; }
take_lock "rollback $to $(date -u +%FT%TZ)"
cur=$(cat "$ROOT/current/REVISION")
rel=$(release_dir "${to#before-}")
[ -n "$rel" ] || { echo "no release directory for $to"; exit 1; }
kept=
for svc in $svcs; do
  docker image inspect "onden-vps-$svc:$to" > /dev/null || exit 1
  # not on a second run, when :latest is already the old image: broken- would then name that one
  if [ "$(docker image inspect -f '{{.Id}}' "onden-vps-$svc:latest")" != "$(docker image inspect -f '{{.Id}}' "onden-vps-$svc:$to")" ]; then
    docker tag "onden-vps-$svc:latest" "onden-vps-$svc:broken-${cur:0:7}"
    kept="; the broken images are tagged broken-${cur:0:7}"
  fi
  docker tag "onden-vps-$svc:$to" "onden-vps-$svc:latest"
done
build_id=$(cat "$rel/BUILD_ID" 2> /dev/null || cat "$rel/REVISION")
cd "$rel"
# a failure here stops nothing below: what is running is checked and said
ONDEN_BUILD_ID="$build_id" compose up -d --no-build --no-deps backend frontend ||
  { echo "NOT SWITCHED: docker compose up failed. The server may be down: read docker's message above, fix it and run the rollback again."; exit 1; }
ln -sfn "$rel" "$ROOT/current.new" && mv -T "$ROOT/current.new" "$ROOT/current"
echo "images switched: $svcs to $to ($(cat "$rel/REVISION"))$kept"
ok=0; nginx_follows "$rel" || ok=1
serves "$build_id" "$rel" || ok=1
if unknown=$(needs_restore "$to" "$rel" "$svcs"); then
  way_back "$rel" "$ROOT/releases/$cur" "$host" "$to" "$unknown"
  ok=1
fi
[ $ok -eq 0 ] || { echo "rollback NOT complete: see above. To look at: docker logs onden-vps-backend-1 and onden-vps-nginx-1, $ROOT/shared/.env; then scripts/deploy-vps.sh check $to"; exit 1; }
echo "rolled back $svcs to $to: the server answers as that version"
} < /dev/null
REMOTE
}

check() {
  [[ "${target#before-}" =~ ^[0-9a-f]{7,40}$ ]] || die "check needs a commit or a before-<sha> tag"
  { printf '%s\n' "$RELEASE_DIR_FN" "$NGINX_FOLLOWS_FN" "$SERVES_FN"; cat <<'REMOTE'; } | vps bash -s -- "${target#before-}"
{
set -euo pipefail
ROOT=/srv/onden
rel=$(release_dir "$1")
[ -n "$rel" ] || { echo "no release directory for $1"; exit 1; }
# nginx looks its upstreams up when it loads: a backend stopped and started by a restore may have a new address
nginx_reload || true
serves "$(cat "$rel/BUILD_ID" 2> /dev/null || cat "$rel/REVISION")" "$rel"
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
  check) check ;;
  status) status ;;
  install) first_install ;;
  *) sed -n '2,15p' "$0" | sed 's/^# \{0,1\}//'; exit 1 ;;
esac
