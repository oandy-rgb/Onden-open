// A note that one node deleted for good and another made again under its id (a day's note opened again), while a third held the note alive all along and wrote on
// it without seeing the delete (issue #2019, #1974 item 3). Since generations (permanent-delete redesign batch 3, migration 262; the owner's Q10): the note made again
// is a new generation, every row that hangs on a note carries its note's generation, and nothing of the first generation shows on the second, on any node, the
// holder's own included (README of spine/stampedMerge 「刪除之後再建立」). Nothing is sent again (before: the holder sent its rows again, and every node made them).
//
// The PROPERTY, on every scenario: after the nodes exchanged until nothing moves, the rows that hang on the note made again (every carried table with a cascading key to
// the note, read from the catalog here, through rows that hang on rows) are the same on every node, with the same stamps and heads, and none of them is a row written on
// the first generation; the whole workspace is the same on every node; one more round stores nothing; a full resend between any two nodes makes and removes no row and
// changes no stamp. Written out with no randomness; the random three-node test (stampedSawThreeNodes, recreate) runs the same class with fresh seeds.
// SAFETY: node databases (a PGlite each, or a database of the test server on a real Postgres), dropped after each test.
import { afterEach, describe, expect, it } from "vitest";
import { q, withTransaction } from "../db.js";
import { withEventTransaction } from "../spine/eventTransaction.js";
import { stampTransaction } from "../spine/stamps.js";
import { FIND_BUDGET, recoverAnchors } from "../services/blockAnchors/index.js";
import { seedQ } from "./helpers/seedQ.js";
import { RealNode, onNode } from "./helpers/distSim/realNode.js";
import { isTestDatabase } from "./helpers/testDatabase.js";
import { exchange, expectSame, peerStateOf, resendAll, threePeers, purgeAsOwner, writeAsOwner, type Peer } from "./helpers/stampedBundleWorld.js";
import { DERIVED_PER_NODE_COLUMNS, SNAPSHOT_SPECS } from "../spine/snapshotTables.js";
import { asCompared } from "./helpers/stampedWorld.js";
import { UNIT_SOURCES, labelsOf, rowMatchOf } from "../spine/stampedMerge/index.js";

const open: RealNode[] = [];
afterEach(async () => { for (const n of open.splice(0)) await n.close().catch(() => undefined); });

/** The carried tables whose rows hang on a note: a cascading foreign key (one column) to content_nodes, or to a table that hangs on a note, read from the catalog
 *  (not a hand list: a new table that hangs on a note is checked here as soon as it is carried). */
async function hangingEdges(p: Peer): Promise<{ table: string; column: string; on: string; onColumn: string }[]> {
  const carried = UNIT_SOURCES.filter((s) => s.rows && s.table !== "content_nodes").map((s) => s.table);
  const all = await onNode(p.node, async () => (await q<{ table: string; column: string; on: string; onColumn: string }>(
    `SELECT c.conrelid::regclass::text AS table, a.attname::text AS column, c.confrelid::regclass::text AS on, b.attname::text AS "onColumn"
       FROM pg_constraint c JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1] JOIN pg_attribute b ON b.attrelid = c.confrelid AND b.attnum = c.confkey[1]
      WHERE c.contype = 'f' AND c.confdeltype = 'c' AND array_length(c.conkey, 1) = 1 AND c.conrelid::regclass::text = ANY($1::text[]) ORDER BY 1, 2`, [carried])).rows);
  const hangs = new Set(["content_nodes"]);
  for (let grew = true; grew;) { grew = false; for (const e of all) if (hangs.has(e.on) && !hangs.has(e.table)) { hangs.add(e.table); grew = true; } }
  return all.filter((e) => hangs.has(e.on));
}
const hangingTables = async (p: Peer) => [...new Set((await hangingEdges(p)).map((e) => e.table))].sort();
/** The cascading edges whose table a bundle writes before the table it hangs on, in `order` (tables in the order of UNIT_SOURCES). A merge works out every table before it
 *  writes any and reads, as it writes each, whether its rows are still there (dbRows.ts withRowsGoneSincePlanned): a row the cascade of an earlier table took is seen
 *  as gone only when the table it hangs on is written first. */
const writtenBeforeTheirParent = (edges: readonly { table: string; on: string }[], order: readonly string[]): string[] =>
  edges.filter((e) => e.table !== e.on && order.indexOf(e.on) >= order.indexOf(e.table)).map((e) => `${e.table} -> ${e.on}`);

