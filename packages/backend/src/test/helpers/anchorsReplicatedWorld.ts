// The three-node world and the readers the anchorsReplicated*.integration.test.ts files share (the files are one suite, split so that
// they can run at once). What the suite is about: anchorsReplicated.integration.test.ts.
import { expect } from "vitest";
import { q } from "../../db.js";
import { RealNode, onNode } from "./distSim/realNode.js";
import { buildSourceWorld, capture, fillFrom, openNode } from "./stampedWorld.js";
import { admit, exchange, makeRng, markWorld, peerOf, resendAll, writeFor, type Peer } from "./stampedBundleWorld.js";
import { setModulesOn } from "./setModulesOn.js";
import { withEventTransaction } from "../../spine/eventTransaction.js";
import { stampTransaction } from "../../spine/stamps.js";
import { presentNoteIdSql } from "../../spine/taskIdentity.js";
import { updateTask } from "../../modules/tasks/update.js";
import { taskRowById } from "../../services/tasksStore.js";
import { readReviewState } from "../../modules/review/state.js";

/** The nodes a test opened; each file closes them after every test. */
export const open: RealNode[] = [];
export const closeOpenNodes = async () => { for (const n of open.splice(0)) await n.close().catch(() => undefined); };

/** A holds the world; B and C join it by snapshot and every node may send to every other. */
export async function threeNodes(seed: number): Promise<{ a: Peer; b: Peer; c: Peer; world: Awaited<ReturnType<typeof buildSourceWorld>> }> {
  const [na, nb, nc] = [await openNode("a"), await openNode("b"), await openNode("c")];
  open.push(na, nb, nc);
  const world = await buildSourceWorld(na);
  const a = peerOf("A", na, world);
  await markWorld(a);
  await writeFor(a, makeRng(700 + seed), 6, { weights: { title: 0, body: 0, move: 0, reorder: 0, trash: 0, undelete: 0, purge: 0, recreate: 0 } });
  const cap = await capture(na, world, 12_000);
  await fillFrom(nb, world, cap);
  await fillFrom(nc, world, cap);
  const b = peerOf("B", nb, world), c = peerOf("C", nc, world);
  for (const [x, y] of [[a, b], [a, c], [b, a], [b, c], [c, a], [c, b]] as const) await admit(x, y);
  for (const p of [a, b, c]) await onNode(p.node, () => setModulesOn(p.ws, null));
  return { a, b, c, world };
}

export type Replicated = { anchors: string[]; rows: string[]; tags: string[]; tasks: string[] };
/** Everything a body write replicates of one note, as text that compares byte for byte. Not compared, because they are not replicated (spine/syncClasses.json block_nodes):
 *  a paragraph row's label, text_cache, kind, parent and hidden state are worked out from the body and its anchors by each write, and a receiver works them out only at its
 *  own next save (batch 2b-2b; "nested paragraphs" below pins the parent); an anchor's moved_how / moved_at are this node's own record (derived on each node,
 *  "left out": spine/snapshotTables.ts DERIVED_PER_NODE_COLUMNS). */
export const replicated = (p: Peer, note: string): Promise<Replicated> => onNode(p.node, async () => ({
  anchors: (await q<{ r: string }>(
    `SELECT jsonb_build_object('id', anchor_id, 'note', note_id, 'from', from_utf16, 'to', to_utf16, 'hash', at_body_hash, 'quote', quote, 'prefix', quote_prefix, 'suffix', quote_suffix,
            'status', status, 'cf', candidate_from_utf16, 'ct', candidate_to_utf16, 'pending', recovery_pending)::text AS r
       FROM block_anchors WHERE workspace_id = $1 AND note_id = $2 ORDER BY anchor_id`, [p.ws, note])).rows.map((x) => x.r),
  rows: (await q<{ r: string }>(
    `SELECT jsonb_build_object('id', id, 'note', note_id, 'anchor', anchor_id, 'ref', block_ref, 'task', task_id, 'detached', detached_note_id)::text AS r
       FROM block_nodes WHERE workspace_id = $1 AND note_id = $2 ORDER BY id`, [p.ws, note])).rows.map((x) => x.r),
  tags: (await q<{ r: string }>(
    `SELECT t.block_node_id::text || ' ' || t.tag_id::text AS r FROM block_node_tags t JOIN block_nodes b ON b.id = t.block_node_id
      WHERE b.workspace_id = $1 AND b.note_id = $2 ORDER BY 1`, [p.ws, note])).rows.map((x) => x.r),
  tasks: (await q<{ r: string }>(
    `SELECT jsonb_build_object('id', c.id, 'title', c.title, 'deleted', c.deleted_at IS NOT NULL,
            'status', (SELECT a.value FROM node_attributes a WHERE a.node_id = c.id AND a.key = '_task_status'))::text AS r
       FROM content_nodes c WHERE c.workspace_id = $1 AND c.parent_id = $2 ORDER BY c.id`, [p.ws, note])).rows.map((x) => x.r),
}));
/** Notes of the workspace whose anchors unit is not what their rows make (migration 215 note_anchor_places_of), and notes with anchor rows and no unit. */
export const unitNotRows = (p: Peer) => onNode(p.node, async () => (await q<{ differ: number; missing: number }>(
  `SELECT (SELECT count(*)::int FROM note_anchor_places x WHERE x.workspace_id = $1 AND x.places->'a' IS DISTINCT FROM note_anchor_places_of(x.workspace_id, x.note_id, x.places->>'h')) AS differ,
          (SELECT count(DISTINCT a.note_id)::int FROM block_anchors a WHERE a.workspace_id = $1 AND NOT EXISTS (SELECT 1 FROM note_anchor_places x WHERE x.note_id = a.note_id)) AS missing`,
  [p.ws])).rows[0]!);
