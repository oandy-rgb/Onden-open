#!/usr/bin/env bash
# Self-test for scripts/deploy-vps.sh: going back (rollback, check, the switch's health check), a build with no room, the lock: no VPS, no Docker.
# A fake `ssh` runs the remote script here, with /srv/onden moved into a temporary folder; a fake `docker` keeps image tags,
# the running backend and the database's migration list in files. A backend is healthy only when its image has a file for
# every migration of the database, which is what the real one checks (db.ts DatabaseNewerThanCodeError).
#   scripts/deploy-rollback-selftest.sh
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# ONDEN_SELFTEST_SCRIPT: run the cases against another copy of deploy-vps.sh (to see them fail on an old one)
SCRIPT=${ONDEN_SELFTEST_SCRIPT:-$HERE/deploy-vps.sh}
T="$(mktemp -d)"; trap 'rm -rf "$T"' EXIT
SRV=$T/srv FAKE=$T/state CALLS=$T/calls
mkdir -p "$T/bin" "$T/repo/scripts"

cat > "$T/bin/ssh" <<'STUB'
#!/usr/bin/env bash
shift 3 # -o BatchMode=yes <host>
cmd=${*//\/srv\/onden/$SRV}
case "$cmd" in
  "bash -s"*) sed "s|/srv/onden|$SRV|g" | bash -c "$cmd" ;;
  *) bash -c "$cmd" < /dev/null ;;
esac
STUB

cat > "$T/bin/docker" <<'STUB'
#!/usr/bin/env bash
echo "docker $*" >> "$CALLS"
img() { local ref=$1; echo "$FAKE/images/${ref%%:*}/${ref#*:}"; }
case "$1 $2" in
  "image inspect") ref=${!#}; [[ -f $(img "$ref") ]] || exit 1; cat "$(img "$ref")" ;;
  "rmi "*) for ref in "${@:2}"; do rm "$(img "$ref")"; done ;;
  "tag "*) mkdir -p "$(dirname "$(img "$3")")"; cp "$(img "$2")" "$(img "$3")" ;;
  "images onden-vps-backend"|"images onden-vps-frontend") ls "$FAKE/images/$2" ;;
  "images onden-vps-*") [[ ${FAKE_TAGS_FAIL:-0} == 0 ]] || exit 1; ls "$FAKE/images/onden-vps-backend" "$FAKE/images/onden-vps-frontend" | grep -v -e : -e '^$' ;;
  "ps -aq") [[ ${FAKE_PS_FAIL:-0} == 0 ]] || exit 1; [[ ${FAKE_NO_CONTAINERS:-0} != 0 ]] || echo c1 ;;
  "compose "*)
    if [[ " $* " == *" build "* ]]; then # both images are named before the disk runs out, as on 2026-12-25
      cat "$SRV/deploy.lock/owner" > "$FAKE/lock-while-building" 2> /dev/null || true
      for svc in "${@:$#-1}"; do echo new > "$FAKE/images/onden-vps-$svc/$ONDEN_VERSION"; done
      [[ ${FAKE_BUILD_FAIL:-0} == 0 ]]; exit
    fi
    [[ " $* " == *" up "* ]] || exit 0
    [[ ${FAKE_UP_FAIL:-0} == 0 ]] || exit 1
    [[ ${FAKE_UP_STALE:-0} != 0 ]] || cp "$FAKE/images/onden-vps-backend/latest" "$FAKE/running"
    # the backend applies its pending migrations as it starts
    for m in ${FAKE_MIGRATES:-}; do echo "$m" >> "$FAKE/db"; done
    echo "${ONDEN_BUILD_ID:-}" > "$FAKE/build" ;;
  "exec onden-vps-backend-1") [[ ${FAKE_HEALTH_FAIL:-0} == 0 ]] && "$(dirname "$0")/healthy"; exit ;;
  "exec onden-vps-nginx-1") [[ ${FAKE_NGINX_FAIL:-0} == 0 ]]; exit ;;
  "exec onden-vps-postgres-1")
    [[ ${FAKE_DB_FAIL:-0} == 0 ]] || exit 2
    if [[ $* == *pg_database* ]]; then cat "$FAKE/copies" 2> /dev/null; else cat "$FAKE/db"; fi ;;
  "exec -i") # pg_restore of the backup's schema_migrations table, the dump on stdin; a dump saying UNREADABLE fails
    dump=$(cat)
    [[ $dump != *UNREADABLE* ]] || exit 1
    echo "COPY public.schema_migrations (version, applied_at) FROM stdin;"
    sed 's/$/\t2026-01-01/' <<< "$dump"
    echo '\.' ;;
  "inspect -f")
    case "$3" in
      '{{.Image}}') cat "$FAKE/running" ;;
      *State.Running*) echo true ;;
      *Destination*) echo "$SRV/releases/$(cat "$SRV/current/REVISION")/docker/nginx/nginx.conf" ;;
      *.Source*) [[ ${FAKE_MOUNTS_FAIL:-0} == 0 ]] || exit 1; cat "$FAKE/mounts" 2> /dev/null ;;
    esac ;;