type OnNote = Record<string, { key: string; row: string }[]>;
/** Every row of a carried table that hangs on one of `notes` on `p` (through rows that hang on rows), table by table: its key and its carried columns as JSON. */
async function rowsOn(p: Peer, notes: string[]): Promise<OnNote> {
  const edges = await hangingEdges(p);
  return onNode(p.node, async () => {
    const out: OnNote = {};
    const ids = new Map<string, Set<string>>([["content_nodes.id", new Set(notes)]]);
    for (let grew = true; grew;) {
      grew = false;
      for (const e of edges) {
        const on = ids.get(`${e.on}.${e.onColumn}`);
        if (!on?.size) continue;
        const src = UNIT_SOURCES.find((s) => s.table === e.table)!;
        const drop = SNAPSHOT_SPECS.find((s) => s.table === e.table)?.exclude ?? [];
        // a column each node derives for itself (DERIVED_PER_NODE_COLUMNS: a card's updated_at) is compared the way every check of "the same" compares it
        const derived = Object.keys(DERIVED_PER_NODE_COLUMNS[e.table] ?? {}).map((c) => ` || jsonb_build_object('${c}', ${asCompared(e.table, c, `t."${c}"`)})`).join("");
        const r = await q<{ key: string; v: Record<string, unknown> }>(
          `SELECT ${rowMatchOf(src, []).idSql("t")} AS key, to_jsonb(t)${derived} AS v FROM "${e.table}" t WHERE t."${e.column}"::text = ANY($1::text[])${src.where ? ` AND ${src.where}` : ""}`, [[...on]]);
        for (const x of r.rows) {
          const list = (out[e.table] ??= []);
          if (list.some((y) => y.key === x.key)) continue;
          for (const c of drop) delete x.v[c];
          list.push({ key: x.key, row: JSON.stringify(x.v) });
          grew = true;
          for (const f of edges.filter((f) => f.on === e.table)) if (x.v[f.onColumn] != null) (ids.get(`${e.table}.${f.onColumn}`) ?? ids.set(`${e.table}.${f.onColumn}`, new Set()).get(`${e.table}.${f.onColumn}`)!).add(String(x.v[f.onColumn]));
        }
      }
    }
    for (const k of Object.keys(out)) out[k]!.sort((x, y) => (x.key < y.key ? -1 : 1));
    return out;
  });
}
/** The stamps and other heads of the rows `rows` names (table → keys), every label of each table, as text. */
async function unitsOf(p: Peer, rows: OnNote): Promise<string[]> {
  return onNode(p.node, async () => {
    const out: string[] = [];
    for (const [table, list] of Object.entries(rows)) {
      const labels = labelsOf(UNIT_SOURCES.find((s) => s.table === table)!), keys = list.map((x) => x.key);
      for (const t of ["sync_stamps", "sync_stamp_heads"]) {
        const r = await q<{ r: unknown }>(`SELECT to_jsonb(s) - 'workspace_id' AS r FROM ${t} s WHERE workspace_id = $1 AND table_name = ANY($2::text[]) AND row_key = ANY($3::text[])`, [p.ws, labels, keys]);
        out.push(...r.rows.map((x) => `${t} ${JSON.stringify(x.r)}`));
      }
    }
    return out.sort();
  });
}
/** The union of the keys of `xs`, table by table (what any node holds). */
const union = (xs: OnNote[]): OnNote => {
  const out: OnNote = {};
  for (const x of xs) for (const [t, list] of Object.entries(x)) for (const r of list) if (!(out[t] ??= []).some((y) => y.key === r.key)) out[t]!.push({ key: r.key, row: "" });
  return out;
};

const purge = (p: Peer, note: string) => onNode(p.node, async () => {
  await p.call("DELETE", `/api/nodes/${note}`);
  const plan = (await p.call("GET", `/api/nodes/${note}/purge-preview`)) as { ids: string[] };
  await p.call("POST", `/api/nodes/${note}/purge`, { expected_ids: plan.ids });
});
/** Every pair, both ways, three times. */
async function settle(peers: Peer[]): Promise<void> {
  for (let r = 0; r < 3; r++) for (const x of peers) for (const y of peers) if (x !== y) await exchange(x, y);
}
/** The property: the rows on `notes` and their units the same on every peer, the whole workspace the same, one more round and a full resend change nothing. */
async function expectSettled(peers: Peer[], notes: string[]): Promise<OnNote> {
  const held = await Promise.all(peers.map((p) => rowsOn(p, notes)));
  for (let i = 1; i < peers.length; i++) expect(held[i], `rows on the note: ${peers[i]!.name} against ${peers[0]!.name}`).toEqual(held[0]);
  const all = union(held);
  const units = await Promise.all(peers.map((p) => unitsOf(p, all)));
  for (let i = 1; i < peers.length; i++) expect(units[i], `their stamps and heads: ${peers[i]!.name} against ${peers[0]!.name}`).toEqual(units[0]);
  for (let i = 1; i < peers.length; i++) await expectSame(peers[0]!, peers[i]!, "the whole workspace");
  for (const x of peers) for (const y of peers) if (x !== y) {
    const again = await exchange(x, y);
    expect({ stored: again.stored, created: again.created, removed: again.removed }, `${x.name} to ${y.name}, one more round`).toEqual({ stored: 0, created: 0, removed: 0 });
    const before = await peerStateOf(y);
    const everything = await resendAll(x, y);
    expect({ created: everything.created, removed: everything.removed }, `${x.name} to ${y.name}, everything again`).toEqual({ created: 0, removed: 0 });
    const after = await peerStateOf(y);
    expect([after.stamps, after.heads], `${x.name} to ${y.name}, everything again: the same stamps and heads`).toEqual([before.stamps, before.heads]);
  }
  return held[0]!;
}

