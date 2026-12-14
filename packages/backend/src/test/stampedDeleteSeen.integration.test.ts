// What a permanent delete says it held (`meta.seen`), per unit, through the real routes and triggers (migration 275; permanent-delete redesign §2.6, §2.11
// `purge`; §7 batch 4, its fourth part). What this file proves:
//   - the database's list of the fields that follow a row's creation (sync_unit_fields) is spine/stampedMerge/dbUnits.ts UNIT_SOURCES `fields`, table by table;
//   - a note's delete says, per unit, what its node held of the generation it ended: its own fields (a field the creation gave and nobody wrote names the
//     creation), and each row that hangs on it as units `child:<table>:<row>:<unit>` (the purge hands them over: the cascade takes them first). Never one number
//     per origin for the whole row;
//   - a row that hangs on the note, written on another device and HELD by the deleter (it took it before it deleted): ended on both nodes, nothing listed or kept.
//     One number per origin for the whole row (migration 240's: the note's own units, and this node's progress, which is 0 for an origin that has not written
//     every carried table) did not reach it, and both nodes kept it as rescue and listed it: a write the deleter had held;
//   - partial, out-of-causal-order delivery (issue #2212's shape): the deleter took B's later title edit but not B's earlier tag on the note (a bundle that
//     brought only the note's units). The tag is B's rescue, listed on both nodes once they meet. One number per origin for the whole row said B's title number,
//     which is above the tag's, and ended the tag on B without anyone having held it;
//   - the conversion of a server of the production shape (one number per origin): the preview counts the tombstones the migration converts, and each then says
//     that number for each field of its row and each unit its `heads` named.
// SAFETY: databases made from the migrated template (PGlite, or new databases on a `_test` server); nothing shared is touched.
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { getWorkspaceId, q } from "../db.js";
import { RealNode, onNode } from "./helpers/distSim/realNode.js";
import { bundleFor, exchange, expectSame, take, threePeers, type Peer } from "./helpers/stampedBundleWorld.js";
import { makeCaller, openNode } from "./helpers/stampedWorld.js";
import { persistActor } from "./helpers/persistActor.js";
import { makeSpace } from "./helpers/spaceFixtures.js";
import { seedQ } from "./helpers/seedQ.js";
import { rerunMigration } from "./helpers/rerunMigration.js";
import { previewSqlOf } from "./helpers/versionsPreview.js";
import { isTestDatabase } from "./helpers/testDatabase.js";
import { UNIT_SOURCES, rescuesOfDeadNotes } from "../spine/stampedMerge/index.js";

const open: RealNode[] = [];
afterEach(async () => { for (const n of open.splice(0)) await n.close().catch(() => undefined); });

type Seen = Record<string, unknown>;
const seenOf = async (ws: string, note: string): Promise<Seen | undefined> => (await q<{ meta: { seen?: Seen } | null }>(
  `SELECT meta FROM sync_stamps WHERE workspace_id = $1 AND table_name = 'content_nodes' AND row_key = $2 AND field = '*' AND deleted`, [ws, note])).rows[0]?.meta?.seen;
const purgeWith = async (call: (m: string, p: string, b?: unknown) => Promise<unknown>, note: string) => {
  await call("DELETE", `/api/nodes/${note}`);
  const plan = (await call("GET", `/api/nodes/${note}/purge-preview`)) as { ids: string[] };
  await call("POST", `/api/nodes/${note}/purge`, { expected_ids: plan.ids });
};
/** What a node lists of the rescue of `note`: the note's fields, and `<table>.<unit>` of each row that hung on it. */
const listedOn = (p: Peer, note: string) => onNode(p.node, async () => {
  const [r] = await rescuesOfDeadNotes(p.ws, [note]);
  return r ? [...r.writes.map((w) => w.field), ...r.hanging.flatMap((h) => h.writes.map((w) => `${h.table}.${w.field}`))].sort() : [];
});
/** What a node keeps of the tags on `note` (their rows are gone): field and origin of each stamp row and head. */
const tagStampsOn = (p: Peer, note: string) => onNode(p.node, async () => (await q<{ r: string; f: string; o: string }>(
  `SELECT row_key AS r, field AS f, origin AS o FROM sync_stamps WHERE workspace_id = $1 AND table_name = 'node_tags' AND row_key LIKE $2 || '%'
   UNION ALL SELECT row_key, field, origin FROM sync_stamp_heads WHERE workspace_id = $1 AND table_name = 'node_tags' AND row_key LIKE $2 || '%' ORDER BY 1, 2, 3`, [p.ws, note])).rows);
