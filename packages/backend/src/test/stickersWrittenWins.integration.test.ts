// A sticker's name, set, favourite and deleted state: a value a person wrote beats one that only came with a create (spine/stampedMerge/unit.ts `written-wins`).
// The case: the same library file imported on two devices makes the same sticker ids. A imports and then changes the sticker; B, offline, imports the file later.
// Three real databases that joined from one snapshot; every write goes through services/stickers.ts (the real create with a given id), every exchange by bundle.
import { afterEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { q } from "../db.js";
import { changeSticker, deleteSticker, purgeSticker, saveSticker } from "../services/stickers.js";
import { RealNode, onNode } from "./helpers/distSim/realNode.js";
import { buildSourceWorld, capture, fillFrom, openNode } from "./helpers/stampedWorld.js";
import { admit, bundleFor, exchange, expectSame, peerOf, resendAll, take, withClockAhead, type Peer } from "./helpers/stampedBundleWorld.js";
import { isTestDatabase } from "./helpers/testDatabase.js";

let ownWorkspace = "";
vi.mock("../db.js", async (original) => {
  const real = await original<typeof import("../db.js")>();
  return { ...real, getWorkspaceId: async () => ownWorkspace || real.getWorkspaceId() };
});

const open: RealNode[] = [];
afterEach(async () => { for (const n of open.splice(0)) await n.close().catch(() => undefined); });

/** Three nodes holding one workspace: B and C joined from A's snapshot. */
async function trio(): Promise<{ a: Peer; b: Peer; c: Peer }> {
  const nodes = [await openNode("a"), await openNode("b"), await openNode("c")] as const;
  open.push(...nodes);
  ownWorkspace = "";
  const world = await buildSourceWorld(nodes[0]);
  ownWorkspace = world.ws;
  const snapshot = await capture(nodes[0], world, 1_000_000);
  await fillFrom(nodes[1], world, snapshot);
  await fillFrom(nodes[2], world, snapshot);
  const [a, b, c] = [peerOf("A", nodes[0], world), peerOf("B", nodes[1], world), peerOf("C", nodes[2], world)];
  for (const x of [a, b, c]) for (const y of [a, b, c]) if (x !== y) await admit(x, y);
  return { a, b, c };
}

/** What an import does: the product's create, with the id the file gives. */
const importOn = (p: Peer, id: string) => onNode(p.node, () => saveSticker(p.owner,
  { id, name: "from file", set_name: "library", content: { v: 1, box: { w: 20, h: 10 }, ink: { strokes: [{ id: "s1", points: [[0, 0], [20, 10]], color: "#15130d", size: 4, toolId: "pen" }], shapes: [] }, texts: [], images: [] } }));
/** B's import is later than everything A wrote, whatever the clock's resolution. */
const importLater = (p: Peer, id: string) => withClockAhead(60_000, () => importOn(p, id));

type Shown = { name: string; set_name: string; favourite: boolean; deleted: boolean };
const stickerOn = (p: Peer, id: string) => onNode(p.node, async () => (await q<Shown>(
  `SELECT name, set_name, favourite, deleted_at IS NOT NULL AS deleted FROM stickers WHERE id = $1`, [id])).rows[0]);
const IMPORTED: Shown = { name: "from file", set_name: "library", favourite: false, deleted: false };

/** A and B exchange both ways, then C takes and gives, until all three hold the same; a further round and a full resend store nothing. */
async function settle(peers: Peer[], label: string): Promise<void> {
  for (let round = 0; round < 2; round++) for (const from of peers) for (const to of peers) if (from !== to) await exchange(from, to);
  const [first, ...rest] = peers;
  for (const other of rest) {
    await expectSame(first!, other, label);
    expect((await exchange(other, first!)).stored, `${label}: one more round`).toBe(0);
    expect((await resendAll(first!, other)).stored, `${label}: a full resend`).toBe(0);
  }
}

const EDITS: Array<[string, (p: Peer, id: string) => Promise<unknown>, Partial<Shown>]> = [
  ["renames", (p, id) => onNode(p.node, () => changeSticker(p.owner, id, { name: "my name" })), { name: "my name" }],
  ["moves to a set", (p, id) => onNode(p.node, () => changeSticker(p.owner, id, { set_name: "my set" })), { set_name: "my set" }],
  ["favourites", (p, id) => onNode(p.node, () => changeSticker(p.owner, id, { favourite: true })), { favourite: true }],
  ["deletes", (p, id) => onNode(p.node, () => deleteSticker(p.owner, id)), { deleted: true }],
];

describe.skipIf(!isTestDatabase())("a sticker field a person wrote beats one that only came with a later create", () => {
  for (const [what, edit, expected] of EDITS) {
    for (const first of ["A", "B"] as const) {
      it(`A imports then ${what}, B imports later offline: all three end with A's value (${first} sends first)`, async () => {
        const { a, b, c } = await trio();
        const id = randomUUID();
        await importOn(a, id);
        await edit(a, id);
        await importLater(b, id);
        await settle(first === "A" ? [a, b, c] : [b, a, c], `${what}, ${first} first`);
        for (const p of [a, b, c]) expect(await stickerOn(p, id), p.name).toEqual({ ...IMPORTED, ...expected });
      }, 600_000);
    }
  }

  it("a whole bundle sent twice changes nothing the second time", async () => {
    const { a, b } = await trio();
    const id = randomUUID();
    await importOn(a, id);
    for (const [, edit] of EDITS) await edit(a, id);
    await importLater(b, id);
    for (const [from, to] of [[a, b], [b, a]] as const) {
      const bundle = await bundleFor(from, to);
      await take(to, bundle);
      expect((await take(to, bundle)).stored, `${to.name} takes it again`).toBe(0);
    }
    const all = { name: "my name", set_name: "my set", favourite: true, deleted: true };
    expect(await stickerOn(a, id)).toEqual(all);
    expect(await stickerOn(b, id)).toEqual(all);
    await expectSame(a, b, "after the bundles sent twice");
  }, 600_000);

  for (const later of ["A", "B"] as const) {
    it(`both wrote the same field: the later write wins, as before (${later} writes later)`, async () => {
      const { a, b, c } = await trio();
      const id = randomUUID();
      await importOn(a, id);
      await importOn(b, id);
      const [x, y] = later === "B" ? [a, b] : [b, a];
      await onNode(x.node, () => changeSticker(x.owner, id, { name: "earlier" }));
      await withClockAhead(60_000, () => onNode(y.node, () => changeSticker(y.owner, id, { name: "later" })));
      await settle([a, b, c], "both wrote");
      for (const p of [a, b, c]) expect(await stickerOn(p, id), p.name).toEqual({ ...IMPORTED, name: "later" });
    }, 600_000);
  }

  for (const order of ["the import first", "the purge first"] as const) {
    it(`A deletes it for good, B imports later: it stays gone, also on a node that had A's rename (C takes ${order})`, async () => {
      const { a, b, c } = await trio();
      const id = randomUUID();
      await importOn(a, id);
      await EDITS[0]![1](a, id);
      await exchange(a, c);
      await onNode(a.node, async () => { await deleteSticker(a.owner, id); await purgeSticker(a.owner, id); });
      await importLater(b, id);
      if (order === "the import first") { await exchange(b, c); await exchange(a, c); }
      else { await exchange(a, c); await exchange(b, c); }
      await settle([a, b, c], `purge, ${order}`);
      for (const p of [a, b, c]) expect(await stickerOn(p, id), p.name).toBeUndefined();
    }, 600_000);
  }
});