const DAY = "d1d1d1d1-0000-4d1d-8d1d-d1d1d1d1d1d1";
const TAG_DAY = "d2d2d2d2-0000-4d2d-8d2d-d2d2d2d2d2d2";

/**
 * A makes the day's note D (its body has a paragraph with a tag: an anchor, a paragraph row, the paragraph's tag, the anchors unit) and a tag note T; B and C take
 * both. A deletes both for good; C takes the deletes and makes both again under their ids (D through the route, T through the table, as a tag has no route that
 * takes an id). B, offline all along, writes on the old ones: a row of every table that hangs on a note, and a chain (a review card on B's own paragraph row).
 */
async function everyTable(): Promise<{ a: Peer; b: Peer; c: Peer; notes: string[]; onB: OnNote }> {
  const [a, b, c] = await threePeers(open);
  const other = String((await onNode(a!.node, () => a!.call("POST", "/api/nodes", { title: "M", markdown: "m", space_id: a!.space }))).id);
  await onNode(a!.node, () => a!.call("POST", "/api/tags", { name: "booky" }));
  await onNode(a!.node, () => a!.call("POST", "/api/nodes", { id: DAY, title: "A day", markdown: "A's paragraph {booky}\n\nthe day", space_id: a!.space }));
  // a tag note of its own, made like the day's note (its columns copied, then made a tag): a tag has no route that takes an id
  await onNode(a!.node, () => writeAsOwner(a!, `INSERT INTO content_nodes SELECT * FROM jsonb_populate_record(NULL::content_nodes, (SELECT to_jsonb(t) FROM content_nodes t WHERE id = $2)
    || jsonb_build_object('id', $1::text, 'title', 'a day tag', 'markdown', '', 'node_type', 'class_tag', 'slug', 'a-day-tag'))`, [TAG_DAY, DAY]));
  await exchange(a!, b!); await exchange(a!, c!);
  const tagRow = await onNode(c!.node, async () => (await q<{ v: unknown }>(`SELECT to_jsonb(t) AS v FROM content_nodes t WHERE id = $1`, [TAG_DAY])).rows[0]!.v);
  await purge(a!, DAY);
  await onNode(a!.node, () => purgeAsOwner(a!, [TAG_DAY]));
  await exchange(a!, c!);
  await onNode(c!.node, () => c!.call("POST", "/api/nodes", { id: DAY, title: "The same day again", markdown: "again", space_id: c!.space }));
  await onNode(c!.node, () => writeAsOwner(c!, `INSERT INTO content_nodes SELECT * FROM jsonb_populate_record(NULL::content_nodes, $1::jsonb)`, [JSON.stringify(tagRow)]));
  const booky = await onNode(b!.node, async () => (await q<{ id: string }>(`SELECT id::text FROM content_nodes WHERE workspace_id = $1 AND node_type = 'class_tag' AND title = 'booky'`, [b!.ws])).rows[0]!.id);
  await onNode(b!.node, async () => {
    await b!.call("PATCH", `/api/nodes/${DAY}`, { markdown: "A's paragraph {booky}\n\nB's paragraph {booky}\n\nthe day" });
    await b!.call("PUT", `/api/nodes/${DAY}/attributes/status`, { value: "B's" });
    await writeAsOwner(b!, `INSERT INTO node_tags (node_id, tag_id) VALUES ($1, $2)`, [DAY, booky]);
    await b!.call("POST", "/api/pointers", { target_id: DAY, parent_id: other });
    await b!.call("POST", "/api/pointers", { target_id: other, parent_id: DAY });
    await writeAsOwner(b!, `INSERT INTO node_edges (workspace_id, source_node_id, target_node_id, edge_type, status, origin) VALUES ($1, $2, $3, 'related', 'active', 'manual')`, [b!.ws, DAY, other]);
    await writeAsOwner(b!, `INSERT INTO node_positions (node_id, surface, x, y, workspace_id) VALUES ($1, 'scale-board', 408, 86, $2)`, [DAY, b!.ws]);
    await writeAsOwner(b!, `INSERT INTO function_refs (workspace_id, function_id, holder_node_id) VALUES ($1, 'tasks', $2)`, [b!.ws, DAY]);
    const paragraph = (await q<{ id: string }>(`SELECT id::text FROM block_nodes WHERE note_id = $1 AND text_cache LIKE 'B''s paragraph%'`, [DAY])).rows[0]!.id;
    await writeAsOwner(b!, `INSERT INTO function_refs (workspace_id, function_id, holder_block_id, config) VALUES ($1, 'review', $2, '{"due": "B"}'::jsonb)`, [b!.ws, paragraph]);
    await writeAsOwner(b!, `INSERT INTO actor_module_settings (actor_id, tag_id, settings) VALUES ($1, $2, '{"by": "B"}'::jsonb)`, [b!.owner.id, TAG_DAY]);
    // the tables batch 5 carries that hang on a note (migration 236): a suggestion and its item, a link's binding written in the note, a person's progress on it
    const agent = (await q<{ id: string }>(`SELECT id::text FROM actors WHERE workspace_id = $1 AND type = 'agent' ORDER BY id LIMIT 1`, [b!.ws])).rows[0]!.id;
    const suggestion = (await q<{ s: string }>(`SELECT space_id::text AS s FROM content_nodes WHERE id = $1`, [DAY])).rows[0]!.s;
    await writeAsOwner(b!, `INSERT INTO ai_edit_suggestions (id, workspace_id, space_id, node_id, agent_actor_id, base_markdown, base_title, proposal_hash) VALUES ('e5e5e5e5-0000-4e5e-8e5e-e5e5e5e5e5e5', $1, $2, $3, $4, 'the day', 'A day', 'b-remade')`, [b!.ws, suggestion, DAY, agent]);
    await writeAsOwner(b!, `INSERT INTO ai_edit_suggestion_items (suggestion_id, seq, kind, base_text, new_text) VALUES ('e5e5e5e5-0000-4e5e-8e5e-e5e5e5e5e5e5', 0, 'replace', 'the day', 'B''s day')`, []);
    await writeAsOwner(b!, `INSERT INTO block_link_bindings (workspace_id, note_id, link_text, anchor_id) VALUES ($1, $2, 'm/b link', 'anc-b')`, [b!.ws, DAY]);
    await writeAsOwner(b!, `INSERT INTO review_states (workspace_id, node_id, actor_id, state) VALUES ($1, $2, $3, '{"by": "B"}')`, [b!.ws, DAY, b!.owner.id]);
  });
  const onB = await rowsOn(b!, [DAY, TAG_DAY]);
  return { a: a!, b: b!, c: c!, notes: [DAY, TAG_DAY], onB };
}

