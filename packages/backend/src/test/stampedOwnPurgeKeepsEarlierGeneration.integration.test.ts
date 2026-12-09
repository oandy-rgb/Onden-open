// A node's own permanent delete of a note made again keeps what an earlier generation left to rescue (issue #2542: seeds 612053 and 612090 of
// stampedSawThreeNodes). A's edits of X reach B after B had deleted X for good without seeing them: nothing ended them, so B keeps them, values and all (the
// rescue of generation 1: life.ts isEnded, dbRescue.ts unendedOfRow). B makes X again under its id (generation 2) and deletes it for good. That delete ends
// generation 2 only (store.ts deleteRow; life.ts: a delete ends the generation the row is in, and holds only that generation's writes), so generation 1's rescue
// stays, as it does on A, which takes the same delete through a merge. Before, the stamp trigger's DELETE branch (migration 205) cleared every field stamp and head
// of the row, of every generation: B dropped A's edits and A kept them, for good (no bundle carries them again: both have passed their numbers).
import { afterEach, describe, expect, it } from "vitest";
import { q } from "../db.js";
import { RealNode, onNode } from "./helpers/distSim/realNode.js";
import { exchange, nodeIdOf, peerStateOf, threePeers, type Peer } from "./helpers/stampedBundleWorld.js";

const isTestDb = /_test\b/.test(process.env.DATABASE_URL ?? "");
const open: RealNode[] = [];
afterEach(async () => { for (const n of open.splice(0)) await n.close().catch(() => undefined); });

const X = "f7f7f7f7-0000-4f7f-8f7f-f7f7f7f7f7f7";
const make = (p: Peer, title: string) => onNode(p.node, () => p.call("POST", "/api/nodes", { id: X, title, markdown: `${title} body`, space_id: p.space }));
const edit = (p: Peer, change: Record<string, string>) => onNode(p.node, () => p.call("PATCH", `/api/nodes/${X}`, change));
const purge = (p: Peer) => onNode(p.node, async () => {
  await p.call("DELETE", `/api/nodes/${X}`);
  const plan = (await p.call("GET", `/api/nodes/${X}/purge-preview`)) as { ids: string[] };
  await p.call("POST", `/api/nodes/${X}/purge`, { expected_ids: plan.ids });
});
/** X's field writes on `p` (stamp rows and heads), by peer name: field, origin, generation, and whether its value is held (on the row, kept on the stamp, or on
 *  the head). The life events (`*`) are left out: what is asked here is what of the fields stays. */
async function fieldWritesOf(p: Peer, names: ReadonlyMap<string, string>): Promise<string[]> {
  return onNode(p.node, async () => (await q<{ field: string; origin: string; gen: number; held: boolean }>(
    `SELECT field, origin, gen, (kept_value ? 'text' OR EXISTS (SELECT 1 FROM content_nodes c WHERE c.id::text = row_key)) AS held FROM sync_stamps
      WHERE workspace_id = $1 AND table_name = 'content_nodes' AND row_key = $2 AND field <> '*'
     UNION ALL SELECT field, origin, gen, value IS NOT NULL FROM sync_stamp_heads WHERE workspace_id = $1 AND table_name = 'content_nodes' AND row_key = $2 AND field <> '*'`,
    [p.ws, X])).rows.map((r) => `${r.field} ${names.get(r.origin) ?? "?"} gen ${r.gen}${r.held ? "" : " (no value)"}`).sort());
}
const exists = (p: Peer) => onNode(p.node, async () => (await q(`SELECT 1 FROM content_nodes WHERE id = $1`, [X])).rows.length === 1);
const stateOf = async (p: Peer) => { const st = await peerStateOf(p); return JSON.stringify([st.stamps, st.heads]); };

describe.skipIf(!isTestDb)("a node's own permanent delete of a note made again, while it keeps an earlier generation's rescue", () => {
  it("A edits X apart, B deletes X for good, A to B, B makes X again, renames it and deletes it for good: B keeps A's edits of generation 1 as A does", async () => {
    const [a, b] = await threePeers(open);
    const names = new Map([[await nodeIdOf(a!), "A"], [await nodeIdOf(b!), "B"]]);
    await make(b!, "X");
    await exchange(b!, a!);
    await edit(a!, { title: "A's title" });
    await edit(a!, { markdown: "A's body" });
    await purge(b!); // generation 1's delete, which had not seen A's edits
    await exchange(a!, b!);
    const rescue = ["body A gen 1", "slug A gen 1", "title A gen 1"];
    expect(await fieldWritesOf(b!, names), "B keeps A's edits of generation 1, which its delete had not held").toEqual(rescue);
    await make(b!, "X again"); // generation 2, on B
    await edit(b!, { title: "B's title" }); // generation 2's title: A's of generation 1 stays beside it, as a head
    await purge(b!); // ends generation 2 only
    expect(await exists(b!)).toBe(false);
    expect(await fieldWritesOf(b!, names), "B's delete of generation 2 ended none of generation 1's writes: B still keeps them, values and all").toEqual(rescue);
    for (let r = 0; r < 2; r++) { await exchange(b!, a!); await exchange(a!, b!); }
    expect(await exists(a!), "A takes B's delete of generation 2").toBe(false);
    expect(await fieldWritesOf(a!, names), "A keeps the same rescue").toEqual(rescue);
    expect(await stateOf(a!), "A and B hold the same stamps and heads").toEqual(await stateOf(b!));
  }, 600_000);
});
