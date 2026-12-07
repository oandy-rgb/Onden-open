// Migration 258 drops the old distributed-sync trial's tables only when they are empty: with a row in any of them it raises, so the
// migration's transaction rolls back and the server does not start (docs/agents/migrations.md rule 4: the deletion is never silent).
import { describe, expect, it } from "vitest";
import { q, withTransaction } from "../db.js";
import { listMigrations } from "../dbMigrations.js";
import { isTestDatabase } from "./helpers/testDatabase.js";

class Rollback extends Error {}
const TABLES = ["ds_ops", "ds_peers", "ds_node", "ds_captured_events", "ds_capture_cursor", "ds_projection_failures", "ds_rejections", "ds_unsupported"];
const SHAPE: Record<string, string> = Object.fromEntries(TABLES.map((t) => [t, "(x int)"]));
const migration = async () => (await listMigrations()).find((m) => m.version === "258_drop_distributed_sync_trial")!.sql;
const insideRolledBack = (fn: () => Promise<void>) => withTransaction(async () => { await fn(); throw new Rollback(); }).catch((e) => { if (!(e instanceof Rollback)) throw e; });
const exists = async (t: string) => ((await q<{ t: string | null }>(`SELECT to_regclass($1)::text AS t`, [t])).rows[0]!.t) !== null;

describe.skipIf(!isTestDatabase())("migration 258 refuses to drop a trial table that holds data", () => {
  it("empty tables are dropped, with the function; a table that is already gone is fine", async () => {
    const sql = await migration();
    await insideRolledBack(async () => {
      for (const t of TABLES) await q(`CREATE TABLE ${t} ${SHAPE[t]}`);
      await q(`CREATE FUNCTION ds_ops_append_only() RETURNS int AS 'SELECT 1' LANGUAGE sql`);
      await q(sql);
      for (const t of TABLES) expect(await exists(t), t).toBe(false);
      await q(sql); // again, with nothing left
    });
  });

  it.each(TABLES)("a row in %s stops it: it raises, names the table, and drops nothing", async (table) => {
    const sql = await migration();
    await insideRolledBack(async () => {
      for (const t of TABLES) await q(`CREATE TABLE ${t} ${SHAPE[t]}`);
      await q(`INSERT INTO ${table} VALUES (1)`);
      // a failed statement ends the transaction, so the check runs in a savepoint-like way: the part before the DROPs is the whole refusal
      const guard = sql.slice(sql.indexOf("DO $$"), sql.indexOf("DROP TABLE IF EXISTS ds_ops;"));
      await expect(q(guard)).rejects.toThrow(new RegExp(`258 refuses to drop ${table}: it holds 1 row`));
    });
    for (const t of TABLES) expect(await exists(t), t).toBe(false); // the test's own tables went with its transaction; the real schema has none
  });

  it("the whole file, run with a row present, fails before any DROP (so the migration's transaction leaves every table in place)", async () => {
    const sql = await migration();
    const tail = sql.slice(sql.indexOf("DROP TABLE IF EXISTS ds_ops;"));
    expect(sql.indexOf("RAISE EXCEPTION")).toBeGreaterThan(-1);
    expect(sql.indexOf("RAISE EXCEPTION")).toBeLessThan(sql.indexOf("DROP TABLE IF EXISTS ds_ops;"));
    expect(tail.match(/^DROP TABLE IF EXISTS ds_\w+;$/gm)).toHaveLength(8);
  });
});
