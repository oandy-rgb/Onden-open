// Removing a row that hangs on a note ends only the generation it saw (issue #3285: seed 829740 of stampedDbVsModel). B deletes X for good without having seen A's
// writes on the rows hanging on it, so B keeps them (generation 1's rescue, permanent-delete redesign §2.4). B makes X again under its id (generation 2), writes the
// same rows there, and removes them, or deletes X for good once more. Neither has seen generation 1's writes, so both nodes keep them, values and all.
import { afterEach, describe, expect, it } from "vitest";
import { q } from "../db.js";
import { RealNode, onNode } from "./helpers/distSim/realNode.js";
import { exchange, nodeIdOf, peerStateOf, threePeers, writeAsOwner, type Peer } from "./helpers/stampedBundleWorld.js";

const isTestDb = /_test\b/.test(process.env.DATABASE_URL ?? "");
const open: RealNode[] = [];
afterEach(async () => { for (const n of open.splice(0)) await n.close().catch(() => undefined); });

const X = "f7f7f7f7-0000-4f7f-8f7f-f7f7f7f7f7f7";
const make = (p: Peer, title: string) => onNode(p.node, () => p.call("POST", "/api/nodes", { id: X, title, markdown: `${title} body`, space_id: p.space }));
const call = (p: Peer, method: string, url: string, body?: object) => onNode(p.node, () => p.call(method, url, body));
const purge = (p: Peer) => onNode(p.node, async () => {
  await p.call("DELETE", `/api/nodes/${X}`);
  const plan = (await p.call("GET", `/api/nodes/${X}/purge-preview`)) as { ids: string[] };
  await p.call("POST", `/api/nodes/${X}/purge`, { expected_ids: plan.ids });
});
/** The writes of generation 1 that `p` holds on the rows hanging on X (stamp rows and heads): table, unit, origin, and the value where it holds one. */
async function firstGenerationOn(p: Peer, names: ReadonlyMap<string, string>): Promise<string[]> {
  return onNode(p.node, async () => (await q<{ t: string; field: string; origin: string; value: string | null }>(
    `SELECT table_name AS t, field, origin, kept_value ->> 'text' AS value FROM sync_stamps
      WHERE workspace_id = $1 AND table_name IN ('node_attributes', 'node_tags', 'node_positions') AND row_key LIKE $2 AND gen = 1
     UNION ALL SELECT table_name, field, origin, value FROM sync_stamp_heads
      WHERE workspace_id = $1 AND table_name IN ('node_attributes', 'node_tags', 'node_positions') AND row_key LIKE $2 AND gen = 1`,
    [p.ws, `${X}/%`])).rows.map((r) => `${r.t} ${r.field} ${names.get(r.origin) ?? "?"}${r.field === "value" ? ` ${r.value}` : ""}`).sort());
}
const stateOf = async (p: Peer) => { const st = await peerStateOf(p); return JSON.stringify([st.stamps, st.heads]); };

/** The rows written on X by `p`: an attribute (it has a delete trigger of its own), a position (a row on one note) and a tag (a row on two). */
async function hang(p: Peer, tag: string, value: string, x: number): Promise<void> {
  await onNode(p.node, () => writeAsOwner(p, `INSERT INTO node_positions (node_id, surface, x, y, workspace_id) VALUES ($1, 'scale-board', 0, 1, $2)`, [X, p.ws]));
  await onNode(p.node, () => writeAsOwner(p, `UPDATE node_positions SET x = $2 WHERE node_id = $1 AND surface = 'scale-board'`, [X, x])); // the position gets a write of its own
  await call(p, "PUT", `/api/nodes/${X}/attributes/colour`, { value });
  await call(p, "PUT", `/api/nodes/${X}/tags/${tag}`);
}

const ENDINGS: [string, (b: Peer, tag: string) => Promise<unknown>][] = [
  ["removes the attribute, the position and the tag", async (b, tag) => {
    await onNode(b.node, () => writeAsOwner(b, `DELETE FROM node_positions WHERE node_id = $1 AND surface = 'scale-board'`, [X]));
    await call(b, "DELETE", `/api/nodes/${X}/attributes/colour`);
    await call(b, "DELETE", `/api/nodes/${X}/tags/${tag}`);
  }],
  ["deletes X for good again", (b) => purge(b)],
];

describe.skipIf(!isTestDb)("a removal on a note made again, while the node keeps an earlier generation's rescue", () => {
  it.each(ENDINGS)("B %s: A's writes of generation 1 stay, on B as on A", async (_what, end) => {
    const [a, b] = await threePeers(open);
    const names = new Map([[await nodeIdOf(a!), "A"], [await nodeIdOf(b!), "B"]]);
    const tag = ((await call(b!, "POST", "/api/tags", { name: "kept-tag" })) as { id: string }).id;
    await make(b!, "X");
    await exchange(b!, a!);
    await hang(a!, tag, "A's colour", 11);
    await purge(b!); // generation 1's delete, which had not seen A's writes
    await exchange(a!, b!);
    const rescue = await firstGenerationOn(b!, names);
    expect(rescue).toContain("node_attributes value A A's colour");
    expect(rescue).toContain("node_positions position A");
    expect(rescue).toContain("node_tags * A");
    await make(b!, "X again");
    await hang(b!, tag, "B's colour", 22);
    await end(b!, tag);
    expect(await firstGenerationOn(b!, names), "B saw none of generation 1's writes when it removed them").toEqual(rescue);
    for (let r = 0; r < 2; r++) { await exchange(b!, a!); await exchange(a!, b!); }
    expect(await firstGenerationOn(a!, names), "A keeps the same").toEqual(rescue);
    expect(await stateOf(a!), "A and B hold the same stamps and heads").toEqual(await stateOf(b!));
  }, 600_000);
});