esac
exit 0
STUB
cat > "$T/bin/healthy" <<'STUB'
#!/usr/bin/env bash
[[ ${FAKE_DOWN:-0} == 0 ]] || exit 1
known=$FAKE/known/$(cat "$FAKE/running")
[[ -f $known ]] && ! grep -qvxFf "$known" "$FAKE/db"
STUB
cat > "$T/bin/curl" <<'STUB'
#!/usr/bin/env bash
# /api/site carries the build id; the app page (/) the policy nginx adds, which nginx also puts on its own 502 page.
csp='Content-Security-Policy-Report-Only: default-src self\r\n'
[[ ${FAKE_NO_CSP:-0} == 0 ]] || csp=
up=0; "$(dirname "$0")/healthy" || up=1
case "${!#}" in
  http://127.0.0.1:5180/)
    if [[ $up == 0 && ${FAKE_PAGE_DOWN:-0} == 0 ]]; then printf "HTTP/1.1 200 OK\r\n${csp}\r\n"
    else printf "HTTP/1.1 502 Bad Gateway\r\n${csp}\r\n"; fi ;;
  http://127.0.0.1:5180/api/site)
    if [[ $up == 0 ]]; then printf 'HTTP/1.1 200 OK\r\nX-Onden-Build: %s\r\n\r\n' "${FAKE_SERVED:-$(cat "$FAKE/build")}"
    else printf 'HTTP/1.1 502 Bad Gateway\r\n\r\n'; fi ;;
  *) printf 'HTTP/1.1 404 Not Found\r\n\r\n' ;;
esac
STUB
printf '#!/usr/bin/env bash\nexit 0\n' > "$T/bin/sleep"
# three of the lookups of keep_releases are not docker's. The ls one still prints: a list that came back short, or whole, with a failure.
printf '#!/usr/bin/env bash\n[[ ${FAKE_READLINK_FAIL:-0} == 0 ]] || exit 1; [[ -z ${FAKE_READLINK_SAYS:-} ]] || { echo "$FAKE_READLINK_SAYS"; exit 0; }; exec %s "$@"\n' "$(command -v readlink)" > "$T/bin/readlink"
printf '#!/usr/bin/env bash\n[[ ${FAKE_SORT_FAIL:-0} == 0 || $* != -u ]] || exit 2; exec %s "$@"\n' "$(command -v sort)" > "$T/bin/sort"
printf '#!/usr/bin/env bash\n[[ ${FAKE_LS_FAIL:-0} != 0 && ${!#} == */REVISION ]] || exec %s "$@"; %s "$@"; exit 2\n' "$(command -v ls)" "$(command -v ls)" > "$T/bin/ls"
printf '#!/usr/bin/env bash\n[[ "$*" == *" --output=avail "* ]] || exit 1; echo Avail; echo "  ${FAKE_FREE_MB:-20480}M"\n' > "$T/bin/df"
chmod +x "$T/bin/"*

# the laptop's repo: the script resolves commits in the one it lives in
cp "$SCRIPT" "$T/repo/scripts/deploy-vps.sh"
chmod +x "$T/repo/scripts/deploy-vps.sh"
git() { command git -C "$T/repo" -c user.name=selftest -c user.email=selftest@example.invalid -c commit.gpgsign=false -c core.hooksPath=/dev/null "$@"; }
git init -q; git add scripts; git commit -qm selftest; git remote add origin "$T/repo"
NEXT=$(git rev-parse HEAD); TREE=$(git rev-parse 'HEAD^{tree}' | cut -c1-12)
OLD=$(printf 'a%.0s' {1..40}) NEW=$(printf 'b%.0s' {1..40}) BEFORE=before-aaaaaaa
export PATH="$T/bin:$PATH" SRV FAKE CALLS RESTORED=$T/restored ONDEN_VPS_HOST=testhost

