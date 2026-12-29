// The guard that fails a test file which leaves the database's functions, triggers or views different from after migration,
// leaves it a device that joined a centre, or loses the default workspace or its System account (src/test/dbDefinitionsGuard.ts, helpers/dbDefinitions.ts; mistakes.md, 2026-11-16).
// The counter-examples run here, on every driver CI uses: a test that re-runs an old migration without undoing it, or leaves a
// `hub` row or without the System account, must be seen, and the ways a test may change them on purpose (`rerunMigration`, a transaction rolled back, the row
// removed again) must leave nothing behind.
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

  it("is seen when it leaves this database a device that joined a centre (a hub row), and not once the row is removed", async () => {
    const before = await readDefinitions(pool);
    const ws = (await q<{ id: string }>(`SELECT id::text FROM workspaces ORDER BY created_at LIMIT 1`)).rows[0]!.id;
    const hub = (await q<{ id: string }>(
      `INSERT INTO sync_peers (workspace_id, peer_role, peer_node, own_node_at_pairing, name, kind, hub_url, credential, joined_cut, joined_from)
       VALUES ($1, 'hub', 'guard-centre', 'guard-node', 'Server', 'server', 'https://centre.example.test', 'guard-credential', 1, 'guard-centre') RETURNING id::text`, [ws])).rows[0]!.id;
    try {
      expect(definitionChanges(before, await readDefinitions(pool))).toEqual(["node role: a device that joined a centre (a sync_peers hub row): was added"]);
    } finally {
      await q(`DELETE FROM sync_peers WHERE id = $1`, [hub]);
    }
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

  it("is seen when it takes away the default workspace's System account, which every later file signs in with", async () => {
    const before = await readDefinitions(pool);
    const rollback = new Error("roll back");
    await expect(withTransaction(async () => {
      await q(`UPDATE actors SET external_id = 'taken-away' WHERE external_id = 'system' AND workspace_id = (SELECT id FROM workspaces WHERE slug = 'default')`);
      expect(definitionChanges(before, await readDefinitions({ query: (sql) => q(sql) }))).toEqual(["default workspace: System account: is gone"]);
      throw rollback;
    })).rejects.toBe(rollback);
    expect(definitionChanges(before, await readDefinitions(pool))).toEqual([]);
  });

  it("is seen when it replaces the default workspace with a new one that has no System account", async () => {
    const before = await readDefinitions(pool);
    const rollback = new Error("roll back");
    await expect(withTransaction(async () => {
      await q(`UPDATE workspaces SET slug = 'moved-away' WHERE slug = 'default'`);
      await q(`INSERT INTO workspaces (name, slug) VALUES ('Again', 'default')`);
      expect(definitionChanges(before, await readDefinitions({ query: (sql) => q(sql) }))).toEqual([
        "default workspace: has a different definition",
        "default workspace: System account: is gone",
      ]);
      throw rollback;
    })).rejects.toBe(rollback);
    expect(definitionChanges(before, await readDefinitions(pool))).toEqual([]);
  });
});