export const unitHeads = (p: Peer, note: string) => onNode(p.node, async () => Number((await q<{ n: string }>(
  `SELECT count(*)::text AS n FROM sync_stamp_heads WHERE workspace_id = $1 AND table_name = 'note_anchor_places' AND row_key = $2`, [p.ws, note])).rows[0]!.n));
/** The other heads of a note's anchors unit, every column but the workspace: what a joiner must hold as its source does. */
export const headsOf = (p: Peer, note: string) => onNode(p.node, async () => (await q<{ r: string }>(
  `SELECT (to_jsonb(h) - 'workspace_id')::text AS r FROM sync_stamp_heads h WHERE workspace_id = $1 AND table_name = 'note_anchor_places' AND row_key = $2 ORDER BY origin, seq`, [p.ws, note])).rows.map((r) => r.r));
export const body = (p: Peer, note: string) => onNode(p.node, async () => (await q<{ markdown: string }>(`SELECT markdown FROM content_nodes WHERE id = $1`, [note])).rows[0]!.markdown);
const write = (p: Peer, note: string, markdown: string) => onNode(p.node, () => p.call("PATCH", `/api/nodes/${note}`, { markdown }));
const newNote = async (p: Peer, id: string, title: string) => onNode(p.node, async () => (await p.call("POST", "/api/nodes", { id, title, markdown: "", space_id: p.space })).id as string);

export const P = [
  "# Plan for the week",
  "Read the chapter on consensus before Tuesday and write down three questions {plan}",
  "- [ ] send the draft to the group {task}",
  "A paragraph about something else entirely, long enough to be found again by its words.",
  "Last paragraph, the closing thoughts of this note {^closing}",
];
const doc = (ps: readonly string[]) => ps.join("\n\n") + "\n";
/** A series of body writes: paragraphs edited, moved, one rewritten so its anchor is lost, one put back. */
export const SERIES: string[] = [
  doc(P),
  doc([P[0]!, P[1]!.replace("three", "four"), P[2]!, P[3]!, P[4]!]),
  doc([P[0]!, P[3]!, P[1]!.replace("three", "four"), P[2]!, P[4]!]),
  doc([P[0]!, P[3]!, "Something written over the first paragraph from the ground up {plan}", P[2]!, P[4]!]),
  doc([P[0]!, P[3]!, "Something written over the first paragraph from the ground up {plan}", P[2]!.replace("the draft", "the second draft"), P[4]!, "- [ ] and one more task line {task}"]),
];

// What goes with its note (rounds 5 and 6; migration 215 section 2c and dbRows.ts rowsThatGo, one rule): a row whose note is not on a node went with it. Made in
// that note: nothing of it is left on any node. Moved into it: its stamps stay, the one record that it went, and a node that holds it where it was removes it when the
// move reaches it. Each case runs in both orders of arrival and is exchanged until nothing changes; then both nodes hold the same rows, every unit is its rows, and
// the stamps of the three tables are the same on both (`goneStamps`).
const settle = async (a: Peer, b: Peer, order: "A first" | "B first") => {
  const pairs = order === "A first" ? [[a, b], [b, a]] as const : [[b, a], [a, b]] as const;
  for (let k = 0; k < 3; k++) for (const [x, y] of pairs) await exchange(x, y);
  await quiet(pairs);
};
/** P3 (review of PR #1853, round 8): nodes that exchanged to the end exchange one more round and nothing changes (no unit stored, no row made or removed, no event),
 *  and nothing is refused (`exchange` throws a refusal). */
