#!/usr/bin/env bash
# The peer test centre on oandy-vps (docs/agents/peer-test-centre.md): a second Onden server beside production, holding a
# copy of production's data, for pairing real devices with it. Run on the laptop, in the repo (like scripts/deploy-vps.sh).
#
#   scripts/peer-test-centre.sh setup                 once: /srv/onden-peertest, its .env (fresh secrets), tailscale serve :8443
#   scripts/peer-test-centre.sh build <commit>        upload the commit, build onden-peertest-* images (production is not touched)
#   scripts/peer-test-centre.sh up                    start (or recreate) the stack on the images built last
#   scripts/peer-test-centre.sh reset [manual-<ts>]   put a production backup (default: the newest manual-*) into the copy,
#                                                     cancel its queued outside effects, start the backend
#   scripts/peer-test-centre.sh transport on|off      set ONDEN_PEER_TRANSPORT in the copy's .env (on: 1, off: 0; empty means on) and recreate backend+frontend
#   scripts/peer-test-centre.sh browser               build the browser version (transport on, --local-node) HERE from this clean
#                                                     checkout's HEAD, upload it, serve it on :10000, add its origin to CORS_ORIGIN
#   scripts/peer-test-centre.sh status                what runs, memory, health, served build
#   scripts/peer-test-centre.sh stop                  stop the containers (data kept)
#   scripts/peer-test-centre.sh destroy --yes         remove containers, volumes (the copied data), images, the serve ports, the browser version,
#                                                     the nightly drill's timer
#   scripts/peer-test-centre.sh nightly-install [--no-timer]  install the nightly drill (docker/peertest/nightly.sh, a systemd user
#                                                     timer at 03:30 Taipei; --no-timer: update the files, leave the timer as it is)
#   scripts/peer-test-centre.sh nightly-code [<commit>]  the code the nightly drill runs (default origin/sync/next; build sets it too)
#   scripts/peer-test-centre.sh nightly               run the nightly drill now (refuses while production deploys or builds) and print it
#   scripts/peer-test-centre.sh report [<date>]       print the newest nightly report (or that day's), and how far its code is behind sync/next
#
# Production (compose project onden-vps, /srv/onden, its volumes, shared/.env) is only ever READ: the backups in
# /srv/onden/backups, /srv/onden/deploy.lock and the process list (a build here refuses while production deploys or
# builds: no swap, and a deploy's cache prune would break a build running beside it). Everything this writes is under /srv/onden-peertest or named onden-peertest*.
set -euo pipefail

die() { echo "peer-test-centre: $*" >&2; exit 1; }

HOST=${ONDEN_VPS_HOST:-100.84.227.77}
SERVE_PORT=${PEERTEST_SERVE_PORT:-8443}
URL=https://oandy-vps.tail9249f1.ts.net:$SERVE_PORT
# The browser version for phones (browser subcommand): tailscale serve allows 443 (production), 8443 (the centre), 10000.
BROWSER_PORT=${PEERTEST_BROWSER_PORT:-10000}
BROWSER_URL=https://oandy-vps.tail9249f1.ts.net:$BROWSER_PORT
# 443 is production's serve: setup or browser would point it at the copy, destroy would turn production off.
for port in "$SERVE_PORT" "$BROWSER_PORT"; do
  [ "$port" != 443 ] || die "port 443 is production's tailscale serve; PEERTEST_SERVE_PORT and PEERTEST_BROWSER_PORT must not be 443"
done
[ "$SERVE_PORT" != "$BROWSER_PORT" ] || die "PEERTEST_SERVE_PORT and PEERTEST_BROWSER_PORT are both $SERVE_PORT: the centre and its browser version need a port each"
REPO=$(cd "$(dirname "$0")/.." && pwd)

vps() { ssh -o BatchMode=yes "$HOST" "$@"; }

