// stepBackTo (src/browser/schemaCatalog.ts, the old-copy tool's schema step) across a later migration that dropped a table with a
// serial column. Migration 258 dropped the distributed-sync trial tables and the sequence of ds_rejections.id went with its table; the
// step back then made the table again with `DEFAULT nextval('ds_rejections_id_seq')` before that sequence existed, and the browser smoke
// failed at `relation "ds_rejections_id_seq" does not exist`. Nothing named here is a ds_* table: the shapes are made up, the rule is general.
//
// Runs in every round (no database, PGlite, real Postgres): it opens an in-memory PGlite of its own, as the tool does.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openPglite } from "../dbPglite.js";
import { readSchemaCatalog, schemaDifferences, stepBackTo, type RunSql } from "../browser/schemaCatalog.js";

describe("stepBackTo across a later migration that dropped what a serial column needs", () => {
  let db: Awaited<ReturnType<typeof openPglite>>;
  let run: RunSql;
  beforeEach(async () => {
    db = await openPglite({ dataDir: "memory://" });
    run = async (sql, params) => db.query(sql, params) as Promise<{ rows: Record<string, unknown>[] }>;
  });
  afterEach(async () => { await db.close(); });

  it("makes the sequence again before the table and the column that read it, owned by its column as the migration left it", async () => {
    // What the kept migrations left: a table that is all its own (bigserial key), and a kept table with a serial column.
    await db.exec(`
      CREATE TABLE rejections (id bigserial PRIMARY KEY, reason text NOT NULL);
      CREATE TABLE notes (id uuid PRIMARY KEY, title text, sort_order serial);`);
    const kept = await readSchemaCatalog(run);

    // What later migrations did: drop the first table (its sequence goes with it) and the serial column (its sequence goes too).
    await db.exec(`DROP TABLE rejections; ALTER TABLE notes DROP COLUMN sort_order;`);
    expect(Object.keys((await readSchemaCatalog(run)).sequences)).toEqual([]);

    await stepBackTo(run, kept);

    expect(schemaDifferences(kept, await readSchemaCatalog(run))).toEqual([]);
    const back = (await readSchemaCatalog(run)).sequences;
    expect(back.rejections_id_seq).toMatchObject({ type: "bigint", ownedBy: "rejections.id" });
    expect(back.notes_sort_order_seq).toMatchObject({ type: "integer", ownedBy: "notes.sort_order" });
    // what an older app does with them: the defaults draw from the sequences again
    await db.exec(`INSERT INTO rejections (reason) VALUES ('a'), ('b'); INSERT INTO notes (id) VALUES (gen_random_uuid());`);
    expect((await run(`SELECT id::int FROM rejections ORDER BY id`)).rows.map((row) => row.id)).toEqual([1, 2]);
    expect((await run(`SELECT sort_order FROM notes`)).rows.map((row) => row.sort_order)).toEqual([1]);
    // and dropping the table again takes its sequence with it, as the migration that dropped it expects
    await db.exec(`DROP TABLE rejections`);
    expect(Object.keys((await readSchemaCatalog(run)).sequences)).toEqual(["notes_sort_order_seq"]);
  });

  it("still drops a sequence only a later migration made", async () => {
    await db.exec(`CREATE TABLE notes (id uuid PRIMARY KEY)`);
    const kept = await readSchemaCatalog(run);
    await db.exec(`CREATE SEQUENCE later_seq; ALTER TABLE notes ADD COLUMN n bigserial;`);
    await stepBackTo(run, kept);
    expect(Object.keys((await readSchemaCatalog(run)).sequences)).toEqual([]);
  });
});