arrived() { touch -d "$1" "$SRV/releases/$2/REVISION" "$SRV/releases/$2/BUILD_ID" "$SRV/releases/$2"; } # <date> <sha>: uploaded and switched to then
switched_on() { touch -d "$1" "$SRV/releases/$2/BUILD_ID"; } # <date> <sha>: switched to later than it was uploaded
release() { # <sha> <migration>…
  local d=$SRV/releases/$1 m; shift
  mkdir -p "$d/packages/backend/db/migrations" "$d/docker/nginx" "$d/scripts"
  for m in "$@"; do : > "$d/packages/backend/db/migrations/$m.sql"; done
  echo "${d##*/}" > "$d/REVISION"; echo "${d##*/}" > "$d/BUILD_ID"; printf '    add_header Content-Security-Policy-Report-Only $app_csp always;\n' > "$d/docker/nginx/nginx.conf"
}
backup() { # <stamp> <migration>…
  local d=$SRV/backups/manual-$1; shift
  mkdir -p "$d"; printf '%s\n' "$@" > "$d/database.dump"; echo sums > "$d/SHA256SUMS"
}
fresh() { # the server after a switch from OLD to NEW, which brought migration 003
  rm -rf "$SRV" "$FAKE" "$RESTORED"; : > "$CALLS"
  mkdir -p "$SRV/shared" "$SRV/backups" "$FAKE/known" "$FAKE/images/onden-vps-backend" "$FAKE/images/onden-vps-frontend"
  release "$OLD" 001_a 002_b
  release "$NEW" 001_a 002_b 003_c
  # the restore scripts leave a mark: nothing under test may run them
  local s; for s in restore-vps.sh restore.sh; do printf '#!/usr/bin/env bash\necho "$0 $*" >> "$RESTORED"\n' > "$SRV/releases/$NEW/scripts/$s"; chmod +x "$SRV/releases/$NEW/scripts/$s"; done
  ln -s "$SRV/releases/$NEW" "$SRV/current"
  local svc
  for svc in backend frontend; do
    echo old > "$FAKE/images/onden-vps-$svc/$BEFORE"
    echo new > "$FAKE/images/onden-vps-$svc/latest"
  done
  printf '001_a\n002_b\n' > "$FAKE/known/old"; printf '001_a\n002_b\n003_c\n' > "$FAKE/known/new"
  cp "$FAKE/known/new" "$FAKE/db"; echo new > "$FAKE/running"; echo "$NEW" > "$FAKE/build"
  backup 20260101000000 001_a
  backup 20260102000000 001_a 002_b               # made before the deploy
  backup 20260102500000 001_a 002_b               # unfinished: no SHA256SUMS
  rm "$SRV/backups/manual-20260102500000/SHA256SUMS"
  backup 20260102600000 001_a 002_b               # an empty SHA256SUMS: restore.sh would refuse it
  : > "$SRV/backups/manual-20260102600000/SHA256SUMS"
  backup 20260103000000 001_a 002_b 003_c         # made after it: the old version cannot open it
  mkdir "$SRV/backups/manual-before-big-change"   # a folder a person made: not one of backup.sh's, whatever its name sorts as
  cp "$SRV/backups/manual-20260101000000/"* "$SRV/backups/manual-before-big-change/"
}

fail=0 out="" rc=0
run() { out=$("$T/repo/scripts/deploy-vps.sh" "$@" 2>&1) && rc=0 || rc=$?; }
check() { if "${@:2}"; then echo "  ✓ $1"; else echo "  ✗ $1"; fail=1; fi; }
says() { grep -qF -- "$1" <<< "$out"; }
silent() { ! says "$1"; }
image() { cat "$FAKE/images/onden-vps-$1/latest"; }
db_untouched() { [[ ! -e $RESTORED ]] && cmp -s "$FAKE/db" "$FAKE/known/new" && ! grep -qvE "SELECT version FROM schema_migrations|pg_restore -a -t schema_migrations -f -" <(grep -E "psql|pg_restore|restore" "$CALLS"); }
RESTORE_LINE="ssh testhost bash $SRV/releases/$NEW/scripts/restore-vps.sh $SRV/backups/manual-20260102000000 --yes --with-content"

echo "rollback past a migration"
fresh; run rollback "$BEFORE" --backend
check "exit non-zero" test "$rc" -ne 0
check "says the server is down" says "SERVER DOWN"
check "does not say it rolled back" silent "rolled back"
check "the images are switched first" test "$(image backend) $(image frontend)" = "old old"
check "prints the restore of the backup made before the deploy" says "$RESTORE_LINE"
check "then the check" says "scripts/deploy-vps.sh check $BEFORE"
check "restores nothing by itself" db_untouched

echo "… the person restores that backup, then checks"
cp "$SRV/backups/manual-20260102000000/database.dump" "$FAKE/db"
run check "$BEFORE"
check "exit 0" test "$rc" -eq 0
check "served as the old version" says "X-Onden-Build $OLD"

echo "check: another version answers"
run check "$NEW"
check "exit non-zero" test "$rc" -ne 0
check "says which" says "X-ONDEN-BUILD MISMATCH: '$OLD', want $NEW"

echo "check: the server is down"
FAKE_DOWN=1 run check "$BEFORE"
check "exit non-zero" test "$rc" -ne 0
check "says so" says "SERVER DOWN"

echo "rollback run a second time, still not restored"
fresh; run rollback "$BEFORE" --backend; run rollback "$BEFORE" --backend
check "exit non-zero" test "$rc" -ne 0
check "prints the same restore" says "$RESTORE_LINE"

echo "a newer finished backup cannot be read: said, not passed over in silence"
fresh; echo UNREADABLE > "$SRV/backups/manual-20260102000000/database.dump"
run rollback "$BEFORE" --backend
check "names the one skipped and why" says "skipped manual-20260102000000: its database.dump could not be read"
check "offers the one before it" says "$SRV/backups/manual-20260101000000 --yes"

echo "no backup the old version can open"
fresh; rm -rf "$SRV/backups/manual-20260101000000" "$SRV/backups/manual-20260102000000" "$SRV/backups/manual-before-big-change"
run rollback "$BEFORE" --backend
check "exit non-zero" test "$rc" -ne 0
check "says there is none" says "NO BACKUP THAT $BEFORE CAN OPEN"
check "prints the way forward" says "scripts/deploy-vps.sh deploy $NEW --backend"
check "offers no restore" silent "restore-vps.sh"

echo "rollback with no migration in between"
fresh; cp "$FAKE/known/old" "$FAKE/db"; run rollback "$BEFORE" --backend
check "exit 0" test "$rc" -eq 0
check "says it rolled back" says "rolled back backend frontend to $BEFORE"
check "checked the version served" says "X-Onden-Build $OLD"
check "no restore asked for" silent "restore-vps.sh"

