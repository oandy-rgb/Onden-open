// Issue #2548: a write of a row that hangs on a note (a value on it, a card's position) that the node deleting the note for good had NOT held is that note's
// rescue (store.ts: a hanging row is a set of fields of its note, each judged alone; a delete ends only what it held, life.ts isEnded). The database dropped it
// in two shapes, each written out here as its shortest history and compared with the model after every step (helpers/stampedDbVsModel.ts):
//   1. the delete held the row's `*` (its being there), not a later write of another unit (rows.ts mergeRow kept nothing of a row whose every `*` was ended);
//      found by the exhaustive stepwise comparison (stampedDbVsModelExhaustive, length 4, history 873) and seeds 105080, 100210;
//   2. the row was removed, and a write made beside that removal (not seen by it) was dropped on the node that removed it (dbRows.ts storeTable kept only the
//      `*` of a removed hanging row); seed 105059.
// And the other side of shape 1 (stampedSawThreeNodes seeds 468000, 468021): a delete that held the row's REMOVAL held each unit the removal held (the core's removal
// is a removal of every unit), so a node that kept the row's units as its rescue ends them when that delete arrives (dbRows.ts holdWhatHangsOnOwnPurge).
// And shape 2's other half (stepwise seed 71150): a removed row keeps the values of a creation the removal had not held on every node alike, also on a node that
// held that creation only as the row's columns (rows.ts mergeRow `leftOver` derived no creation value for a hanging row, so B and A dropped B's value and C kept
// it: a full resend from C stored it again).
// The product's list (「最近刪除」, dbDismiss.ts rescuesOfDeadNotes) is checked at the end, on every node.
import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { RealNode, onNode } from "./helpers/distSim/realNode.js";
import { resendAll, threePeers, type Peer } from "./helpers/stampedBundleWorld.js";
import { Lockstep } from "./helpers/stampedDbVsModel.js";
import { rescuesOfDeadNotes } from "../spine/stampedMerge/index.js";

const isTestDb = /_test\b/.test(process.env.DATABASE_URL ?? "");
const open: RealNode[] = [];
afterEach(async () => { for (const n of open.splice(0)) await n.close().catch(() => undefined); });

/** Three nodes and their models, and one note made on A that the history is about. */
async function start(): Promise<{ l: Lockstep; peers: Peer[]; note: string }> {
  const peers = await threePeers(open);
  const l = await Lockstep.start(peers);
  const note = randomUUID();
  l.scope.focus = note;
  const a = peers[0]!;
  await l.local(a, () => onNode(a.node, async () => { await a.call("POST", "/api/nodes", { id: note, title: "one note", markdown: "shared", space_id: a.space }); return `A: create "one note"`; }));
  return { l, peers, note };
}
const setValue = (l: Lockstep, p: Peer, note: string, v: string) => l.local(p, () => onNode(p.node, async () => {
  await p.call("PUT", `/api/nodes/${note}/attributes/status`, { value: v });
  return `${p.name}: status = "${v}"`;
}));
const removeValue = (l: Lockstep, p: Peer, note: string) => l.local(p, () => onNode(p.node, async () => {
  await p.call("DELETE", `/api/nodes/${note}/attributes/status`);
  return `${p.name}: remove status`;
}));
const purge = (l: Lockstep, p: Peer, note: string) => l.local(p, () => onNode(p.node, async () => {
  await p.call("DELETE", `/api/nodes/${note}`);
  const plan = (await p.call("GET", `/api/nodes/${note}/purge-preview`)) as { ids: string[] };
  await p.call("POST", `/api/nodes/${note}/purge`, { expected_ids: plan.ids });
  return `${p.name}: purge "one note"`;
}));
/** Every pair, both ways, until everyone holds everything (compared after each). */
async function settle(l: Lockstep, peers: readonly Peer[]): Promise<void> {
  for (const x of peers) for (const y of peers) if (x !== y) await l.exchange(x, y);
}
/** What the product's list says of the rows that hung on `note` on `p`: table, unit and value of each write. */
async function hangingListed(p: Peer, note: string): Promise<string[]> {
  const [r] = await onNode(p.node, () => rescuesOfDeadNotes(p.ws, [note]));
  return (r?.hanging ?? []).flatMap((h) => h.writes.map((w) => `${h.table} ${w.field} ${JSON.stringify(w.cell.value)}`));
}