# Sent ahead of every remote script.
COMMON=$(cat <<'FN'
set -euo pipefail
T=/srv/onden-peertest
compose() { (cd "$T/current" && docker compose -p onden-peertest --env-file "$T/.env" -f compose.yaml -f docker/peertest/compose.override.yaml "$@"); }
lock() {
  mkdir "$T/lock" 2>/dev/null || { echo "the test centre's lock is held: $(cat "$T/lock/owner" 2>/dev/null)"; exit 3; }
  trap 'rm -rf "$T/lock"' EXIT
  echo "$1 $(date -u +%FT%TZ)" > "$T/lock/owner"
}
# A lock held across ssh calls (browser uploads between taking it and using it): hold_lock takes it without releasing it,
# adopt_lock (in the later call) checks it is still this run's and releases it when that call ends, release_lock gives it
# back if the laptop stops in between. `$1` is the run's token; the owner line starts with it.
hold_lock() {
  mkdir "$T/lock" 2>/dev/null || { echo "the test centre's lock is held: $(cat "$T/lock/owner" 2>/dev/null)"; exit 3; }
  echo "$1 $(date -u +%FT%TZ)" > "$T/lock/owner"
}
adopt_lock() {
  case "$(cat "$T/lock/owner" 2>/dev/null)" in
    "$1 "*) trap 'rm -rf "$T/lock"' EXIT ;;
    *) echo "the test centre's lock is no longer this run's ($(cat "$T/lock/owner" 2>/dev/null || echo free))"; exit 3 ;;
  esac
}
release_lock() {
  case "$(cat "$T/lock/owner" 2>/dev/null)" in "$1 "*) rm -rf "$T/lock" ;; esac
}
# Production deploying (deploy-vps.sh build/switch/rollback and restore hold deploy.lock) or building (a compose process can outlive
# its lock: a cleared lock, or a build started by hand). The host has no swap: two image builds at once can starve production.
# The other side: deploy-vps.sh build refuses while $T/lock/owner says "build".
no_prod_deploy() {
  [ ! -e /srv/onden/deploy.lock ] || { echo "production is deploying ($(cat /srv/onden/deploy.lock/owner 2>/dev/null)); try again after it"; exit 3; }
  ! pgrep -f 'compose -p onden-vps .* build' > /dev/null || { echo "production is building images (scripts/deploy-vps.sh build); try again after it"; exit 3; }
}
health() {
  for _ in $(seq 300); do
    # /health is the backend's own (nginx sends / to the frontend); then the page path through nginx, as a device sees it
    compose exec -T backend node -e 'fetch("http://127.0.0.1:8787/health").then(r=>process.exit(r.ok?0:1),()=>process.exit(1))' 2> /dev/null \
      && curl -fsS -o /dev/null http://127.0.0.1:5190/api/site && { echo "health ok, /api/site 200"; return 0; }
    sleep 1
  done
  echo "HEALTH FAILED"; compose logs --tail 30 backend; return 1
}
FN
)
remote() { { printf '%s\n' "$COMMON"; cat; } | vps bash -s -- "$@"; }

# The nightly drill's code (docs/agents/peer-test-centre.md「每夜演練」): <commit>'s tree in nightly/code/<sha>, its backend packages
# installed there by nightly.sh prepare (in a container: the host has no node). Only the code: no image is built.
NIGHTLY=/srv/onden-peertest/nightly
nightly_code() { # <sha>
  vps "test -x $NIGHTLY/nightly.sh" || { echo "the nightly drill is not installed (nightly-install); code not set"; return 0; }
  if ! vps "test -f $NIGHTLY/code/$1/.nightly-ready"; then
    echo "== nightly code ${1:0:12}: upload"
    vps "mkdir -p $NIGHTLY/code && rm -rf $NIGHTLY/code/$1.src.part && mkdir $NIGHTLY/code/$1.src.part"
    git -C "$REPO" archive "$1" | vps "tar -x -C $NIGHTLY/code/$1.src.part && echo $1 > $NIGHTLY/code/$1.src.part/REVISION && rm -rf $NIGHTLY/code/$1.src && mv -T $NIGHTLY/code/$1.src.part $NIGHTLY/code/$1.src"
  fi
  vps "bash $NIGHTLY/nightly.sh prepare $1"
}
# How far the code a report ran is behind origin/sync/next (the report holds the sha; the VPS has no git).
behind_sync_next() { # <sha or prefix>
  local full n
  full=$(git -C "$REPO" rev-parse --verify -q "$1^{commit}") || { echo "  its code ${1:0:12} is not in this checkout (git fetch?)"; return 0; }
  n=$(git -C "$REPO" rev-list --count "$full..origin/sync/next")
  [ "$n" = 0 ] && echo "  its code is origin/sync/next" || echo "  its code is $n commits behind origin/sync/next (scripts/peer-test-centre.sh nightly-code)"
}