echo "rollback, nothing is served afterwards"
fresh; cp "$FAKE/known/old" "$FAKE/db"; FAKE_DOWN=1 run rollback "$BEFORE" --backend
check "exit non-zero" test "$rc" -ne 0
check "says the server is down" says "SERVER DOWN"
check "does not say it rolled back" silent "rolled back"

echo "rollback, docker compose up fails"
fresh; FAKE_UP_FAIL=1 run rollback "$BEFORE" --backend
check "exit non-zero" test "$rc" -ne 0
check "offers no restore while the new backend may still start" silent "restore-vps.sh"

echo "… and run again, as it says: the replaced images keep their tag"
run rollback "$BEFORE" --backend
check "broken- still names the new image" test "$(cat "$FAKE/images/onden-vps-backend/broken-bbbbbbb")" = new

echo "the backend does not answer, whatever nginx serves"
fresh; cp "$FAKE/known/old" "$FAKE/db"; FAKE_HEALTH_FAIL=1 run rollback "$BEFORE" --backend
check "exit non-zero" test "$rc" -ne 0
check "says the server is down" says "SERVER DOWN"

echo "rollback, nginx does not reload"
fresh; cp "$FAKE/known/old" "$FAKE/db"; FAKE_NGINX_FAIL=1 run rollback "$BEFORE" --backend
check "exit non-zero" test "$rc" -ne 0
check "does not say it rolled back" silent "rolled back"

echo "rollback while another deploy holds the lock"
fresh; mkdir "$SRV/deploy.lock"; run rollback "$BEFORE" --backend
check "exit non-zero" test "$rc" -ne 0
check "nothing switched" test "$(image backend) $(image frontend)" = "new new"
check "the other one's lock is left" test -d "$SRV/deploy.lock"

# An upload that was cut off leaves <sha>.part: it is not a release, whatever its name starts with.
echo "rollback and check, only a cut-off upload of that release"
fresh; cp "$FAKE/known/old" "$FAKE/db"; mv "$SRV/releases/$OLD" "$SRV/releases/$OLD.part"
run rollback "$BEFORE" --backend
check "exit non-zero" test "$rc" -ne 0
check "says there is no release" says "no release directory for $BEFORE"
check "nothing switched" test "$(image backend) $(image frontend) $(cat "$SRV/current/REVISION")" = "new new $NEW"
run check "$BEFORE"
check "check: exit non-zero" test "$rc" -ne 0
check "check: says there is no release" says "no release directory for ${BEFORE#before-}"

# The restore is mentioned under one condition only (needs_restore): this run made the backend the old version AND the database
# was read and holds more than that version knows. Each way of failing that is not that, listed; none may say "restore".
no_restore() { # <case> <db: old|new> <VAR=value> <rollback args>...
  local name=$1 db=$2 broken=$3; shift 3
  fresh; cp "$FAKE/known/$db" "$FAKE/db"; export "${broken?}"; run rollback "$BEFORE" "$@"; unset "${broken%%=*}"
  check "$name: exit non-zero" test "$rc" -ne 0
  check "$name: says nothing about a restore" test -z "$(grep -i restore <<< "$out")"
}
echo "no restore mentioned: the database is one the old version opens"
no_restore "nginx" old FAKE_NGINX_FAIL=1 --backend
no_restore "another version served (port, environment)" old FAKE_SERVED=somethingelse --backend
no_restore "backend late to answer" old FAKE_HEALTH_FAIL=1 --backend
no_restore "nothing served" old FAKE_DOWN=1 --backend
echo "no restore mentioned: the backend was not made the old version"
no_restore "frontend only, nginx" new FAKE_NGINX_FAIL=1
no_restore "frontend only, another version" new FAKE_SERVED=somethingelse
no_restore "frontend only, nothing served" new FAKE_DOWN=1
no_restore "docker compose up fails" new FAKE_UP_FAIL=1 --backend
export FAKE_DOWN=1; no_restore "the backend container was not made again" new FAKE_UP_STALE=1 --backend; unset FAKE_DOWN
echo "no restore mentioned: the database could not be read"
no_restore "postgres does not answer" new FAKE_DB_FAIL=1 --backend
check "says what to look at instead" says "docker logs"

# A frontend-only deploy leaves the backend image as it was, so before-<sha> can tag it: the same image as the running one.
# Only the services of this rollback say that the backend was not taken back.
echo "no restore mentioned: frontend only, where before- tags the running backend"
fresh; echo new > "$FAKE/images/onden-vps-backend/$BEFORE"; FAKE_DOWN=1 run rollback "$BEFORE"
check "exit non-zero" test "$rc" -ne 0
check "says nothing about a restore" test -z "$(grep -i restore <<< "$out")"

