#!/usr/bin/env bash
# scripts/rescue.sh the whole way, with synthetic data: an "old server" and an "empty new machine" are throw-away containers
# that each run their own Docker (privileged), reached through a stand-in for ssh. The old one is installed, given an
# account, a note and an attachment, backed up, and copied here with scripts/pull-backup.sh; then it is destroyed and the
# new one is rescued from the copy. Needs Docker, age and git; nothing outside the containers is changed.
#   scripts/rescue-selftest.sh
# The first install builds the images (about ten minutes). ONDEN_RESCUE_TEST_PREBUILT=<prefix> instead loads this
# computer's <prefix>-postgres, <prefix>-backend and <prefix>-frontend images into both machines.
# ONDEN_RESCUE_TEST_TARGET=<image> uses that image (Docker-in-Docker with bash) as the machine instead of building one.
set -euo pipefail
here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
repo=$(dirname "$here")
work=$(mktemp -d)
id=onden-rescue-$$
cleanup() { docker rm -fv "$id-old" "$id-new" "$id-bare" > /dev/null 2>&1 || true; rm -rf "$work"; }
trap cleanup EXIT
fail() { echo "FAIL: $*" >&2; [ ! -f "$work/out" ] || tail -40 "$work/out" >&2; exit 1; }
say() { echo "-- $*"; }
mkdir -p "$work/bin" "$work/config" "$work/tmp" "$work/target"

# ssh -o … <host> <command words…>: run them in that machine. BREAK_ON: the connection drops at a command that contains it.
# SPOIL: the dump loses its last byte on the way. FULL_ON: at a command that contains it the disk is full: each file it
# writes to is created empty, and the command fails.
cat > "$work/bin/ssh" <<S
#!/usr/bin/env bash
while [ "\$1" = -o ]; do shift 2; done
host=\$1; shift
if [ -n "\${BREAK_ON:-}" ] && [[ "\$*" == *"\$BREAK_ON"* ]]; then echo "ssh: connection lost" >&2; exit 255; fi
if [ -n "\${FULL_ON:-}" ] && [[ "\$*" == *"\$FULL_ON"* ]]; then
  for f in \$(grep -oE '> ?/[^ ;&|]+' <<< "\$*" | tr -d '> '); do docker exec "$id-\$host" bash -c ": > \$f"; done
  echo "No space left on device" >&2; exit 1
fi
if [ -n "\${SPOIL:-}" ] && [[ "\$*" == *rescue-tmp* ]]; then head -c -1 | docker exec -i "$id-\$host" bash -c "\$*"; exit; fi
exec docker exec -i "$id-\$host" bash -c "\$*"
S
chmod +x "$work/bin/ssh"
export PATH="$work/bin:$PATH" TMPDIR="$work/tmp" ONDEN_BACKUP_CONFIG="$work/config" ONDEN_BACKUP_COPIES="$work/copies"
on() { local host=$1; shift; ssh "$host" "$@"; }

printf 'FROM docker:29-dind\nRUN command -v bash > /dev/null && stat --version > /dev/null 2>&1 || apk add --no-cache bash coreutils\n' > "$work/target/Dockerfile"
target=${ONDEN_RESCUE_TEST_TARGET:-onden-rescue-target}
[ -n "${ONDEN_RESCUE_TEST_TARGET:-}" ] || docker build -q -t "$target" "$work/target" > /dev/null || fail "cannot build the throw-away machine"
machine() {
  docker run -d --privileged --name "$id-$1" -e DOCKER_TLS_CERTDIR= "$target" > /dev/null
  for _ in $(seq 60); do on "$1" 'docker info' > /dev/null 2>&1 && return 0; sleep 1; done
  fail "Docker did not start in the $1 machine"
}
sha=$(git -C "$repo" rev-parse HEAD)
tree=$(git -C "$repo" rev-parse "$sha^{tree}" | cut -c1-12)
docker pull -q nginx:1.31-alpine > /dev/null
# give <host>: the images it would otherwise fetch or build.
give() {
  docker save nginx:1.31-alpine | on "$1" 'docker load -q' > /dev/null
  [ -n "${ONDEN_RESCUE_TEST_PREBUILT:-}" ] || return 0
  local svc
  for svc in postgres backend frontend; do
    docker save "$ONDEN_RESCUE_TEST_PREBUILT-$svc:latest" | on "$1" 'docker load -q' > /dev/null
    on "$1" "docker tag $ONDEN_RESCUE_TEST_PREBUILT-$svc:latest onden-vps-$svc:pre-$tree-$sha"
  done
}

