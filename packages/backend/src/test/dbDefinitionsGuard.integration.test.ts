// The guard that fails a test file which leaves the database's functions, triggers or views different from after migration
// (src/test/dbDefinitionsGuard.ts, helpers/dbDefinitions.ts; mistakes.md, 2026-11-16). The counter-example runs here, on every
// driver CI uses: a test that re-runs an old migration without undoing it must be seen, and the two ways a test may change
// a definition on purpose (`rerunMigration`, a transaction rolled back) must leave nothing behind.
import { describe, expect, it } from "vitest";
import { pool, q, withTransaction } from "../db.js";
import { listMigrations } from "../dbMigrations.js";
import { definitionChanges, readDefinitions } from "./helpers/dbDefinitions.js";
import { rerunMigration } from "./helpers/rerunMigration.js";

const isTestDb = /_test\b/.test(process.env.DATABASE_URL ?? "");
const MIGRATION = "199_stamps_s3";
// 209 redefined this function after 199: running 199's SQL again puts the old body back.
const REDEFINED_LATER = "function sync_stamp_attribute_trigger()";

describe("definitionChanges", () => {
  it("names what was added, is gone, or has a different definition, and nothing else", () => {
    const before = { "function a()": "1", "function b()": "2", "view v": "3" };
    expect(definitionChanges(before, before)).toEqual([]);
    expect(definitionChanges(before, { "function a()": "1", "function b()": "9", "trigger t.x": "4" })).toEqual([
      "function b(): has a different definition",
      "trigger t.x: was added",
      "view v: is gone",
    ]);
  });
});

describe.skipIf(!isTestDb)("a test that changes the database's code", () => {
  it("is seen when it re-runs an old migration and does not undo it (the counter-example)", async () => {
    const before = await readDefinitions(pool);
    const migration = (await listMigrations()).find((m) => m.version === MIGRATION)!;
    try {
      await pool.query(migration.sql); // what the 2026-11-16 test did: no rollback, no later migrations put back
      expect(definitionChanges(before, await readDefinitions(pool))).toContain(`${REDEFINED_LATER}: has a different definition`);
    } finally {
      await rerunMigration(MIGRATION); // so this file itself does not fail the guard
    }
    expect(definitionChanges(before, await readDefinitions(pool))).toEqual([]);
  });

  it("leaves nothing behind when it re-runs a migration through rerunMigration", async () => {
    const before = await readDefinitions(pool);
    await rerunMigration(MIGRATION);
    expect(definitionChanges(before, await readDefinitions(pool))).toEqual([]);
  });

  it("leaves nothing behind when the change is in a transaction that rolls back", async () => {
    const before = await readDefinitions(pool);
    const migration = (await listMigrations()).find((m) => m.version === MIGRATION)!;
    const rollback = new Error("roll back");
    await expect(withTransaction(async () => {
      await q(migration.sql);
      expect(definitionChanges(before, await readDefinitions({ query: (sql) => q(sql) }))).not.toEqual([]);
      throw rollback;
    })).rejects.toBe(rollback);
    expect(definitionChanges(before, await readDefinitions(pool))).toEqual([]);
  });
});