export const quiet = async (pairs: ReadonlyArray<readonly [Peer, Peer]>) => {
  const none = { stored: 0, created: 0, removed: 0, events: 0 };
  const said = (r: Awaited<ReturnType<typeof exchange>>) => ({ stored: r.stored, created: r.created, removed: r.removed, events: r.events.length });
  for (const [x, y] of pairs) expect(said(await exchange(x, y)), `${x.name} to ${y.name}, one more round`).toEqual(none);
  // round 9, point 5 d: once settled, the sender's WHOLE state sent again (an empty `have`): the receiver takes it, nothing is refused, no row is made or removed,
  // no event, and the stamps and heads of the three tables (values and marks included) are what they were. That round sends what each node stored, not an empty
  // bundle, so it tests that what was stored can be sent as it is. (Another table's units, node_attributes, were stored again before a row that is not on a node kept only its `*`: "round 10, 7".)
  for (const [x, y] of pairs) {
    const before = await threeTables(y);
    const r = await resendAll(x, y);
    expect({ created: r.created, removed: r.removed, events: r.events.filter((e) => THREE.includes(e.address.table)).length }, `${x.name} to ${y.name}, everything again`).toEqual({ created: 0, removed: 0, events: 0 });
    expect(await threeTables(y), `${x.name} to ${y.name}, everything again`).toEqual(before);
  }
};
// the three tables, and the others that hold a unit a foreign key empties (round 10, point 7): content_nodes, spaces, rss_subscriptions
export const THREE = ["block_anchors", "block_nodes", "note_anchor_places", "content_nodes", "spaces", "rss_subscriptions"];
/** Every stamp and head of those tables on `p`, with what each says it wrote. */
export const threeTables = (p: Peer) => onNode(p.node, async () => (await q<{ r: string }>(
  `SELECT 's ' || table_name || ' ' || row_key || ' ' || field || ' ' || deleted || ' ' || origin || ':' || seq || ' ' || saw::text || ' ' || COALESCE(meta::text, '-') || ' ' || COALESCE(kept_value::text, '-') AS r FROM sync_stamps
    WHERE workspace_id = $1 AND table_name = ANY($2)
   UNION ALL SELECT 'h ' || table_name || ' ' || row_key || ' ' || field || ' ' || deleted || ' ' || origin || ':' || seq || ' ' || COALESCE(value, '-') || ' ' || valueless FROM sync_stamp_heads
    WHERE workspace_id = $1 AND table_name = ANY($2) ORDER BY 1`, [p.ws, THREE])).rows.map((x) => x.r));
/** The product's delete for good (round 9, point 1): the note to the trash, then 「永久刪除」 with the plan its preview gave (services/nodeTrash.ts purgeDeleted: the note
 *  and everything under it, task notes included, in ONE statement). Returns what went. */
const purge = (p: Peer, id: string) => onNode(p.node, async () => {
  await p.call("DELETE", `/api/nodes/${id}`);
  const plan = (await p.call("GET", `/api/nodes/${id}/purge-preview`)) as { ids: string[] };
  await p.call("POST", `/api/nodes/${id}/purge`, { expected_ids: plan.ids });
  return plan.ids;
});
/** The product's moves of a paragraph into a new child note (blockChildNote.ts). `block`: 「獨立出去」 of one block, keeping its identity: the anchor goes to the child
 *  (rehomeAnchor) and the paragraph row stays in the note, standing for the child (markDetached). `selection`: the selected text, whose anchor and paragraph row both
 *  go to the child (adoptAnchorsInto, kind "carry": carryBlockRow moves the row). */
