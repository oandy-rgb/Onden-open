// A backup holds the whole database and, in the content archive, the sign-in secret (content/.auth-secret): both backup
// scripts leave their files readable by their owner only, whatever the caller's umask. The scripts really run, with a
// pretend docker and pg_dump on PATH; nothing is contacted.
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const ROOT = join(import.meta.dirname, "../../../..");
let work = "";

beforeAll(() => {
  work = mkdtempSync(join(tmpdir(), "onden-backup-modes-"));
  mkdirSync(join(work, "bin"));
  const fake = (name: string, body: string) => {
    writeFileSync(join(work, "bin", name), `#!/bin/sh\n${body}\n`);
    chmodSync(join(work, "bin", name), 0o755);
  };
  fake("docker", `case "$*" in
  "compose version") ;;
  *" ps "*) printf 'postgres\\nbackend\\n' ;;
  *" pg_dump "*) echo "-- dump" ;;
  *" tar "*) echo "archive" ;;
  *) exit 1 ;;
esac`);
  fake("pg_dump", `echo "-- dump"`);
  // run.sh asks GNU stat for the folder's owner; this answers on macOS too
  fake("stat", `echo "$(id -u):$(id -g)"`);
});
afterAll(() => { rmSync(work, { recursive: true, force: true }); });

/** Run `script` under the most open umask; answers the permission bits of every file it left in `out`. */
function modesAfter(script: string, args: string[], out: string, env: Record<string, string> = {}): Record<string, number> {
  const run = spawnSync("sh", ["-c", 'umask 000; exec "$@"', "sh", script.endsWith("backup.sh") ? "bash" : "sh", script, ...args], {
    encoding: "utf8",
    env: { PATH: `${join(work, "bin")}:${process.env.PATH}`, ...env },
  });
  expect(run.status, run.stdout + run.stderr).toBe(0);
  return Object.fromEntries(readdirSync(out).map((name) => [name.replace(/\d{8}T\d{6}Z/, "<ts>"), statSync(join(out, name)).mode & 0o777]));
}

describe.skipIf(process.platform === "win32")("backup files are for their owner only", () => {
  it("scripts/backup.sh writes the dump and the content archive as 0600, and leaves a folder it makes with the caller's permissions", () => {
    const out = join(work, "manual");
    expect(modesAfter(join(ROOT, "scripts/backup.sh"), [], out, { BACKUP_DIR: out })).toEqual({
      "onden-<ts>.sql.gz": 0o600,
      "onden-content-<ts>.tar.gz": 0o600,
    });
    expect(statSync(out).mode & 0o777).toBe(0o777); // the umask here is 000
  });

  it("run as root, scripts/backup.sh gives each file to whoever ran sudo, else to the folder's owner; anyone else keeps their own", () => {
    // `id -u` and chown are pretended: the test does not need to be root
    const bin = join(work, "as");
    mkdirSync(bin);
    const log = join(work, "chown.log");
    writeFileSync(join(bin, "id"), '#!/bin/sh\necho "$FAKE_UID"\n');
    writeFileSync(join(bin, "chown"), `#!/bin/sh\necho "$1 \${2##*/}" >> ${log}\n`);
    for (const name of ["id", "chown"]) chmodSync(join(bin, name), 0o755);
    const handedOver = (name: string, env: Record<string, string>) => {
      rmSync(log, { force: true });
      const out = join(work, name);
      modesAfter(join(ROOT, "scripts/backup.sh"), [], out, { BACKUP_DIR: out, PATH: `${bin}:${join(work, "bin")}:${process.env.PATH}`, ...env });
      return existsSync(log) ? readFileSync(log, "utf8").replace(/\d{8}T\d{6}Z/g, "<ts>").trim().split("\n") : [];
    };
    const files = ["onden-<ts>.sql.gz", "onden-content-<ts>.tar.gz"];
    expect(handedOver("sudo", { FAKE_UID: "0", SUDO_UID: "1234", SUDO_GID: "1235" })).toEqual(files.map((f) => `1234:1235 ${f}`));
    const folder = statSync(join(work, "sudo"));
    expect(handedOver("cron", { FAKE_UID: "0" })).toEqual(files.map((f) => `${folder.uid}:${folder.gid} ${f}`));
    expect(handedOver("plain", { FAKE_UID: "1000", SUDO_UID: "1234" })).toEqual([]);
  });

  it("the compose backup service's script writes them as 0600 too", () => {
    // its two folders are fixed container paths: run a copy that points them here
    const out = join(work, "scheduled");
    mkdirSync(join(work, "src", "content"), { recursive: true });
    const script = join(work, "run.sh");
    writeFileSync(script, readFileSync(join(ROOT, "docker/backup/run.sh"), "utf8")
      .replace(/^OUT=\/backups$/m, `OUT=${out}`)
      .replace("-C /content-src content", `-C ${join(work, "src")} content`));
    expect(modesAfter(script, ["once", "test"], out)).toEqual({
      "onden-<ts>.note.txt": 0o600,
      "onden-<ts>.sql.gz": 0o600,
      "onden-content-<ts>.tar.gz": 0o600,
    });
  });
});
