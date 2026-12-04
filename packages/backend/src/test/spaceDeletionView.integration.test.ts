// The view of a space's deletion on two devices and on the phone's mirror (own-node transport batch 7, items 26 and 27; migration 247; README of
// spine/stampedMerge 「空間的刪除：寫下的與顯示的」). Every write is made through the product's routes; the mirror is what /api/sync and /api/spaces tell a client of a
// node (the phone reloads its spaces when the membership epoch moves: frontend lib/spaces.ts noteMembershipEpoch), and what the trash lists.
//   27  A trashes a note in S3 while B deletes S3 (empty on B): after the exchange S3 is shown on both, the note is in the trash where the owner can open it, and
//       deleting it for good there lets the deletion take effect, on that device and, by the exchange, on the other.
//   26  a write here that takes the last note out of a space the view kept (a move, a delete for good) shows the space deleted at once and moves the epoch.
// SAFETY: databases made from the migrated template (PGlite, or new databases on a `_test` server); nothing shared is touched.
import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { q } from "../db.js";
import { recentlyDeleted } from "../services/history/activity.js";
import { buildSyncDelta } from "../services/sync/index.js";
import { onNode } from "./helpers/distSim/realNode.js";
import { buildSourceWorld, capture, fillFrom, openNode } from "./helpers/stampedWorld.js";
import { admit, bundleFor, expectSame, peerOf, resendAll, take, type Peer } from "./helpers/stampedBundleWorld.js";

const isTestDb = /_test\b/.test(process.env.DATABASE_URL ?? "");

const note = (p: Peer, title: string): Promise<string> =>
  p.call("POST", "/api/nodes", { id: randomUUID(), title, markdown: title, space_id: p.space }).then((r: { id: string }) => r.id);
const newSpace = (p: Peer, name: string): Promise<string> => p.call("POST", "/api/spaces", { name: `${name} ${randomUUID().slice(0, 4)}` }).then((r: { id: string }) => r.id);
const moveToSpace = async (p: Peer, node: string, to: string) => {
  const preview = await p.call("GET", `/api/spaces/move-preview?node=${node}&to=${to}`);
  await p.call("POST", "/api/spaces/move", { node_id: node, to_space_id: to, membership_epoch: preview.membership_epoch });
};
const purge = async (p: Peer, id: string) => {
  const plan = (await p.call("GET", `/api/nodes/${id}/purge-preview`)) as { ids: string[] };
  await p.call("POST", `/api/nodes/${id}/purge`, { expected_ids: plan.ids });
};

/** Exchange both ways until neither stores anything; nothing may be refused. */
async function settle(x: Peer, y: Peer): Promise<void> {
  for (let round = 0; round < 6; round++) {
    let stored = 0;
    for (const [from, to] of [[x, y], [y, x]] as const) stored += (await take(to, await bundleFor(from, to))).stored;
    if (stored === 0) return;
  }
  throw new Error("the exchange did not settle");
}

/** What a client of `p` sees of space `space` and note `n`: the space among its spaces, the note in the trash, the epoch it reloads its spaces on. */
const mirror = (p: Peer, space: string, n: string) => onNode(p.node, async () => ({
  spaceListed: ((await p.call("GET", "/api/spaces")) as { spaces: { id: string }[] }).spaces.some((s) => s.id === space),
  inTrash: (await recentlyDeleted(p.owner, p.ws, { days: 30 })).notes.some((x: { id: string }) => x.id === n),
  epoch: Number((await buildSyncDelta(p.owner, p.ws, { since: 0, known: [] })).membership_epoch),
}));
const written = (p: Peer, space: string) => onNode(p.node, async () =>
  (await q<{ w: boolean; shown: boolean }>(`SELECT written_deleted_at IS NOT NULL AS w, deleted_at IS NOT NULL AS shown FROM spaces WHERE id = $1`, [space])).rows[0]!);