# The release folder can be older than the backend image tagged for it: P is a frontend-only deploy of a commit that split off
# before migration 003, then a backend deploy of G tags the running (003) backend as before-P. Only this script's own commands.
echo "the backend answers, though the release folder is older than the database"
fresh
git commit -q --allow-empty -m P; P=$(git rev-parse HEAD)
echo g > "$T/repo/scripts/g"; git add scripts/g; git commit -qm G; G=$(git rev-parse HEAD)
release "$P" 001_a 002_b
release "$G" 001_a 002_b 003_c
echo "echo manual-20260104000000" > "$SRV/shared/backup.sh"
echo new > "$FAKE/images/onden-vps-frontend/pre-$(git rev-parse "$P^{tree}" | cut -c1-12)-$P"
run switch "$P" # its boot probe is not here to run: the switch itself is what matters
check "P is deployed, frontend only" test "$(cat "$SRV/current/REVISION")" = "$P"
for svc in backend frontend; do echo new > "$FAKE/images/onden-vps-$svc/pre-$(git rev-parse "$G^{tree}" | cut -c1-12)-$G"; done
FAKE_NGINX_FAIL=1 run switch "$G" --backend
check "the failed switch tells to roll back to P" says "rollback before-${P:0:7} --backend"
run rollback "before-${P:0:7}" --backend
check "exit 0" test "$rc" -eq 0
check "says it rolled back" says "rolled back"
check "says nothing about a restore" test -z "$(grep -i restore <<< "$out")"

echo "switch, the app page comes without its Content-Security-Policy"
fresh
ln -sfn "$SRV/releases/$OLD" "$SRV/current"
release "$NEXT" 001_a 002_b 003_c
for svc in backend frontend; do echo new > "$FAKE/images/onden-vps-$svc/pre-$TREE-$NEXT"; echo old > "$FAKE/images/onden-vps-$svc/latest"; done
echo "echo manual-20260104000000" > "$SRV/shared/backup.sh"
FAKE_NO_CSP=1 run switch "$NEXT" --backend
check "exit non-zero" test "$rc" -ne 0
check "says which header is missing" says "NO CSP HEADER"
check "tells to roll back" says "scripts/deploy-vps.sh rollback $BEFORE --backend"

echo "the app page is down although the backend answers: nginx's 502 page carries the policy too"
fresh; cp "$FAKE/known/old" "$FAKE/db"; FAKE_PAGE_DOWN=1 run rollback "$BEFORE" --backend
check "exit non-zero" test "$rc" -ne 0
check "says the page is down" says "APP PAGE DOWN"
check "does not say it rolled back" silent "rolled back backend"

echo "rollback and check ask for the policy too"
fresh; cp "$FAKE/known/old" "$FAKE/db"; FAKE_NO_CSP=1 run rollback "$BEFORE" --backend
check "rollback: exit non-zero" test "$rc" -ne 0
check "rollback: says which header is missing" says "NO CSP HEADER"
FAKE_NO_CSP=1 run check "$BEFORE"
check "check: exit non-zero" test "$rc" -ne 0

echo "rollback to a release from before the policy: none is asked for"
fresh; cp "$FAKE/known/old" "$FAKE/db"; echo conf > "$SRV/releases/$OLD/docker/nginx/nginx.conf"
FAKE_NO_CSP=1 run rollback "$BEFORE" --backend
check "exit 0" test "$rc" -eq 0
check "says it rolled back" says "rolled back backend frontend to $BEFORE"

echo "frontend only: the newer backend stays on its database"
fresh; run rollback "$BEFORE"
check "exit 0" test "$rc" -eq 0
check "backend image kept" test "$(image backend)" = new
check "no restore asked for" silent "restore-vps.sh"

echo "switch to a backend that does not come up"
fresh
ln -sfn "$SRV/releases/$OLD" "$SRV/current"
release "$NEXT" 001_a 002_b 003_c
for svc in backend frontend; do echo broken > "$FAKE/images/onden-vps-$svc/pre-$TREE-$NEXT"; echo old > "$FAKE/images/onden-vps-$svc/latest"; done
echo "echo manual-20260104000000" > "$SRV/shared/backup.sh"
run switch "$NEXT" --backend
check "exit non-zero" test "$rc" -ne 0
check "says the server is down" says "SERVER DOWN"
check "tells to roll the backend back too" says "scripts/deploy-vps.sh rollback $BEFORE --backend"

echo "switch, nginx does not reload"
fresh
ln -sfn "$SRV/releases/$OLD" "$SRV/current"
release "$NEXT" 001_a 002_b 003_c
for svc in backend frontend; do echo new > "$FAKE/images/onden-vps-$svc/pre-$TREE-$NEXT"; echo old > "$FAKE/images/onden-vps-$svc/latest"; done
echo "echo manual-20260104000000" > "$SRV/shared/backup.sh"
FAKE_NGINX_FAIL=1 run switch "$NEXT" --backend
check "exit non-zero" test "$rc" -ne 0
check "the checks said so" says "checks failed"

