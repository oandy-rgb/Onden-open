#!/usr/bin/env bash
# The peer test centre's nightly drill on oandy-vps (docs/agents/peer-test-centre.md「每夜演練」), installed as
# /srv/onden-peertest/nightly/nightly.sh by `scripts/peer-test-centre.sh nightly-install` and run by the systemd user timer
# onden-peertest-nightly.timer (03:30 Asia/Taipei):
#
#   nightly.sh run [--no-wait]   the newest production backup → scripts/join-dry-run.sh and scripts/restore-drill.sh --bootstrap,
#                                with the code in nightly/code-current; report in /srv/onden-peertest/reports/<date>.txt
#   nightly.sh prepare <sha>     make nightly/code/<sha> (uploaded by the laptop) runnable: npm ci of the backend, its packages built
#   nightly.sh cleanup           remove what a killed run left (labelled containers, the scratch directory, the lock if it is ours)
#
# Production is only READ: the newest of /srv/onden/backups/scheduled/onden-<ts>.sql.gz (+ content) — written every 24 h by
# production's own backup container (pg_dump in its one read-only snapshot) — and the finished /srv/onden/backups/manual-* (a
# deploy's backup; finished = it has its SHA256SUMS), copied into the scratch directory before anything uses it;
# /srv/onden/deploy.lock and the process list. Nothing here starts, stops or connects to production's containers or database.
# Every container this starts is labelled onden-peertest-nightly=1 and has --oom-score-adj 1000 (under memory pressure the kernel
# kills it, not production). Nothing that holds production data has a route off the host: the drill databases start on
# NIGHTLY_NET (an internal network), the conversion database with no network, node in a drill database's namespace or with none.
#
# The report is an ALLOWLIST of whole lines (for_report → report-filter.sh, report-templates.txt): a line of the scripts' output goes
# in only when it is one of the scripts' own line templates with ids, counts and schema names in its slots; anything else is left
# out and counted. The full output stays on this host in nightly/logs/<date>.log (mode 600).
set -euo pipefail
umask 077
export PATH=/run/current-system/sw/bin:/run/wrappers/bin:$PATH

T=/srv/onden-peertest
N=$T/nightly
R=$T/reports
W=$N/work
PROD=/srv/onden
export NIGHTLY_IMAGE=${NIGHTLY_IMAGE:-node:22-alpine3.24}   # the backend image's own build stage (packages/backend/docker/Dockerfile)
export NIGHTLY_NODE_MEMORY=${NIGHTLY_NODE_MEMORY:-2g}
export NIGHTLY_CPUS=${NIGHTLY_CPUS:-2}
export NIGHTLY_NET=onden-peertest-nightly
PG_MEMORY=${NIGHTLY_PG_MEMORY:-1g}
NEED_MB=${NIGHTLY_NEED_MB:-3800}   # MemAvailable to start: node + postgres caps and ~800 MB left for production
FLOOR_MB=${NIGHTLY_FLOOR_MB:-700}  # MemAvailable below this while running: stop (production first)
DISK_FLOOR_MB=${NIGHTLY_DISK_FLOOR_MB:-1024}   # free on / below this while running: stop
WAIT_MIN=${NIGHTLY_WAIT_MIN:-90}   # the timer's run waits this long for a deploy or build to finish, then skips the night
KEEP_DAYS=14
LABEL=onden-peertest-nightly=1
CAPS="--label $LABEL --oom-score-adj 1000 --blkio-weight 100 --cpus $NIGHTLY_CPUS --cpu-shares 256"
DRILL_RUN_ARGS="$CAPS --memory $PG_MEMORY --memory-swap $PG_MEMORY --network $NIGHTLY_NET"

rnd() { od -An -N"$1" -tx1 /dev/urandom | tr -d ' \n'; }
mem_mb() { awk '/^MemAvailable:/ { print int($2 / 1024) }' /proc/meminfo; }
disk_free_mb() { df -Pm / | awk 'NR == 2 { print $4 }'; }

# Production deploying (deploy-vps.sh build, switch and rollback, and restore, hold deploy.lock) or building (a compose process
# can outlive its lock: a cleared lock, or a build started by hand). Prints the reason, or nothing.
prod_busy() {
  if [ -e $PROD/deploy.lock ]; then echo "production is deploying ($(cat $PROD/deploy.lock/owner 2>/dev/null))"; return; fi
  if pgrep -f 'compose -p onden-vps .* build' >/dev/null; then echo "production is building images"; fi
}

