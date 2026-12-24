#!/usr/bin/env bash
# scripts/pull-backup.sh against a pretend server: a folder here, reached through a stand-in for ssh. Needs age.
#   scripts/pull-backup-selftest.sh
set -euo pipefail
here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
mkdir -p "$work/bin" "$work/server" "$work/config"
fail() { echo "FAIL: $*" >&2; exit 1; }

# ssh -o … <host> <command>: run the command here. SPOIL: the bytes of a file change on the way. AWAY: no answer.
cat > "$work/bin/ssh" <<'S'
#!/usr/bin/env bash
cmd=${!#}
[ -z "${AWAY:-}" ] || exit 255
if [ -n "${SPOIL:-}" ] && [[ $cmd == cat* ]]; then bash -c "$cmd" | head -c -1; else bash -c "$cmd"; fi
S
printf '#!/bin/sh\necho "$@" >> "%s/told"\n' "$work" > "$work/bin/notify-send"
chmod +x "$work/bin/"*
export PATH="$work/bin:$PATH" ONDEN_BACKUP_CONFIG="$work/config" ONDEN_BACKUP_COPIES="$work/copies" ONDEN_BACKUP_COPIES_KEEP=2
age-keygen -o "$work/key" 2> /dev/null
age-keygen -o "$work/other" 2> /dev/null
printf 'ONDEN_BACKUP_SSH=server\nONDEN_BACKUP_FROM=%q\nONDEN_BACKUP_RECIPIENT=%s\n' "$work/server" "$(age-keygen -y "$work/key")" > "$work/config/backup.env"
backup() { echo "notes of $1" | gzip > "$work/server/onden-$1.sql.gz"; [ "${2:-}" = alone ] || echo "files of $1" | gzip > "$work/server/onden-content-$1.tar.gz"; }
pull() { "$here/pull-backup.sh" > "$work/out" 2>&1; }
have() { find "$work/copies" -mindepth 1 -maxdepth 1 -type d -printf '%f\n' | sort | tr '\n' ' '; }

AWAY=1 pull && fail "a server that does not answer passed"
[ -s "$work/told" ] || fail "no message though there is no copy at all"
"$here/pull-backup.sh" status > /dev/null || fail "status fails while there is no copy"
pull && fail "an empty server folder passed"
echo x > "$work/server/onden-content-20260101T000000Z.tar.gz"
pull && fail "files without a database passed"
grep -q "no complete backup" "$work/out" || fail "does not say why: $(cat "$work/out")"
rm "$work/told"
backup 20260101T000000Z; pull || fail "first copy: $(cat "$work/out")"
pull; grep -q "up to date" "$work/out" || fail "fetched the same backup twice"
backup 20260102T000000Z alone; pull; [ "$(have)" = "20260101T000000Z " ] || fail "took a backup whose files are not written yet"
touch "$work/server/onden-content-20260102T000000Z.tar.gz.partial"; pull || fail "a file still being written stops the run"
[ "$(have)" = "20260101T000000Z " ] || fail "took a backup whose files are still being written"
rm "$work/server/"*.partial

backup 20260102T000000Z
SPOIL=1 pull && fail "a damaged arrival passed"
[ "$(have)" = "20260101T000000Z " ] || fail "a damaged arrival was kept: $(have)"
pull; backup 20260103T000000Z; pull
[ "$(have)" = "20260102T000000Z 20260103T000000Z " ] || fail "does not keep the newest two: $(have)"

grep -rqa "notes of\|files of" "$work/copies" && fail "readable text on this computer"
"$here/pull-backup.sh" check "$work/key" > /dev/null || fail "the key does not open the copies"
"$here/pull-backup.sh" check "$work/other" > /dev/null 2>&1 && fail "another key opens the copies"
age -d -i "$work/key" "$work/copies/20260103T000000Z/onden-20260103T000000Z.sql.gz.age" | gunzip | grep -x "notes of 20260103T000000Z" > /dev/null || fail "not the same backup"

"$here/pull-backup.sh" check <(cat "$work/key") > /dev/null || fail "check does not take the key from a pipe"
ONDEN_BACKUP_COPIES_KEEP=0 pull && fail "agreed to keep nothing"
[ "$(have)" = "20260102T000000Z 20260103T000000Z " ] || fail "keeping nothing removed copies: $(have)"

: > "$work/copies/20260103T000000Z/onden-20260103T000000Z.sql.gz.age"
pull || fail "a damaged copy stops the run"
"$here/pull-backup.sh" check "$work/key" > /dev/null || fail "a damaged newest copy was not fetched again"

[ ! -e "$work/told" ] || fail "a message though a new copy is here"
touch -d '4 days ago' "$work/copies/20260103T000000Z"; pull
[ -s "$work/told" ] || fail "no message after days without a new copy"
echo "pull-backup: all passed"
