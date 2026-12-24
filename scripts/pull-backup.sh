#!/usr/bin/env bash
# Keep sealed copies of the server's daily backup on your own computer, so losing the whole server does not lose the notes.
# Run on that computer. It asks the server for its newest backup (docker/backup/run.sh writes one a day), seals it with
# age (https://age-encryption.org) while it arrives, and keeps the newest seven. Nothing readable is ever written to this
# computer's disk, and the server needs no new software and learns no key.
#
#   scripts/pull-backup.sh setup <ssh host> [<backup folder on the server>]
#         makes the key, notes where to ask, and starts a timer that looks every six hours. The key is written to a file
#         once: move it to your password manager and delete the file. Without the key the copies cannot be opened.
#   scripts/pull-backup.sh             fetch the newest backup, unless it is here already
#   scripts/pull-backup.sh status      what is here
#   scripts/pull-backup.sh check <key file>   open every copy with the key and compare it with what the server had
#         (the key file may be a pipe: check <(your password manager's command))
#
# A copy is a folder <UTC time>/ with onden-<time>.sql.gz.age, onden-content-<time>.tar.gz.age, SHA256SUMS (of the two
# files before sealing) and SEALED (of the two files as they are here, so damage shows without the key). `age -d -i <key file> <file>.age > <file>` gives back what scripts/restore.sh takes.
# Settings: ~/.config/onden/backup.env. Docs: docs/agents/deploy.md「備份的加密複本」.
set -euo pipefail
umask 077

CONFIG=${ONDEN_BACKUP_CONFIG:-$HOME/.config/onden}
SETTINGS=$CONFIG/backup.env
COPIES=${ONDEN_BACKUP_COPIES:-$HOME/.local/share/onden-backups}
KEEP=${ONDEN_BACKUP_COPIES_KEEP:-7}
STAMP='[0-9]{8}T[0-9]{6}Z'
# A computer that was off or away for a day is normal; this long without a new copy is worth a message.
LATE_DAYS=3

die() { echo "pull-backup: $*" >&2; exit 1; }
# The times of the copies here, oldest first. None is an answer, not an error.
copies() { [ -d "$COPIES" ] || return 0; find "$COPIES" -mindepth 1 -maxdepth 1 -type d -printf '%f\n' | { grep -xE "$STAMP" || true; } | sort; }
# A server that stops answering ends the run after two minutes instead of holding every later one.
on_server() { ssh -o BatchMode=yes -o ConnectTimeout=20 -o ServerAliveInterval=30 -o ServerAliveCountMax=4 "$ONDEN_BACKUP_SSH" "$@"; }
undamaged() { (cd "$COPIES/$1" && [ -f SEALED ] && sha256sum --status -c SEALED); }

settings() {
  [ -f "$SETTINGS" ] || die "not set up yet: $0 setup <ssh host>"
  # shellcheck source=/dev/null
  . "$SETTINGS"
}

say_if_late() {
  local newest
  newest=$(copies | tail -1)
  if [ -n "$newest" ] && [ -z "$(find "$COPIES/$newest" -maxdepth 0 -mtime +$((LATE_DAYS - 1)))" ]; then return 0; fi
  command -v notify-send > /dev/null || return 0
  notify-send -u critical "Onden 備份" "這台電腦超過 ${LATE_DAYS} 天沒有拿到新的備份。" || true
}

# fetch <file on the server> <folder>: seal it as it arrives, and make sure what was sealed is what the server has.
fetch() {
  local name=$1 into=$2 want got
  want=$(on_server "sha256sum < '$ONDEN_BACKUP_FROM/$name'" | cut -d' ' -f1)
  { on_server "cat '$ONDEN_BACKUP_FROM/$name'" | tee /dev/fd/3 | age -r "$ONDEN_BACKUP_RECIPIENT" -o "$into/$name.age"; } 3> >(sha256sum > "$into/.got")
  wait $!
  got=$(cut -d' ' -f1 "$into/.got")
  rm -f "$into/.got"
  [ "$want" = "$got" ] || die "$name arrived damaged; nothing kept"
  echo "$got  $name" >> "$into/SHA256SUMS"
  (cd "$into" && sha256sum "$name.age" >> SEALED)
}