say "old server: install and start"
machine old; give old
ONDEN_VPS_HOST=old bash "$here/deploy-vps.sh" install "$sha" > "$work/out" 2>&1 || fail "first install"
compose="cd /srv/onden/current && docker compose -p onden-vps --env-file /srv/onden/shared/.env -f compose.yaml"
on old "$compose up -d --no-build" > "$work/out" 2>&1 || fail "the old server did not start"
healthy() { for _ in $(seq 180); do on "$1" 'docker exec onden-vps-backend-1 node -e "fetch(\"http://nginx/api/site\").then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"' 2> /dev/null && return 0; sleep 1; done; return 1; }
healthy old || fail "the old server is not healthy"

say "old server: an account, a note with an attachment, a reminder device, a saved AI key"
# api <host> <seed|read>: talk to the app as a browser does.
protocol=$(sed -n 's/^export const CLIENT_PROTOCOL = \([0-9]*\).*/\1/p' "$repo/packages/markdown/src/sharedContract.ts")
cat > "$work/api.js" <<'JS'
const [mode] = process.argv.slice(2);
const base = "http://nginx", origin = "http://localhost:5180";
const who = { name: "Test Owner", email: "owner@example.test", password: "synthetic-password-1" };
const zlib = require("node:zlib");
const chunk = (type, data) => {
  const body = Buffer.concat([Buffer.from(type), data]), out = Buffer.alloc(body.length + 8);
  out.writeUInt32BE(data.length, 0); body.copy(out, 4); out.writeUInt32BE(zlib.crc32(body), body.length + 4);
  return out;
};
const png = Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), chunk("IHDR", Buffer.from("00000001000000010802000000", "hex")),
  chunk("IDAT", zlib.deflateSync(Buffer.from([0, 200, 30, 30]))), chunk("IEND", Buffer.alloc(0))]);
