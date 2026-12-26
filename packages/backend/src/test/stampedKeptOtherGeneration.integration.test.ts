// A stamp write that takes the stamp row of a unit keeps a write of another generation that sat there (the note's rescue: what was written on a deleted
// generation by someone who had not seen the delete). It stands beside the new write as a head, with its value, on the node that writes as on every other.
import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { q } from "../db.js";
import { rescuesOfDeadNotes } from "../spine/stampedMerge/index.js";
import { RealNode, onNode } from "./helpers/distSim/realNode.js";
import { exchange, expectSame, threePeers, type Peer } from "./helpers/stampedBundleWorld.js";
import { assertCanonicalStores } from "./helpers/canonicalStore.js";
import { Lockstep } from "./helpers/stampedDbVsModel.js";
import { isTestDatabase } from "./helpers/testDatabase.js";

const open: RealNode[] = [];
afterEach(async () => { for (const n of open.splice(0)) await n.close().catch(() => undefined); });

const trash = (p: Peer, note: string) => async () => { await p.call("DELETE", `/api/nodes/${note}`); return `${p.name} trash`; };
const purge = (p: Peer, note: string) => async () => {
  const plan = (await p.call("GET", `/api/nodes/${note}/purge-preview`)) as { ids: string[] };
  await p.call("POST", `/api/nodes/${note}/purge`, { expected_ids: plan.ids });
  return `${p.name} purge`;
};
const make = (p: Peer, note: string, title: string) => async () => {
  await p.call("POST", "/api/nodes", { id: note, title, markdown: title, space_id: p.space });
  return `${p.name} make "${title}"`;
};
const set = (p: Peer, note: string, value: string) => async () => { await p.call("PUT", `/api/nodes/${note}/attributes/colour`, { value }); return `${p.name} set ${value}`; };
const unset = (p: Peer, note: string) => async () => { await p.call("DELETE", `/api/nodes/${note}/attributes/colour`); return `${p.name} unset`; };
const step = (l: Lockstep, p: Peer, write: () => Promise<string>) => l.local(p, () => onNode(p.node, write));

/** Every value `p` keeps of the note's `colour`, in any generation. */
const coloursKept = (p: Peer, note: string) => onNode(p.node, async () => (await q<{ v: string }>(
  `SELECT v FROM (SELECT kept_value ->> 'text' AS v FROM sync_stamps WHERE workspace_id = $1 AND table_name = 'node_attributes' AND row_key = $2 AND field = 'value'
     UNION SELECT value FROM sync_stamp_heads WHERE workspace_id = $1 AND table_name = 'node_attributes' AND row_key = $2 AND field = 'value') x WHERE v IS NOT NULL ORDER BY 1`,
  [p.ws, `${note}/colour`])).rows.map((r) => r.v));

const settle = async (l: Lockstep, peers: Peer[]) => {
  for (let r = 0; r < 2; r++) for (const x of peers) for (const y of peers) if (x !== y) await l.exchange(x, y);
  await assertCanonicalStores(peers, { label: "kept of another generation" });
};