# The deploy-log row, printed once the checks pass. Production ran a hotfix whose folder already held the migration files, so
# git between the two commits adds none; the database is what says which migrations this switch applied.
echo "switch: the deploy-log row"
printf 'process.exit(0)\n' > "$T/repo/scripts/deployBootProbe.mjs"
cat > "$T/repo/scripts/deploy-clients.sh" <<'STUB'
#!/usr/bin/env bash
[[ " ${FAKE_CLIENTS_FAIL:-} " != *" ${2:-both} "* ]]
STUB
chmod +x "$T/repo/scripts/deploy-clients.sh"
git commit -q --allow-empty -m hotfix; FROM=$(git rev-parse HEAD)
echo h > "$T/repo/scripts/h"; git add scripts/h; git commit -qm to; TO=$(git rev-parse HEAD)
row() { grep -E '^\| [0-9]{4}-' <<< "$out"; }
rowsays() { grep -qF -- "$1" <<< "$(row)"; }
switched() { # <FAKE_MIGRATES> <FAKE_CLIENTS_FAIL>
  fresh; release "$FROM" 001_a 002_b 003_c 004_d; release "$TO" 001_a 002_b 003_c 004_d
  ln -sfn "$SRV/releases/$FROM" "$SRV/current"; printf '001_a\n002_b\n' > "$FAKE/db"
  printf '001_a\n002_b\n003_c\n004_d\n' > "$FAKE/known/new"
  echo "echo manual-20260104000000" > "$SRV/shared/backup.sh"
  local svc tree; tree=$(git rev-parse "$TO^{tree}" | cut -c1-12)
  for svc in backend frontend; do echo new > "$FAKE/images/onden-vps-$svc/pre-$tree-$TO"; done
  FAKE_MIGRATES=$1 FAKE_CLIENTS_FAIL=$2 run switch "$TO" --backend
}
switched "003_c 004_d" ""
check "exit 0" test "$rc" -eq 0
check "names the migrations the database got" rowsays "| 003 004 |"
check "both clients updated" rowsays "瀏覽器版與桌面版已更新到同一版"
switched "" browser
check "exit 0" test "$rc" -eq 0
check "none applied" rowsays "| 無 |"
check "says the browser version failed" rowsays "瀏覽器版沒有更新成功"
check "and not the desktop app" test -z "$(grep -F '桌面版沒有' <<< "$(row)")"
switched "" desktop
check "says the desktop app failed" rowsays "桌面版沒有更新成功"
FAKE_DB_FAIL=1 switched "003_c" ""
check "exit 0" test "$rc" -eq 0
check "a database that cannot be read is not 'none'" rowsays "| 讀不到"

echo "build, too little room"
built() { compgen -G "$FAKE/images/onden-vps-*/pre-$TREE-$NEXT" > /dev/null; }
not_built() { ! built; }
uploaded() { fresh; release "$NEXT" 001_a 002_b 003_c; }
uploaded; FAKE_FREE_MB=8191 DEPLOY_WITHOUT_MIRROR=1 run build "$NEXT" --backend
check "exit non-zero" test "$rc" -ne 0
check "says how much is there and how much it takes" says "8191 MB free, a build needs 8192"
check "builds nothing" not_built
check "the last line says nothing was deployed" test "$(tail -1 <<< "$out")" = "NOTHING DEPLOYED: not enough disk for the build"
check "its own exit code" test "$rc" -eq 4

echo "deploy, too little room: no old copy to list, database copies left by restores"
uploaded; rm "$FAKE/images/"*/"$BEFORE"; echo "onden_before_restore_20260101000000 1024 MB" > "$FAKE/copies"
echo "echo manual-20260104000000" > "$SRV/shared/backup.sh"
FAKE_FREE_MB=8191 DEPLOY_WITHOUT_MIRROR=1 run deploy "$NEXT" --backend
check "exit 4" test "$rc" -eq 4
check "names the database copy" says "onden_before_restore_20260101000000 1024 MB"
check "the last line still says nothing was deployed" test "$(tail -1 <<< "$out")" = "NOTHING DEPLOYED: not enough disk for the build"
check "no switch" test "$(cat "$SRV/current/REVISION") $(image backend)" = "$NEW new"

echo "build while a switch, rollback or restore holds the lock"
uploaded; mkdir "$SRV/deploy.lock"; echo someone > "$SRV/deploy.lock/owner"; DEPLOY_WITHOUT_MIRROR=1 run build "$NEXT" --backend
check "exit 3" test "$rc" -eq 3
check "says who holds it" says "deploy.lock is held: someone"
check "builds nothing" not_built
check "removes nothing" test "$(grep -cE "docker (rmi|builder prune)" "$CALLS")" -eq 0
check "the other one's lock is left" test "$(cat "$SRV/deploy.lock/owner")" = someone

echo "build, enough room"
uploaded; FAKE_FREE_MB=8192 DEPLOY_WITHOUT_MIRROR=1 run build "$NEXT" --backend
check "exit 0" test "$rc" -eq 0
check "the images are there for the switch" built
check "holds the lock while it builds" grep -q "^build .*$NEXT" "$FAKE/lock-while-building"
check "and gives it back" test ! -e "$SRV/deploy.lock"

echo "… already built for this tree: no room is needed"
FAKE_FREE_MB=100 DEPLOY_WITHOUT_MIRROR=1 run build "$NEXT" --backend
check "exit 0" test "$rc" -eq 0
check "says so" says "backend: already built for this tree"