cmd=${1:-}; shift || true
case "$cmd" in
setup)
  remote "$URL" "$SERVE_PORT" <<'REMOTE'
{
url=$1; serve_port=$2
[ -d "$T" ] || { sudo mkdir -p "$T/releases" && sudo chown -R "$(id -u):$(id -g)" "$T" && chmod 750 "$T"; }
if [ ! -f "$T/.env" ]; then
  umask 077
  rnd() { head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n'; }
  # Only what this copy needs. NOT set, on purpose (docs/agents/peer-test-centre.md「不往外送」): ONDEN_SECRET_KEY,
  # VAPID_*, GITHUB_*, GOOGLE_*, ONDEN_ANTHROPIC_BASE_URL, ONDEN_AI_BASE_URL_OVERRIDE, SAFE_FETCH_ALLOW_PRIVATE.
  cat > "$T/.env" <<ENV
ONDEN_IMAGE=onden-peertest
ONDEN_VERSION=latest
APP_PORT=127.0.0.1:5190
APP_URL=$url
CORS_ORIGIN=$url
POSTGRES_PASSWORD=$(rnd)
BETTER_AUTH_SECRET=$(rnd)
ONDEN_SIGNUP=first-only
ONDEN_TIMEZONE=Asia/Taipei
ONDEN_PEER_TRANSPORT=1
ENV
  echo "wrote $T/.env (mode 600, fresh secrets)"
fi
if tailscale serve status 2>/dev/null | grep -q ":$serve_port "; then echo "tailscale serve :$serve_port already set"
else
  tailscale serve --bg --https="$serve_port" http://127.0.0.1:5190 2>/dev/null \
    || sudo tailscale serve --bg --https="$serve_port" http://127.0.0.1:5190 \
    || { echo "tailscale serve failed; the owner runs: sudo tailscale serve --bg --https=$serve_port http://127.0.0.1:5190"; exit 1; }
fi
tailscale serve status | grep -A2 ":$serve_port"
} < /dev/null
REMOTE
  ;;
build)
  [ -n "${1:-}" ] || die "build needs a commit (origin/sync/next)"
  git -C "$REPO" fetch -q origin
  sha=$(git -C "$REPO" rev-parse --verify "$1^{commit}") || die "no commit $1"
  if ! vps "test -f /srv/onden-peertest/releases/$sha/REVISION"; then
    echo "== upload $sha"
    vps "mkdir -p /srv/onden-peertest/releases/$sha.part"
    git -C "$REPO" archive "$sha" | vps "tar -x -C /srv/onden-peertest/releases/$sha.part && echo $sha > /srv/onden-peertest/releases/$sha.part/REVISION && mv -T /srv/onden-peertest/releases/$sha.part /srv/onden-peertest/releases/$sha"
  fi
  # The override is this checkout's, whatever the commit carries: the app comes from <commit>, the test centre's own
  # settings from the script that runs (a commit from before this file existed builds the same way).
  vps "mkdir -p /srv/onden-peertest/releases/$sha/docker/peertest && cat > /srv/onden-peertest/releases/$sha/docker/peertest/compose.override.yaml" \
    < "$REPO/docker/peertest/compose.override.yaml"
  echo "== build $sha"
  remote "$sha" <<'REMOTE'
{
sha=$1
lock "build $sha"; no_prod_deploy   # lock first: a production build starting after this sees it
used=$(df --output=pcent / | tail -1 | tr -dc 0-9)
[ "$used" -lt 85 ] || { echo "disk $used% used: not building next to production (deploy.md asks for room under 85%)"; exit 1; }
rel=$T/releases/$sha; log=$T/build-${sha:0:12}.log
start=$(date +%s)
# One service at a time: a frontend build takes ~3 GB, and production runs on the same RAM.
for svc in postgres backend frontend; do
  (cd "$rel" && ONDEN_BUILD_ID="$sha" docker compose -p onden-peertest --env-file "$T/.env" -f compose.yaml -f docker/peertest/compose.override.yaml build "$svc") >> "$log" 2>&1 \
    || { tail -40 "$log"; echo "build of $svc failed, log $log"; exit 1; }
  no_prod_deploy
done
echo "$sha" > "$rel/BUILD_ID"
ln -sfn "$rel" "$T/current.new" && mv -T "$T/current.new" "$T/current"
echo "built in $(( $(date +%s) - start ))s, log $log; current -> $sha. Next: up (or reset for fresh data)."
} < /dev/null
REMOTE
  # The nightly drill follows what the centre is built from (sync/next).
  nightly_code "$sha"
  ;;