async function pair(setup: (a: Peer) => Promise<Record<string, string>>) {
  const [na, nb] = [await openNode("a"), await openNode("b")];
  const world = await buildSourceWorld(na);
  const a = peerOf("A", na, world);
  const ids = await onNode(na, () => setup(a));
  await fillFrom(nb, world, await capture(na, world, 12_000));
  const b = peerOf("B", nb, world);
  await admit(a, b);
  return { a, b, ids, nodes: [na, nb] };
}

describe.skipIf(!isTestDb)("the view of a space's deletion, on two devices and the mirror (batch 7, items 26 and 27)", () => {
  it("27: a note trashed in S3 by A while B deletes S3 keeps S3 shown on both; the owner finds it in the trash, and deleting it for good there lets the deletion take effect on both", async () => {
    const { a, b, ids, nodes } = await pair(async (p) => ({ n: await note(p, "N"), S3: await newSpace(p, "S3") }));
    try {
      await onNode(a.node, async () => { await moveToSpace(a, ids.n!, ids.S3!); await a.call("DELETE", `/api/nodes/${ids.n}`); });
      await onNode(b.node, () => b.call("DELETE", `/api/spaces/${ids.S3}`)); // S3 is empty on B: no confirmation needed
      await settle(a, b);
      await expectSame(a, b);
      for (const p of [a, b]) {
        expect(await written(p, ids.S3!), `${p.name}: the deletion stays written, the space is shown`).toEqual({ w: true, shown: false });
        const seen = await mirror(p, ids.S3!, ids.n!);
        expect({ spaceListed: seen.spaceListed, inTrash: seen.inTrash }, `${p.name}: the mirror lists S3 and finds N in the trash`).toEqual({ spaceListed: true, inTrash: true });
      }
      // on B the owner deletes N for good from the trash: S3 holds no note now, so its deletion takes effect at once on B, and the epoch moves (the mirror reloads)
      const before = await mirror(b, ids.S3!, ids.n!);
      await onNode(b.node, () => purge(b, ids.n!));
      const after = await mirror(b, ids.S3!, ids.n!);
      expect(await written(b, ids.S3!)).toEqual({ w: true, shown: true });
      expect({ spaceListed: after.spaceListed, inTrash: after.inTrash }).toEqual({ spaceListed: false, inTrash: false });
      expect(after.epoch, "B: the epoch moved with the view").toBeGreaterThan(before.epoch);
      // and on A by the exchange (the merge works the view out, and moves A's epoch)
      const beforeA = await mirror(a, ids.S3!, ids.n!);
      await settle(a, b);
      const afterA = await mirror(a, ids.S3!, ids.n!);
      expect(await written(a, ids.S3!)).toEqual({ w: true, shown: true });
      expect({ spaceListed: afterA.spaceListed, inTrash: afterA.inTrash }).toEqual({ spaceListed: false, inTrash: false });
      expect(afterA.epoch).toBeGreaterThan(beforeA.epoch);
      await expectSame(a, b);
      for (const [x, y] of [[a, b], [b, a]] as const) expect((await resendAll(x, y)).stored).toBe(0);
    } finally { for (const n of nodes) await n.close().catch(() => undefined); }
  }, 300_000);

  it("27: the note in the trash of the kept space can be restored too: it is live in S3 again, and S3 stays shown", async () => {
    const { a, b, ids, nodes } = await pair(async (p) => ({ n: await note(p, "N"), S3: await newSpace(p, "S3") }));
    try {
      await onNode(a.node, async () => { await moveToSpace(a, ids.n!, ids.S3!); await a.call("DELETE", `/api/nodes/${ids.n}`); });
      await onNode(b.node, () => b.call("DELETE", `/api/spaces/${ids.S3}`));
      await settle(a, b);
      await onNode(b.node, () => b.call("POST", `/api/nodes/${ids.n}/undelete`, {}));
      const live = await onNode(b.node, async () => (await q<{ live: boolean; space: string }>(`SELECT deleted_at IS NULL AS live, space_id::text AS space FROM content_nodes WHERE id = $1`, [ids.n])).rows[0]);
      expect(live).toEqual({ live: true, space: ids.S3 });
      expect(await written(b, ids.S3!)).toEqual({ w: true, shown: false });
      await settle(a, b);
      await expectSame(a, b);
    } finally { for (const n of nodes) await n.close().catch(() => undefined); }
  }, 300_000);

  it("26: in a space the view kept, trashing the last note keeps it shown; deleting it for good, or moving the last note out, shows it deleted at once and moves the epoch", async () => {
    const { a, b, ids, nodes } = await pair(async (p) => ({ n: await note(p, "N"), m: await note(p, "M"), S3: await newSpace(p, "S3") }));
    try {
      // A moves N and M into S3, B deletes S3 without having seen them: S3 is kept on both
      await onNode(a.node, async () => { await moveToSpace(a, ids.n!, ids.S3!); await moveToSpace(a, ids.m!, ids.S3!); });
      await onNode(b.node, () => b.call("DELETE", `/api/spaces/${ids.S3}`));
      await settle(a, b);
      for (const p of [a, b]) expect(await written(p, ids.S3!), p.name).toEqual({ w: true, shown: false });
      // on A: M goes to the trash (still in S3: the space stays shown, nothing for the mirror to reload)
      const e0 = (await mirror(a, ids.S3!, ids.m!)).epoch;
      await onNode(a.node, () => a.call("DELETE", `/api/nodes/${ids.m}`));
      expect(await written(a, ids.S3!)).toEqual({ w: true, shown: false });
      expect((await mirror(a, ids.S3!, ids.m!)).epoch).toBe(e0);
      // on A: N moves out; M (in the trash) still keeps S3 shown
      await onNode(a.node, () => moveToSpace(a, ids.n!, a.space));
      expect(await written(a, ids.S3!)).toEqual({ w: true, shown: false });
      // on A: M is deleted for good (a DELETE): S3 holds no note, its deletion takes effect at once, and the epoch moves
      const e1 = (await mirror(a, ids.S3!, ids.m!)).epoch;
      await onNode(a.node, () => purge(a, ids.m!));
      expect(await written(a, ids.S3!)).toEqual({ w: true, shown: true });
      const seen = await mirror(a, ids.S3!, ids.m!);
      expect(seen.spaceListed).toBe(false);
      expect(seen.epoch, "the mirror is told to reload its spaces").toBeGreaterThan(e1);
      await settle(a, b);
      expect(await written(b, ids.S3!)).toEqual({ w: true, shown: true });
      await expectSame(a, b);
    } finally { for (const n of nodes) await n.close().catch(() => undefined); }
  }, 300_000);

  it("26: moving the last live note out of a kept space (an UPDATE) moves the epoch with the view", async () => {
    const { a, b, ids, nodes } = await pair(async (p) => ({ n: await note(p, "N"), S3: await newSpace(p, "S3") }));
    try {
      await onNode(a.node, () => moveToSpace(a, ids.n!, ids.S3!));
      await onNode(b.node, () => b.call("DELETE", `/api/spaces/${ids.S3}`));
      await settle(a, b);
      const e0 = (await mirror(a, ids.S3!, ids.n!)).epoch;
      await onNode(a.node, () => moveToSpace(a, ids.n!, a.space));
      expect(await written(a, ids.S3!)).toEqual({ w: true, shown: true });
      const seen = await mirror(a, ids.S3!, ids.n!);
      expect(seen.spaceListed).toBe(false);
      // the move itself moves the epoch once (moveToSpace affects membership); the view moves it again
      expect(seen.epoch - e0, "the view's change moved the epoch on top of the move's own").toBe(2);
      await settle(a, b);
      await expectSame(a, b);
    } finally { for (const n of nodes) await n.close().catch(() => undefined); }
  }, 300_000);
});
