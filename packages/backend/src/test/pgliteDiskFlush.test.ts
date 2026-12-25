// A PGlite node on a folder flushes every commit to disk (pgliteDiskFs.ts). Counted at node:fs's fsyncSync, the one call
// that makes a write survive a power cut; an actual power cut is not something a test can do.
import { spawnSync } from "node:child_process";
import fs, { mkdtempSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PglitePool } from "../dbPglite.js";
import { flushTree } from "../pgliteDiskFs.js";

const flushed: number[] = []; // inode of every file or folder flushed
const realFsync = fs.fsyncSync;
let folderFlushFails: string | null = null; // the code a disk answers when it is asked to flush a folder
vi.spyOn(fs, "fsyncSync").mockImplementation((fd) => {
  if (folderFlushFails && fs.fstatSync(fd).isDirectory()) throw Object.assign(new Error(`${folderFlushFails}: fsync`), { code: folderFlushFails });
  flushed.push(fs.fstatSync(fd).ino);
  realFsync(fd);
});

const made: string[] = [];
const pools: PglitePool[] = [];
function open(dataDir: string): PglitePool {
  const pool = new PglitePool({ dataDir, connectTimeoutMs: 30_000, ambientClient: () => undefined });
  pools.push(pool);
  return pool;
}
function folder(): string {
  const root = mkdtempSync(join(tmpdir(), "onden-flush-"));
  made.push(root);
  return join(root, "pgdata");
}
afterEach(async () => {
  for (const pool of pools.splice(0)) await pool.end().catch(() => {});
  for (const root of made.splice(0)) rmSync(root, { recursive: true, force: true });
  flushed.length = 0;
  folderFlushFails = null;
});

const walInodes = (dir: string) => new Set(readdirSync(join(dir, "pg_wal")).map((name) => statSync(join(dir, "pg_wal", name)).ino));
const flushedWal = (dir: string) => { const wal = walInodes(dir); return flushed.filter((ino) => wal.has(ino)).length; };

describe("PGlite on a folder flushes to disk", () => {
  it("flushes the WAL before every commit answers, alone or in a transaction", async () => {
    const dir = folder();
    const pool = open(dir);
    await pool.query("CREATE TABLE saves (n int)");
    for (let n = 0; n < 5; n++) {
      flushed.length = 0;
      await pool.query("INSERT INTO saves VALUES ($1)", [n]);
      expect(flushedWal(dir), `save ${n}`).toBeGreaterThan(0);
    }
    const client = await pool.connect();
    await client.query("BEGIN");
    await client.query("INSERT INTO saves VALUES (5)");
    flushed.length = 0;
    await client.query("COMMIT");
    client.release();
    expect(flushedWal(dir)).toBeGreaterThan(0);
  });

  it("flushes a database it just created, its own folder and the one holding it", async () => {
    const dir = folder();
    await open(dir).query("SELECT 1");
    const all = new Set(flushed);
    for (const path of [join(dir, "PG_VERSION"), join(dir, "global", "pg_control"), dir, join(dir, "..")]) {
      expect(all.has(statSync(path).ino), path).toBe(true);
    }
  });

  it("opens on a disk that cannot flush folders, still flushing every file; a folder's I/O error is not ignored", () => {
    const dir = folder();
    fs.mkdirSync(join(dir, "global"), { recursive: true });
    fs.writeFileSync(join(dir, "global", "pg_control"), "x");
    folderFlushFails = process.platform === "win32" ? "EPERM" : "EINVAL";
    flushTree(dir);
    expect(flushed).toEqual([statSync(join(dir, "global", "pg_control")).ino]);
    folderFlushFails = "EIO";
    expect(() => flushTree(dir)).toThrow("EIO");
  });

  // In a child process: a flush that fails ends the process (pgliteDiskFs.ts flushOrStop).
  it("never answers a commit as saved when the flush fails: the process ends, it does not hang", () => {
    const run = spawnSync(process.execPath, ["--import", "tsx", fileURLToPath(new URL("./helpers/pgliteFlushFails.ts", import.meta.url)), folder()], {
      encoding: "utf8", timeout: 90_000,
    });
    expect(run.signal).toBeNull();
    expect(run.status).toBe(1);
    expect(run.stdout).toContain("SAVING");
    expect(run.stdout).not.toContain("SAVED");
    expect(run.stdout + run.stderr).toContain("flushing the database to disk failed");
  }, 120_000);

  it("flushes on file:// too, and never for a database in memory", async () => {
    const memory = open("memory://");
    await memory.query("CREATE TABLE saves (n int)");
    await memory.query("INSERT INTO saves VALUES (1)");
    expect(flushed).toEqual([]);
    const dir = folder();
    const onDisk = open(`file://${dir}`);
    await onDisk.query("CREATE TABLE saves (n int)");
    flushed.length = 0;
    await onDisk.query("INSERT INTO saves VALUES (1)");
    expect(flushedWal(dir)).toBeGreaterThan(0);
  });
});
