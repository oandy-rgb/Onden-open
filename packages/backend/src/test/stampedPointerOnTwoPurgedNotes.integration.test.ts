// Issue #2697, the red of stampedSawThreeNodes with ONDEN_SAW_SEED=496221 (seed 496223) on main e424a8b20, written out with no randomness: the writes of that seed
// that touch one pointer, in its order. B brings a note back from the trash ("Soon gone", in the trash on every node since the world was built) and points it under
// a note of its own (B 3). C, which never saw the bring-back, deletes "Soon gone" for good, then takes B's pointer (as stamps only: its target is gone there) and
// passes it to A; B renames "Soon gone"; A makes a child under B 3 and C deletes B 3 for good too, now holding the pointer. Both deletes reach B.
// What the end state must be (permanent-delete redesign §2.4, §2.11, the owner's Q10; spine/stampedMerge/rows.ts nowOf): a row that hangs on two notes is a unit of
// each (`child:note_pointers:<row>:<unit>`), and a write of it is ENDED when a permanent delete of either note's generation held it, the note's rescue only when
// neither did. The delete of "Soon gone" had not held the pointer; the delete of B 3 had (C held its stamps then, migration 278 reads stamps-only rows): ended.
// So no node keeps any of the pointer: no row, no stamp, on A, B and C alike. Before permanent delete batch 4d (#2534, merged into main by #2692), A and C kept
// its `*`, `prefix` and `sort` as a rescue and B, whose own write it was, kept none: `B against A: stamps only on the other (3)`, for ever.
import { afterEach, describe, expect, it } from "vitest";
import { q } from "../db.js";
import { RealNode, onNode } from "./helpers/distSim/realNode.js";
import { exchange, nodeIdOf, peerStateOf, threePeers, type Peer } from "./helpers/stampedBundleWorld.js";

const isTestDb = /_test\b/.test(process.env.DATABASE_URL ?? "");
const open: RealNode[] = [];
afterEach(async () => { for (const n of open.splice(0)) await n.close().catch(() => undefined); });

const idOf = (p: Peer, title: string) => onNode(p.node, async () => (await q<{ id: string }>(`SELECT id::text FROM content_nodes WHERE workspace_id = $1 AND title = $2`, [p.ws, title])).rows[0]!.id);
/** Trash (when it is not in the trash already) and delete for good, the product's way. */
const purge = (p: Peer, id: string) => onNode(p.node, async () => {
  if ((await q(`SELECT 1 FROM content_nodes WHERE id = $1 AND deleted_at IS NULL`, [id])).rows.length) await p.call("DELETE", `/api/nodes/${id}`);
  const plan = (await p.call("GET", `/api/nodes/${id}/purge-preview`)) as { ids: string[] };
  await p.call("POST", `/api/nodes/${id}/purge`, { expected_ids: plan.ids });
});
/** The rows of the pointer a node holds. */
const pointerRows = (p: Peer, row: string) => onNode(p.node, async () => (await q(`SELECT 1 FROM note_pointers WHERE id = $1`, [row])).rows.length);
/** The units of the pointer a node's permanent delete of `note` names as held (its `meta.seen`, `child:note_pointers:<row>:<unit>`). */
const heldByDelete = (p: Peer, note: string, row: string) => onNode(p.node, async () => (await q<{ u: string }>(
  `SELECT substr(k, length($3) + 1) AS u FROM sync_stamps s, jsonb_object_keys(s.meta -> 'seen') k
    WHERE s.workspace_id = $1 AND s.table_name = 'content_nodes' AND s.row_key = $2 AND s.field = '*' AND s.deleted AND left(k, length($3)) = $3 ORDER BY 1`,
  [p.ws, note, `child:note_pointers:${row}:`])).rows.map((r) => r.u));