export type Move = "block" | "selection";
export const toChild = (p: Peer, note: string, anchor: string, how: Move = "block") => onNode(p.node, async () => {
  if (how === "block") {
    const ref = (await q<{ r: string }>(`SELECT block_ref AS r FROM block_nodes WHERE workspace_id = $1 AND anchor_id = $2`, [p.ws, anchor])).rows[0]!.r;
    return (await p.call("POST", `/api/nodes/${note}/block-to-child`, { block_ref: ref, keep_identity: true })).child_id as string;
  }
  const a = (await q<{ f: number; t: number; md: string }>(`SELECT a.from_utf16 AS f, a.to_utf16 AS t, c.markdown AS md FROM block_anchors a JOIN content_nodes c ON c.id = a.note_id WHERE a.workspace_id = $1 AND a.anchor_id = $2`, [p.ws, anchor])).rows[0]!;
  return (await p.call("POST", `/api/nodes/${note}/block-to-child`, { selection: { from: a.f, to: a.t, text: a.md.slice(a.f, a.t) } })).child_id as string;
});
export const firstAnchor = (p: Peer, note: string) => onNode(p.node, async () => (await q<{ id: string }>(`SELECT anchor_id AS id FROM block_anchors WHERE note_id = $1 ORDER BY from_utf16 LIMIT 1`, [note])).rows[0]!.id);
/** Where anchor `x` and its paragraph row are on `p` (their notes). */
export const whereIs = (p: Peer, x: string) => onNode(p.node, async () => ({
  anchor: (await q<{ n: string }>(`SELECT note_id::text AS n FROM block_anchors WHERE workspace_id = $1 AND anchor_id = $2`, [p.ws, x])).rows.map((r) => r.n),
  row: (await q<{ n: string }>(`SELECT note_id::text AS n FROM block_nodes WHERE workspace_id = $1 AND anchor_id = $2`, [p.ws, x])).rows.map((r) => r.n),
}));
/** Every stamp and head of the three tables, as text. A field's stamp that is a copy of its row's creation is left out: the merge keeps that as the `*` alone (storeUnit). */
export const goneStamps = (p: Peer) => onNode(p.node, async () => (await q<{ r: string }>(
  `SELECT 's ' || s.table_name || ' ' || s.row_key || ' ' || s.field || ' ' || s.deleted || ' ' || s.origin || ':' || s.seq AS r FROM sync_stamps s
    WHERE s.workspace_id = $1 AND s.table_name IN ('block_anchors', 'block_nodes', 'note_anchor_places')
      AND NOT (s.field <> '*' AND s.saw = '{}'::jsonb AND s.meta IS NULL AND EXISTS (SELECT 1 FROM sync_stamps t WHERE t.workspace_id = s.workspace_id AND t.table_name = s.table_name
               AND t.row_key = s.row_key AND t.field = '*' AND t.origin = s.origin AND t.seq = s.seq))
   UNION ALL SELECT 'h ' || table_name || ' ' || row_key || ' ' || field || ' ' || deleted || ' ' || origin || ':' || seq || ' ' || COALESCE(value, '-') FROM sync_stamp_heads
    WHERE workspace_id = $1 AND table_name IN ('block_anchors', 'block_nodes', 'note_anchor_places') ORDER BY 1`, [p.ws])).rows.map((x) => x.r));
export const ORDERS = ["A first", "B first"] as const;

/** A write by `p`'s owner as one stamped transaction (what a route's write is to the stamps). */
export const stampedSql = (p: Peer, sql: string, params: unknown[]) => onNode(p.node, () => withEventTransaction(p.ws, async () => { await stampTransaction(p.ws, p.owner.id, { system: false, notAPerson: false }); await q(sql, params); }));
/** Every stamp and head of the given keys of the three tables, NOT filtered (round 7, point 1), with what each says it wrote (round 8, P1): a stamp's kept value (for a
 *  row the node does not hold; `-` where the row's column holds it), a head's value and its mark of having none. Byte for byte. */
export const keyStamps = (p: Peer, keys: string[]) => onNode(p.node, async () => (await q<{ r: string }>(
  `SELECT 's ' || table_name || ' ' || row_key || ' ' || field || ' ' || deleted || ' ' || origin || ':' || seq || ' ' || saw::text || ' ' || COALESCE(kept_value::text, '-') AS r FROM sync_stamps
    WHERE workspace_id = $1 AND table_name IN ('block_anchors', 'block_nodes', 'note_anchor_places') AND row_key = ANY($2)
   UNION ALL SELECT 'h ' || table_name || ' ' || row_key || ' ' || field || ' ' || deleted || ' ' || origin || ':' || seq || ' ' || COALESCE(value, '-') || ' ' || valueless FROM sync_stamp_heads
    WHERE workspace_id = $1 AND table_name IN ('block_anchors', 'block_nodes', 'note_anchor_places') AND row_key = ANY($2) ORDER BY 1`, [p.ws, keys])).rows.map((x) => x.r));
