// PGlite's memory and WAL settings (dbPglite.ts PGLITE_SETTINGS, recycleWal): every node starts with them, a saved copy
// whose postgresql.conf still has the server defaults included, and WAL does not pile up in single-user mode.
// Own in-memory databases: independent of ONDEN_DB_DRIVER, so it runs in every environment.
import { describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { PglitePool, openPglite } from "../dbPglite.js";

const SEGMENT = 16 * 1024 * 1024;
/** dbPglite.ts PGLITE_SETTINGS, written out here: a value changed there must be changed here on purpose (browser-app.md §4.1). */
const EXPECTED = {
  shared_buffers: "16MB", min_wal_size: "32MB", max_wal_size: "32MB", wal_recycle: "off",
  work_mem: "4MB", maintenance_work_mem: "16MB", temp_buffers: "2MB",
};
type Db = Pick<PGlite, "query">;
const walBytes = async (db: Db) => Number((await db.query<{ bytes: string }>("SELECT sum(size)::text AS bytes FROM pg_ls_waldir()")).rows[0].bytes);
const shown = async (db: Db, name: string) => (await db.query<{ setting: string }>("SELECT current_setting($1) AS setting", [name])).rows[0].setting;
/** About 80MB of WAL: rows of incompressible text, in several transactions (as a restore's batches are). */
const BIG_WRITE = "CREATE TABLE IF NOT EXISTS filler (body text); " +
  Array.from({ length: 4 }, () => "INSERT INTO filler SELECT (SELECT string_agg(md5(random()::text || g || i), '') FROM generate_series(1, 300) i) FROM generate_series(1, 2000) g;").join(" ");

describe("PGlite memory and WAL settings", () => {
  it("a saved copy made with the server defaults opens with the small buffers and WAL", async () => {
    // A copy as the browser app saved them before these settings: PGlite's own defaults, written into postgresql.conf.
    const old = new PGlite();
    await old.waitReady;
    expect(await shown(old, "shared_buffers")).toBe("128MB");
    const copy = (await old.dumpDataDir("none")) as Blob;
    await old.close();

    const db = await openPglite({ dataDir: "memory://", loadDataDir: async () => copy });
    try {
      for (const [name, value] of Object.entries(EXPECTED)) expect([name, await shown(db, name)]).toEqual([name, value]);
    } finally { await db.close(); }
  });

  it("the pool checkpoints only once more than max_wal_size of WAL was written", async () => {
    const pool = new PglitePool({ dataDir: "memory://", connectTimeoutMs: 60_000, ambientClient: () => undefined });
    const redo = async () => (await pool.query("SELECT redo_lsn::text AS lsn FROM pg_control_checkpoint()")).rows[0] as { lsn: string };
    try {
      await pool.query("CREATE TABLE small (n int)");
      const before = await redo();
      await new Promise((resolve) => setTimeout(resolve, 1_100)); // past the pool's once-a-second limit: it does look this time
      await pool.query("INSERT INTO small SELECT generate_series(1, 1000)");
      expect(await redo()).toEqual(before);
    } finally { await pool.end(); }
  }, 120_000);

  it("the pool recycles WAL on its own after a large batch, before the next client gets the connection", async () => {
    const pool = new PglitePool({ dataDir: "memory://", connectTimeoutMs: 60_000, ambientClient: () => undefined });
    try {
      await pool.query(BIG_WRITE);
      // Queued behind the pool's own check (FIFO): when this answers, the check has run.
      await pool.query("SELECT 1");
      expect(await walBytes(await pool.database())).toBeLessThanOrEqual(2 * SEGMENT);
    } finally { await pool.end(); }
  }, 120_000);
});