pull() {
  settings
  [[ $KEEP =~ ^[1-9][0-9]*$ ]] || die "ONDEN_BACKUP_COPIES_KEEP must be 1 or more"
  mkdir -p "$COPIES"
  trap say_if_late EXIT
  exec 9> "$COPIES/.lock"
  flock -n 9 || die "already running"
  trap 'rm -rf "$COPIES"/.partial-*; say_if_late' EXIT
  rm -rf "$COPIES"/.partial-* # of a run that was killed

  local listing stamp bytes free into
  listing=$(on_server "cd '$ONDEN_BACKUP_FROM' && stat -c '%s %n' onden-*")
  # Newest time that has both files: the server writes the database first, so the newest dump may still be alone.
  # A file still being written has another ending (.partial).
  stamp=$({ grep -oE " onden-$STAMP\.sql\.gz$" <<< "$listing" || true; } | { grep -oE "$STAMP" || true; } | sort -r | while read -r t; do
    if grep -qE " onden-content-$t\.tar\.gz$" <<< "$listing"; then echo "$t"; break; fi
  done)
  [ -n "$stamp" ] || die "no complete backup in $ONDEN_BACKUP_FROM"
  if [ -d "$COPIES/$stamp" ]; then
    if undamaged "$stamp"; then echo "up to date: $stamp"; return 0; fi
    echo "the copy of $stamp here is damaged; fetching it again"
  fi

  bytes=$(awk -v t="$stamp" 'index($2, t) { n += $1 } END { printf "%d", n }' <<< "$listing")
  free=$(df --output=avail -B1 "$COPIES" | tail -1)
  # 2 GiB stay free for everything else on this computer.
  [ "$free" -gt $((bytes + 2147483648)) ] || die "not enough space here for $((bytes / 1048576)) MB"

  into=$COPIES/.partial-$stamp
  mkdir "$into"
  fetch "onden-$stamp.sql.gz" "$into"
  fetch "onden-content-$stamp.tar.gz" "$into"
  rm -rf "${COPIES:?}/$stamp" # only a damaged one can be there
  mv "$into" "$COPIES/$stamp"
  echo "kept $stamp ($((bytes / 1048576)) MB)"
  # Only after a new copy is whole does an old one go.
  copies | head -n -"$KEEP" | while read -r old; do rm -rf "${COPIES:?}/$old"; echo "removed $old"; done
}

status() {
  settings
  echo "from $ONDEN_BACKUP_SSH:$ONDEN_BACKUP_FROM to $COPIES"
  copies | while read -r t; do echo "$t  $(du -sh "$COPIES/$t" | cut -f1)"; done
}

check() {
  local key t want name got bad=0 seen=0
  # Read once, and kept in memory: a pipe can be read only once.
  key=$(cat "$1") || die "cannot read the key from $1"
  while read -r t; do
    while read -r want name; do
      got=$(age -d -i <(printf '%s\n' "$key") "$COPIES/$t/$name.age" | sha256sum | cut -d' ' -f1) || got=unreadable
      if [ "$want" = "$got" ]; then echo "ok   $name"; else echo "BAD  $name"; bad=1; fi
      seen=$((seen + 1))
    done < "$COPIES/$t/SHA256SUMS"
  done < <(copies)
  [ "$seen" -gt 0 ] || die "no copies in $COPIES"
  [ "$bad" = 0 ] || die "some copies cannot be used"
}

setup() {
  local host=$1 from=${2:-/srv/onden/backups/scheduled} key=$CONFIG/backup-key.txt units=$HOME/.config/systemd/user bin=$HOME/.local/bin/onden-pull-backup
  command -v age-keygen > /dev/null || die "install age first (https://age-encryption.org)"
  [[ $host != -* && $from != *"'"* ]] || die "not a host or folder this can use"
  [ ! -e "$SETTINGS" ] || die "$SETTINGS exists: copies made with its key need that key. Remove the file yourself to start over."
  mkdir -p "$CONFIG" "$units" "$(dirname "$bin")"
  [ -e "$key" ] || age-keygen -o "$key" 2> /dev/null
  printf 'ONDEN_BACKUP_SSH=%q\nONDEN_BACKUP_FROM=%q\nONDEN_BACKUP_RECIPIENT=%q\n' "$host" "$from" "$(age-keygen -y "$key")" > "$SETTINGS"
  install -m 755 "$0" "$bin"
  cat > "$units/onden-pull-backup.service" <<UNIT
[Unit]
Description=Onden: a sealed copy of the server's newest backup

[Service]
Type=oneshot
ExecStart=%h/.local/bin/onden-pull-backup
Nice=10
TimeoutStartSec=2h
UNIT
  cat > "$units/onden-pull-backup.timer" <<UNIT
[Unit]
Description=Onden: look for a new backup every six hours

[Timer]
OnCalendar=*-*-* 0/6:15:00
RandomizedDelaySec=10min
Persistent=true

[Install]
WantedBy=timers.target
UNIT
  systemctl --user daemon-reload
  systemctl --user enable --now onden-pull-backup.timer
  echo "The key is in $key. Move it to your password manager, then delete the file."
}

case ${1:-pull} in
  setup) [ $# -ge 2 ] || die "setup needs the ssh host"; setup "$2" "${3:-}" ;;
  pull) pull ;;
  status) status ;;
  check) [ $# -eq 2 ] || die "check needs the key file"; check "$2" ;;
  *) sed -n '2,20p' "$0" | sed 's/^# \{0,1\}//'; exit 2 ;;
esac