/** What the stamp tables keep of a row that went with its note (round 7, point 5): its heads' values and its stamps' kept values (round 8) are ids (a note, an anchor
 *  or paragraph ref, a task) or the detached state (a child's id and tag names), never a note's words; and every copy says its value (none is marked without one). */
export const keptValues = (p: Peer, keys: string[]) => onNode(p.node, async () => (await q<{ f: string; v: string | null; bare: boolean }>(
  `SELECT field AS f, value AS v, valueless AS bare FROM sync_stamp_heads WHERE workspace_id = $1 AND table_name IN ('block_anchors', 'block_nodes') AND row_key = ANY($2) AND field <> '*' AND NOT deleted
   UNION ALL SELECT field, kept_value ->> 'text', false FROM sync_stamps WHERE workspace_id = $1 AND table_name IN ('block_anchors', 'block_nodes') AND row_key = ANY($2) AND kept_value IS NOT NULL`, [p.ws, keys])).rows);
/** A NULL is a value only where the column takes one (a paragraph row with no task, anchor or ref; no child): a note is never NULL (round 8, point 1: a copy without its
 *  value was stored and sent as a NULL note, and refused for ever). */
export const onlyIds = (rows: { f: string; v: string | null; bare: boolean }[]) => rows.every(({ f, v, bare }) => !bare && (v === null ? f !== "note"
  : f === "detached" ? /^\{"detached_tags": (null|\[[^\]]*\]), "detached_note_id": (null|"[0-9a-f-]{36}")\}$/.test(v) : /^[0-9a-f-]{36}$|^[A-Za-z0-9-]{1,64}$/.test(v)));
export const paragraphOf = async (p: Peer, id: string) => onNode(p.node, async () => (await q<{ note: string; task: string | null }>(`SELECT note_id::text AS note, task_id::text AS task FROM block_nodes WHERE workspace_id = $1 AND id = $2`, [p.ws, id])).rows);

// Round 8, point 2: three real nodes in a star (H the centre, A and D talk to H only). All three hold paragraph row X in a child note C with task T0. At the same time:
// H sets the task to T1 and deletes C for good; A moves X back into the parent; D moves X back into the parent and sets the task to T5. Before, H's write reached A and
// D without its value, each showed its own column under H's stamp and sent it on as H's write: D's T5 met A's T0 under one stamp, bundle_stamp_clash both ways for
// ever. Now H's write travels with T1, and the two task writes are a conflict like any other: the same winner, the same heads, on all three. Both orders of H's sends.
export const star = async (h: Peer, a: Peer, d: Peer, first: "A" | "D") => {
  const pairs = (first === "A" ? [[h, a], [h, d], [a, h], [d, h]] : [[h, d], [h, a], [d, h], [a, h]]) as ReadonlyArray<readonly [Peer, Peer]>;
  for (let k = 0; k < 3; k++) for (const [x, y] of pairs) await exchange(x, y);
  await quiet(pairs);
};
/** X's paragraph row in a child note on all three, with a task both A and D (and H) hold. */
export const heldByAll = async (seed: number, ids: string) => {
  const { a: h, b: a, c: d } = await threeNodes(seed);
  const n1 = await newNote(h, `${ids}1-f6a1-4f6a-8f6a-f6a1f6a1f6a1`, "Parent");
  await write(h, n1, "First paragraph here {plan}\n\nSecond paragraph here {plan}\n");
  const x = await firstAnchor(h, n1);
  const child = await toChild(h, n1, x, "selection");
  const t = [0, 1, 5, 7].map((n) => `${ids}${n}-f6a2-4f6a-8f6a-f6a2f6a2f6a2`);
  for (const [k, id] of t.entries()) await newNote(h, id, `Task ${k}`);
  const row = await onNode(h.node, async () => (await q<{ id: string }>(`SELECT id::text FROM block_nodes WHERE workspace_id = $1 AND anchor_id = $2`, [h.ws, x])).rows[0]!.id);
  await stampedSql(h, `UPDATE block_nodes SET task_id = $2 WHERE id = $1`, [row, t[0]]);
  for (const p of [a, d]) { await exchange(h, p); await exchange(p, h); }
  for (const p of [h, a, d]) expect(await paragraphOf(p, row), p.name).toEqual([{ note: child, task: t[0] }]);
  return { h, a, d, n1, x, row, child, t: { T0: t[0]!, T1: t[1]!, T5: t[2]!, T7: t[3]! } };
};
export const taskStamps = (p: Peer, row: string) => onNode(p.node, async () => (await q<{ r: string }>(
  `SELECT 's ' || origin || ':' || seq || ' ' || COALESCE(kept_value::text, '-') AS r FROM sync_stamps WHERE workspace_id = $1 AND table_name = 'block_nodes' AND row_key = $2 AND field = 'task'
   UNION ALL SELECT 'h ' || origin || ':' || seq || ' ' || COALESCE(value, '-') || ' ' || valueless FROM sync_stamp_heads WHERE workspace_id = $1 AND table_name = 'block_nodes' AND row_key = $2 AND field = 'task' ORDER BY 1`, [p.ws, row])).rows.map((x) => x.r));

