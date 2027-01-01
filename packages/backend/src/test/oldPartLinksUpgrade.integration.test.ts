// An install stopped at migration 125 (the upgrade drill's baseline) is upgraded to now: its `[[筆記#^id]]` links still
// reach their paragraphs, the job that does it runs once, and what a person types afterwards stays as typed.
//
// Needs a database of its own to stop part-way, so it runs on the in-process engine (a fresh one per test file),
// also where the other files use a real server.

import { describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { isTestDatabase } from "./helpers/testDatabase.js";

// This file's database starts empty, not from the migrated copy the other files get: the variable goes before db.js is
// loaded again, so every module below is a fresh one on a fresh database.
delete process.env.ONDEN_PGLITE_SNAPSHOT;
process.env.ONDEN_DB_DRIVER = "pglite";
vi.resetModules();
const { migrate, pool, q } = await import("../db.js");
const { listMigrations, portableMigrationSql, trigramStandInSql } = await import("../dbMigrations.js");
const { repairBlockMarkers } = await import("../services/blockMarkerRepair.js");
const { seedQ } = await import("./helpers/seedQ.js");
const { registerShippedModules } = await import("./helpers/registerShippedModules.js");

registerShippedModules();
const bodyOf = async (id: string) => (await q<{ markdown: string }>(`SELECT markdown FROM content_nodes WHERE id = $1`, [id])).rows[0]!.markdown;

/** The schema and ledger as a server at migration `last` left them. */
async function databaseAt(last: number): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query("CREATE EXTENSION IF NOT EXISTS vector; CREATE EXTENSION IF NOT EXISTS pgcrypto; CREATE EXTENSION IF NOT EXISTS pg_trgm");
    await client.query("CREATE TABLE IF NOT EXISTS schema_migrations (version text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())");
    for (const { version, sql } of await listMigrations()) {
      if (Number(version.split("_")[0]) > last) break;
      await client.query("BEGIN");
      await client.query(portableMigrationSql(sql) + trigramStandInSql(sql));
      await client.query("INSERT INTO schema_migrations (version) VALUES ($1)", [version]);
      await client.query("COMMIT");
    }
  } finally {
    client.release();
  }
}

describe.skipIf(!isTestDatabase())("upgrading from migration 125 keeps paragraph links", () => {
  it("rewrites the old links once, then leaves every note alone", async () => {
    await databaseAt(125);
    const workspaceId = (await q<{ id: string }>(`INSERT INTO workspaces (name, slug) VALUES ('Old', 'default') ON CONFLICT (slug) DO UPDATE SET name = 'Old' RETURNING id::text`)).rows[0]!.id;
    const note = async (title: string, markdown: string) => {
      const id = randomUUID();
      await seedQ(`INSERT INTO content_nodes (id, workspace_id, source_type, node_type, title, slug, markdown) VALUES ($1, $2, 'manual', 'content', $3, $4, $5)`,
        [id, workspaceId, title, `s-${id.slice(0, 8)}`, markdown]);
      return id;
    };
    const target = await note("目標", "二分搜尋要先排序 ^old111\n");
    const source = await note("來源", "見 [[目標#^old111]] 與 [[目標#^gone99]]\n");

    await migrate();
    await repairBlockMarkers({ workspaceId });

    expect(await bodyOf(target)).toBe("二分搜尋要先排序\n");
    // The one that names no paragraph stays as written; its click still opens the note.
    expect(await bodyOf(source)).toBe("見 [[目標/二分搜尋要先排序]] 與 [[目標#^gone99]]\n");
    const bound = await q<{ anchor_id: string }>(`SELECT anchor_id FROM block_link_bindings WHERE note_id = $1`, [source]);
    expect(bound.rows).toEqual([{ anchor_id: "old111" }]);

    const versions = async () => (await q<{ n: string }>(`SELECT count(*)::text AS n FROM domain_events WHERE workspace_id = $1`, [workspaceId])).rows[0]!.n;
    const before = await versions();
    expect((await repairBlockMarkers({ workspaceId })).links).toEqual({ rewrittenNoteIds: [], linksRewritten: 0, left: [], waitingNoteIds: [] });
    expect(await versions()).toBe(before);

    // Typed after the upgrade: stays as typed.
    await seedQ(`UPDATE content_nodes SET markdown = $2 WHERE id = $1`, [source, "自己打的 [[目標#^old111]]\n"]);
    await repairBlockMarkers({ workspaceId });
    expect(await bodyOf(source)).toBe("自己打的 [[目標#^old111]]\n");
  }, 600_000);
});
