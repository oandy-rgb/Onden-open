#!/usr/bin/env bash
# Bring the server back when the whole machine is gone. Run on your own computer, in an Onden checkout:
#
#   scripts/rescue.sh <ssh host> <key file> [<copy folder>] [--url https://the.address.people.use]
#
#   <ssh host>     a new, empty Linux machine with Docker and its compose plugin, that `ssh <ssh host>` reaches without
#                  asking for a password
#   <key file>     the key of the sealed copies (scripts/pull-backup.sh), from your password manager
#   <copy folder>  one copy; without it, the newest in ~/.local/share/onden-backups
#   --url          the address the server will have; without it http://localhost:5180 (reach it with ssh -L)
#   --commit <c>   the version to install; without it, what this checkout has (HEAD)
#
# Everything that can be checked is checked before the machine is changed: that the key opens the copy, that the copy is
# what the old server had, that the version is new enough for it, and that the machine is empty and big enough. If a later
# step fails, fix what it says and run the same command again. Once the new server has been started, people may have
# written on it: from then on a run of this only starts and checks it, and never puts a copy over it again.
#
# The copy is opened on this computer and goes straight into ssh: nothing readable is written to this computer's disk.
# On the new server the database dump is a file for as long as scripts/restore.sh needs it (it reads it twice), readable
# by the ssh user only; the script there that receives it removes it when it ends, also on failure or a lost connection.
# (A machine that loses power in that moment keeps it until the next run. The same notes are then in its database.)
# Docs: docs/agents/deploy.md「整台伺服器不見時」.
# shellcheck disable=SC2016 # the single-quoted scripts below expand on the server, not here
set -euo pipefail
umask 077

here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
repo=$(dirname "$here")
ROOT=/srv/onden
COPIES=${ONDEN_BACKUP_COPIES:-$HOME/.local/share/onden-backups}
STAMP='[0-9]{8}T[0-9]{6}Z'

die() { echo "rescue: $*" >&2; exit 1; }
usage() { sed -n '2,13p' "$0" | sed 's/^# \{0,1\}//'; exit 2; }
step() { echo "== $*"; }
rsh() { ssh -o BatchMode=yes -o ConnectTimeout=20 -o ServerAliveInterval=15 -o ServerAliveCountMax=8 "$host" "$@"; }

url="" commit=HEAD args=()
while [ $# -gt 0 ]; do
  case $1 in
    --url) [ $# -ge 2 ] || die "--url needs the address"; url=${2%/}; shift 2 ;;
    --commit) [ $# -ge 2 ] || die "--commit needs a commit"; commit=$2; shift 2 ;;
    -*) usage ;;
    *) args+=("$1"); shift ;;
  esac