describe.skipIf(!isTestDb)("a write of a row hanging on a note that the permanent delete had not held is on the rescue list (issue #2548)", () => {
  it("shape 1: A value, A → B, A value again, B purges, A → B: B lists A's second value, as the model does", async () => {
    const { l, peers, note } = await start();
    const [a, b] = peers as [Peer, Peer];
    await l.exchange(a, b);
    await setValue(l, a, note, "first");
    await l.exchange(a, b);
    await setValue(l, a, note, "second");
    await purge(l, b, note);
    await l.exchange(a, b);
    await settle(l, peers);
    // not the value row's being there (its `*`), which B's delete had held
    for (const p of peers) expect(await hangingListed(p, note), `${p.name}: the rows that hung on the note`).toEqual([`node_attributes value "second"`]);
  }, 180_000);

  it("shape 2: A value, A → B, A → C, A removes it, C value again, C → A, B purges, A → B: B lists C's value, as the model does", async () => {
    const { l, peers, note } = await start();
    const [a, b, c] = peers as [Peer, Peer, Peer];
    await setValue(l, a, note, "first");
    await l.exchange(a, b);
    await l.exchange(a, c);
    await removeValue(l, a, note);
    // beside A's removal, not having seen it: the removal did not hold it, so A keeps it (not shown: the row is not there) and passes it on
    await setValue(l, c, note, "second");
    await l.exchange(c, a);
    await purge(l, b, note);
    await l.exchange(a, b);
    await settle(l, peers);
    for (const p of peers) expect(await hangingListed(p, note), `${p.name}: the rows that hung on the note`).toEqual([`node_attributes value "second"`]);
  }, 180_000);

  it("shape 3: A → B, B purges, A value, A → B, A removes it, A purges, A → B: B lists nothing, as the model does (A's purge held the value through its removal)", async () => {
    const { l, peers, note } = await start();
    const [a, b] = peers as [Peer, Peer];
    await l.exchange(a, b);
    await purge(l, b, note);
    // made beside B's delete: B keeps it as the note's rescue
    await setValue(l, a, note, "first");
    await l.exchange(a, b);
    // A removes it (the removal's `seen` holds each unit of it), then deletes the note for good: its delete held the value through that removal
    await removeValue(l, a, note);
    await purge(l, a, note);
    await l.exchange(a, b);
    await settle(l, peers);
    for (const p of peers) expect(await hangingListed(p, note), `${p.name}: the rows that hung on the note`).toEqual([]);
  }, 180_000);

  it("shape 4: B value, A value, B → C, A → C, A removes it, A → B, B → A, A → C: every node keeps B's value alike, a full resend stores nothing", async () => {
    const { l, peers, note } = await start();
    const [a, b, c] = peers as [Peer, Peer, Peer];
    await settle(l, peers);
    // two creations of the same row, neither having seen the other; C holds both (B's value a head beside A's), then A removes the row having seen only its own
    await setValue(l, b, note, "from B");
    await setValue(l, a, note, "from A");
    await l.exchange(b, c);
    await l.exchange(a, c);
    await removeValue(l, a, note);
    // B takes A's creation and removal together, holding its own creation as the row's columns; A takes B's creation after its removal
    await l.exchange(a, b);
    await l.exchange(b, a);
    await l.exchange(a, c);
    await settle(l, peers);
    // the removal had not held B's creation: its value stays on every node (not shown, the row is not there), so sending everything again stores nothing
    for (const x of peers) for (const y of peers) if (x !== y) expect((await resendAll(x, y)).stored, `${x.name} → ${y.name}, everything again`).toBe(0);
  }, 180_000);

  // the other half of the same rule: what a removal or a delete HELD goes. B's value, made beside A's removal, reaches A before A deletes the note for good, so
  // A's delete held it: nothing is listed anywhere (red when only rows.ts was changed and a removed row still kept nothing of its units on A)
  it("control: A value, A → B, A removes it, B value again, B → A, A purges, A → B: the purge held B's value, nothing is listed, as in the model", async () => {
    const { l, peers, note } = await start();
    const [a, b] = peers as [Peer, Peer];
    await setValue(l, a, note, "first");
    await l.exchange(a, b);
    await removeValue(l, a, note);
    await setValue(l, b, note, "second");
    await l.exchange(b, a);
    await purge(l, a, note);
    await l.exchange(a, b);
    await settle(l, peers);
    for (const p of peers) expect(await hangingListed(p, note), `${p.name}: the rows that hung on the note`).toEqual([]);
  }, 180_000);
});