const isPerUnit = (seen: Seen | undefined) => !!seen && Object.values(seen).every((s) => typeof s === "object" && s !== null && !Array.isArray(s));

describe.skipIf(!isTestDatabase())("what a permanent delete says it held, per unit", () => {
  it("the fields that follow a row's creation (sync_unit_fields) are dbUnits.ts UNIT_SOURCES `fields`, table by table", async () => {
    const node = await openNode("seen-fields");
    open.push(node);
    await onNode(node, async () => {
      for (const src of UNIT_SOURCES) {
        const r = (await q<{ f: string[] }>(`SELECT sync_unit_fields($1) AS f`, [src.label])).rows[0]!.f;
        expect([...r].sort(), src.label).toEqual(Object.keys(src.fields).sort());
      }
    });
  });

  it("a note's delete names its own units and every row that hangs on it, each by unit; a field nobody wrote names the creation", async () => {
    const node = await openNode("seen-units");
    open.push(node);
    await onNode(node, async () => {
      const ws = await getWorkspaceId();
      const owner = await persistActor(ws, { id: "", name: "Owner", role: "admin", type: "human" });
      const space = await makeSpace(ws, `Seen ${randomUUID().slice(0, 6)}`, [{ id: owner.id, permission: "edit" }]);
      const call = makeCaller(owner);
      const note = (await call("POST", "/api/nodes", { title: "First", markdown: "one", space_id: space })).id as string;
      await call("PATCH", `/api/nodes/${note}`, { title: "Second" });
      const tag = (await call("POST", "/api/tags", { name: `seen-${randomUUID().slice(0, 6)}` })).id as string;
      await call("PUT", `/api/nodes/${note}/tags/${tag}`, {});
      await call("PUT", `/api/nodes/${note}/attributes/seen_a`, { value: "one" });
      const stamp = async (table: string, key: string, field: string) => (await q<{ origin: string; seq: string }>(
        `SELECT origin, seq::text FROM sync_stamps WHERE workspace_id = $1 AND table_name = $2 AND row_key = $3 AND field = $4`, [ws, table, key, field])).rows[0]!;
      const title = await stamp("content_nodes", note, "title"), creation = await stamp("content_nodes", note, "*");
      const tagStar = await stamp("node_tags", `${note}/${tag}`, "*"), attrStar = await stamp("node_attributes", `${note}/seen_a`, "*");
      await purgeWith(call, note);
      const seen = await seenOf(ws, note);
      expect(isPerUnit(seen), `per unit, never one number per origin: ${JSON.stringify(seen)}`).toBe(true);
      expect((seen!.title as Record<string, number>)[title.origin], "the title: its last write").toBe(Number(title.seq));
      expect((seen!.hidden as Record<string, number>)[creation.origin], "a field nobody wrote: the creation it follows").toBe(Number(creation.seq));
      expect((seen![`child:node_tags:${note}/${tag}:*`] as Record<string, number>)?.[tagStar.origin], "the tag on it, a unit of the note").toBe(Number(tagStar.seq));
      expect((seen![`child:node_attributes:${note}/seen_a:*`] as Record<string, number>)?.[attrStar.origin], "the value on it").toBe(Number(attrStar.seq));
      expect((seen![`child:node_attributes:${note}/seen_a:value`] as Record<string, number>)?.[attrStar.origin], "the value's field, following its creation").toBe(Number(attrStar.seq));
    });
  });

  it("a tag and a value another device put on the note, that the deleter had taken before it deleted: ended on both nodes, nothing listed or kept", async () => {
    const [a, b] = await threePeers(open);
    const note = await onNode(a!.node, async () => String((await a!.call("POST", "/api/nodes", { title: "期中報告草稿", markdown: "", space_id: a!.space })).id));
    await exchange(a!, b!);
    const tag = await onNode(b!.node, async () => String((await b!.call("POST", "/api/tags", { name: "B 的標籤" })).id));
    await onNode(b!.node, () => b!.call("PUT", `/api/nodes/${note}/tags/${tag}`));
    await onNode(b!.node, () => b!.call("PUT", `/api/nodes/${note}/attributes/owner`, { value: "B 寫的" }));
    await exchange(b!, a!); // A holds B's tag and value
    await onNode(a!.node, () => purgeWith(a!.call, note));
    expect(await listedOn(a!, note), "A lists nothing: its delete held B's rows").toEqual([]);
    // the door: the same bundle with the delete's `seen` in the old form (one number per origin for the whole row) is refused, and nothing of it is taken
    const bundle = await bundleFor(a!, b!);
    const old = JSON.parse(JSON.stringify(bundle)) as typeof bundle;
    let tombstones = 0;
    for (const item of old.items) for (const st of item.kind === "row" ? item.stamps : [item.stamp]) {
      const meta = st.meta as { seen?: Record<string, unknown> } | null;
      if (st.field === "*" && st.deleted && meta?.seen) { meta.seen = { [st.origin]: st.seq }; tombstones++; }
    }
    expect(tombstones, "the bundle carries the note's delete").toBeGreaterThan(0);
    await expect(take(b!, old), "the old form is refused").rejects.toThrow(/not said per unit/);
    await exchange(a!, b!);
    await exchange(b!, a!);
    expect(await listedOn(b!, note), "B lists nothing either").toEqual([]);
    expect(await tagStampsOn(b!, note), "nothing of B's tag is kept on B").toEqual([]);
    expect(await tagStampsOn(a!, note), "nor on A").toEqual([]);
    await expectSame(a!, b!, "held");
  }, 600_000);

  it("partial delivery: the deleter took B's later title edit but not B's earlier tag on the note; the tag is B's rescue, listed on both", async () => {
    const [a, b] = await threePeers(open);
    const note = await onNode(a!.node, async () => String((await a!.call("POST", "/api/nodes", { title: "期中報告草稿", markdown: "", space_id: a!.space })).id));
    await exchange(a!, b!);
    const tag = await onNode(b!.node, async () => String((await b!.call("POST", "/api/tags", { name: "B 的標籤" })).id));
    await onNode(b!.node, () => b!.call("PUT", `/api/nodes/${note}/tags/${tag}`)); // B's tag first,
    await onNode(b!.node, () => b!.call("PATCH", `/api/nodes/${note}`, { title: "B 改的標題" })); // then a later title edit
    // A takes B's bundle without its tags (a bundle in segments, a label at a time): B's title edit and the tag note, not B's tag on the note. Its `have` of
    // the tags stays where it was, so a later bundle brings it.
    const full = await bundleFor(b!, a!);
    const kept = full.items.filter((i) => (i.kind === "row" ? i.table : i.stamp.label) !== "node_tags");
    const upTo = { ...full.upTo, node_tags: full.base.node_tags ?? {} };
    await take(a!, { ...full, items: kept, upTo });
    expect(await onNode(a!.node, async () => (await q<{ t: string }>(`SELECT title AS t FROM content_nodes WHERE id = $1`, [note])).rows[0]?.t), "A shows B's title").toBe("B 改的標題");
    await onNode(a!.node, () => purgeWith(a!.call, note));
    expect(await listedOn(a!, note), "A had nothing of B's tag: nothing to list yet").toEqual([]);
    await exchange(a!, b!);
    expect(await listedOn(b!, note), "B lists its tag: A's delete had not held it").toEqual(["node_tags.*"]);
    await exchange(b!, a!);
    await exchange(a!, b!);
    expect(await listedOn(a!, note), "and A, once it has it").toEqual(["node_tags.*"]);
    expect((await tagStampsOn(a!, note)).map((s) => s.f), "kept on A").toEqual(["*"]);
    await expectSame(a!, b!, "partial");
  }, 600_000);

  it("the conversion of a server of the production shape: the preview counts the tombstones it converts, and each says the old number per unit", async () => {
    const node = await openNode("seen-convert");
    open.push(node);
    await onNode(node, async () => {
      const ws = await getWorkspaceId();
      const owner = await persistActor(ws, { id: "", name: "Owner", role: "admin", type: "human" });
      const space = await makeSpace(ws, `Seen ${randomUUID().slice(0, 6)}`, [{ id: owner.id, permission: "edit" }]);
      const call = makeCaller(owner);
      const gone = (await call("POST", "/api/nodes", { title: "Gone", markdown: "b", space_id: space })).id as string;
      await purgeWith(call, gone);
      const tag = (await call("POST", "/api/tags", { name: `seen-${randomUUID().slice(0, 6)}` })).id as string;
      const keep = (await call("POST", "/api/nodes", { title: "Kept", markdown: "a", space_id: space })).id as string;
      await call("PUT", `/api/nodes/${keep}/tags/${tag}`, {});
      await call("DELETE", `/api/nodes/${keep}/tags/${tag}`);
      // as before migration 275: one number per origin for the whole row, and the fields' heads
      await seedQ(`UPDATE sync_stamps SET meta = jsonb_build_object('seen', '{"n1": 7}'::jsonb, 'heads', '{"*": [["n1", 1]], "title": [["n1", 3]], "key:x": [["n1", 4]]}'::jsonb)
                   || (COALESCE(meta, '{}'::jsonb) - 'seen') WHERE workspace_id = $1 AND field = '*' AND deleted`, [ws]);
      const [count] = previewSqlOf("275_delete_seen_per_field.sql").split(/;\n/).map((s) => s.trim()).filter(Boolean);
      const before = Number((await q<{ tombstones_to_convert: string }>(count!)).rows[0]!.tombstones_to_convert);
      const tombstones = Number((await q<{ n: string }>(`SELECT count(*)::text AS n FROM sync_stamps WHERE workspace_id = $1 AND field = '*' AND deleted`, [ws])).rows[0]!.n);
      expect(before, "the preview counts every tombstone of the old form").toBe(tombstones);
      expect(tombstones, "a note's and a tag's").toBeGreaterThanOrEqual(2);
      await rerunMigration("275_delete_seen_per_field");
      const note = (await q<{ meta: { seen: Seen; heads?: unknown } }>(`SELECT meta FROM sync_stamps WHERE workspace_id = $1 AND table_name = 'content_nodes' AND row_key = $2 AND field = '*'`, [ws, gone])).rows[0]!.meta;
      // the fields the conversion knew: 275's own sync_unit_fields, which it runs with (a unit a later migration adds, as `reserved` by 292, is named by the
      // deletes made after that migration ran; the first test of this file compares today's list with UNIT_SOURCES). Read from the migration it reruns.
      const m275 = readFileSync(join(import.meta.dirname, "../../db/migrations/275_delete_seen_per_field.sql"), "utf8");
      const fieldsOf275 = /WHEN 'content_nodes' THEN ARRAY\[([^\]]*)\]/.exec(m275)![1]!.split(",").map((f) => f.trim().replace(/'/g, ""));
      expect(fieldsOf275.every((f) => f in UNIT_SOURCES.find((s) => s.label === "content_nodes")!.fields), "275's fields are units").toBe(true);
      expect(Object.keys(note.seen).sort(), "each field of the note and each unit its heads named").toEqual([...fieldsOf275, "key:x"].sort());
      expect(Object.values(note.seen).every((s) => JSON.stringify(s) === '{"n1":7}'), "each the old number").toBe(true);
      expect(note.heads, "`heads` is dropped").toBeUndefined();
      expect(Number((await q<{ tombstones_to_convert: string }>(count!)).rows[0]!.tombstones_to_convert), "none left in the old form").toBe(0);
    });
  });
});