/** Every carried stamp and head a node holds, byte for byte, as stampedSawThreeNodes compares them. */
const stateOf = async (p: Peer) => { const st = await peerStateOf(p); return { stamps: (st.stamps as unknown[]).map((s) => JSON.stringify(s)), heads: (st.heads as unknown[]).map((h) => JSON.stringify(h)) }; };
/** The pointer's stamps on a node: `field origin-name` (its row key is the server's). */
const pointerStamps = (p: Peer, row: string, names: Map<string, string>) => onNode(p.node, async () => (await q<{ field: string; origin: string }>(
  `SELECT field, origin::text FROM sync_stamps WHERE workspace_id = $1 AND table_name = 'note_pointers' AND row_key = $2 ORDER BY field`, [p.ws, row])).rows.map((r) => `${r.field} ${names.get(r.origin) ?? r.origin}`));

describe.skipIf(!isTestDb)("a pointer whose two notes another node deletes for good, one before it saw the pointer", () => {
  it("B points a note it brought back under its own, C deletes both for good apart, the second holding the pointer: the pointer is ended on A, B and C alike", async () => {
    const peers = await threePeers(open);
    const [a, b, c] = peers as [Peer, Peer, Peer];
    const names = new Map<string, string>();
    for (const p of peers) names.set(await nodeIdOf(p), p.name);
    const gone = await idOf(b, "Soon gone");
    // 1. B makes B 3, brings "Soon gone" back from the trash and points it under B 3 (seed 496223: rounds 0 to 2)
    const b3 = String((await onNode(b.node, () => b.call("POST", "/api/nodes", { title: "B 3", markdown: "x", space_id: b.space }))).id);
    await onNode(b.node, () => b.call("POST", `/api/nodes/${gone}/undelete`));
    const pointer = String((await onNode(b.node, () => b.call("POST", "/api/pointers", { target_id: gone, parent_id: b3, display_prefix: "B pointer 5" }))).id);
    // 2. C, which holds "Soon gone" in the trash, deletes it for good; then B to C (C takes B 3 and the pointer, whose target is gone there) and C to A
    await purge(c, gone);
    await exchange(b, c);
    await exchange(c, a);
    // the trigger of #2697: C holds B's pointer as stamps only (its target was gone there before the pointer came), and the delete of its target had not held it
    expect(await pointerRows(c, pointer), "C has no row of the pointer").toBe(0);
    expect(await pointerStamps(c, pointer, names), "C holds the pointer's stamps").toEqual(["* B", "prefix B", "sort B"]);
    expect(await heldByDelete(c, gone, pointer), "C's delete of the target had not held the pointer").toEqual([]);
    // 3. B renames "Soon gone" (round 3); A makes a child under B 3 and C deletes B 3 for good (orphanOne); C to B
    await onNode(b.node, () => b.call("PATCH", `/api/nodes/${gone}`, { title: "B title 9" }));
    await onNode(a.node, () => a.call("POST", "/api/nodes", { title: "A orphan", markdown: "x", space_id: a.space, parent_id: b3 }));
    await purge(c, b3);
    expect(await heldByDelete(c, b3, pointer), "C's delete of B 3 held the pointer").toEqual(["*", "prefix", "sort"]);
    await exchange(c, b);
    // 4. settle: every pair, both ways
    for (let r = 0; r < 3; r++) for (const x of peers) for (const y of peers) if (x !== y) await exchange(x, y);
    const [sa, sb, sc] = [await stateOf(a), await stateOf(b), await stateOf(c)];
    // ended on every node: no row and no stamp of it anywhere (before #2534: A and C kept ['* B', 'prefix B', 'sort B'], B kept none)
    for (const p of peers) {
      expect(await pointerRows(p, pointer), `${p.name} has no row of the pointer`).toBe(0);
      expect(await pointerStamps(p, pointer, names), `the pointer's stamps on ${p.name}`).toEqual([]);
    }
    expect(sb, "B against A").toEqual(sa);
    expect(sc, "C against A").toEqual(sa);
  }, 600_000);
});