take_lock() { # <what>
  mkdir "$T/lock" 2>/dev/null || return 1
  echo "nightly $1 $(date -u +%FT%TZ) pid $$" > "$T/lock/owner"
  LOCKED=1
}
release_lock() {
  [ "${LOCKED:-}" = 1 ] || return 0
  case "$(cat "$T/lock/owner" 2>/dev/null)" in "nightly "*"pid $$") rm -rf "$T/lock" ;; esac
  LOCKED=
}

remove_containers() {
  docker ps -aq --filter "label=$LABEL" | xargs -r docker rm -f -v >/dev/null 2>&1 || true
}
ensure_network() {
  docker network inspect "$NIGHTLY_NET" >/dev/null 2>&1 || docker network create --internal --label "$LABEL" "$NIGHTLY_NET" >/dev/null
  [ "$(docker network inspect -f '{{.Internal}}' "$NIGHTLY_NET")" = true ] || { echo "$NIGHTLY_NET is not an internal network"; return 1; }
}

# Runs "$@" in its own session (so the watchdog can stop the whole tree: the script, its docker clients, node) with output to $W/<name>.out
step() { # <name> <cmd…>
  local name=$1; shift
  setsid -w bash -c 'echo $$ > "$1"; shift; exec "$@"' _ "$W/step.sid" "$@" >"$W/$name.out" 2>&1 &
  local pid=$! rc=0
  wait $pid || rc=$?
  rm -f "$W/step.sid"
  return $rc
}

# Every 15 s while a step runs: production deploying or building, memory or disk running low → stop the step (its traps remove the
# containers) and say why in $W/abort. Also keeps the lowest MemAvailable and free disk seen.
watchdog() {
  local low disk; low=$(mem_mb); disk=$(disk_free_mb)
  while sleep 15; do
    local m d reason; m=$(mem_mb); d=$(disk_free_mb)
    [ "$m" -ge "$low" ] || low=$m; [ "$d" -ge "$disk" ] || disk=$d
    echo "$low $disk" > "$W/low"
    reason=$(prod_busy)
    [ -n "$reason" ] || [ "$m" -ge "$FLOOR_MB" ] || reason="only $m MB of memory available (floor $FLOOR_MB MB)"
    [ -n "$reason" ] || [ "$d" -ge "$DISK_FLOOR_MB" ] || reason="only $d MB free on / (floor $DISK_FLOOR_MB MB)"
    if [ -n "$reason" ]; then
      echo "$reason" > "$W/abort"
      [ -f "$W/step.sid" ] && kill -TERM -- "-$(cat "$W/step.sid")" 2>/dev/null
      sleep 20; [ -f "$W/step.sid" ] && kill -KILL -- "-$(cat "$W/step.sid")" 2>/dev/null
      return 0
    fi
  done
}