(async () => {
  let cookie = "";
  const call = async (path, init = {}) => {
    const r = await fetch(base + path, { ...init, headers: { origin, cookie, "x-onden-client-protocol": process.env.PROTOCOL, ...(init.headers || {}) } });
    if (!r.ok) throw new Error(`${path}: ${r.status} ${await r.text()}`);
    const set = r.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
    if (set) cookie = set;
    return r;
  };
  const json = (body) => ({ method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  await call(`/api/auth/sign-${mode === "seed" ? "up" : "in"}/email`, json(mode === "seed" ? who : { email: who.email, password: who.password }));
  if (mode !== "read") {
    await call("/api/bootstrap");
    const form = new FormData();
    form.append("file", new Blob([png], { type: "image/png" }), "a.png");
    const { url } = await (await call("/api/media", { method: "POST", body: form })).json();
    const note = await (await call("/api/nodes", json({ title: "zebra title", markdown: `zebra-synthetic-note ![x](${url})` }))).json();
    const bytes = Buffer.from(await (await call(url)).arrayBuffer());
    console.log(JSON.stringify({ note: note.id, url, bytes: bytes.toString("base64") }));
  } else {
    const [, id, url, bytes] = process.argv.slice(2);
    const note = await (await call(`/api/nodes/${process.argv[3]}`)).json();
    if (!JSON.stringify(note).includes("zebra-synthetic-note")) throw new Error("the note is not there");
    const got = Buffer.from(await (await call(process.argv[4])).arrayBuffer()).toString("base64");
    if (got !== process.argv[5]) throw new Error("the attachment differs");
    console.log("read back");
  }
})().catch((e) => { console.error(e.message); process.exit(1); });
JS
api() { local host=$1; shift; on "$host" "docker exec -i -e PROTOCOL=$protocol onden-vps-backend-1 node - $*" < "$work/api.js"; }
seeded=$(api old seed) || fail "could not write through the API"
read -r note url bytes <<< "$(node -e 'const s=JSON.parse(process.argv[1]);console.log(s.note,s.url,s.bytes)' "$seeded")"
sql() { local host=$1; shift; on "$host" "docker exec -i onden-vps-postgres-1 psql -U onden -d onden -X -At -v ON_ERROR_STOP=1" <<< "$*"; }
sql old "INSERT INTO push_subscriptions (workspace_id, actor_id, endpoint, p256dh, auth)
  SELECT w.id, a.id, 'https://fcm.googleapis.com/fcm/send/synthetic', 'p', 'a' FROM workspaces w, actors a WHERE a.type = 'human' LIMIT 1;
  INSERT INTO ai_credentials (workspace_id, label, secret_ciphertext, secret_last4, created_by, base_url, protocol)
  SELECT w.id, 'synthetic', decode('01', 'hex'), 'abcd', a.id, 'https://example.test', 'v1_messages' FROM workspaces w, actors a WHERE a.type = 'human' LIMIT 1;" > /dev/null || fail "seed rows"

say "old server: back up, and copy the backup here"
on old 'docker exec onden-vps-backup-1 /bin/sh /backup/run.sh once' > "$work/out" 2>&1 || fail "backup"
age-keygen -o "$work/key" 2> /dev/null
age-keygen -o "$work/other-key" 2> /dev/null
printf 'ONDEN_BACKUP_SSH=old\nONDEN_BACKUP_FROM=/srv/onden/backups/scheduled\nONDEN_BACKUP_RECIPIENT=%s\n' "$(age-keygen -y "$work/key")" > "$work/config/backup.env"
bash "$here/pull-backup.sh" > "$work/out" 2>&1 || fail "pull-backup"
copy=$work/copies/$(find "$work/copies" -mindepth 1 -maxdepth 1 -type d -printf '%f\n' | sort | tail -1)
# The build runs once, in the old machine; the new one gets the same images instead of building them a second time.
say "new machine"
machine new; give new
if [ -z "${ONDEN_RESCUE_TEST_PREBUILT:-}" ]; then
  for svc in postgres backend frontend; do on old "docker save onden-vps-$svc:pre-$tree-$sha" | on new 'docker load -q' > /dev/null; done
fi
docker rm -fv "$id-old" > /dev/null # the whole old server is gone

rescue() { bash "$here/rescue.sh" "$@" > "$work/out" 2>&1; }
untouched() { on new '[ ! -e /srv/onden ] && [ -z "$(docker volume ls -q)" ]' || fail "$1: the new machine was changed"; }
refused() { grep -q "$1" "$work/out" || fail "expected \"$1\""; }

say "refusals, before anything changes"
rescue new "$work/other-key" && fail "another key passed"; refused "does not open"; untouched "wrong key"
rescue new "$work/no-such-key" && fail "a missing key passed"; refused "no key file"
cp -r "$copy" "$work/20000101T000000Z"
for f in "$work/20000101T000000Z"/onden-*; do mv "$f" "${f/$(basename "$copy")/20000101T000000Z}"; done
sed -i "s/$(basename "$copy")/20000101T000000Z/" "$work/20000101T000000Z/SHA256SUMS"
sed -i 's/^[0-9a-f]\{4\}/0000/' "$work/20000101T000000Z/SHA256SUMS"
rescue new "$work/key" "$work/20000101T000000Z" && fail "a damaged copy passed"; refused "damaged"; refused "no older copy"; untouched "damaged copy"
cp -r "$work/20000101T000000Z" "$work/copies/20990101T000000Z"
for f in "$work/copies/20990101T000000Z"/onden-*; do mv "$f" "${f/20000101T000000Z/20990101T000000Z}"; done
sed -i "s/20000101T000000Z/20990101T000000Z/" "$work/copies/20990101T000000Z/SHA256SUMS"
rescue new "$work/key" && fail "a damaged newest copy passed"; refused "Try the next older copy"; refused "$copy"; untouched "damaged newest copy"
rm -r "$work/copies/20990101T000000Z"
on new 'docker volume create onden-vps_content_data' > /dev/null
rescue new "$work/key" && fail "a machine with attachments passed"; refused "already has"
on new 'docker volume rm onden-vps_content_data' > /dev/null; untouched "attachments volume"
added=$(git -C "$repo" log -1 --diff-filter=A --format=%H -- packages/backend/db/migrations)
if git -C "$repo" rev-parse -q --verify "$added^" > /dev/null; then
  rescue new "$work/key" --commit "$added^" && fail "a version older than the backup passed"; refused "older than the backup"; untouched "old version"
else say "(history too short to test an older version)"; fi
docker run -d --name "$id-bare" debian:bookworm-slim sleep 3600 > /dev/null
rescue bare "$work/key" && fail "a machine without Docker passed"; refused "Docker is not installed"
ONDEN_RESCUE_MIN_FREE_GB=999999 rescue new "$work/key" && fail "too little space passed"; refused "not enough space"; untouched "space"

left_clean() { on new '[ ! -e /srv/onden/rescue-tmp ] && [ ! -e /srv/onden/rescue.lock ]' || fail "$1: left files behind"; }
say "rescue, with the dump arriving damaged, then the connection dropping at the attachments"
SPOIL=1 rescue new "$work/key" && fail "a damaged dump passed"; refused "arrived damaged"; left_clean "damaged dump"
BREAK_ON='tar -xzf' rescue new "$work/key" && fail "a dropped connection passed"; refused "run the same command again"
on new '[ -e /srv/onden/rescue.state ]' || fail "not left in a state to run again"; left_clean "dropped connection"
say "rescue again, with the disk full when the server is marked as started"
FULL_ON='> /srv/onden/rescue.opened' rescue new "$work/key" && fail "a full disk passed"; refused "run the same command again"
on new ': > /srv/onden/rescue.opened' # and an empty mark, as a write cut off by a full disk leaves: it counts as none, for both scripts
say "the server is started by hand in between: the next run refuses to put anything over it"
on new "$compose up -d --no-build" > "$work/out" 2>&1 || fail "could not start it by hand"
healthy new || fail "not healthy when started by hand"
rescue new "$work/key" && fail "put the copy over a server started by hand"; refused "started without this script"; refused "docker rm -f onden-vps-backend-1"
on new 'docker rm -f onden-vps-backend-1' > /dev/null # as the message says, for one nobody has used
say "rescue again, with the connection dropping after the server has started"
BREAK_ON='rm -f /srv/onden/rescue.state' rescue new "$work/key" && fail "a dropped connection passed"; refused "puts nothing over it"
cp "$work/out" "$work/rescue.out"
for want in "notes: " "attachments: " "one attachment opened"; do refused "$want"; done
on new 'ls /srv/onden/rescue-aside/*/media | grep -q .' || fail "the attachments that were there before were not kept aside"
healthy new || fail "not healthy"
say "someone writes on it, and the command is run again: nothing is lost"
api new more > "$work/out" 2>&1 || fail "could not write on the rescued server"
counts() { sql new "SELECT count(*) FROM content_nodes WHERE node_type = 'content'"; on new 'docker exec onden-vps-backend-1 sh -c "ls content/media | wc -l"'; }
before=$(counts)
cp -r "$copy" "$work/20000102T000000Z"
for f in "$work/20000102T000000Z"/onden-*; do mv "$f" "${f/$(basename "$copy")/20000102T000000Z}"; done
sed -i "s/$(basename "$copy")/20000102T000000Z/" "$work/20000102T000000Z/SHA256SUMS"
rescue new "$work/key" "$work/20000102T000000Z" && fail "another copy was put over a server in use"; refused "no other copy"
rescue new "$work/key" || fail "rescue, run again"
cp "$work/out" "$work/rescue.out"
for want in "only checked" "MISSING: everything written" "KEEP THE OLD SERVER OFF" "Passwords are unchanged" "saved AI key" "turn them OFF" "Kept from an earlier run" "ONDEN_BACKUP_FROM=/srv/onden/backups/scheduled"; do refused "$want"; done
[ "$(counts)" = "$before" ] || fail "running again changed what had been written: $before -> $(counts)"
on new '[ ! -e /srv/onden/rescue.state ] && [ ! -e /srv/onden/rescue.opened ] && [ ! -e /srv/onden/rescue.opened.new ]' || fail "left the state behind"
left_clean "finished"

say "the rescued server: sign in with the old password, read the note, open the attachment"
healthy new || fail "not healthy"
api new read "$note" "$url" "$bytes" > "$work/out" 2>&1 || fail "read back"
for name in POSTGRES_PASSWORD BETTER_AUTH_SECRET ONDEN_SECRET_KEY VAPID_PRIVATE_KEY; do
  value=$(on new "sed -n 's/^$name=//p' /srv/onden/shared/.env")
  [ -n "$value" ] || fail "no $name in the new .env"
  grep -qF -- "$value" "$work/rescue.out" && fail "$name was printed"
done
[ "$(sql new "SELECT count(*) FROM push_subscriptions")" = 1 ] || fail "reminder devices lost"
grep -rqa "zebra" "$work/copies" "$work/tmp" "$work/rescue.out" && fail "readable note text on this computer"

say "a second rescue onto the same machine is refused"
rescue new "$work/key" && fail "rescued onto a machine with a database"; refused "already has"
versions=("$sha")
if git -C "$repo" rev-parse -q --verify "$sha~1^{commit}" > /dev/null; then versions+=("$sha~1"); else say "(history too short to try the version before)"; fi
for version in "${versions[@]}"; do
  ONDEN_VPS_HOST=new ONDEN_VPS_APP_URL=https://typo.example bash "$here/deploy-vps.sh" install "$version" > "$work/out" 2>&1 && fail "install onto a server in use passed"
  refused "already installed"
done
on new '! grep -q typo /srv/onden/shared/.env' || fail "a refused install changed .env"
echo "rescue: all passed"