describe.skipIf(!isTestDatabase())("rows on a note made again under its id: a new generation, and nothing of the first comes back", () => {
  it("the tables that hang on a note come from the catalog, chains included (and not a note's own children, nor a table that hangs on nothing of a note)", async () => {
    const [a] = await threePeers(open);
    const tables = await hangingTables(a!);
    // a control that the reading finds what it must: a direct one, a row that goes with its note, a chain through a paragraph row, a tag note's own settings
    for (const t of ["node_positions", "note_pointers", "block_anchors", "block_node_tags", "actor_module_settings"]) expect(tables, t).toContain(t);
    // and does not find what it must not: the notes themselves, the feeds' mutes (they hang on a feed), the workspace's tables
    for (const t of ["content_nodes", "rss_mutes", "spaces", "workspaces"]) expect(tables, t).not.toContain(t);
  }, 600_000);

  it("every table that hangs on a note is written after the table it hangs on (UNIT_SOURCES order), so a row the cascade took is seen as gone; swapping two names the edge", async () => {
    const [a] = await threePeers(open);
    const edges = await hangingEdges(a!);
    const order = [...new Set(UNIT_SOURCES.map((s) => s.table))];
    expect(edges.length).toBeGreaterThan(0);
    expect(writtenBeforeTheirParent(edges, order)).toEqual([]);
    // negative control: a paragraph row's tags put before the paragraph rows
    const swapped = [...order];
    const [i, j] = [swapped.indexOf("block_nodes"), swapped.indexOf("block_node_tags")];
    [swapped[i], swapped[j]] = [swapped[j]!, swapped[i]!];
    expect(writtenBeforeTheirParent(edges, swapped)).toContain("block_node_tags -> block_nodes");
  }, 600_000);

  it("XS9, every table that hangs on a note, and a chain: what B wrote on the first generation is on no node, B's own included; everything settles", async () => {
    const { a, b, c, notes, onB } = await everyTable();
    // B wrote a row of every table the catalog says hangs on a note (so a table added later is covered or this fails)
    expect(Object.keys(onB).sort(), "B holds a row of every table that hangs on a note").toEqual(await hangingTables(b));
    await exchange(b, a); await exchange(c, b); await exchange(c, a);
    await settle([a, b, c]);
    const held = await expectSettled([a, b, c], notes);
    for (const [t, rows] of Object.entries(onB)) {
      const keys = new Set(rows.map((r) => r.key));
      expect((held[t] ?? []).filter((r) => keys.has(r.key)), `${t}: none of B's rows of the first generation on any node`).toEqual([]);
    }
    // neither A's paragraph (its delete had seen it) nor B's (written on the first generation) is an anchor of the new D, anywhere
    for (const p of [a, b, c]) {
      const quotes = await onNode(p.node, async () => (await q<{ quote: string }>(`SELECT quote FROM block_anchors WHERE note_id = $1 ORDER BY quote`, [DAY])).rows.map((r) => r.quote));
      expect(quotes.filter((x) => /paragraph/.test(x)), `${p.name}: no paragraph of the first generation`).toEqual([]);
    }
  }, 900_000);

  // Three nodes, every order of the first three deliveries after B wrote (B to A while A has no D, C to B with D made again, C to A with it), then every pair.
  const orders = [["ba", "cb", "ca"], ["ba", "ca", "cb"], ["cb", "ba", "ca"], ["cb", "ca", "ba"], ["ca", "ba", "cb"], ["ca", "cb", "ba"]];
  for (const order of orders) {
    it(`three nodes, the deliveries in the order ${order.join(", ")}: the same rows on the note everywhere, and everything settles`, async () => {
      const [a, b, c] = await threePeers(open);
      const peers = { a: a!, b: b!, c: c! } as Record<string, Peer>;
      await onNode(a!.node, () => a!.call("POST", "/api/nodes", { id: DAY, title: "A day", markdown: "the day", space_id: a!.space }));
      await exchange(a!, b!); await exchange(a!, c!);
      await purge(a!, DAY);
      await exchange(a!, c!);
      await onNode(c!.node, () => c!.call("POST", "/api/nodes", { id: DAY, title: "The same day again", markdown: "again", space_id: c!.space }));
      await onNode(b!.node, async () => {
        await writeAsOwner(b!, `INSERT INTO node_positions (node_id, surface, x, y, workspace_id) VALUES ($1, 'scale-board', 408, 86, $2)`, [DAY, b!.ws]);
        await b!.call("PUT", `/api/nodes/${DAY}/attributes/status`, { value: "B's" });
        await b!.call("PATCH", `/api/nodes/${DAY}`, { markdown: "B's words" });
      });
      for (const step of order) await exchange(peers[step[0]!]!, peers[step[1]!]!);
      await settle([a!, b!, c!]);
      const held = await expectSettled([a!, b!, c!], [DAY]);
      expect(Object.keys(held).sort(), "B's card and attribute were written on the first generation: on no node").toEqual([]);
    }, 900_000);
  }

  it("the holder sent its card to a node without the note, is offline when the note is made again, and comes back later through the node that deleted it: its card is on no node, the second generation's rows on every node", async () => {
    const [a, b, c] = await threePeers(open);
    await onNode(a!.node, () => a!.call("POST", "/api/nodes", { id: DAY, title: "A day", markdown: "the day", space_id: a!.space }));
    await exchange(a!, b!); await exchange(a!, c!);
    await purge(a!, DAY);
    // B, not knowing, places D's card and sends it to A, which has no D: A keeps only the card's `*` (its values are dropped there); then B goes offline
    await onNode(b!.node, () => writeAsOwner(b!, `INSERT INTO node_positions (node_id, surface, x, y, workspace_id) VALUES ($1, 'scale-board', 408, 86, $2)`, [DAY, b!.ws]));
    await exchange(b!, a!);
    await exchange(a!, c!);
    await onNode(c!.node, () => c!.call("POST", "/api/nodes", { id: DAY, title: "The same day again", markdown: "again", space_id: c!.space }));
    // A and C go on without B: C's new D reaches A, both write on it
    await exchange(c!, a!); await exchange(a!, c!);
    await onNode(c!.node, () => c!.call("PUT", `/api/nodes/${DAY}/attributes/status`, { value: "C's" }));
    await onNode(a!.node, () => writeAsOwner(a!, `INSERT INTO node_positions (node_id, surface, x, y, workspace_id) VALUES ($1, 'other-board', 1, 2, $2)`, [DAY, a!.ws]));
    await exchange(c!, a!); await exchange(a!, c!);
    // B comes back, and meets A first: A's bundle brings the delete and the new D at once (B never held the delete)
    await exchange(a!, b!); await exchange(b!, a!);
    await settle([a!, b!, c!]);
    const held = await expectSettled([a!, b!, c!], [DAY]);
    expect(held.node_positions?.map((x) => x.key.split("/")[1]).sort(), "A's card (second generation) is on every node, B's (first) on none").toEqual(["other-board"]);
    expect(held.node_attributes?.length, "C's attribute is on every node").toBe(1);
  }, 900_000);

  const cardOn = (p: Peer, board = "scale-board") => onNode(p.node, async () => (await q(`SELECT 1 FROM node_positions WHERE node_id = $1 AND surface = $2`, [DAY, board])).rows.length);

  // One answer in the core and the database (they differed while a holder re-sent: stampedResend.test.ts, removed): a head of ANOTHER generation is no conflict of
  // this one (unit.ts conflictsOf, and migration 262's refusal of a system write counts only heads of the write's own generation). B and C held B's card on the first
  // D; A deletes D for good and makes it again. A system write (the AI) places a card under the same key on the second D: written, not refused, and on every node.
  it("a system write on the second generation beside a card's `*` of the first: written (another generation is no conflict), and on every node", async () => {
    const [a, b, c] = await threePeers(open);
    await onNode(a!.node, () => a!.call("POST", "/api/nodes", { id: DAY, title: "A day", markdown: "the day", space_id: a!.space }));
    await exchange(a!, b!); await exchange(a!, c!);
    await onNode(b!.node, () => writeAsOwner(b!, `INSERT INTO node_positions (node_id, surface, x, y, workspace_id) VALUES ($1, 'scale-board', 408, 86, $2)`, [DAY, b!.ws]));
    await exchange(b!, c!); await exchange(b!, a!);
    await purge(a!, DAY);
    await onNode(a!.node, () => a!.call("POST", "/api/nodes", { id: DAY, title: "The same day again", markdown: "again", space_id: a!.space }));
    await exchange(a!, b!); await exchange(b!, a!); await exchange(c!, a!);
    for (const p of [a!, b!, c!]) expect(await cardOn(p), `${p.name}: B's card of the first generation`).toBe(p === c ? 1 : 0);
    await onNode(a!.node, () => withTransaction(() => withEventTransaction(a!.ws, async () => {
      await stampTransaction(a!.ws, a!.owner.id, { notAPerson: true, system: false });
      await q(`INSERT INTO node_positions (node_id, surface, x, y, workspace_id) VALUES ($1, 'scale-board', 5, 6, $2)`, [DAY, a!.ws]);
    })));
    expect(await cardOn(a!), "A: the system's card is written").toBe(1);
    await settle([a!, b!, c!]);
    for (const p of [a!, b!, c!]) expect(await cardOn(p), `${p.name}: the second generation's card`).toBe(1);
    const at = (p: Peer) => onNode(p.node, async () => (await q<{ x: number }>(`SELECT x FROM node_positions WHERE node_id = $1 AND surface = 'scale-board'`, [DAY])).rows[0]?.x);
    for (const p of [a!, b!, c!]) expect(await at(p), `${p.name}: where the system placed it`).toBe(5);
    await expectSettled([a!, b!, c!], [DAY]);
  }, 900_000);

  // Found by the order "ca, ba, cb" of the test above when B also changed D's TITLE: while a note's slug was no unit, a creation that won `*` over a note that was
  // here wrote its carried slug while this node's own later title stayed the winner of `title`, so two nodes ended with two slugs under one title. The slug is a
  // unit since migration 235 (the slug a write chose, settled from the units on every node: spine/noteSlugs.ts settleReceivedSlugs), so both end with the same.
  async function slugOverRetitled(): Promise<{ a: Peer; b: Peer }> {
    const [a, b, c] = await threePeers(open);
    await onNode(a!.node, () => a!.call("POST", "/api/nodes", { id: DAY, title: "A day", markdown: "the day", space_id: a!.space }));
    await exchange(a!, b!); await exchange(a!, c!);
    await purge(a!, DAY);
    await exchange(a!, c!);
    await onNode(c!.node, () => c!.call("POST", "/api/nodes", { id: DAY, title: "The same day again", markdown: "again", space_id: c!.space }));
    await onNode(b!.node, () => b!.call("PATCH", `/api/nodes/${DAY}`, { title: "B's day" }));
    await exchange(c!, a!); await exchange(b!, a!); await exchange(c!, b!);
    await settle([a!, b!, c!]);
    return { a: a!, b: b! };
  }
  const slugAndTitle = (p: Peer) => onNode(p.node, async () => (await q<{ slug: string; title: string }>(`SELECT slug, title FROM content_nodes WHERE id = $1`, [DAY])).rows[0]);
  it("the slug of a note made again, under a title another node changed: the same slug and title on both", async () => {
    const { a, b } = await slugOverRetitled();
    expect(await slugAndTitle(b)).toEqual(await slugAndTitle(a));
  }, 600_000);
});