up)
  remote <<'REMOTE'
{
lock up
ONDEN_BUILD_ID=$(cat "$T/current/BUILD_ID") compose up -d --no-build
health
} < /dev/null
REMOTE
  ;;
reset)
  remote "${1:-newest}" <<'REMOTE'
{
pick=$1   # ssh drops an empty argument, so "newest" stands for none
lock "reset $pick"
if [ "$pick" != newest ]; then b=/srv/onden/backups/$pick; else b=$(ls -d /srv/onden/backups/manual-* | sort | tail -1); fi
[ -f "$b/database.dump" ] || { echo "no backup at $b"; exit 1; }
echo "== backup $(basename "$b")"
ONDEN_BUILD_ID=$(cat "$T/current/BUILD_ID") compose up -d --no-build postgres
compose stop backend || true
# The same restore as production's (scripts/restore.sh: checked first, loaded beside, new node id, swapped by name),
# pointed at this project. Its exec reaches the postgres container by service name, so the override file is not needed here.
ONDEN_COMPOSE_PROJECT=onden-peertest ONDEN_ENV_FILE="$T/.env" ONDEN_COMPOSE_FILE="$T/current/compose.yaml" \
  bash "$T/current/scripts/restore.sh" "$b" --yes
# The safety copy restore.sh keeps is not wanted here: this whole database is a copy.
for db in $(compose exec -T postgres psql -U onden -d postgres -Atc "SELECT datname FROM pg_database WHERE datname LIKE 'onden_before_restore_%'"); do
  compose exec -T postgres psql -U onden -d postgres -qc "DROP DATABASE \"$db\";" && echo "dropped $db (a copy of the copy)"
done
# Queued outside effects of production (a GitHub push, a Pages deploy, a feed fetch, an AI call…) must never run here,
# even though this copy has no way out (compose.override.yaml) and no keys. Dead, not deleted: what was queued stays readable.
compose exec -T postgres psql -U onden -d onden -v ON_ERROR_STOP=1 -c "
  UPDATE outbox SET status = 'dead', updated_at = now(),
         last_error = 'peer test centre: cancelled after restore from ' || '$(basename "$b")' || ' (this copy never performs outside effects)'
   WHERE status IN ('pending', 'pending_approval');"
echo "== uploads"
(cd "$b" && sha256sum -c --quiet --ignore-missing SHA256SUMS) || { echo "SHA256SUMS does not match content.tar"; exit 1; }
# compose makes the volume (with its labels) before anything else touches it
ONDEN_BUILD_ID=$(cat "$T/current/BUILD_ID") compose create --no-build backend > /dev/null 2>&1
docker run --rm --network none -v onden-peertest_content_data:/dst -v "$b:/in:ro" nginx:1.31-alpine \
  sh -c 'find /dst -mindepth 1 -maxdepth 1 -exec rm -rf {} + && tar -C /dst -xf /in/content.tar && rm -f /dst/.auth-secret'
# .auth-secret (packages/backend/src/auth.ts) is production's session-signing secret when its .env sets none: never in the copy,
# which signs with its own BETTER_AUTH_SECRET.
ONDEN_BUILD_ID=$(cat "$T/current/BUILD_ID") compose up -d --no-build
health
compose exec -T postgres psql -U onden -d onden -Atc "SELECT 'outbox now: ' || coalesce(string_agg(status || ' ' || n, ', '), 'empty') FROM (SELECT status, count(*) n FROM outbox GROUP BY 1) s"
echo "$(basename "$b") $(date -u +%FT%TZ)" > "$T/RESTORED_FROM"
} < /dev/null
REMOTE
  ;;
