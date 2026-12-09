// This node's own permanent delete clears only the generation it ends (permanent-delete redesign §2.8 "only `ended`", §9 point 9; migration 273
// sync_stamp_row_deleted). A makes note X, B gets it; B renames X offline; A deletes X for good without seeing it and makes X again under its id; the two meet, so
// both keep B's rename as the first generation's rescue (values and all). Then A deletes X for good once more: that delete ends the SECOND generation only. B's rename
// is still the first generation's rescue on A, as on B when it takes the second delete, and both hold the same stamps of X.
// SAFETY: node databases (a PGlite each, or a database of the test server on a real Postgres), dropped after each test.
import { afterEach, describe, expect, it } from "vitest";
import { q } from "../db.js";
import { RealNode, onNode } from "./helpers/distSim/realNode.js";
import { isTestDatabase } from "./helpers/testDatabase.js";
import { exchange, expectSame, threePeers, type Peer } from "./helpers/stampedBundleWorld.js";

const open: RealNode[] = [];
afterEach(async () => { for (const n of open.splice(0)) await n.close().catch(() => undefined); });

const X = "c3c3c3c3-0000-4c3c-8c3c-c3c3c3c3c3c3";
const purge = (p: Peer, note: string) => onNode(p.node, async () => {
  await p.call("DELETE", `/api/nodes/${note}`);
  const plan = (await p.call("GET", `/api/nodes/${note}/purge-preview`)) as { ids: string[] };
  await p.call("POST", `/api/nodes/${note}/purge`, { expected_ids: plan.ids });
});
/** The values a node keeps of X's first generation (its rescue): unit and value, from the stamp rows and the heads. */
const firstGeneration = (p: Peer) => onNode(p.node, async () => (await q<{ f: string; v: string | null }>(
  `SELECT field AS f, kept_value ->> 'text' AS v FROM sync_stamps WHERE table_name = 'content_nodes' AND row_key = $1 AND field <> '*' AND gen = 1
   UNION ALL SELECT field, value FROM sync_stamp_heads WHERE table_name = 'content_nodes' AND row_key = $1 AND field <> '*' AND gen = 1 ORDER BY 1, 2`, [X])).rows
  .map((r) => `${r.f}: ${r.v}`));

describe.skipIf(!isTestDatabase())("this node's own permanent delete clears only the generation it ends", () => {
  it("a note made again and deleted for good again keeps its first generation's rescue, on the node that deleted it as on the other", async () => {
    const [a, b] = await threePeers(open);
    await onNode(a!.node, () => a!.call("POST", "/api/nodes", { id: X, title: "X", markdown: "x", space_id: a!.space }));
    await exchange(a!, b!);
    await onNode(b!.node, () => b!.call("PATCH", `/api/nodes/${X}`, { title: "B's title, offline" }));
    await purge(a!, X);
    await onNode(a!.node, () => a!.call("POST", "/api/nodes", { id: X, title: "X again", markdown: "again", space_id: a!.space }));
    await exchange(a!, b!);
    await exchange(b!, a!);
    const rescue = ["slug: bs-title-offline", "title: B's title, offline"];
    expect(await firstGeneration(a!), "A keeps B's rename as the first generation's rescue").toEqual(rescue);
    // A deletes X for good again: it ends the second generation, not the first one's rescue
    await purge(a!, X);
    expect(await firstGeneration(a!), "A's second delete leaves the first generation's rescue").toEqual(rescue);
    await exchange(a!, b!);
    await exchange(b!, a!);
    expect(await firstGeneration(b!), "B, taking the second delete, keeps the same").toEqual(rescue);
    await expectSame(a!, b!, "after the second delete");
  }, 600_000);
});
