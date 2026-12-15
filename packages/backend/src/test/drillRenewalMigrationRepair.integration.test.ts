// The restore drill's `node_id_renewed` (scripts/drillInvariants.ts nodeRenewalCheck) across a migration that repairs stamps in place.
//
// THE CASE (nightly drill, 2026-12-15): production's backup was taken at a version without migration 309; the drill restored it, gave it a new
// node id, then ran 309, which named the one author of production's write 1338 on its two stamps that named nobody. Those stamps are of the
// old id, so the drill read "written or rewritten after the restore" and failed. 309's repair is not a write under the old id: the same write
// (number and clock reading), said by every node that holds it the same way. A write numbered under the old id after the restore still fails,
// whatever row it lands on, and so does an in-place change when no migration ran.
// realPostgresAlso: on a real server the drill reads a database of its own through a connection of its own, as the drill does.
//
// SAFETY: only runs against a *_test database; skips otherwise.
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import pg from "pg";
import { afterAll, describe, expect, it } from "vitest";
import { compare, snapshotOf, type Queryable, type Snapshot } from "../../scripts/drillInvariants.js";
import { RealNode } from "./helpers/distSim/realNode.js";
import { urlOfDatabase } from "./helpers/distSim/nodeDatabaseNames.js";
import { isTestDatabase } from "./helpers/testDatabase.js";

const MIGRATIONS = join(import.meta.dirname, "..", "..", "db", "migrations");
const REPAIR = "309_one_write_one_author";

