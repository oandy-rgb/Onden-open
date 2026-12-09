// The generation a node's own permanent delete is written in (issue #2540: seeds 731071 and 731079 of stampedSawThreeNodes). A note made again under its id
// (generation 2) whose `*` stamp row holds a delete of generation 1 (another node's delete of the first generation, with a later stamp than the creation of the
// second: the row keeps every generation's life events, and the stamp row is the one with the largest stamp). When this node deletes the note for good, its delete
// ends generation 2 (life.ts: a delete ends the generation the row is in; store.ts deleteRow). Before, the stamp trigger (sync_stamp_gen_fill) worked the
// generation out after sync_stamp_put_over had already taken generation 2's creation out of the heads it replaces: it read life 2 and wrote the delete as
// generation 1. Generation 2 was then ended on this node and alive on every other (the delete's `saw` names the creation, so elsewhere it covered generation 1's
// delete of the same origin instead): the note was gone here and alive there, for good.
import { afterEach, describe, expect, it } from "vitest";
import { q } from "../db.js";
import { RealNode, onNode } from "./helpers/distSim/realNode.js";
import { exchange, nodeIdOf, peerStateOf, threePeers, type Peer } from "./helpers/stampedBundleWorld.js";

const isTestDb = /_test\b/.test(process.env.DATABASE_URL ?? "");
const open: RealNode[] = [];
afterEach(async () => { for (const n of open.splice(0)) await n.close().catch(() => undefined); });

const X = "f6f6f6f6-0000-4f6f-8f6f-f6f6f6f6f6f6";
const make = (p: Peer, title: string) => onNode(p.node, () => p.call("POST", "/api/nodes", { id: X, title, markdown: `${title} body`, space_id: p.space }));
const purge = (p: Peer) => onNode(p.node, async () => {
  await p.call("DELETE", `/api/nodes/${X}`);
  const plan = (await p.call("GET", `/api/nodes/${X}/purge-preview`)) as { ids: string[] };
  await p.call("POST", `/api/nodes/${X}/purge`, { expected_ids: plan.ids });
});
/** X's life events on `p` (its `*` stamp and heads), by the peer names, oldest stamp first: origin, generation, delete or creation. */
async function lifeEventsOf(p: Peer, names: ReadonlyMap<string, string>): Promise<string[]> {
  return onNode(p.node, async () => (await q<{ origin: string; seq: string; gen: number; deleted: boolean }>(
    `SELECT origin, seq::text, gen, deleted FROM sync_stamps WHERE workspace_id = $1 AND table_name = 'content_nodes' AND row_key = $2 AND field = '*'
     UNION ALL SELECT origin, seq::text, gen, deleted FROM sync_stamp_heads WHERE workspace_id = $1 AND table_name = 'content_nodes' AND row_key = $2 AND field = '*'`, [p.ws, X])).rows
    .sort((a, b) => (names.get(a.origin)! + a.seq.padStart(6, "0") < names.get(b.origin)! + b.seq.padStart(6, "0") ? -1 : 1))
    .map((r) => `${names.get(r.origin)} gen ${r.gen} ${r.deleted ? "delete" : "creation"}`));
}
const exists = (p: Peer) => onNode(p.node, async () => (await q(`SELECT 1 FROM content_nodes WHERE id = $1`, [X])).rows.length === 1);
const stateOf = async (p: Peer) => { const st = await peerStateOf(p); return JSON.stringify([st.stamps, st.heads]); };

describe.skipIf(!isTestDb)("a delete of a note made again, while its `*` stamp row is the first generation's delete", () => {
  it("A deletes X and makes it again, B deletes X apart (a later stamp), A to B, B deletes the second generation: B's delete is generation 2; A and B settle alike", async () => {
    const [a, b] = await threePeers(open);
    const names = new Map([[await nodeIdOf(a!), "A"], [await nodeIdOf(b!), "B"]]);
    await make(a!, "X");
    await exchange(a!, b!);
    await purge(a!);
    await make(a!, "X again"); // generation 2, on A
    await purge(b!); // generation 1's delete on B, stamped after A's creation of generation 2
    await exchange(a!, b!); // B: the row is alive in generation 2; its `*` stamp row is B's own delete (the largest stamp)
    expect(await exists(b!), "B holds generation 2 alive").toBe(true);
    await purge(b!); // B deletes generation 2
    expect.soft(await lifeEventsOf(b!, names), "B's second delete ends generation 2, the one the row was in").toEqual([
      "A gen 1 delete", "B gen 1 delete", "B gen 2 delete"]);
    for (let r = 0; r < 2; r++) { await exchange(b!, a!); await exchange(a!, b!); }
    expect(await exists(a!), "A takes B's delete of generation 2: the note is gone there too").toBe(false);
    expect(await lifeEventsOf(a!, names), "A holds the same life events").toEqual(await lifeEventsOf(b!, names));
    expect(await stateOf(a!), "A and B hold the same stamps and heads").toEqual(await stateOf(b!));
  }, 600_000);
});
