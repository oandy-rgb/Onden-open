// Every stamp says which generation of its row it was written in (migration 262; permanent-delete redesign §2.2, §2.4, §4, §7 batch 3; owner's Q10). What this
// file proves, on a node of its own (a database from the migrated template):
//   - a note's life: its creation is generation 1, a permanent delete ends generation 1 (life 2), the same id made again is generation 2 (life 3), and every field
//     write carries the generation the note is in, a key of a JSON column too (its row's: the note's, or for a function reference's config the note it hangs on);
//   - a row that hangs on a note has no generation of its own (Q10, point 1): its stamps carry its note's generation, a removal and adding it back stay in it; a row
//     that hangs on two notes carries the second's in `gen_other` (Q10, point 2);
//   - the list of tables that hang on notes (sync_hangs_on_notes) is the catalog's: every carried table with a cascading key to content_nodes (or to a table that
//     hangs on one), with the number of notes it hangs on;
//   - the conversion of a running server (the production shape of §4): the read-only preview in the migration's header counts the tombstones the migration reads as
//     generation 1 and the rows made again it reads as generation 2; after it every stamp has a generation and the rows' generations are as above;
//   - a node that holds another device's writes is not converted: the migration stops with its own code and changes nothing.
// SAFETY: databases made from the migrated template (PGlite, or new databases on a `_test` server); nothing shared is touched.
import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { getWorkspaceId, q } from "../db.js";
import { RealNode, onNode } from "./helpers/distSim/realNode.js";
import { makeCaller, openNode } from "./helpers/stampedWorld.js";
import { persistActor } from "./helpers/persistActor.js";
import { makeSpace } from "./helpers/spaceFixtures.js";
import { seedQ } from "./helpers/seedQ.js";
import { rerunMigration } from "./helpers/rerunMigration.js";
import { previewSqlOf } from "./helpers/versionsPreview.js";
import { isTestDatabase } from "./helpers/testDatabase.js";
import { UNIT_SOURCES } from "../spine/stampedMerge/index.js";

const open: RealNode[] = [];
afterEach(async () => { for (const n of open.splice(0)) await n.close().catch(() => undefined); });

type Gens = { field: string; gen: number; gen_other: number | null; deleted: boolean };
/** The stamps of one row of `table`, field by field (the winner and every other head). */
async function gensOf(ws: string, table: string, rowKey: string): Promise<Gens[]> {
  return (await q<Gens>(
    `SELECT field, gen, gen_other, deleted FROM (SELECT field, gen, gen_other, deleted FROM sync_stamps WHERE workspace_id = $1 AND table_name = $2 AND row_key = $3
       UNION ALL SELECT field, gen, gen_other, deleted FROM sync_stamp_heads WHERE workspace_id = $1 AND table_name = $2 AND row_key = $3) s ORDER BY field, gen`, [ws, table, rowKey])).rows;
}
const lifeOf = async (ws: string, table: string, rowKey: string): Promise<number> =>
  (await q<{ l: number }>(`SELECT sync_row_life($1, $2, $3) AS l`, [ws, table, rowKey])).rows[0]!.l;

async function world() {
  const ws = await getWorkspaceId();
  const owner = await persistActor(ws, { id: "", name: "Owner", role: "admin", type: "human" });
  const space = await makeSpace(ws, `Gens ${randomUUID().slice(0, 6)}`, [{ id: owner.id, permission: "edit" }]);
  return { ws, owner, space, call: makeCaller(owner) };
}
const purge = async (call: ReturnType<typeof makeCaller>, note: string) => {
  await call("DELETE", `/api/nodes/${note}`);
  const plan = (await call("GET", `/api/nodes/${note}/purge-preview`)) as { ids: string[] };
  await call("POST", `/api/nodes/${note}/purge`, { expected_ids: plan.ids });
};

