// Issue #2633: a note's `touched` (migration 295, later-wins on its own) that the node deleting the note for good had NOT held is that note's rescue, as any write
// the delete had not held (store.ts `rescue`; life.ts isEnded: a delete ends only what it held). The model's store keeps every head and the rule only SHOWS the later
// (store.ts header); the database kept only the later one, so a node that held both touches dropped the earlier, and once a delete that held only the later one
// ended it there was nothing left to pass on: the rescue depended on which way the touch travelled (nightly seeds 439076, 81092). Each history is compared with the
// model after every step (helpers/stampedDbVsModel.ts). The loser now kept is no conflict: no list shows it, and a system write beside it is not refused.
import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { q } from "../db.js";
import { mutate } from "../spine/mutate.js";
import { conflictedNotes } from "../spine/noteConflicts.js";
import { systemActorFor } from "../spine/systemJobs.js";
import { rescuesOfDeadNotes } from "../spine/stampedMerge/index.js";
import { RealNode, onNode } from "./helpers/distSim/realNode.js";
import { threePeers, writeAsOwner, type Peer } from "./helpers/stampedBundleWorld.js";
import { Lockstep } from "./helpers/stampedDbVsModel.js";

const isTestDb = /_test\b/.test(process.env.DATABASE_URL ?? "");
const open: RealNode[] = [];
afterEach(async () => { for (const n of open.splice(0)) await n.close().catch(() => undefined); });

/** Three nodes and their models, and one note made on A that every node holds. */
async function start(): Promise<{ l: Lockstep; peers: [Peer, Peer, Peer]; note: string }> {
  const peers = await threePeers(open);
  const l = await Lockstep.start(peers);
  const note = randomUUID();
  l.scope.focus = note;
  const [a, b, c] = peers as [Peer, Peer, Peer];
  await l.local(a, () => onNode(a.node, async () => { await a.call("POST", "/api/nodes", { id: note, title: "one note", markdown: "shared", space_id: a.space }); return `A: create "one note"`; }));
  await l.exchange(a, b);
  await l.exchange(a, c);
  return { l, peers: [a, b, c], note };
}
// the statement the generator's `touch` runs (stampedBundleWorld.ts writeFor): a board's card moved, a canvas saved with no title
const TOUCH = `UPDATE content_nodes SET updated_at = now() WHERE id = $1 AND workspace_id = $2`;
const touch = (l: Lockstep, p: Peer, note: string) => l.local(p, () => onNode(p.node, async () => { await writeAsOwner(p, TOUCH, [note, p.ws]); return `${p.name}: touch "one note"`; }));
const purge = (l: Lockstep, p: Peer, note: string) => l.local(p, () => onNode(p.node, async () => {
  await p.call("DELETE", `/api/nodes/${note}`);
  const plan = (await p.call("GET", `/api/nodes/${note}/purge-preview`)) as { ids: string[] };
  await p.call("POST", `/api/nodes/${note}/purge`, { expected_ids: plan.ids });
  return `${p.name}: purge "one note"`;
}));
/** The units of the product's rescue list of `note` on `p` (「最近刪除」, dbDismiss.ts rescuesOfDeadNotes). */
const listed = async (p: Peer, note: string) => ((await onNode(p.node, () => rescuesOfDeadNotes(p.ws, [note])))[0]?.writes ?? []).map((w) => w.field);
const touchedHeads = (p: Peer, note: string) => onNode(p.node, async () =>
  (await q(`SELECT 1 FROM sync_stamp_heads WHERE workspace_id = $1 AND table_name = 'content_nodes' AND row_key = $2 AND field = 'touched'`, [p.ws, note])).rows.length);

describe.skipIf(!isTestDb)("a touch the permanent delete had not held is on the rescue list (issue #2633)", () => {
  it("B touches, C touches later, B → A, C → A, C purges, A → C: C lists B's touch, as the model does (seed 439076)", async () => {
    const { l, peers, note } = await start();
    const [a, b, c] = peers;
    // two touches neither saw: A shows C's, the later, and keeps B's beside it; C's delete holds only its own
    await touch(l, b, note);
    await touch(l, c, note);
    await l.exchange(b, a);
    await l.exchange(c, a);
    await purge(l, c, note);
    await l.exchange(a, c);
    expect(await listed(c, note), "C's rescue list").toEqual(["touched"]);
    for (const x of peers) for (const y of peers) if (x !== y) await l.exchange(x, y);
  }, 180_000);

  it("A touches, B touches later, B → C, C purges, A → C: C lists A's touch, and every node ends alike (seed 81092)", async () => {
    const { l, peers, note } = await start();
    const [a, b, c] = peers;
    await touch(l, a, note);
    await touch(l, b, note);
    await l.exchange(b, c);
    await purge(l, c, note);
    await l.exchange(a, c);
    expect(await listed(c, note), "C's rescue list").toEqual(["touched"]);
    for (const x of peers) for (const y of peers) if (x !== y) await l.exchange(x, y);
  }, 180_000);

  // the other side of the rule: what a delete HELD goes. A holds both touches when it deletes the note for good, so its delete held the earlier one too
  it("control: B touches, C touches later, B → A, C → A, A purges: A's delete held both touches, nothing is listed anywhere", async () => {
    const { l, peers, note } = await start();
    const [a, b, c] = peers;
    await touch(l, b, note);
    await touch(l, c, note);
    await l.exchange(b, a);
    await l.exchange(c, a);
    await purge(l, a, note);
    for (const x of peers) for (const y of peers) if (x !== y) await l.exchange(x, y);
    for (const p of peers) expect(await listed(p, note), `${p.name}'s rescue list`).toEqual([]);
  }, 180_000);

  it("the earlier touch kept beside the later is no conflict: the note is not listed as one, and a system write's touch is taken and has seen both", async () => {
    const { l, peers, note } = await start();
    const [a, b, c] = peers;
    await touch(l, b, note);
    await touch(l, c, note);
    await l.exchange(b, a);
    await l.exchange(c, a);
    expect(await touchedHeads(a, note), "A keeps B's touch beside C's").toBe(1);
    expect(await onNode(a.node, () => conflictedNotes(a.ws, [note])), "no conflict to choose between").toEqual(new Map());
    await l.local(a, () => onNode(a.node, async () => {
      await mutate({ actor: systemActorFor("task-scheduler"), workspaceId: a.ws, authority: { kind: "system" }, event: { type: "TASK_OCCURRENCE_MISSED", targetType: "node", targetId: note },
        apply: async () => { await q(TOUCH, [note, a.ws]); } });
      return `A: a system job touches "one note"`;
    }));
    expect(await touchedHeads(a, note), "the system's touch had seen both").toBe(0);
    for (const x of peers) for (const y of peers) if (x !== y) await l.exchange(x, y);
  }, 180_000);
});