// Round 9, point 1: a unit whose column a foreign key empties (`ON DELETE SET NULL`: a paragraph row's task, its detached child). The product deletes a note for good
// with everything under it in ONE statement, so whether the row that goes still names its task when it is deleted depends on the order the database deletes in; the
// receiver deletes a note at a time in key order. The same stamp was frozen as the id on one node and NULL on another: refused for ever. Now the copy that names
// the row is the write (rows.ts mergeRow `cleared`). X's paragraph row is moved into child note C and names a note T under C (its task, or its detached child);
// A deletes C for good (and T with it) while B, offline, writes another field of X; B's write reaches D first and the others late. Both key orders of T and C.
export const keptOf = (p: Peer, row: string) => onNode(p.node, async () => (await q<{ r: string }>(
  `SELECT field || ' ' || origin || ':' || seq || ' ' || COALESCE(kept_value::text, '-') AS r FROM sync_stamps WHERE workspace_id = $1 AND table_name = 'block_nodes' AND row_key = $2 ORDER BY 1`, [p.ws, row])).rows.map((x) => x.r));
/** No stamp keeps a value outside what may keep one (round 9, point 2): the migration's CHECK says so; this reads it back. */
export const keptOutside = (p: Peer) => onNode(p.node, async () => Number((await q<{ n: string }>(
  `SELECT count(*)::text AS n FROM sync_stamps WHERE workspace_id = $1 AND kept_value ? 'text' AND NOT sync_stamp_may_keep_value(table_name, field)`, [p.ws])).rows[0]!.n));

// Round 9, point 2, under the rule of migration 273 (the owner's Q10): a row that hangs on a note deleted for good keeps, values and all, the writes the delete had
// not held (the note's rescue), the same on both nodes: B's attribute value, which A's delete never saw, is on A as on B. A key of a JSON column keeps none of its
// text (its value is its row's column, never kept on a stamp). Either way a bundle sent again changes nothing. (A note whose space row is gone: the product never
// removes a space row, spaces.ts deleteSpace sets deleted_at, so no note is left without its space.)
/** Every place a stamp table could hold a text: kept values and heads' values. */
export const wordsOn = (p: Peer, words: string) => onNode(p.node, async () => Number((await q<{ n: string }>(
  `SELECT ((SELECT count(*) FROM sync_stamps WHERE workspace_id = $1 AND kept_value::text LIKE $2) + (SELECT count(*) FROM sync_stamp_heads WHERE workspace_id = $1 AND value LIKE $2))::text AS n`,
  [p.ws, `%${words}%`])).rows[0]!.n));

// Round 10, point 4, and issue #2547 (the owner's rule, 2026-12-09): a note's parent names a GENERATION of that note. B, offline, makes K under note P; A deletes P
// for good and makes it again under the same id (a day's note has an id worked out from its day). The P made again is a new generation, and K's parent named the
// one that ended: K stays at the top of its space on EVERY node, whatever arrived first (spine/stampedMerge/README.md "指向別列的欄位"; migration 297). Every node
// holds the same stamps and the same written parent (the unit's value), and shows none.
export const shownParent = (x: Peer, k: string) => onNode(x.node, async () => (await q<{ p: string | null }>(`SELECT parent_id::text AS p FROM content_nodes WHERE id = $1`, [k])).rows[0]?.p ?? null);

// The same case, as the random test of three nodes found it (stampedSawThreeNodes, seed 989453 of base 989452): the stamps of K's parent are the same on both.
export const parentStamps = (x: Peer, k: string) => onNode(x.node, async () => (await q<{ r: string }>(
  `SELECT field || ' ' || origin || ':' || seq || ' ' || saw::text || ' ' || COALESCE(meta::text, '-') AS r FROM sync_stamps WHERE workspace_id = $1 AND table_name = 'content_nodes' AND row_key = $2 AND field IN ('*', 'parent')
   ORDER BY 1`, [x.ws, k])).rows.map((r) => r.r));