describe.skipIf(!isTestDatabase())("the generation a stamp carries", () => {
  it("a note made, deleted for good and made again under its id: generations 1, 1 (ended) and 2; what hangs on it carries its note's, a link both ends'", async () => {
    const node = await openNode("gens-local");
    open.push(node);
    await onNode(node, async () => {
      const { ws, space, call } = await world();
      const id = randomUUID();
      await call("POST", "/api/nodes", { id, title: "First", markdown: "one", space_id: space });
      const other = (await call("POST", "/api/nodes", { title: "Other", markdown: "x", space_id: space })).id as string;
      const tag = (await call("POST", "/api/tags", { name: `gens-${randomUUID().slice(0, 6)}` })).id as string;
      await call("PATCH", `/api/nodes/${id}`, { title: "First, renamed" });
      await call("PUT", `/api/nodes/${id}/tags/${tag}`, {});
      await call("PUT", `/api/nodes/${id}/attributes/gens_a`, { value: "one" });
      expect(await lifeOf(ws, "content_nodes", id), "made: life 1").toBe(1);
      expect((await gensOf(ws, "content_nodes", id)).every((s) => s.gen === 1 && s.gen_other === null), "every stamp of the note: generation 1").toBe(true);
      expect((await gensOf(ws, "node_attributes", `${id}/gens_a`)).every((s) => s.gen === 1 && s.gen_other === null)).toBe(true);
      expect((await gensOf(ws, "node_tags", `${id}/${tag}`)).every((s) => s.gen === 1 && s.gen_other === 1), "a note's tag hangs on the note and the tag").toBe(true);
      // removed and added back: the same generation (no generation of its own)
      await call("DELETE", `/api/nodes/${id}/attributes/gens_a`);
      expect(await gensOf(ws, "node_attributes", `${id}/gens_a`)).toEqual([{ field: "*", gen: 1, gen_other: null, deleted: true }]);
      await call("PUT", `/api/nodes/${id}/attributes/gens_a`, { value: "again" });
      expect((await gensOf(ws, "node_attributes", `${id}/gens_a`)).every((s) => s.gen === 1 && !s.deleted), "added back: still generation 1").toBe(true);

      await purge(call, id);
      expect(await lifeOf(ws, "content_nodes", id), "deleted for good: life 2").toBe(2);
      expect(await gensOf(ws, "content_nodes", id)).toEqual([{ field: "*", gen: 1, gen_other: null, deleted: true }]);

      await call("POST", "/api/nodes", { id, title: "Second", markdown: "two", space_id: space });
      expect(await lifeOf(ws, "content_nodes", id), "made again: life 3").toBe(3);
      await call("PATCH", `/api/nodes/${id}`, { markdown: "two, edited" });
      const remade = await gensOf(ws, "content_nodes", id);
      expect(remade.filter((s) => s.field === "*"), "the delete of generation 1 stays beside the creation of generation 2: a life event every node keeps")
        .toEqual([{ field: "*", gen: 1, gen_other: null, deleted: true }, { field: "*", gen: 2, gen_other: null, deleted: false }]);
      expect(remade.filter((s) => s.field !== "*").every((s) => s.gen === 2), "every field write of the note made again: generation 2").toBe(true);
      await call("PUT", `/api/nodes/${id}/tags/${tag}`, {});
      expect((await gensOf(ws, "node_tags", `${id}/${tag}`)).filter((s) => !s.deleted).every((s) => s.gen === 2 && s.gen_other === 1),
        "the tag on the note made again: the note's generation 2, the tag's 1").toBe(true);
      // a link: both ends' generations; the far end made again later moves only `gen_other` of a new link
      await seedQ(`INSERT INTO node_edges (workspace_id, source_node_id, target_node_id, edge_type, status, origin) VALUES ($1, $2, $3, 'related', 'active', 'manual')`, [ws, id, other]);
      const edge = await gensOf(ws, "node_edges", `${id}/${other}/related`);
      expect(edge.length).toBeGreaterThan(0);
      expect(edge.every((s) => s.gen === 2 && s.gen_other === 1), "a link: the source's generation and the target's").toBe(true);
      // a key of a JSON column is a unit of its row (migration 262 sync_row_table): a key of the note made again is written in the
      // note's generation 2, and a key of a function reference's config in the generation of the note the reference hangs on, never generation 1 by default
      await seedQ(`UPDATE content_nodes SET tag_schema = '{"gens_k": {"type": "text"}}'::jsonb WHERE id = $1`, [id]);
      const keys = await gensOf(ws, "content_nodes.tag_schema", id);
      expect(keys.map((s) => [s.field, s.gen, s.gen_other]), "a key of the tag schema on the note made again: generation 2").toEqual([["key:gens_k", 2, null]]);
      const ref = (await q<{ id: string }>(`INSERT INTO function_refs (workspace_id, function_id, holder_node_id) VALUES ($1, 'review', $2) RETURNING id::text`, [ws, id])).rows[0]!.id;
      await seedQ(`UPDATE function_refs SET config = '{"gens_c": 1}'::jsonb WHERE id = $1`, [ref]);
      expect((await gensOf(ws, "function_refs", ref)).every((s) => s.gen === 2 && s.gen_other === null), "the reference hangs on the note: its generation").toBe(true);
      expect((await gensOf(ws, "content_nodes.tag_schema", id)).length).toBe(1);
      expect((await gensOf(ws, "function_refs.config", ref)).map((s) => [s.field, s.gen, s.gen_other]), "a key of its config: the note's generation 2")
        .toEqual([["key:gens_c", 2, null]]);
      expect((await q<{ n: number }>(`SELECT sync_hangs_on_notes('function_refs.config') AS n`)).rows[0]!.n, "the config hangs where its reference does").toBe(1);
      // control: the trigger is what gives a local write its generation (without it the column stays empty and the write is refused)
      await seedQ(`DROP TRIGGER sync_stamps_gen_fill ON sync_stamps`);
      const refused = await call("PATCH", `/api/nodes/${id}`, { title: "Without the trigger" }).then(() => null, (e: unknown) => e);
      expect(refused, "a write without its generation is refused").not.toBeNull();
    });
  }, 300_000);

  it("the tables that hang on notes are the catalog's: every carried table with a cascading key to a note (or to a row that hangs on one), and on how many", async () => {
    const node = await openNode("gens-catalog");
    open.push(node);
    await onNode(node, async () => {
      const carried = UNIT_SOURCES.map((s) => s.table);
      const fks = (await q<{ t: string; col: string; ref: string }>(
        `SELECT c.conrelid::regclass::text AS t, a.attname::text AS col, c.confrelid::regclass::text AS ref FROM pg_constraint c
           JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
          WHERE c.contype = 'f' AND c.confdeltype = 'c' AND array_length(c.conkey, 1) = 1 AND c.conrelid::regclass::text = ANY($1::text[])`, [carried])).rows;
      // a table hangs on the notes its cascading keys reach: a key to content_nodes is one note; a key to a hanging table brings that table's notes
      const notesOf = new Map<string, number>();
      for (let grew = true; grew;) {
        grew = false;
        for (const t of carried) {
          if (t === "content_nodes") continue;
          const n = fks.filter((f) => f.t === t).reduce((sum, f) => sum + (f.ref === "content_nodes" ? 1 : (notesOf.get(f.ref) ?? 0)), 0);
          if (n > 0 && notesOf.get(t) !== Math.min(n, 2)) { notesOf.set(t, Math.min(n, 2)); grew = true; }
        }
      }
      // a function ref hangs on its holder note or its holder paragraph's note, never both: one; a review card likewise
      for (const t of ["function_refs", "review_states"]) if (notesOf.has(t)) notesOf.set(t, 1);
      const listed = (await q<{ t: string; n: number }>(`SELECT t, sync_hangs_on_notes(t) AS n FROM unnest($1::text[]) t`, [carried])).rows.filter((r) => r.n > 0);
      expect(Object.fromEntries(listed.map((r) => [r.t, r.n]))).toEqual(Object.fromEntries([...notesOf].sort()));
      // and the sources' own word (dbUnits.ts hangsOn, what the door and the merge read) is the database's
      expect(Object.fromEntries(UNIT_SOURCES.filter((u) => u.hangsOn).map((u) => [u.table, u.hangsOn!.length]))).toEqual(Object.fromEntries(listed.map((r) => [r.t, r.n])));
    });
  }, 300_000);

  it("the conversion of a server of the production shape: the preview counts what the migration reads, and every row then has its generation", async () => {
    const node = await openNode("gens-convert");
    open.push(node);
    await onNode(node, async () => {
      const { ws, space, call } = await world();
      // the kinds §4 found on the production server: a note deleted for good, attributes and tags removed, and the live rows around them
      const keep = (await call("POST", "/api/nodes", { title: "Kept", markdown: "a", space_id: space })).id as string;
      const gone = (await call("POST", "/api/nodes", { title: "Gone for good", markdown: "b", space_id: space })).id as string;
      const again = (await call("POST", "/api/nodes", { title: "Made again", markdown: "c", space_id: space })).id as string;
      const tag = (await call("POST", "/api/tags", { name: `gens-${randomUUID().slice(0, 6)}` })).id as string;
      for (const n of [keep, gone]) await call("PUT", `/api/nodes/${n}/tags/${tag}`, {});
      await call("PUT", `/api/nodes/${keep}/attributes/gens_a`, { value: "one" });
      await call("DELETE", `/api/nodes/${keep}/attributes/gens_a`);
      await purge(call, gone);
      // a note made again over a delete, as the old form wrote it: the creation carried the delete's `seen`
      await purge(call, again);
      await call("POST", "/api/nodes", { id: again, title: "Made again", markdown: "c2", space_id: space });
      await call("PUT", `/api/nodes/${again}/tags/${tag}`, {});
      // keys of JSON columns: one of the note made again, one of a function reference hanging on it (each is read in its own row's generation, not as generation 1)
      await seedQ(`UPDATE content_nodes SET tag_schema = '{"gens_k": {"type": "text"}}'::jsonb WHERE id = $1`, [again]);
      const ref = (await q<{ id: string }>(`INSERT INTO function_refs (workspace_id, function_id, holder_node_id, config) VALUES ($1, 'review', $2, '{}') RETURNING id::text`, [ws, again])).rows[0]!.id;
      await seedQ(`UPDATE function_refs SET config = '{"gens_c": 1}'::jsonb WHERE id = $1`, [ref]);
      // as before migration 262: no generation anywhere, and the creation over a delete says what the delete had seen
      await seedQ(`DROP TRIGGER sync_stamps_gen_fill ON sync_stamps; DROP TRIGGER sync_stamp_heads_gen_fill ON sync_stamp_heads;
                   ALTER TABLE sync_stamps DROP COLUMN gen, DROP COLUMN gen_other; ALTER TABLE sync_stamp_heads DROP COLUMN gen, DROP COLUMN gen_other;
                   UPDATE sync_stamps SET meta = COALESCE(meta, '{}'::jsonb) || '{"seen": {"x": 1}}'::jsonb
                    WHERE workspace_id = '${ws}' AND table_name = 'content_nodes' AND row_key = '${again}' AND field = '*'`);
      const statements = previewSqlOf("262_stamp_generations.sql").split(/;\n/).map((s) => s.trim()).filter(Boolean);
      const results: Record<string, string>[][] = [];
      for (const s of statements) results.push((await q<Record<string, string>>(s)).rows);
      const tombstones = Object.fromEntries(results[0]!.map((r) => [r.table_name, Number(r.tombstones)]));
      await rerunMigration("262_stamp_generations");
      const ended = (await q<{ table_name: string; n: string }>(
        `SELECT table_name, count(*)::text AS n FROM sync_stamps WHERE field = '*' AND deleted AND gen = 1 GROUP BY 1`)).rows;
      expect(Object.fromEntries(ended.map((r) => [r.table_name, Number(r.n)])), "every tombstone the preview counts: generation 1").toEqual(tombstones);
      expect(Number(results[1]![0]!.made_again), "the preview finds the note made again").toBeGreaterThanOrEqual(1);
      expect(Number(results[2]![0]!.resent_heads)).toBe(0);
      expect(Number(results[3]![0]!.others_writes), "never exchanged").toBe(0);
      expect(await lifeOf(ws, "content_nodes", again), "made again: life 3").toBe(3);
      const star = (await q<{ meta: unknown }>(`SELECT meta FROM sync_stamps WHERE workspace_id = $1 AND table_name = 'content_nodes' AND row_key = $2 AND field = '*'`, [ws, again])).rows[0]!;
      expect(star.meta, "the old `seen` is taken off the creation").toBeNull();
      expect((await gensOf(ws, "content_nodes", again)).filter((s) => !(s.field === "*" && s.deleted)).every((s) => s.gen === 2)).toBe(true);
      expect((await gensOf(ws, "node_tags", `${again}/${tag}`)).every((s) => s.gen === 2 && s.gen_other === 1), "its tag: the note's generation and the tag's").toBe(true);
      expect((await gensOf(ws, "content_nodes", keep)).every((s) => s.gen === 1)).toBe(true);
      expect((await gensOf(ws, "content_nodes.tag_schema", again)).map((s) => [s.field, s.gen]), "a key of the note made again: its generation 2").toEqual([["key:gens_k", 2]]);
      expect((await gensOf(ws, "function_refs.config", ref)).map((s) => [s.field, s.gen]), "a key of a reference hanging on it: the note's generation 2").toEqual([["key:gens_c", 2]]);
      expect(Number((await q<{ n: string }>(`SELECT (SELECT count(*) FROM sync_stamps WHERE gen IS NULL) + (SELECT count(*) FROM sync_stamp_heads WHERE gen IS NULL) AS n`)).rows[0]!.n)).toBe(0);
      // and the trigger is back: a change after the migration has its generation
      await call("PATCH", `/api/nodes/${again}`, { title: "After the migration" });
      expect((await gensOf(ws, "content_nodes", again)).filter((s) => s.field !== "*").every((s) => s.gen === 2)).toBe(true);
    });
  }, 300_000);

  it("a node that holds another device's writes is not converted: the migration stops with its own code and changes nothing", async () => {
    const node = await openNode("gens-others");
    open.push(node);
    await onNode(node, async () => {
      const { ws, space, call } = await world();
      const id = (await call("POST", "/api/nodes", { title: "Here", markdown: "a", space_id: space })).id as string;
      // a write of another node, as a snapshot would have left it (no 'admitted' row: the old check would have let it through)
      await seedQ(`INSERT INTO sync_stamps (workspace_id, table_name, row_key, field, origin, seq, hlc_wall, hlc_counter, deleted, saw, gen, parts)
                   VALUES ($1, 'content_nodes', $2, 'hidden', $3, 4, 1, 0, false, '{}', 1, 1)`, [ws, id, randomUUID()]);
      const before = await gensOf(ws, "content_nodes", id);
      const e = await rerunMigration("262_stamp_generations").then(() => null, (err: { code?: string }) => err);
      expect(e?.code).toBe("OD262");
      expect(await gensOf(ws, "content_nodes", id)).toEqual(before);
    });
  }, 300_000);
});