const rowOf = (p: Peer, table: string, id: string) => onNode(p.node, async () => (await q<{ v: unknown }>(`SELECT to_jsonb(t) AS v FROM "${table}" t WHERE id = $1`, [id])).rows[0]?.v);
const makeAgain = (p: Peer, row: unknown) => onNode(p.node, () => writeAsOwner(p, `INSERT INTO content_nodes SELECT * FROM jsonb_populate_record(NULL::content_nodes, $1::jsonb)`, [JSON.stringify(row)]));
const count = (p: Peer, sql: string, params: unknown[]) => onNode(p.node, async () => (await q(sql, params)).rows.length);

// Review of PR #2024, round 1, points 2 and 3: a delete the deleter had SEEN never comes back. Each scenario is a row that hangs on a note A deletes for good after
// holding all of it, C makes the note again under its id, and B, which held the note alive all along, learns of the new creation: the row is of the first generation,
// so it goes on B with the first note (dbRows.ts: a note held here that arrives in a later generation is made again, and what hangs on it goes with the earlier one)
// and no node makes it again, whichever way its table finds its workspace (a tag's module setting, a note's tag with both ends gone, anchors of a recovery).
describe.skipIf(!isTestDatabase())("a delete the deleter had seen is never sent back to life", () => {

  // point 2 (a): actor_module_settings finds its workspace through its tag (`via:tag_id`, migration 198): when the tag goes, its trigger finds none and writes no
  // tombstone; the setting's `*` stays a live creation on A. Its write is a transaction of its own, after the tag's last write.
  it("a module setting on a tag purged and made again: on no node afterwards", async () => {
    const [a, b, c] = await threePeers(open);
    const tag = String((await onNode(a!.node, () => a!.call("POST", "/api/tags", { name: "settled" }))).id);
    await onNode(a!.node, () => writeAsOwner(a!, `INSERT INTO actor_module_settings (actor_id, tag_id, settings) VALUES ($1, $2, '{"by": "A"}'::jsonb)`, [a!.owner.id, tag]));
    await exchange(a!, b!); await exchange(a!, c!);
    const tagRow = await rowOf(c!, "content_nodes", tag);
    await onNode(a!.node, () => purgeAsOwner(a!, [tag]));
    await exchange(a!, c!);
    await makeAgain(c!, tagRow);
    const setting = `SELECT 1 FROM actor_module_settings WHERE tag_id = $1`;
    expect(await count(b!, setting, [tag]), "B holds the setting before it learns of the new tag").toBe(1);
    await exchange(c!, b!); // B: the tag made again over a delete it had not seen; the delete had seen the setting
    expect(await count(b!, setting, [tag]), "B: the setting went with the delete").toBe(0);
    await settle([a!, b!, c!]);
    for (const p of [a!, b!, c!]) expect(await count(p, setting, [tag]), `${p.name}: no setting`).toBe(0);
    await expectSettled([a!, b!, c!], [tag]);
  }, 900_000);

  // point 2 (b): node_tags finds its workspace through its note or its tag (`via:node_id,tag_id`, migration 194): both purged in one statement, its trigger finds
  // neither, and writes no tombstone
  it("a note's tag with both ends purged together and made again: on no node afterwards", async () => {
    const [a, b, c] = await threePeers(open);
    const note = String((await onNode(a!.node, () => a!.call("POST", "/api/nodes", { title: "Tagged", markdown: "tagged", space_id: a!.space }))).id);
    const tag = String((await onNode(a!.node, () => a!.call("POST", "/api/tags", { name: "both-ends" }))).id);
    await onNode(a!.node, () => a!.call("PUT", `/api/nodes/${note}/tags/${tag}`));
    await exchange(a!, b!); await exchange(a!, c!);
    const rows = [await rowOf(c!, "content_nodes", note), await rowOf(c!, "content_nodes", tag)];
    await onNode(a!.node, () => purgeAsOwner(a!, [note, tag]));
    await exchange(a!, c!);
    for (const r of rows) await makeAgain(c!, r);
    const link = `SELECT 1 FROM node_tags WHERE node_id = $1 AND tag_id = $2`;
    expect(await count(b!, link, [note, tag]), "B holds the tag before it learns of the new note and tag").toBe(1);
    await exchange(c!, b!);
    expect(await count(b!, link, [note, tag]), "B: the tag went with the delete").toBe(0);
    await settle([a!, b!, c!]);
    for (const p of [a!, b!, c!]) expect(await count(p, link, [note, tag]), `${p.name}: no tag`).toBe(0);
    await expectSettled([a!, b!, c!], [note, tag]);
  }, 900_000);

  // point 3: the anchor recovery is a system job's transaction of its own (services/blockAnchors/recover.ts): it writes the anchors and the anchors unit, not the note.
  // It runs from the outbox, so it can come after the note went to the trash (the last write of the note's own units): A's delete for good had seen it (it ran on A,
  // before the delete), and the note's own units alone do not say so.
  it("anchors a recovery wrote in a transaction of its own, which the deleter had seen: on no node afterwards, and no bundle refused", async () => {
    const [a, b, c] = await threePeers(open);
    const note = "e3e3e3e3-0000-4e3e-8e3e-e3e3e3e3e3e3";
    const ps = Array.from({ length: FIND_BUDGET + 4 }, (_, i) => `Paragraph number ${i} talks about its own topic ${"abcdefghijklmnop"[i]} at some length {plan}`);
    const doc = (xs: readonly string[]) => xs.join("\n\n") + "\n";
    await onNode(a!.node, () => a!.call("POST", "/api/nodes", { id: note, title: "Recovered", markdown: doc(ps), space_id: a!.space }));
    // a body whose anchors were not measured on it, then a save: more anchors to look up than a save may, so some are left for the recovery (as anchorsReplicated does)
    // (a space after each line's `{plan}`, so no quote is intact and each anchor takes a lookup)
    const moved = doc([...ps].reverse().map((p) => `${p} `));
    await onNode(a!.node, () => seedQ(`UPDATE content_nodes SET markdown = $2 WHERE id = $1`, [note, moved]));
    await onNode(a!.node, () => a!.call("PATCH", `/api/nodes/${note}`, { markdown: moved + "\n" }));
    const pending = (p: Peer) => count(p, `SELECT 1 FROM block_anchors WHERE note_id = $1 AND recovery_pending`, [note]);
    expect(await pending(a!), "the save left anchors to look up").toBeGreaterThan(0);
    await onNode(a!.node, () => a!.call("DELETE", `/api/nodes/${note}`)); // to the trash: the note's own last write
    await onNode(a!.node, () => recoverAnchors(a!.ws, note));
    expect(await pending(a!), "A's recovery found them").toBe(0);
    await exchange(a!, b!); await exchange(a!, c!);
    // the anchors and the note's anchors unit (the recovery wrote the unit's places: the write the note's own units do not know of)
    const anchors = async (p: Peer) => await count(p, `SELECT 1 FROM block_anchors WHERE note_id = $1`, [note]) + await count(p, `SELECT 1 FROM note_anchor_places WHERE note_id = $1`, [note]);
    expect(await anchors(b!), "B holds the anchors A's recovery wrote").toBeGreaterThan(0);
    await onNode(a!.node, async () => {
      const plan = (await a!.call("GET", `/api/nodes/${note}/purge-preview`)) as { ids: string[] };
      await a!.call("POST", `/api/nodes/${note}/purge`, { expected_ids: plan.ids });
    });
    await exchange(a!, c!);
    await onNode(c!.node, () => c!.call("POST", "/api/nodes", { id: note, title: "Made again", markdown: "again", space_id: c!.space }));
    await exchange(c!, b!);
    expect(await anchors(b!), "B: the anchors went with the delete").toBe(0);
    await settle([a!, b!, c!]);
    for (const p of [a!, b!, c!]) expect(await anchors(p), `${p.name}: no anchor of the deleted text`).toBe(0);
    await expectSettled([a!, b!, c!], [note]);
  }, 900_000);
});