describe.skipIf(!isTestDatabase())("the restore drill: a migration's in-place repair of the old id's write is not a write under the old id", () => {
  let node: RealNode | null = null;
  afterAll(async () => { await node?.close(); });
  async function on<T>(fn: (c: Queryable) => Promise<T>): Promise<T> {
    if (node!.pg) return fn(node!.pg);
    const c = new pg.Client({ connectionString: urlOfDatabase(node!.database!) });
    await c.connect();
    try { return await fn(c); } finally { await c.end(); }
  }
  const run = (sql: string, params: unknown[] = []) => on((c) => c.query(sql, params));
  const snapshot = () => on(snapshotOf);
  /** Stamps changed the way faulty data or a faulty write leaves them, with the two tables' triggers aside (a planted state). */
  const plant = (sql: string, params: unknown[]) => on(async (c) => {
    await c.query("BEGIN");
    for (const t of ["sync_stamps", "sync_stamp_heads"]) await c.query(`ALTER TABLE ${t} DISABLE TRIGGER USER`);
    await c.query(sql, params);
    for (const t of ["sync_stamps", "sync_stamp_heads"]) await c.query(`ALTER TABLE ${t} ENABLE TRIGGER USER`);
    await c.query("COMMIT");
  });
  /** The `node_id_renewed` failures of the drill's comparison (a note the app adds after the restore is the notes count's business, not this). */
  const failed = (s: Snapshot, b: Snapshot) => compare(b, s, { migrationsDir: MIGRATIONS, nodeRenewed: true }).lines.filter((l) => l.startsWith("✗ node_id_renewed"));

  it("a backup taken before 309, restored and renewed, then 309: passes, the repaired write listed; a write under the old id after it fails", async () => {
    node = await RealNode.open("drill-repair");
    // "production": a workspace and a note, numbered by this node; then one write of it split as production's 1338 was (its stamp names the
    // person, a head of the same write names nobody)
    const ws = (await run(`INSERT INTO workspaces (name, slug) VALUES ('DrillRepair', $1) RETURNING id::text`, [`drill-repair-${randomUUID()}`])).rows[0].id as string;
    const note = (await run(`INSERT INTO content_nodes (workspace_id, source_type, node_type, title, slug, markdown) VALUES ($1, 'manual', 'content', 'n', $2, '') RETURNING id::text`,
      [ws, `drill-repair-${randomUUID()}`])).rows[0].id as string;
    const old = (await run(`SELECT node_id FROM sync_node`)).rows[0].node_id as string;
    const split = (await run(`SELECT seq::text FROM sync_stamps WHERE workspace_id = $1 AND table_name = 'content_nodes' AND row_key = $2 AND field = '*'`, [ws, note])).rows[0].seq as string;
    expect((await run(`SELECT origin FROM sync_stamps WHERE workspace_id = $1 AND seq = $2::bigint`, [ws, split])).rows.map((r) => r.origin)).toContain(old);
    await plant(`UPDATE sync_stamps SET author = 'drill-owner', device = $3 WHERE workspace_id = $1 AND origin = $4 AND seq = $2::bigint`, [ws, split, randomUUID(), old]);
    await plant(`INSERT INTO sync_stamp_heads (workspace_id, table_name, row_key, field, origin, seq, hlc_wall, hlc_counter, author, device, deleted, saw, meta, parts, gen, gen_other)
                 SELECT workspace_id, table_name, row_key, field, origin, seq, hlc_wall, hlc_counter, NULL, NULL, deleted, saw, meta, parts, gen, gen_other
                   FROM sync_stamps WHERE workspace_id = $1 AND table_name = 'content_nodes' AND row_key = $2 AND field = '*'`, [ws, note]);
    // the backup was taken at a version without 309
    await run(`DELETE FROM schema_migrations WHERE version = $1`, [REPAIR]);
    const before = await snapshot();
    const oldNext = before.node!.clocks[ws]!.next;

    // the restore: a new node id (restore.sh's step), then the boot's migrations, 309 among them
    const renewal = (await run(`SELECT old_node_id, new_node_id FROM sync_renew_node_id()`)).rows[0] as { old_node_id: string; new_node_id: string };
    expect(renewal.old_node_id).toBe(old);
    await run(readFileSync(join(MIGRATIONS, `${REPAIR}.sql`), "utf8"));
    await run(`INSERT INTO schema_migrations (version) VALUES ($1)`, [REPAIR]);
    expect((await run(`SELECT count(*)::int AS n FROM sync_stamp_heads WHERE workspace_id = $1 AND origin = $2 AND seq = $3::bigint AND author IS NULL`, [ws, old, split])).rows[0].n).toBe(0);
    const after = await snapshot();
    const verdict = compare(before, after, { migrationsDir: MIGRATIONS, nodeRenewed: true });
    expect(verdict.lines.filter((l) => l.startsWith("✗"))).toEqual([]);
    expect(verdict.lines).toContain(`節點編號：已換新（${old} → ${renewal.new_node_id}），舊編號沒有新的寫入`);
    expect(verdict.lines).toContain(`△ 1 筆舊編號的寫入標記由這次的 migration 就地修補（同一筆寫入：編號與時鐘沒變），寫入：${ws}:${split}`);
    expect(verdict.report.nodeIdRenewed).toBe(true);

    // the same in-place change with no migration between the two snapshots: nothing may repair the old id's write then
    expect(failed({ ...after, migrations: before.migrations }, before)).toEqual([
      `✗ node_id_renewed：1 筆舊編號的寫入標記被就地改寫，但沒有套用任何 migration，寫入：${ws}:${split}`,
    ]);

    // the app writes after the restore, under the new id: passes
    await run(`INSERT INTO content_nodes (workspace_id, source_type, node_type, title, slug, markdown) VALUES ($1, 'manual', 'content', 'later', $2, '') RETURNING id::text`,
      [ws, `drill-repair-${randomUUID()}`]);
    expect(failed(await snapshot(), before)).toEqual([]);
    // the same write numbered under the old id (what an app that kept the old id writes: its next number there): fails
    await plant(`UPDATE sync_stamps SET origin = $2, seq = $3 WHERE workspace_id = $1 AND origin = $4`, [ws, old, oldNext, renewal.new_node_id]);
    expect(failed(await snapshot(), before)).toEqual([
      expect.stringMatching(new RegExp(`^✗ node_id_renewed：\\d+ 筆舊編號的寫入標記是還原後寫的（備份沒有這個編號與時鐘），寫入：${ws}:${oldNext}$`)),
    ]);
    await plant(`DELETE FROM sync_stamps WHERE workspace_id = $1 AND origin = $2 AND seq = $3`, [ws, old, oldNext]);
    // a write the backup held, written again under its own number at a later clock reading: fails
    await plant(`UPDATE sync_stamps SET hlc_counter = hlc_counter + 1 WHERE workspace_id = $1 AND origin = $2 AND seq = $3::bigint`, [ws, old, split]);
    expect(failed(await snapshot(), before)).toEqual([
      `✗ node_id_renewed：1 筆舊編號的寫入標記是還原後寫的（備份沒有這個編號與時鐘），寫入：${ws}:${split}`,
    ]);
  }, 120_000);
});