export const emptiedThenMadeAgain = async () => {
  const { a, b } = await threeNodes(49);
  const p = await newNote(a, "f9d2f9d2-f9d2-4f9d-8f9d-f9d2f9d2f9d2", "A day");
  await exchange(a, b);
  const k = await onNode(b.node, async () => (await b.call("POST", "/api/nodes", { title: "Made offline", markdown: "", space_id: b.space, parent_id: p })).id as string);
  await purge(a, p);
  await exchange(a, b);
  await newNote(a, p, "The same day again");
  for (let r = 0; r < 3; r++) { await exchange(b, a); await exchange(a, b); }
  return { a, b, k, p };
};

// The same case on three nodes, as the random test found it again (stampedSawThreeNodes, seed 304781 of base 304780 on the branch of PR #2043, issue #2084): the
// node that makes P again is not the one that deleted it first, and the third node takes K while P is gone and the new P only later. B makes K under P; A and C
// each delete P for good; C's delete reaches B; B sends K to A, which holds no P; C makes P again under its id; B sends K to C, which takes K after the new P.
// Then every pair, until nothing moves: the same stamps on all three, K at the top on all three.
export const emptiedOnTwoMadeAgainOnThird = async () => {
  const { a, b, c } = await threeNodes(50);
  const p = await newNote(a, "f9d3f9d3-f9d3-4f9d-8f9d-f9d3f9d3f9d3", "A day");
  await exchange(a, b); await exchange(a, c);
  const k = await onNode(b.node, async () => (await b.call("POST", "/api/nodes", { title: "Made offline", markdown: "", space_id: b.space, parent_id: p })).id as string);
  await purge(a, p);
  await purge(c, p);
  await exchange(c, b);
  await exchange(b, a);
  await newNote(c, p, "The same day again");
  await exchange(b, c);
  for (let r = 0; r < 3; r++) for (const [x, y] of [[a, b], [a, c], [b, a], [b, c], [c, a], [c, b]] as const) await exchange(x, y);
  return { a, b, c, k, p };
};

// point 9 (A43; the owner's (a), 2026-11-22): two nodes tag the same new paragraph at once: two anchors, two rows, two tasks. The text shows one row (the
// first anchor listed at its start: deriveBlockRows); the other row's task is its twin. Both tasks stay as they are and travel as they are; the kept task is
// READ as one with its twin (spine/stampedMerge/rules/twins.ts): each field the later write of the two, before any save, whatever arrived first. Its status is its
// line's own. The next save puts the twin task in the trash and writes the pair down on it (`_twin_of`).
export const twinTasks = async (a: Peer, b: Peer, id: string) => {
  const note = await newNote(a, id, "Twice");
  await write(a, note, "Intro\n\n- [ ] the shared task\n");
  await exchange(a, b);
  await write(a, note, "Intro\n\n- [ ] the shared task {task}\n");
  await write(b, note, "Intro\n\n- [ ] the shared task {task}\n");
  return note;
};
/** The note's rows with a task: which one the text shows, and its task. */
export const taskRows = (p: Peer, note: string) => onNode(p.node, async () => (await q<{ id: string; task: string; ref: string; hidden: boolean; trashed: boolean }>(
  `SELECT b.id::text, b.task_id::text AS task, b.block_ref AS ref, b.hidden_at IS NOT NULL AS hidden, (SELECT c.deleted_at IS NOT NULL FROM content_nodes c WHERE c.id = b.task_id) AS trashed
     FROM block_nodes b WHERE b.note_id = $1 AND b.task_id IS NOT NULL ORDER BY b.id`, [note])).rows);
/** A task's fields as every reader reads them (the one task join: services/tasksStore.ts), its status included. */
export const shownTask = (p: Peer, task: string) => onNode(p.node, async () => {
  const t = await taskRowById(p.ws, task);
  return t && { status: t.status, when: t.when_date, deadline: t.deadline, remind: t.remind_at };
});
/** A task's own rows, as stored. */
export const ownFields = (p: Peer, task: string) => onNode(p.node, async () => Object.fromEntries((await q<{ key: string; value: string }>(
  `SELECT key, value FROM node_attributes WHERE node_id = $1 AND key LIKE '\_task\_%' AND key NOT IN ('_task_status', '_task_done_at') ORDER BY key`, [task])).rows.map((r) => [r.key, r.value])));