// Review of PR #2024, round 1, point 5, with generations: B, offline, tags the old day; C made the day again. B's tag is of the first generation and is on no node;
// the AI tags and untags the second day, and neither write is refused (no head of the first generation counts as a conflict of the second).
describe.skipIf(!isTestDatabase())("a system write on a note made again", () => {
  it("B's tag of the first generation is on no node; the AI's tag and its removal on the second are written, and on every node", async () => {
    const [a, b, c] = await threePeers(open);
    await onNode(a!.node, () => a!.call("POST", "/api/nodes", { id: DAY, title: "A day", markdown: "the day", space_id: a!.space }));
    const tag = String((await onNode(a!.node, () => a!.call("POST", "/api/tags", { name: "daily" }))).id);
    await exchange(a!, b!); await exchange(a!, c!);
    await purge(a!, DAY);
    await exchange(a!, c!);
    await onNode(c!.node, () => c!.call("POST", "/api/nodes", { id: DAY, title: "The same day again", markdown: "again", space_id: c!.space }));
    await onNode(b!.node, () => b!.call("PUT", `/api/nodes/${DAY}/tags/${tag}`)); // B, offline, tags the old day
    await exchange(b!, c!); await exchange(c!, b!); await exchange(b!, a!); await exchange(c!, a!);
    const link = `SELECT 1 FROM node_tags WHERE node_id = $1 AND tag_id = $2`;
    for (const p of [a!, b!, c!]) expect(await count(p, link, [DAY, tag]), `${p.name}: B's tag of the first generation`).toBe(0);
    const asTheAi = (sql: string) => onNode(a!.node, () => withTransaction(() => withEventTransaction(a!.ws, async () => {
      await stampTransaction(a!.ws, a!.owner.id, { notAPerson: true, system: false });
      await q(sql, [DAY, tag]);
    })));
    await asTheAi(`INSERT INTO node_tags (node_id, tag_id) VALUES ($1, $2)`);
    expect(await count(a!, link, [DAY, tag]), "A: the AI's tag is written").toBe(1);
    await asTheAi(`DELETE FROM node_tags WHERE node_id = $1 AND tag_id = $2`);
    expect(await count(a!, link, [DAY, tag]), "A: the AI's removal is written").toBe(0);
    await settle([a!, b!, c!]);
    for (const p of [a!, b!, c!]) expect(await count(p, link, [DAY, tag]), `${p.name}: the tag is off`).toBe(0);
    await expectSettled([a!, b!, c!], [DAY]);
  }, 900_000);
});