echo "build fails half way: it leaves nothing on the disk, and what runs stays"
uploaded; FAKE_BUILD_FAIL=1 DEPLOY_WITHOUT_MIRROR=1 run build "$NEXT" --backend
check "exit non-zero" test "$rc" -ne 0
check "says so" says "build failed, log"
check "gives the lock back" test ! -e "$SRV/deploy.lock"
check "its images are removed" not_built
check "and the build cache, after the one before the build" test "$(grep -c "docker builder prune -af" "$CALLS")" -eq 2
check "the running and the rollback images stay" test "$(image backend) $(cat "$FAKE/images/onden-vps-backend/$BEFORE")" = "new old"

# Old releases, removed after a switch. Here NEXT is switched to from OLD; the 3 newest folders are NEXT, NEW and RECENT.
MOUNTED=$(printf 'c%.0s' {1..40}) KEPT=$(printf 'd%.0s' {1..40}) GONE1=$(printf 'e%.0s' {1..40}) GONE2=$(printf 'f%.0s' {1..40}) RECENT=$(printf '9%.0s' {1..40})
many() {
  fresh
  ln -sfn "$SRV/releases/$OLD" "$SRV/current"
  local r day=1
  for r in "$MOUNTED" "$KEPT" "$GONE1" "$GONE2" "$RECENT" "$NEXT"; do release "$r" 001_a 002_b 003_c; done
  : > "$SRV/releases/$KEPT/KEEP.txt"
  mkdir "$SRV/releases/$GONE1.part"
  echo "$SRV/releases/$MOUNTED/docker/nginx/nginx.conf" > "$FAKE/mounts"
  for r in "$MOUNTED" "$KEPT" "$GONE1" "$GONE2" "$OLD" "$RECENT" "$NEW" "$NEXT"; do arrived "2026-01-0$day" "$r"; day=$((day + 1)); done
  for r in backend frontend; do echo new > "$FAKE/images/onden-vps-$r/pre-$TREE-$NEXT"; echo old > "$FAKE/images/onden-vps-$r/latest"; rm "$FAKE/images/onden-vps-$r/$BEFORE"; done
  echo "echo manual-20260104000000" > "$SRV/shared/backup.sh"
}
there() { local r; for r in "$@"; do [[ -d $SRV/releases/$r ]] || return 1; done; }

echo "switch removes the old releases, and says which before it does"
many; run switch "$NEXT" --backend
check "the old ones are gone" test ! -e "$SRV/releases/$GONE1" -a ! -e "$SRV/releases/$GONE2"
check "the current one, and the one rolled back to (before-), stay" there "$NEXT" "$OLD"
check "the 3 newest stay" there "$NEXT" "$NEW" "$RECENT"
check "the one a container mounts from stays" there "$MOUNTED"
check "the one with KEEP.txt stays" there "$KEPT"
check "an unfinished upload is left alone" there "$GONE1.part"
listed_first() { local last first; last=$(grep -nE 'release [0-9a-f]{8} to be removed' <<< "$out" | tail -1 | cut -d: -f1); first=$(grep -nE 'release [0-9a-f]{8} removed' <<< "$out" | head -1 | cut -d: -f1); [[ -n $last && -n $first && $last -lt $first ]]; }
check "all are listed before the first is removed" listed_first
check "only those two are listed" test "$(grep -c "to be removed" <<< "$out")" -eq 2

echo "KEEP.txt put into old releases today (which makes their folders the newest) takes no place among the 3"
many; for r in "$KEPT" "$MOUNTED" "$GONE1"; do : > "$SRV/releases/$r/KEEP.txt"; touch "$SRV/releases/$r"; done
run switch "$NEXT" --backend
check "the 3 newest of the others stay" there "$NEXT" "$NEW" "$RECENT"
check "the marked ones stay" there "$KEPT" "$MOUNTED" "$GONE1"
check "the other old one is gone" test ! -e "$SRV/releases/$GONE2"

echo "the current release stays though it is the oldest folder"
many; arrived 2025-12-01 "$NEXT"; run switch "$NEXT" --backend
check "current stays" there "$NEXT"
check "and the cleaning did run" test ! -e "$SRV/releases/$GONE1"

echo "thousands of releases: the list of the newest is still read"
many; (cd "$SRV/releases" && seq 2000 | xargs printf '%040x\n' | xargs mkdir && seq 2000 | xargs printf '%040x/REVISION\n' | xargs touch -d 2025-01-01)
run switch "$NEXT" --backend
check "cleans" silent "RELEASES NOT CLEANED"
check "they are gone" test "$(command ls "$SRV/releases" | grep -c '^000')" -eq 0

# Anything that cannot be looked up, or does not read as it should, removes nothing.
for broken in FAKE_PS_FAIL=1 FAKE_NO_CONTAINERS=1 FAKE_MOUNTS_FAIL=1 FAKE_TAGS_FAIL=1 FAKE_READLINK_FAIL=1 FAKE_SORT_FAIL=1 FAKE_LS_FAIL=1 "FAKE_READLINK_SAYS=$SRV/current"; do
  echo "no release removed when a lookup fails: ${broken%%=*}"
  many; export "${broken?}"; run switch "$NEXT" --backend; unset "${broken%%=*}"
  check "says so" says "RELEASES NOT CLEANED"
  check "removes nothing" there "$MOUNTED" "$KEPT" "$GONE1" "$GONE2" "$OLD" "$RECENT" "$NEW" "$NEXT"
done