describe.skipIf(!isTestDatabase())("a write that takes a unit's stamp row keeps another generation's write", () => {
  // the value written on the first generation, unseen by the node that deleted the note, is in the rescue list; the value of the second generation is
  // removed (the delete of the row gives the stamp row back to the rescued value) and set again (the row made again writes its fields)
  it("a value set, removed and set again on a note made again keeps the first generation's value in the rescue list", async () => {
    const [a, , c] = await threePeers(open) as unknown as [Peer, Peer, Peer];
    const note = randomUUID();
    await onNode(a.node, make(a, note, "N"));
    await exchange(a, c);
    const l = await Lockstep.start([a, c]);
    await step(l, a, trash(a, note));
    await step(l, a, purge(a, note));
    await step(l, c, set(c, note, "3001"));
    await l.exchange(a, c);
    await step(l, c, make(c, note, "N again"));
    expect(await coloursKept(c, note), "the rescue, once the note is made again").toEqual(["3001"]);
    await step(l, c, set(c, note, "3002"));
    await step(l, c, unset(c, note));
    await step(l, c, set(c, note, "3003"));
    expect(await coloursKept(c, note), "the rescue, after set, remove, set").toContain("3001");
    await settle(l, [a, c]);
    expect(await coloursKept(a, note)).toEqual(await coloursKept(c, note));
    expect(await coloursKept(a, note)).toContain("3001");
    await expectSame(a, c, "after the exchanges");
  }, 600_000);

  // a top-level note that changes space writes its `parent` and `sort` beside their heads (sync_stamp_put_beside)
  it("moving a note made again to another space keeps the first generation's move in the rescue", async () => {
    const [a, b] = await threePeers(open) as unknown as [Peer, Peer, Peer];
    const note = randomUUID(), folder = randomUUID();
    await onNode(a.node, make(a, folder, "Folder"));
    await onNode(a.node, make(a, note, "N"));
    const other = await onNode(a.node, async () => ((await a.call("POST", "/api/spaces", { name: "Other" })) as { id: string }).id);
    await exchange(a, b);
    await onNode(b.node, () => b.call("PATCH", `/api/nodes/${note}`, { parent_id: folder }));
    await onNode(a.node, trash(a, note));
    await onNode(a.node, purge(a, note));
    await onNode(a.node, make(a, note, "N again"));
    await exchange(a, b);
    await exchange(b, a);
    const firstParent = (p: Peer) => onNode(p.node, async () => (await q<{ v: string | null }>(
      `SELECT kept_value ->> 'text' AS v FROM sync_stamps WHERE workspace_id = $1 AND table_name = 'content_nodes' AND row_key = $2 AND field = 'parent' AND gen = 1
       UNION ALL SELECT value FROM sync_stamp_heads WHERE workspace_id = $1 AND table_name = 'content_nodes' AND row_key = $2 AND field = 'parent' AND gen = 1`, [p.ws, note])).rows.map((r) => r.v));
    expect(await firstParent(a), "A holds B's move as the first generation's").toEqual([folder]);
    await onNode(a.node, async () => {
      const preview = (await a.call("GET", `/api/spaces/move-preview?node=${note}&to=${other}`)) as { membership_epoch: string };
      await a.call("POST", "/api/spaces/move", { node_id: note, to_space_id: other, membership_epoch: preview.membership_epoch });
    });
    expect(await firstParent(a), "after the move to another space").toEqual([folder]);
    await exchange(a, b);
    await exchange(b, a);
    expect(await firstParent(b)).toEqual([folder]);
    expect(await onNode(a.node, async () => (await rescuesOfDeadNotes(a.ws, [note])).length)).toBe(await onNode(b.node, async () => (await rescuesOfDeadNotes(b.ws, [note])).length));
    await assertCanonicalStores([a, b], { label: "kept beside a move" });
    await expectSame(a, b, "after the move to another space");
  }, 600_000);

  // a value a removal had seen does not come back with the note made again by a node that saw neither
  it("a value removed by a node that had seen it stays gone when a third, which saw neither, deletes the note for good and makes it again", async () => {
    const [a, b, c] = await threePeers(open) as unknown as [Peer, Peer, Peer];
    const note = randomUUID();
    await onNode(a.node, make(a, note, "N"));
    await exchange(a, b);
    await exchange(a, c);
    const l = await Lockstep.start([a, b, c]);
    await step(l, a, set(a, note, "3001"));
    await l.exchange(a, c);
    await step(l, c, unset(c, note));
    await step(l, b, trash(b, note));
    await step(l, b, purge(b, note));
    await step(l, b, make(b, note, "N again"));
    await settle(l, [a, b, c]);
    expect(await coloursKept(a, note)).toEqual([]);
  }, 600_000);
});