transport)
  # Since the owner's decision of 2026-12-19 the transport is ON unless the variable is an explicit off value (services/peerTransportSwitch.ts: "0" or "off";
  # empty or unset means on), so off writes 0, not an empty value.
  case "${1:-}" in on) v=1 ;; off) v=0 ;; *) die "transport on|off" ;; esac
  remote "$v" <<'REMOTE'
{
v=$1
lock "transport $v"
if grep -q '^ONDEN_PEER_TRANSPORT=' "$T/.env"; then sed -i "s/^ONDEN_PEER_TRANSPORT=.*/ONDEN_PEER_TRANSPORT=$v/" "$T/.env"
else echo "NOTE: $T/.env had no ONDEN_PEER_TRANSPORT line; appending it"; echo "ONDEN_PEER_TRANSPORT=$v" >> "$T/.env"; fi
grep -qx "ONDEN_PEER_TRANSPORT=$v" "$T/.env" || { echo "could not set ONDEN_PEER_TRANSPORT=$v in $T/.env"; exit 1; }
# Backend and frontend together: after a build that was not yet brought up, recreating only the backend would serve
# two different builds (the page would keep offering a reload). Unchanged containers are left as they are.
ONDEN_BUILD_ID=$(cat "$T/current/BUILD_ID") compose up -d --no-build --no-deps backend frontend
health || { echo "the backend did not start; with the switch on this is usually the merge gate (services/peerAdmission.ts transportStartProblem):"; compose logs --tail 50 backend | grep -i -m3 peer; exit 1; }
} < /dev/null
REMOTE
  ;;