echo "KEEP.txt taken out again (which makes the folder look newest) pushes nothing out"
many; for r in "$MOUNTED" "$GONE1" "$GONE2"; do : > "$SRV/releases/$r/KEEP.txt"; rm "$SRV/releases/$r/KEEP.txt"; done
run switch "$NEXT" --backend
check "the 3 newest stay" there "$NEXT" "$NEW" "$RECENT"
check "the unmarked old ones are gone" test ! -e "$SRV/releases/$GONE1" -a ! -e "$SRV/releases/$GONE2"

echo "a release folder with no REVISION: its age cannot be told, so it stays"
many; rm "$SRV/releases/$GONE1/REVISION"; run switch "$NEXT" --backend
check "it stays" there "$GONE1"
check "the other old one is gone" test ! -e "$SRV/releases/$GONE2"

# The rollback images are ranked by when their release was last switched to. A build keeps one set besides what runs.
tags() { # KEPT is the older release and GONE1 the newer, each with its own rollback image
  uploaded; release "$KEPT" 001_a; release "$GONE1" 001_a; arrived 2026-01-01 "$KEPT"; arrived 2026-01-02 "$GONE1"
  local svc; for svc in backend frontend; do
    rm "$FAKE/images/onden-vps-$svc/$BEFORE"
    echo kept > "$FAKE/images/onden-vps-$svc/before-ddddddd"; echo newer > "$FAKE/images/onden-vps-$svc/before-eeeeeee"
  done
}
tagged() { [[ -f $FAKE/images/onden-vps-backend/$1 && -f $FAKE/images/onden-vps-frontend/$1 ]]; }
untagged() { [[ ! -e $FAKE/images/onden-vps-backend/$1 && ! -e $FAKE/images/onden-vps-frontend/$1 ]]; }

echo "KEEP.txt in an older release does not cost a newer one its rollback tag"
tags; : > "$SRV/releases/$KEPT/KEEP.txt"; DEPLOY_WITHOUT_MIRROR=1 run build "$NEXT" --backend
check "exit 0" test "$rc" -eq 0
check "the newer tag stays" tagged before-eeeeeee
check "the older one goes" untagged before-ddddddd

echo "uploaded first but switched to last: that one keeps the rollback tag"
tags; switched_on 2026-01-04 "$KEPT"; switched_on 2026-01-03 "$GONE1"; DEPLOY_WITHOUT_MIRROR=1 run build "$NEXT" --backend
check "the one switched to last stays" tagged before-ddddddd
check "the other goes" untagged before-eeeeeee

echo "switch: the release just left keeps its tag and folder though it was uploaded before the other rollback sets"
tags; arrived 2025-12-01 "$NEW"; switched_on 2026-01-05 "$NEW"
echo "echo manual-20260104000000" > "$SRV/shared/backup.sh"
for svc in backend frontend; do echo new > "$FAKE/images/onden-vps-$svc/pre-$TREE-$NEXT"; echo old > "$FAKE/images/onden-vps-$svc/latest"; done
run switch "$NEXT" --backend
check "its tag stays" tagged before-bbbbbbb
check "and its release" test -d "$SRV/releases/$NEW"

echo "a rollback tag whose switch time cannot be read is left, and takes no place"
tags; release "$GONE2" 001_a; rm "$SRV/releases/$GONE2/BUILD_ID"
for svc in backend frontend; do echo undated > "$FAKE/images/onden-vps-$svc/before-fffffff"; echo gone > "$FAKE/images/onden-vps-$svc/before-1234567"; done
DEPLOY_WITHOUT_MIRROR=1 run build "$NEXT" --backend
check "exit 0" test "$rc" -eq 0
check "both are left" eval 'tagged before-fffffff && tagged before-1234567'
check "the newest dated one stays" tagged before-eeeeeee
check "the older dated one goes" untagged before-ddddddd

# way_back takes the restore scripts of the newest upload that has them.
echo "a marked older release does not give its restore scripts to a rollback"
fresh; arrived 2026-01-01 "$OLD"; arrived 2026-01-02 "$NEW"
cp "$SRV/releases/$NEW/scripts/"restore*.sh "$SRV/releases/$OLD/scripts/"; : > "$SRV/releases/$OLD/KEEP.txt"
run rollback "$BEFORE" --backend
check "offers the newest upload's" says "$RESTORE_LINE"

# A cleaning that could not run is not a failed deploy. With the two later steps of the laptop stood in for, the switch ends.
echo "releases not cleaned: the deploy still succeeds and prints its row"
many; : > "$T/repo/scripts/deployBootProbe.mjs"; printf '#!/usr/bin/env bash\n' > "$T/repo/scripts/deploy-clients.sh"; chmod +x "$T/repo/scripts/deploy-clients.sh"
ln -sfn "$SRV/releases/$NEXT" "$SRV/current"
FAKE_PS_FAIL=1 run switch "$NEXT" --backend
rm "$T/repo/scripts/deployBootProbe.mjs" "$T/repo/scripts/deploy-clients.sh"
check "says so" says "RELEASES NOT CLEANED"
check "exit 0" test "$rc" -eq 0
check "prints the row" says "deploy-log row"

if [[ $fail != 0 ]]; then echo "失敗"; exit 1; fi
echo "通過"