export const progressOf = (p: Peer, block: string) => onNode(p.node, () => readReviewState({ kind: "block", id: block }, p.owner.id));
export const twinRecord = (p: Peer, task: string) => onNode(p.node, async () => (await q<{ value: string }>(`SELECT value FROM node_attributes WHERE node_id = $1 AND key = '_twin_of'`, [task])).rows.map((r) => r.value));
/** The node's own answer (never carried): which twin task it reads with which. */
export const pairsHere = (p: Peer) => onNode(p.node, async () => (await q<{ r: string }>(
  `SELECT node_id::text || '>' || value AS r FROM node_attributes WHERE workspace_id = $1 AND key = '_twin_shown_in' AND source = 'derived' AND value <> '' ORDER BY 1`, [p.ws])).rows.map((r) => r.r));
/** Two task lines for one paragraph on A and B, exchanged both ways; the twin written on B (an older deadline, a day, a reminder, a review), the kept task on A (a later deadline). */
export const twinsWritten = async (a: Peer, b: Peer, id: string) => {
  const note = await twinTasks(a, b, id);
  await exchange(a, b); await exchange(b, a);
  const rows = await taskRows(a, note);
  const [twin, kept] = [rows.find((r) => r.hidden)!, rows.find((r) => !r.hidden)!];
  await onNode(b.node, () => updateTask(b.owner, twin.task, { deadline: "2026-12-22", when_date: "2026-12-20", remind_at: "2026-12-20T09:00" }));
  await onNode(a.node, () => updateTask(a.owner, kept.task, { deadline: "2026-12-24" }));
  await stampedSql(b, `INSERT INTO review_states (workspace_id, block_id, actor_id, state, updated_at) VALUES ($1, $2, $3, '{"reps":3}', now())`, [b.ws, twin.id, b.owner.id]);
  return { note, twin, kept };
};
export const JOINED = { status: "todo", when: "2026-12-20", deadline: "2026-12-24", remind: "2026-12-20T09:00" };

// Batch 5 of the permanent-delete redesign (migration 265): a column that names another row keeps the id its writer wrote, on every node, and a reader resolves it
// (spine/taskIdentity.ts presentNoteIdSql). The four cases the proposal names (§7 row 5): XS5, XS7, a task line whose task goes for good or comes back in a new
// generation, and a day's note opened again (the owner's Q4 甲, which the owner's rule of 2026-12-09 replaced for a note's parent: issue #2547, migration 297).
/** Where `k` is on `p`: the parent its write named (the `parent` unit, written_parent_id), and the parent a reader reads (null: at the top). */
export const placeOf = (p: Peer, k: string) => onNode(p.node, async () => (await q<{ stored: string | null; shown: string | null }>(
  `SELECT c.written_parent_id::text AS stored, ${presentNoteIdSql("c.parent_id")}::text AS shown FROM content_nodes c WHERE c.id = $1`, [k])).rows[0] ?? null);
/** Every stamp of `k`'s row on `p` (field, write, saw, what it kept). */
export const rowStamps = (p: Peer, table: string, k: string) => onNode(p.node, async () => (await q<{ r: string }>(
  `SELECT field || ' ' || deleted || ' ' || origin || ':' || seq || ' ' || saw::text || ' ' || COALESCE(kept_value::text, '-') AS r FROM sync_stamps
    WHERE workspace_id = $1 AND table_name = $2 AND row_key = $3 ORDER BY 1`, [p.ws, table, k])).rows.map((r) => r.r));

/** The task line of `note` on `p`: the id its row names, and the task a reader reads through it (null: no task). */
export const taskLineOf = (p: Peer, note: string) => onNode(p.node, async () => (await q<{ stored: string | null; shown: string | null }>(
  `SELECT b.task_id::text AS stored, ${presentNoteIdSql("b.task_id")}::text AS shown FROM block_nodes b WHERE b.workspace_id = $1 AND b.note_id = $2 AND b.task_id IS NOT NULL`, [p.ws, note])).rows);
export const taskStatus = (p: Peer, task: string) => onNode(p.node, async () => (await q<{ v: string }>(
  `SELECT value AS v FROM node_attributes WHERE node_id = $1 AND key = '_task_status'`, [task])).rows[0]?.v ?? null);

// Exported under names of their own: the plain ones are taken by other helpers (dup:names).
export { settle as settleBothWays, doc as docOfParagraphs, newNote as newReplicatedNote, purge as purgeByRoute, write as writeBodyByRoute };