done
if [ ${#args[@]} -lt 2 ] || [ ${#args[@]} -gt 3 ]; then usage; fi
host=${args[0]} key=${args[1]} copy=${args[2]:-}
[[ $host != -* ]] || die "$host is not a host name"

# ── 1. this computer ──────────────────────────────────────────────────────
for tool in ssh age git gzip tar sha256sum awk; do command -v $tool > /dev/null || die "install $tool on this computer first"; done
[ -f "$key" ] || die "no key file $key (save the key from your password manager into a file)"
if [ -z "$copy" ]; then
  newest=$(find "$COPIES" -mindepth 1 -maxdepth 1 -type d -printf '%f\n' 2> /dev/null | grep -xE "$STAMP" | sort | tail -1) || true
  [ -n "${newest:-}" ] || die "no copy in $COPIES: give the folder of one as the third argument"
  copy=$COPIES/$newest
fi
copy=${copy%/}
t=$(basename "$copy")
[[ $t =~ ^$STAMP$ ]] || die "$copy is not a copy folder (they are named like 20261224T000000Z)"
dump=onden-$t.sql.gz files=onden-content-$t.tar.gz
# bad <what is wrong>: this copy cannot be used; say which one to try, as a command.
bad() {
  local older
  older=$(find "$(dirname "$copy")" -mindepth 1 -maxdepth 1 -type d -printf '%f\n' 2> /dev/null | grep -xE "$STAMP" | sort | awk -v t="$t" '$0 < t' | tail -1) || true
  [ -z "${older:-}" ] || die "$1. Try the next older copy:
  $0 $host $key $(dirname "$copy")/$older${url:+ --url $url}"
  die "$1. There is no older copy beside it in $(dirname "$copy")"
}
for f in "$dump.age" "$files.age" SHA256SUMS; do [ -f "$copy/$f" ] || bad "$copy has no $f"; done
sha=$(git -C "$repo" rev-parse --verify "$commit^{commit}") || die "no commit $commit in $repo"
[[ -z $url || $url =~ ^https?://[A-Za-z0-9.-]+(:[0-9]+)?$ ]] || die "--url must look like https://name or http://host:port"

step "open the copy of $t (nothing is written to disk)"
open_sealed() { age -d -i "$key" "$copy/$1.age"; }
for f in "$dump" "$files"; do
  want=$(awk -v f="$f" '$2 == f { print $1 }' "$copy/SHA256SUMS")
  [ -n "$want" ] || bad "$copy/SHA256SUMS does not list $f"
  got=$(open_sealed "$f" | sha256sum | cut -d' ' -f1) || bad "the key does not open $f (check that it is the key of these copies), or the file is damaged"
  [ "$want" = "$got" ] || bad "$f is not what the server had (damaged)"
done

# Only names of versions and numbers come out of the dump; no text of any note.
facts=$(open_sealed "$dump" | gzip -dc | awk '
  { bytes += length($0) + 1 }
  /^COPY public\./ {
    table = $2; sub(/^public\./, "", table); gsub(/"/, "", table)
    cols = $0; sub(/^[^(]*\(/, "", cols); sub(/\).*$/, "", cols); gsub(/"/, "", cols)
    split("", at); n = split(cols, name, ", "); for (i = 1; i <= n; i++) at[name[i]] = i
    seen[table] = 1; rows = 1; next
  }
  rows && $0 == "\\." { rows = 0; next }
  rows {
    count[table]++
    split($0, v, "\t")
    if (table == "schema_migrations") print "migration", v[at["version"]]
    else if (table == "content_nodes" && v[at["node_type"]] == "content" && v[at["deleted_at"]] == "\\N") notes++
    else if (table == "ai_credentials" && v[at["revoked_at"]] == "\\N") keys++
    else if (table == "account" && v[at["providerId"]] != "credential") social++
    next
  }
  /^-- PostgreSQL database dump complete$/ { done = 1 }
  END {
    if (!done) exit 7
    printf "bytes %.0f\n", bytes
    print "notes", notes + 0
    for (x in seen) if (x == "content_nodes" || x == "domain_events" || x == "note_versions") print "rows_" x, count[x] + 0
    print "ai_keys", keys + 0; print "calendars", count["external_calendars"] + 0
    print "push", count["push_subscriptions"] + 0; print "social", social + 0
  }') || bad "the database dump is incomplete"
fact() { awk -v k="$1" '$1 == k { print $2 }' <<< "$facts"; }
dump_bytes=$(fact bytes)
listing=$(open_sealed "$files" | tar -tzvf - | awk '
  { bytes += $3 }
  $1 ~ /^-/ && $NF ~ /^content\/media\/[0-9a-f]+\.[a-z0-9]+$/ { n++; if (!sample) sample = $NF }
  END { print n + 0, bytes + 0, sample }') || bad "the attachments archive is damaged"
read -r attachments files_bytes sample <<< "$listing"
sample_sha=""
[ -z "$sample" ] || sample_sha=$(open_sealed "$files" | tar -xzOf - "$sample" | sha256sum | cut -d' ' -f1)
echo "it holds $(fact notes) notes and $attachments attachments"

# The server refuses a database newer than its code, so the version installed must have every migration the backup has.
have=$(git -C "$repo" ls-tree -r --name-only "$sha" -- packages/backend/db/migrations | sed -n 's|.*/\(.*\)\.sql$|\1|p')
missing=$(awk '$1 == "migration" { print $2 }' <<< "$facts" | grep -vxF -f <(printf '%s\n' "$have") || true)
[ -z "$missing" ] || die "this checkout is older than the backup (it lacks $(head -1 <<< "$missing")). Run: git pull, then this command again"

# ── 2. the new machine, looked at and not touched ─────────────────────────
step "look at $host"
rsh true || die "cannot reach $host without a password. Run \`ssh $host\` once by hand, set up a key (ssh-copy-id $host), then this again"
# 10 GiB for the images and their build; the database about three times its dump; the attachments twice.
need_gb=$(( 10 + (3 * dump_bytes + 2 * files_bytes) / 1073741824 + 1 ))
need_gb=${ONDEN_RESCUE_MIN_FREE_GB:-$need_gb}
rsh bash -s -- "$need_gb" <<'REMOTE' || die "$host is not ready (above). Nothing was changed there; fix it and run the same command again"
{
set -euo pipefail
need_gb=$1; ROOT=/srv/onden
no() { echo "  $*"; bad=1; }
bad=0
[ "$(uname -s)" = Linux ] || no "this is not Linux"
for tool in od df awk grep sed sha256sum tar gzip mktemp flock; do command -v $tool > /dev/null || no "install $tool"; done
command -v docker > /dev/null || { no "Docker is not installed. Install it: curl -fsSL https://get.docker.com | sh (or your distribution's docker and docker-compose-plugin packages)"; exit 1; }
docker info > /dev/null 2>&1 || { no "this user cannot use Docker. Run on the server: sudo usermod -aG docker $(id -un), and make sure the Docker service is running"; exit 1; }
docker compose version > /dev/null 2>&1 || no "the compose plugin is missing: install docker-compose-plugin"
at=$ROOT; while [ ! -e "$at" ]; do at=$(dirname "$at"); done # the part of the path that is there now
[ -w "$at" ] || no "cannot write to $ROOT. Run on the server: sudo install -d -o $(id -un) $ROOT"
if [ ! -e "$ROOT/rescue.state" ]; then
  db=$(docker volume ls -q | grep -E '(^|_)(postgres|content)_data$' | head -1 || true)
  [ -z "$db" ] && [ ! -e "$ROOT/current" ] ||
    no "this machine already has an Onden (or another) database or its files (${db:-$ROOT/current}). Rescue only goes onto an empty machine; to put a backup into a running one use scripts/restore.sh"
  ! (exec 3<> /dev/tcp/127.0.0.1/5180) 2> /dev/null || no "port 5180 is taken by another program"
fi
mem=$(awk '/^(MemTotal|SwapTotal):/ { kb += $2 } END { print int(kb / 1048576 * 10) }' /proc/meminfo)
[ "$mem" -ge 35 ] || no "too little memory: building needs 4 GB of memory and swap together"
dir=$(docker info -f '{{.DockerRootDir}}'); [ -d "$dir" ] || dir=/
for d in "$dir" "$at"; do
  free=$(df -Pk "$d" | awk 'NR == 2 { print int($4 / 1048576) }')
  [ "$free" -ge "$need_gb" ] || no "not enough space on $d: $free GB free, $need_gb GB needed"
done
exit $bad
} < /dev/null
REMOTE

# ── 3. from here on the machine changes ───────────────────────────────────
rsh "mkdir -p $ROOT && mkdir $ROOT/rescue.lock" ||
  die "another rescue is running on $host. If none is (a run that was cut off), remove the lock: ssh $host rmdir $ROOT/rescue.lock"
opened=""
finish() {
  local rc=$?
  rsh "rmdir $ROOT/rescue.lock" || echo "rescue: could not remove the lock on $host: ssh $host rmdir $ROOT/rescue.lock" >&2
  if [ $rc = 0 ]; then return; fi
  echo "rescue: not finished. Fix what it says above and run the same command again." >&2
  if [ -n "$opened" ]; then echo "rescue: the server was started; the next run only checks it and puts nothing over it." >&2
  else echo "rescue: do not use that server yet: it does not hold the whole copy." >&2; fi
}
trap finish EXIT
trap 'exit 130' INT TERM

# Each step on the server holds this while it runs, so that a step still running after a lost connection is not run twice.
one_at_a_time="exec 8> $ROOT/rescue.running; flock -n 8 || { echo 'a step of an earlier run is still running on the server: wait for it to end' >&2; exit 1; }"
# remote <script> <args…>: run it on the server, in the installed release, with `compose` for its stack.
remote() {
  local script=$1; shift
  { printf '{\nset -euo pipefail\n%s\ncd %q\n' "$one_at_a_time" "$ROOT/releases/$sha"
    echo "compose() { ONDEN_BUILD_ID=\$(cat BUILD_ID) docker compose -p onden-vps --env-file $ROOT/shared/.env -f compose.yaml \"\$@\"; }"
    printf '%s\n} < /dev/null\n' "$script"; } | rsh bash -s -- "$@"
}
quoted() { printf "'%s'" "${1//\'/\'\\\'\'}"; } # for the shell at the other end of ssh, whichever it is
# The mark "the server was started" is rescue.opened holding the name of the copy. It is written whole or not at all (a
# file beside it, then mv); an empty one is a write that was cut off before the start, and counts as no mark. deploy-vps.sh
# install reads it the same way (`-s`).
mark_opened="echo $t > $ROOT/rescue.opened.new && mv $ROOT/rescue.opened.new $ROOT/rescue.opened"

opened=$(rsh "cat $ROOT/rescue.opened 2> /dev/null || true")
if [ -n "$opened" ]; then
  [ "$opened" = "$t" ] || die "the server on $host was already started with the copy of $opened and may hold newer writes: no other copy is put over it. Give that copy to finish its checks, or start again on an empty machine"
  sha=$(rsh "cat $ROOT/current/REVISION")
  step "the server was already started with this copy: nothing is put back again, it is only checked"
else
  # Only rescue.sh writes the mark. A server started another way (docker compose up, a deploy) has none, and may have
  # taken writes that putting the copy back would undo: its backend container (not a one-off `run`) gives it away.
  started=$(rsh "docker ps -a --filter label=com.docker.compose.service=backend --filter label=com.docker.compose.oneoff=False --format '{{.Names}}'" | tr '\n' ' ')
  [ -z "${started// /}" ] || die "the server on $host was started without this script (${started% }) and may hold writes made since: nothing is put over it.
  If nobody has used it: ssh $host docker rm -f ${started% }, then run this again.
  If someone has: keep that machine as it is and start again on another empty one"
  rsh "echo $t > $ROOT/rescue.state"

  step "install ${sha:0:12}"
  ONDEN_VPS_HOST=$host ONDEN_VPS_APP_URL=$url bash "$here/deploy-vps.sh" install "$sha" || die "the install failed"

  step "put the database back"
  remote 'compose stop backend backup > /dev/null 2>&1 || true
compose up -d --wait --no-build postgres 2>&1 | tail -1'
  # One script receives the dump, restores it and removes it, so the file goes even if this computer is never heard of again.
  # shellcheck disable=SC2016
  receive='set -euo pipefail
umask 077
'"$one_at_a_time"'
dir=/srv/onden/rescue-tmp
trap "rm -rf $dir" EXIT
trap "exit 129" HUP INT TERM PIPE
rm -rf "$dir"; mkdir "$dir"; cat > "$dir/$1"
[ "$(sha256sum < "$dir/$1" | cut -d" " -f1)" = "$2" ] || { echo "the dump arrived damaged"; exit 1; }
cd /srv/onden/releases/$3
ONDEN_BUILD_ID=$3 ONDEN_COMPOSE_PROJECT=onden-vps ONDEN_ENV_FILE=/srv/onden/shared/.env ONDEN_COMPOSE_FILE=$PWD/compose.yaml bash scripts/restore.sh "$dir/$1" --yes < /dev/null'
  open_sealed "$dump" | rsh "bash -c $(quoted "$receive") rescue $dump $(awk -v f="$dump" '$2 == f { print $1 }' "$copy/SHA256SUMS") $sha"

  # Before the backend starts: it may migrate, and the numbers must be the backup's.
  step "compare with the backup"
  for table in content_nodes domain_events note_versions; do
    want=$(fact "rows_$table")
    [ -n "$want" ] || continue
    got=$(remote 'compose exec -T postgres psql -U onden -d onden -X -At -c "SELECT count(*) FROM public.$1"' "$table")
    [ "$got" = "$want" ] || die "$table has $got rows on the server, $want in the backup"
  done
  got=$(remote 'compose exec -T postgres psql -U onden -d onden -X -At -c "SELECT count(*) FROM public.content_nodes WHERE node_type = '\''content'\'' AND deleted_at IS NULL"')
  [ "$got" = "$(fact notes)" ] || die "$got notes on the server, $(fact notes) in the backup"
  echo "notes: $got, as in the backup"

  step "put the attachments back"
  # Only the content/ entries are taken out of the archive. What the folder held already (an earlier run cut off) is moved
  # to $ROOT/rescue-aside/<time>, not deleted: nothing here can tell that nobody added to it since.
  open_sealed "$files" | rsh "$one_at_a_time; cd $ROOT/releases/$sha && ONDEN_BUILD_ID=$sha docker compose -p onden-vps --env-file $ROOT/shared/.env -f compose.yaml run --rm -T --no-deps -v $ROOT/rescue-aside:/aside --entrypoint sh backend -c 'if [ -n \"\$(ls -A content)\" ]; then d=/aside/\$(date -u +%Y%m%dT%H%M%SZ) && mkdir -p \$d && find content -mindepth 1 -maxdepth 1 -exec mv -t \$d {} +; fi && tar -xzf - -C /app/packages/backend content'"

  # Lock-screen reminders need a key pair of their own; only a server that had devices signed up for them gets one.
  if [ "$(fact push)" -gt 0 ]; then
    remote 'env=/srv/onden/shared/.env
if ! grep -q ^VAPID_PRIVATE_KEY= "$env"; then
  pair=$(compose run --rm -T --no-deps --entrypoint node backend -e "const k=require(\"web-push\").generateVAPIDKeys();console.log(\"VAPID_PUBLIC_KEY=\"+k.publicKey+\"\\nVAPID_PRIVATE_KEY=\"+k.privateKey)")
  url=$(sed -n "s/^APP_URL=//p" "$env")
  case $url in https://*) subject=$url ;; *) subject=mailto:onden@localhost ;; esac
  printf "%s\nVAPID_SUBJECT=%s\n" "$pair" "$subject" >> "$env"
fi'
  fi
  # Written BEFORE the start: from here on the server may take writes, and no later run may put a copy over them.
  rsh "$mark_opened"
  opened=$t
fi

step "start"
remote 'compose up -d --no-build 2>&1 | tail -2
ok=0
for _ in $(seq 180); do
  compose exec -T backend node -e "fetch(\"http://nginx/api/site\").then(r=>r.ok?fetch(\"http://127.0.0.1:8787/health\"):r).then(r=>process.exit(r.ok?0:1),()=>process.exit(1))" 2> /dev/null && { ok=1; break; }
  sleep 1
done
[ $ok = 1 ] || { compose logs --tail 30 backend; echo "the server did not become healthy"; exit 1; }
echo "health ok"'

step "check the attachments"
got=$(remote 'compose exec -T backend sh -c "ls content/media 2> /dev/null | grep -cE \"^[0-9a-f]+\\.[a-z0-9]+\$\" || true"')
[ "$got" -ge "$attachments" ] || die "$got attachments on the server, $attachments in the backup"
echo "attachments: $got, the backup has $attachments"
if [ -n "$sample" ]; then
  got=$(remote 'compose exec -T backend sha256sum "$1" | cut -d" " -f1' "$sample")
  [ "$got" = "$sample_sha" ] || die "the attachment $sample opens differently than in the backup"
  echo "one attachment opened: same bytes as in the backup"
fi
rsh "rm -f $ROOT/rescue.state $ROOT/rescue.opened $ROOT/rescue.opened.new"

# ── 4. what only a person can do ──────────────────────────────────────────
made=$(date -u -d "${t:0:4}-${t:4:2}-${t:6:2} ${t:9:2}:${t:11:2}:${t:13:2}" +%s)
address=$(rsh "sed -n 's/^APP_URL=//p' $ROOT/shared/.env")
cat <<EOF

The server is running: version ${sha:0:12}, address $address (on the server: 127.0.0.1:5180).

KEEP THE OLD SERVER OFF (or its services stopped) if it ever comes back: two servers would each take writes of their own.

MISSING: everything written on the old server after $(date -u -d "@$made" '+%F %H:%M') UTC ($(( ($(date +%s) - made) / 3600 )) hours ago):
notes, edits, attachments, settings. If a phone or computer still shows something newer, copy it out BEFORE you sign in there.

To do by hand:
 1. Address: point your tunnel, Tailscale (tailscale serve --bg 5180) or DNS at this machine. Until then:
    ssh -L 5180:localhost:5180 $host, then open http://localhost:5180.
    A different address than $address: change APP_URL and CORS_ORIGIN in $ROOT/shared/.env, and connect AI programs again.
 2. Sign in again on every device. Passwords are unchanged.
EOF
n=2
todo() { n=$((n + 1)); echo " $n. $*"; }
[ "$(fact social)" -eq 0 ] || todo "Accounts that sign in with GitHub or Google: put the client id and secret back into $ROOT/shared/.env."
[ "$(fact ai_keys)" -eq 0 ] || todo "Paste the $(fact ai_keys) saved AI key(s) again (Settings). If you kept the old ONDEN_SECRET_KEY, put it in .env instead, BEFORE pasting anything."
[ "$(fact calendars)" -eq 0 ] || todo "Add the $(fact calendars) external calendar(s) again (their addresses were sealed with the old ONDEN_SECRET_KEY; same choice as for AI keys)."
[ "$(fact push)" -eq 0 ] || todo "Lock-screen reminders: on each device turn them OFF and then ON again."
todo "Anything else you had set in the old .env (GitHub backup token, time zone, device sync off) goes back into $ROOT/shared/.env."
todo "On this computer: point the sealed copies at the new machine. In ~/.config/onden/backup.env: ONDEN_BACKUP_SSH=$host and ONDEN_BACKUP_FROM=$ROOT/backups/scheduled."
# What an earlier, cut-off run had put in place before this one put the copy back: kept, for a person to look through.
kept=$(remote 'ls -d /srv/onden/rescue-aside/* 2> /dev/null || true
compose exec -T postgres psql -U onden -d postgres -X -At -c "SELECT datname FROM pg_database WHERE datname LIKE '\''onden\_before\_restore\_%'\''"' | tr '\n' ' ') || true
[ -z "${kept// /}" ] || todo "Kept from an earlier run, in case something written there is missing here: ${kept% }. Remove them once nothing is (folders: sudo rm -r on the server; databases: DROP DATABASE in psql)."
todo "Delete the key file $key once it is in your password manager."
echo "After changing .env, on the server: cd $ROOT/current && docker compose -p onden-vps --env-file $ROOT/shared/.env up -d --no-build"
