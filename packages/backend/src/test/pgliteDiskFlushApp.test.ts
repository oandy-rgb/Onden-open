// The app's own pool (db.ts), as the desktop app starts it, flushes every save: the wiring around pgliteDiskFs.ts,
// which pgliteDiskFlush.test.ts, opening a pool of its own, does not go through.
import fs, { mkdtempSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";

const root = mkdtempSync(join(tmpdir(), "onden-flush-app-"));
const dir = join(root, "pgdata");
vi.stubEnv("ONDEN_DB_DRIVER", "pglite");
vi.stubEnv("ONDEN_PGLITE_DIR", dir);
vi.stubEnv("ONDEN_PGLITE_SNAPSHOT", "");
vi.resetModules();
const { pool, withTransaction, q } = await import("../db.js");

const flushed: number[] = [];
const realFsync = fs.fsyncSync;
const spy = vi.spyOn(fs, "fsyncSync").mockImplementation((fd) => {
  flushed.push(fs.fstatSync(fd).ino);
  realFsync(fd);
});

afterAll(async () => {
  await pool.end();
  spy.mockRestore();
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

const flushedWal = () => {
  const wal = new Set(readdirSync(join(dir, "pg_wal")).map((name) => statSync(join(dir, "pg_wal", name)).ino));
  return flushed.filter((ino) => wal.has(ino)).length;
};

describe("the app's database on a folder", () => {
  it("flushes every save, through the pool and through withTransaction", async () => {
    await pool.query("CREATE TABLE saves (n int)");
    flushed.length = 0;
    await pool.query("INSERT INTO saves VALUES (1)");
    expect(flushedWal()).toBeGreaterThan(0);
    flushed.length = 0;
    await withTransaction(() => q("INSERT INTO saves VALUES (2)"));
    expect(flushedWal()).toBeGreaterThan(0);
  });
});