# ── prepare <sha>: npm ci for the backend workspace and the packages it runs from dist (the same steps as the server image's build
# stage), in a node container with the network (the registry) and NO production data mounted. Under the same watchdog as a run.
prepare() {
  local sha=$1 dir=$N/code/$1
  [[ $sha =~ ^[0-9a-f]{40}$ ]] || { echo "prepare: not a commit: $sha"; exit 2; }
  [ -d "$dir.src" ] || [ -f "$dir/.nightly-ready" ] || { echo "prepare: $dir.src was not uploaded"; exit 2; }
  if [ -f "$dir/.nightly-ready" ]; then echo "code ${sha:0:12} is already prepared"
  else
    local busy; busy=$(prod_busy); [ -z "$busy" ] || { echo "$busy; try again after it"; exit 3; }
    take_lock "prepare ${sha:0:12}" || { echo "the test centre's lock is held: $(cat "$T/lock/owner" 2>/dev/null)"; exit 3; }
    W=$N/prepare-work
    trap 'stop_children; release_lock; remove_containers; rm -rf "$W"' EXIT; trap 'exit 143' TERM INT
    [ "$(mem_mb)" -ge 2500 ] || { echo "only $(mem_mb) MB available: not installing packages next to production now"; exit 3; }
    [ "$(disk_free_mb)" -ge 3072 ] || { echo "only $(disk_free_mb) MB free on /: not installing packages now"; exit 3; }
    rm -rf "$W" "$dir"; mkdir -p "$W"; mv "$dir.src" "$dir"
    # patch-package fails on a patch for a package that is not installed: take out the frontend-only ones, as the image's Dockerfile does
    rm -f "$dir"/patches/astro+*.patch "$dir"/patches/@codemirror+*.patch "$dir"/patches/pdfjs-dist+*.patch
    local pkgs; pkgs=$(sed -n 's/.*"packages": *\[\(.*\)\].*/\1/p' "$dir/packages/backend/docker/runtime-packages.json" | tr -d '" ' | tr ',' ' ')
    local build="npm ci --workspace=packages/backend --no-audit --no-fund"
    for p in $pkgs; do build="$build && npm run build --workspace=packages/$p"; done
    echo "== npm ci and build ($pkgs) at ${sha:0:12}"
    watchdog & WD_PID=$!; local rc=0
    # shellcheck disable=SC2086  # CAPS is a list of words
    step prepare docker run --rm $CAPS --memory 2g --memory-swap 2g \
      --user "$(id -u):$(id -g)" -e HOME=/tmp/home -v "$dir:$dir" -w "$dir" "$NIGHTLY_IMAGE" sh -c "mkdir -p /tmp/home && $build" || rc=$?
    kill "$WD_PID" 2>/dev/null || true; wait "$WD_PID" 2>/dev/null || true; WD_PID=
    cp "$W/prepare.out" "$N/prepare-${sha:0:12}.log"
    [ ! -f "$W/abort" ] || { echo "prepare stopped: $(cat "$W/abort")"; rm -rf "$dir"; exit 3; }
    [ $rc = 0 ] || { tail -30 "$N/prepare-${sha:0:12}.log"; echo "prepare failed, log $N/prepare-${sha:0:12}.log"; rm -rf "$dir"; exit 1; }
    touch "$dir/.nightly-ready"
  fi
  ln -sfn "code/$sha" "$N/code-current.new" && mv -T "$N/code-current.new" "$N/code-current"
  # older code: keep the one in use and the newest other one
  { ls -1dt "$N"/code/*/ 2>/dev/null | grep -v "/$sha/$" || true; } | tail -n +2 | xargs -r rm -rf
  find "$N" -maxdepth 1 -name 'prepare-*.log' -mtime +$((KEEP_DAYS - 1)) -delete
  echo "nightly code is now ${sha:0:12}"
}

# ── stage <code>: the newest production backup, copied into $W/backup as a manual-<ts> folder (database.dump, content.tar,
# SHA256SUMS), which both scripts read. Writes "<name>\t<epoch>" to $W/backup.meta. Run as a step (its own process: the watchdog
# can stop it). The last line it prints is why it failed.
stage() {
  local code=$1 sql="" man="" s_epoch=0 m_epoch=0 d
  sql=$(ls -1 $PROD/backups/scheduled/onden-[0-9]*.sql.gz 2>/dev/null | sort | tail -1 || true)
  # a manual-* is finished when its SHA256SUMS is there (backup-vps.sh writes it last)
  for d in $(ls -1d $PROD/backups/manual-* 2>/dev/null | sort -r); do [ -f "$d/SHA256SUMS" ] && { man=$d; break; }; done
  [ -z "$sql" ] || s_epoch=$(stat -c %Y "$sql")
  [ -z "$man" ] || m_epoch=$(stat -c %Y "$man/SHA256SUMS")
  local ts="" content="" size_mb
  if [ -n "$man" ] && [ "$m_epoch" -ge "$s_epoch" ]; then
    size_mb=$(du -cm "$man/database.dump" "$man/content.tar" | tail -1 | cut -f1)
  else
    [ -n "$sql" ] || { echo "no backup in $PROD/backups"; return 1; }
    ts=$(basename "$sql" .sql.gz); ts=${ts#onden-}
    content=$PROD/backups/scheduled/onden-content-$ts.tar.gz
    [ -f "$content" ] || { echo "the scheduled backup $ts has no content archive"; return 1; }
    size_mb=$(du -cm "$sql" "$content" | tail -1 | cut -f1)
  fi
  # room: the copy, the restored databases and their dumps, the unpacked content: three times the backup and 2 GB
  local need=$(( 3 * size_mb + 2048 ))
  [ "$(disk_free_mb)" -ge "$need" ] || { echo "only $(disk_free_mb) MB free on /, the drill needs $need MB"; return 1; }
  mkdir -p "$W/backup"
  if [ -z "$ts" ]; then
    printf '%s\t%s\n' "$(basename "$man")" "$m_epoch" > "$W/backup.meta"
    cp "$man/database.dump" "$man/content.tar" "$man/SHA256SUMS" "$W/backup/" || { echo "could not copy $(basename "$man")"; return 1; }
    (cd "$W/backup" && sha256sum -c --quiet SHA256SUMS) || { echo "the copy of $(basename "$man") does not match its SHA256SUMS"; return 1; }
    return 0
  fi
  printf '%s\t%s\n' "scheduled onden-$ts" "$s_epoch" > "$W/backup.meta"
  # The backup container writes plain SQL (pg_dump --clean --if-exists); the scripts read pg_dump -Fc. Load it into a throwaway
  # database (no network, capped) and dump that: the same rows, in the format a deploy's backup has.
  local c pw ok=0
  c=onden-drill-convert-$(rnd 6); pw=$(rnd 12)
  docker build -q -t onden-drill-postgres:local "$code/docker/postgres" >/dev/null || { echo "building docker/postgres failed"; return 1; }
  # shellcheck disable=SC2086  # CAPS is a list of words
  docker run -d --name "$c" $CAPS --memory "$PG_MEMORY" --memory-swap "$PG_MEMORY" --network none -e POSTGRES_PASSWORD="$pw" \
    -e POSTGRES_DB=convert_drill onden-drill-postgres:local postgres -c shared_preload_libraries=pg_stat_statements >/dev/null \
    || { echo "the conversion database did not start"; return 1; }
  for _ in $(seq 90); do docker exec "$c" pg_isready -h 127.0.0.1 -U postgres -d convert_drill >/dev/null 2>&1 && { ok=1; break; }; sleep 1; done
  [ $ok = 1 ] || { echo "the conversion database did not start"; return 1; }
  gunzip -c "$sql" | sed -f "$code/scripts/lib/strip-age.sed" \
    | awk '{ print } /^-- PostgreSQL database dump complete$/ { done = 1 } END { exit done ? 0 : 7 }' \
    | docker exec -i "$c" psql -U postgres -d convert_drill -X -q -v ON_ERROR_STOP=1 >/dev/null 2>"$W/convert.err" \
    || { echo "loading onden-$ts.sql.gz failed (pipe ${PIPESTATUS[*]}; incomplete dump = 7)"; return 1; }
  docker exec "$c" pg_dump -U postgres -d convert_drill -Fc > "$W/backup/database.dump" || { echo "pg_dump of the conversion failed"; return 1; }
  docker rm -f -v "$c" >/dev/null
  # content: the container archives content/ (site-bundles left out); a manual backup's content.tar is the volume's root
  mkdir "$W/content"
  gunzip -c "$content" | tar -x -C "$W/content" --strip-components=1 --no-same-owner --no-same-permissions \
    || { echo "onden-content-$ts.tar.gz does not unpack"; return 1; }
  { tar -C "$W/content" -cf "$W/backup/content.tar" . && rm -rf "$W/content"; } || { echo "could not repack the content"; return 1; }
  (cd "$W/backup" && sha256sum database.dump content.tar > SHA256SUMS) || { echo "could not write SHA256SUMS"; return 1; }
}

# ── The report: docker/peertest/report-filter.sh (installed beside this file) keeps only the lines that are, whole, one of the
# templates in report-templates.txt: the scripts' own lines, their variable parts narrowed to ids, counts and the schema's names.
# Everything else (an error's detail, a stack, pg_restore's COPY context, a file name, any free text) is left out and counted.
# At most 200 lines per script. A filter that fails lets nothing through.
for_report() { # <output file> <code dir>
  local out=$1 code=$2 total kept
  total=$(wc -l < "$out")
  if ! bash "$N/report-filter.sh" "$code" < "$out" > "$W/report.kept" 2>"$W/report.err"; then
    echo "  (the report filter failed: output left out)"; return 0
  fi
  kept=$(wc -l < "$W/report.kept")
  head -n 200 "$W/report.kept"
  [ "$kept" -le 200 ] || echo "  … and $((kept - 200)) more lines"
  [ "$total" -eq "$kept" ] || echo "  ($((total - kept)) lines not in the scripts' own templates left out; the full output is in the log on oandy-vps)"
}
# One line through the same filter (the reason from the stage step), or the fallback.
filtered_line() { # <line> <code dir> <fallback>
  local kept
  kept=$(printf '%s\n' "$1" | bash "$N/report-filter.sh" "$2" 2>/dev/null) || kept=""
  printf '%s' "${kept:-$3}"
}

# The watchdog and a running step (its own session) go with the run, whatever ends it (a TERM from systemctl stop or
# ONDEN_STOP_NIGHTLY, an error): nothing is left orphaned holding a database or the memory.
stop_children() {
  [ -z "${WD_PID:-}" ] || { kill "$WD_PID" 2>/dev/null || true; }
  [ ! -f "$W/step.sid" ] || { kill -TERM -- "-$(cat "$W/step.sid")" 2>/dev/null || true; sleep 5; kill -KILL -- "-$(cat "$W/step.sid" 2>/dev/null)" 2>/dev/null || true; }
}

run() {
  local nowait=${1:-}
  mkdir -p "$R" "$N/logs"
  local day stamp start report log script args
  day=$(date +%F); stamp=$(date '+%F %T %Z'); start=$(date +%s)
  log=$N/logs/$day.log
  local result="" why="" join="SKIP" drill="SKIP" join_s="" drill_s="" code="" sha="none" low="" backup_name=none backup_epoch=0
  exec 3>>"$log"; echo "==== $stamp nightly run" >&3

  # 1. wait for production and the test centre to be quiet (the timer waits; an on-demand run refuses)
  local waited=0 busy
  while :; do
    busy=$(prod_busy)
    [ -n "$busy" ] || ! [ -e "$T/lock" ] || busy="the test centre's lock is held ($(cat "$T/lock/owner" 2>/dev/null))"
    [ -n "$busy" ] || take_lock run || busy="the test centre's lock was just taken"
    [ -n "$busy" ] || break
    if [ -n "$nowait" ] || [ $waited -ge "$WAIT_MIN" ]; then result=SKIP; why="$busy"; break; fi
    echo "waiting: $busy" >&3; sleep 300; waited=$((waited + 5))
  done
  if [ -z "$result" ]; then
    trap 'stop_children; release_lock; remove_containers; rm -rf "$W"' EXIT; trap 'exit 143' TERM INT
    busy=$(prod_busy)   # a deploy that started between the look and the lock
    if [ -n "$busy" ]; then result=SKIP; why=$busy
    elif [ "$(mem_mb)" -lt "$NEED_MB" ]; then result=SKIP; why="only $(mem_mb) MB of memory available (needs $NEED_MB MB)"
    elif ! code=$(readlink -e "$N/code-current") || ! [ -f "$code/.nightly-ready" ]; then result=SKIP; why="no prepared code (scripts/peer-test-centre.sh nightly-code)"
    elif ! ensure_network >&3 2>&1; then result=ERROR; why="could not make the internal network $NIGHTLY_NET"
    fi
  fi
  [ -z "$code" ] || sha=$(cat "$code/REVISION" 2>/dev/null || basename "$code")

  if [ -z "$result" ]; then
    rm -rf "$W"; mkdir -p "$W/tmp"
    watchdog & WD_PID=$!
    # node, npx, npm: node-in-docker.sh (no node on this host)
    local env=(env PATH="$N/bin:$PATH" TMPDIR="$W/tmp" NIGHTLY_MOUNTS="$code:$W" ONDEN_DRILL_RUN_ARGS="$DRILL_RUN_ARGS"
               NODE_OPTIONS="--max-old-space-size=1536")
    local t rc=0
    step stage bash "$0" stage "$code" || rc=$?
    { cat "$W/stage.out"; [ ! -f "$W/convert.err" ] || cat "$W/convert.err"; } >&3
    [ ! -f "$W/backup.meta" ] || IFS=$'\t' read -r backup_name backup_epoch < "$W/backup.meta"
    if [ ! -f "$W/abort" ] && [ $rc != 0 ]; then result=ERROR
      why="could not stage the backup: $(filtered_line "$(tail -1 "$W/stage.out")" "$code" "the reason is in the log on oandy-vps")"
    fi
    for s in join drill; do
      [ -z "$result" ] && [ ! -f "$W/abort" ] || break
      case $s in
        join) script=$code/scripts/join-dry-run.sh; args=("$W/backup") ;;
        drill) script=$code/scripts/restore-drill.sh; args=("$W/backup" --bootstrap) ;;
      esac
      if ! [ -f "$script" ]; then printf -v "$s" '%s' "SKIP (this code has no $(basename "$script"))"; continue; fi
      if ! grep -q ONDEN_DRILL_RUN_ARGS "$script"; then printf -v "$s" '%s' "SKIP (this code's $(basename "$script") takes no memory cap)"; continue; fi
      t=$(date +%s); rc=0
      step "$s" "${env[@]}" bash "$script" "${args[@]}" || rc=$?
      printf -v "${s}_s" '%s' $(( $(date +%s) - t ))
      # 1 = the script found problems in the data. Anything else (2 usage/environment, 130 stopped, 137 killed: out of memory)
      # is the drill not working, not the data failing it.
      case $rc in 0) printf -v "$s" PASS ;; 1) printf -v "$s" 'FAIL (exit 1: problems found)' ;; *) printf -v "$s" '%s' "ERROR (exit $rc: the drill could not run)" ;; esac
      { echo "---- $s (exit $rc)"; cat "$W/$s.out"; } >&3
    done
    kill "$WD_PID" 2>/dev/null || true; wait "$WD_PID" 2>/dev/null || true; WD_PID=
    low=$(cat "$W/low" 2>/dev/null || true)
    if [ -f "$W/abort" ]; then result=ABORTED; why=$(cat "$W/abort")
    elif [ -n "$result" ]; then :
    elif [[ $join == FAIL* || $drill == FAIL* ]]; then result=FAIL
    elif [[ $join == ERROR* || $drill == ERROR* ]]; then result=ERROR; why="a step could not run (see its line)"
    elif [[ $join == PASS && $drill == PASS ]]; then result=PASS
    else result=SKIP; why="a step could not run with this code"
    fi
  fi

  local age="?"; [ "$backup_epoch" = 0 ] || age=$(( (start - backup_epoch) / 3600 ))
  # <date>.txt is the day's result (a later run that day replaces it); a night without a result about the data (skipped, stopped,
  # the drill itself broken) is <date>.<skip|aborted|error>.txt and does not replace LAST, which deploy-vps.sh reads.
  case $result in PASS|FAIL) report=$R/$day.txt ;; *) report=$R/$day.$(tr '[:upper:]' '[:lower:]' <<<"$result").txt ;; esac
  {
    echo "Onden nightly drill, oandy-vps, $stamp"
    echo "result   $result${why:+ — $why}"
    echo "code     $sha (nightly-code; compare with origin/sync/next: scripts/peer-test-centre.sh report)"
    echo "backup   $backup_name (${age} h old at the start)"
    echo "join     $join${join_s:+ in ${join_s}s}   scripts/join-dry-run.sh"
    echo "drill    $drill${drill_s:+ in ${drill_s}s}   scripts/restore-drill.sh --bootstrap"
    echo "took     $(( $(date +%s) - start ))s; lowest MemAvailable / free disk ${low:-?} MB; caps: node $NIGHTLY_NODE_MEMORY, postgres $PG_MEMORY, $NIGHTLY_CPUS CPUs each"
    for s in join drill; do
      [ -f "$W/$s.out" ] || continue
      echo; echo "--- $s (only the scripts' own wording with ids and counts; the full output stays on oandy-vps in $log)"
      for_report "$W/$s.out" "$code"
    done
  } > "$report"
  chmod 600 "$report"
  local line
  line="$(date '+%F %T') result=$result join=${join%% *} drill=${drill%% *} code=$sha backup=${backup_name// /:} age=${age}h report=$report${why:+ why=${why// /_}}"
  echo "$line" > "$R/LAST-ATTEMPT"
  case $result in PASS|FAIL) echo "$line" > "$R/LAST" ;; esac
  cat "$report" >&3
  find "$R" -maxdepth 1 -name '20*.txt' -mtime +$((KEEP_DAYS - 1)) -delete
  find "$N/logs" -maxdepth 1 -name '20*.log' -mtime +$((KEEP_DAYS - 1)) -delete
  cat "$report"
  [ "$result" = PASS ]
}

# After the service ends (ExecStopPost), by deploy-vps.sh (ONDEN_STOP_NIGHTLY=1) or by hand. A nightly run or prepare that is still
# alive (an on-demand run while the timer's run skipped) is left alone; otherwise its leftovers go, and its lock if its process is gone.
cleanup() {
  local owner; owner=$(cat "$T/lock/owner" 2>/dev/null || true)
  case $owner in "nightly "*)
    if kill -0 "${owner##* }" 2>/dev/null; then echo "a nightly run is still going ($owner): nothing removed"; return 0; fi
    rm -rf "$T/lock" ;;
  esac
  remove_containers
  rm -rf "$W" "$N/prepare-work"
}

cmd=${1:-}; shift || true
case $cmd in
  run) run "${1:-}" ;;
  prepare) prepare "${1:?prepare <sha>}" ;;
  stage) stage "${1:?stage <code>}" ;;   # (run's first step, in its own process)
  cleanup) cleanup ;;
  *) sed -n '2,10p' "$0"; exit 2 ;;
esac