browser)
  # Built on the laptop, never on the VPS (no swap; production builds there). One heavy client build at a time on this laptop:
  # the same lock as scripts/deploy-clients.sh. The build is this checkout's HEAD, clean, so what is served is a commit; the
  # test centre's own files (this script, docker/peertest) may differ, as with build's override: check out an older commit, keep these.
  [ -z "$(git -C "$REPO" status --porcelain --untracked-files=no -- . ':(exclude)scripts/peer-test-centre.sh' ':(exclude)docker/peertest')" ] \
    || die "browser builds this checkout's HEAD: commit or set aside the changes first"
  sha=$(git -C "$REPO" rev-parse HEAD)
  exec 9> "$(dirname "$REPO")/.onden-clients.lock"
  flock -n 9 || die "another client build (deploy-clients.sh, or this) is running"
  token="browser-${sha:0:12}-$$-$RANDOM"; held=
  release_browser_lock() { [ -z "$held" ] || printf '{ release_lock %q; } < /dev/null\n' "$token" | remote || true; }
  out=$(mktemp -d); trap 'rm -rf "$out"; release_browser_lock' EXIT
  echo "== build the browser version at ${sha:0:12} (ONDEN_PEER_TRANSPORT=1, --local-node; not --peer-test)"
  # --local-node without --peer-test writes packages/frontend/dist-browser, the ordinary folder; the switch comes from the
  # environment only (scripts/build-browser.mjs), so no test-only variable is in it.
  (cd "$REPO" && ONDEN_PEER_TRANSPORT=1 ONDEN_BUILD_ID=$sha node scripts/build-browser.mjs --local-node --tag="peertest-${sha:0:8}") > "$out/build.log" 2>&1 \
    || { tail -30 "$out/build.log"; die "browser build failed"; }
  grep -q '"build": *"'"$sha"'"' "$REPO/packages/frontend/dist-browser/build.json" 2> /dev/null || die "dist-browser/build.json is not $sha"
  # Same copy step as the public one (pre-publish scan; build by-products left out), though this one stays in the tailnet.
  (cd "$REPO" && node scripts/deploy-browser.mjs --to "$out/site") || die "the pre-publish scan stopped the browser version"
  rm -f "$out/site/.nojekyll"; printf 'User-agent: *\nDisallow: /\n' > "$out/site/robots.txt"
  # The centre's lock from before the upload until the new version is served (taken after the build, which takes minutes):
  # nothing else (another browser run, destroy) writes $B while this one replaces its files and the nginx.conf / compose file.
  printf '{ hold_lock %q; } < /dev/null\n' "$token" | remote || die "could not take the test centre's lock"
  held=1
  echo "== upload"
  B=/srv/onden-peertest/browser
  vps "mkdir -p $B/releases && rm -rf $B/releases/$sha.part && mkdir $B/releases/$sha.part"
  tar -C "$out/site" -cf - . | vps "tar -x -C $B/releases/$sha.part && rm -rf $B/releases/$sha && mv -T $B/releases/$sha.part $B/releases/$sha"
  vps "cat > $B/browser.compose.yaml" < "$REPO/docker/peertest/browser.compose.yaml"
  vps "cat > $B/nginx.conf" < "$REPO/docker/peertest/browser.nginx.conf"
  remote "$sha" "$BROWSER_PORT" "$BROWSER_URL" "$token" <<'REMOTE'
{
sha=$1; port=$2; origin=$3; B=$T/browser
adopt_lock "$4"
ln -sfn "releases/$sha" "$B/current.new" && mv -T "$B/current.new" "$B/current"
(cd "$B" && docker compose -p onden-peertest-browser -f browser.compose.yaml up -d --remove-orphans)
# `up` leaves a running container as it is, and nginx reads its settings only when told to.
docker exec onden-peertest-browser-web-1 nginx -t -q || { echo "browser.nginx.conf is not valid; the site keeps its old settings"; exit 1; }
docker exec onden-peertest-browser-web-1 nginx -s reload > /dev/null 2>&1 || true # one that has just started has read them
for _ in $(seq 30); do [ "$(curl -fsS http://127.0.0.1:5191/build.json 2> /dev/null | grep -o "$sha")" = "$sha" ] && break; sleep 1; done
curl -fsS http://127.0.0.1:5191/build.json | grep -q "$sha" || { echo "127.0.0.1:5191/build.json is not $sha"; exit 1; }
# Older uploads: keep the newest three.
ls -1dt "$B"/releases/*/ | tail -n +4 | xargs -r rm -rf
if tailscale serve status 2>/dev/null | grep -q ":$port "; then echo "tailscale serve :$port already set"
else
  tailscale serve --bg --https="$port" http://127.0.0.1:5191 2>/dev/null \
    || sudo tailscale serve --bg --https="$port" http://127.0.0.1:5191 \
    || { echo "tailscale serve failed; the owner runs: sudo tailscale serve --bg --https=$port http://127.0.0.1:5191"; exit 1; }
fi
# The page asks the centre across origins (browser-app.md §20): the centre's CORS_ORIGIN lists it, the centre's own address stays.
cur=$(sed -n 's/^CORS_ORIGIN=//p' "$T/.env")
case ",$cur," in
  *",$origin,"*) echo "CORS_ORIGIN already lists $origin" ;;
  *) sed -i "s|^CORS_ORIGIN=.*|CORS_ORIGIN=${cur:+$cur,}$origin|" "$T/.env"
     grep -q "^CORS_ORIGIN=.*$origin" "$T/.env" || { echo "could not add $origin to CORS_ORIGIN in $T/.env"; exit 1; }
     echo "CORS_ORIGIN now $(sed -n 's/^CORS_ORIGIN=//p' "$T/.env")"
     ONDEN_BUILD_ID=$(cat "$T/current/BUILD_ID") compose up -d --no-build --no-deps backend
     health ;;
esac
echo "browser version ${sha:0:12} at $origin"
} < /dev/null
REMOTE
  held=   # the call above released it on its way out
  ;;
status)
  remote "$SERVE_PORT" "$BROWSER_PORT" <<'REMOTE'
{
echo "build     $(cat "$T/current/BUILD_ID" 2>/dev/null || echo none)"
echo "data      $(cat "$T/RESTORED_FROM" 2>/dev/null || echo 'never restored')"
# on unless the line is an explicit off value (0 or off; services/peerTransportSwitch.ts); a missing or empty line means on
echo "transport $(case "$(sed -n 's/^ONDEN_PEER_TRANSPORT=//p' "$T/.env" | tr 'A-Z' 'a-z')" in 0|off) echo off ;; *) echo on ;; esac)"
echo "lock      $(cat "$T/lock/owner" 2>/dev/null || echo free)"
echo "nightly   $(cat "$T/reports/LAST" 2>/dev/null || echo 'no result yet')"
a=$(cat "$T/reports/LAST-ATTEMPT" 2>/dev/null || true)
[ -z "$a" ] || [ "$a" = "$(cat "$T/reports/LAST" 2>/dev/null)" ] || echo "          newest attempt: $a"
echo "          next $(systemctl --user show onden-peertest-nightly.timer -p NextElapseUSecRealtime --value 2>/dev/null | grep . || echo 'not scheduled (nightly-install)'); code $(basename "$(readlink "$T/nightly/code-current" 2>/dev/null || echo none)" | cut -c1-12)"
compose ps --format '{{.Name}}\t{{.Status}}' 2>/dev/null || true
docker stats --no-stream --format '{{.Name}}\t{{.MemUsage}}' $(docker ps -q --filter label=com.docker.compose.project=onden-peertest) 2>/dev/null || true
curl -s -o /dev/null -w 'site      %{http_code}\n' http://127.0.0.1:5190/api/site || true
tailscale serve status 2>/dev/null | grep -A2 ":$1" || echo "serve     :$1 not set"
# readlink's own failure decides "none" (in `readlink | sed || echo none` the pipeline's status is sed's)
served=$(readlink "$T/browser/current" 2>/dev/null) || served=none
running=$(docker ps --filter label=com.docker.compose.project=onden-peertest-browser --format '{{.Status}}' 2>/dev/null || true)
echo "browser   ${served#releases/} ${running:-not running}"
tailscale serve status 2>/dev/null | grep -A2 ":$2" || echo "serve     :$2 not set"
} < /dev/null
REMOTE
  ;;
stop)
  remote <<'REMOTE'
{ lock stop; compose stop; } < /dev/null
REMOTE
  ;;
destroy)
  [ "${1:-}" = --yes ] || die "destroy removes the copied data and the serve port: destroy --yes"
  remote "$SERVE_PORT" "$BROWSER_PORT" <<'REMOTE'
{
lock destroy
# The nightly drill: its timer, and its labelled containers. Reports and code stay with $T.
systemctl --user disable --now onden-peertest-nightly.timer 2>/dev/null || true
rm -f ~/.config/systemd/user/onden-peertest-nightly.service ~/.config/systemd/user/onden-peertest-nightly.timer
systemctl --user daemon-reload 2>/dev/null || true
docker ps -aq --filter label=onden-peertest-nightly=1 | xargs -r docker rm -f -v > /dev/null || true
docker network rm onden-peertest-nightly > /dev/null 2>&1 || true
# The tailnet port first, so it goes even when what follows fails (no build yet, half-removed stack).
for p in "$1" "$2"; do
  ! tailscale serve status 2>/dev/null | grep -q ":$p " || tailscale serve --https="$p" off 2>/dev/null || sudo tailscale serve --https="$p" off || echo "remove the serve port by hand: sudo tailscale serve --https=$p off"
done
# The browser version (static files, its own project)
if [ -e "$T/browser/browser.compose.yaml" ]; then (cd "$T/browser" && docker compose -p onden-peertest-browser -f browser.compose.yaml down --remove-orphans) || true; fi
if [ -e "$T/current/compose.yaml" ]; then compose down -v --remove-orphans || true; fi
# Whatever is left of the project without its compose files: by compose's own labels.
docker ps -aq --filter label=com.docker.compose.project=onden-peertest | xargs -r docker rm -f > /dev/null || true
docker volume ls -q --filter label=com.docker.compose.project=onden-peertest | xargs -r docker volume rm > /dev/null || true
docker network ls -q --filter label=com.docker.compose.project=onden-peertest | xargs -r docker network rm > /dev/null || true
docker images 'onden-peertest-*' --format '{{.Repository}}:{{.Tag}}' | xargs -r docker rmi > /dev/null || true
echo "removed; $T (releases, .env) is left: sudo rm -rf $T"
} < /dev/null
REMOTE
  ;;
nightly-install)
  vps "mkdir -p $NIGHTLY/bin /srv/onden-peertest/reports ~/.config/systemd/user && chmod 700 $NIGHTLY /srv/onden-peertest/reports"
  for f in nightly.sh node-in-docker.sh report-filter.sh report-templates.txt; do
    vps "cat > $NIGHTLY/$f.new && chmod 700 $NIGHTLY/$f.new && mv -f $NIGHTLY/$f.new $NIGHTLY/$f" < "$REPO/docker/peertest/$f"
  done
  for f in onden-peertest-nightly.service onden-peertest-nightly.timer; do
    vps "cat > ~/.config/systemd/user/$f" < "$REPO/docker/peertest/$f"
  done
  timer=enable; [ "${1:-}" != --no-timer ] || timer=keep
  remote "$timer" <<'REMOTE'
{
for t in node npx npm; do ln -sfn ../node-in-docker.sh "$T/nightly/bin/$t"; done
# A user's timers run only while the user is logged in, unless the user lingers (systemd's user manager starts at boot).
if [ "$(loginctl show-user "$(id -un)" -p Linger --value 2>/dev/null)" != yes ]; then
  loginctl enable-linger 2>/dev/null || sudo -n loginctl enable-linger "$(id -un)" \
    || { echo "could not turn on lingering for $(id -un); the owner runs: sudo loginctl enable-linger $(id -un)"; exit 1; }
  echo "lingering on for $(id -un) (the user's systemd runs without a login, for the timer)"
fi
systemctl --user daemon-reload
if [ "$1" = enable ]; then systemctl --user enable --now onden-peertest-nightly.timer
else echo "--no-timer: the timer stays $(systemctl --user is-enabled onden-peertest-nightly.timer 2>/dev/null || true)"; fi
systemctl --user list-timers onden-peertest-nightly.timer --no-pager | head -2
[ -e "$T/nightly/code-current" ] || echo "no code yet: scripts/peer-test-centre.sh nightly-code"
} < /dev/null
REMOTE
  ;;
nightly-code)
  git -C "$REPO" fetch -q origin
  sha=$(git -C "$REPO" rev-parse --verify "${1:-origin/sync/next}^{commit}") || die "no commit ${1:-origin/sync/next}"
  nightly_code "$sha"
  ;;
nightly)
  # Through systemd as the timer does (nice, idle I/O, the same limits), but refusing instead of waiting when something is busy.
  remote <<'REMOTE'
{
[ -x "$T/nightly/nightly.sh" ] || { echo "the nightly drill is not installed: scripts/peer-test-centre.sh nightly-install"; exit 1; }
systemd-run --user --pipe --wait --collect --quiet --unit "onden-peertest-nightly-now-$(date +%s)" \
  -p Nice=10 -p IOSchedulingClass=idle -p CPUWeight=20 -p MemoryMax=1G -p TimeoutStartSec=4h \
  /run/current-system/sw/bin/bash "$T/nightly/nightly.sh" run --no-wait
} < /dev/null
REMOTE
  ;;
report)
  [ -z "${1:-}" ] || [[ $1 =~ ^20[0-9]{2}-[0-9]{2}-[0-9]{2}$ ]] || die "report [<YYYY-MM-DD>]"
  git -C "$REPO" fetch -q origin || true
  out=$(remote "${1:-latest}" <<'REMOTE'
{
if [ "$1" = latest ]; then f=$(sed -n 's/.* report=\([^ ]*\).*/\1/p' "$T/reports/LAST" 2>/dev/null)
else f=$(ls -1 "$T/reports/$1"*.txt 2>/dev/null | head -1); fi
[ -n "$f" ] && [ -f "$f" ] || { echo "no nightly report${1#latest}; there are:"; ls -1 "$T/reports" 2>/dev/null | tail -14; exit 1; }
cat "$f"
a=$(cat "$T/reports/LAST-ATTEMPT" 2>/dev/null || true)
case $a in *" report=$f"*|"") ;; *) echo; echo "newest attempt: $a" ;; esac
} < /dev/null
REMOTE
) || { echo "$out"; exit 1; }
  echo "$out"
  code=$(sed -n 's/^code *\([0-9a-f]\{7,\}\).*/\1/p' <<< "$out" | head -1)
  [ -z "$code" ] || behind_sync_next "$code"
  ;;
*) sed -n '2,22p' "$0" | sed 's/^# \{0,1\}//'; exit 1 ;;
esac
