// Three devices and no centre, exchanging change bundles only through a mailbox (docs/architecture/proposals/sealed-mailbox-plan-2026-12-24.md, batch 1).
// The engine is the real one (readChangeBundle, applyChangeBundle); the mailbox is a list in memory: nothing sealed, nothing computed by it.
// A device puts "what it holds beyond what it has put before" as one numbered pack, so what it received from another device goes out again with it (relay).
// Every device is made by joining A's snapshot, and every pair then admits each other (the plan's "照密封的裝置清單互相接納").
// "A different version" is a pack whose data shape number is changed by hand: no older or newer build runs here.
// SAFETY: databases made from the migrated template (PGlite, or new databases on a `_test` server); nothing shared is touched.
import { afterEach, describe, expect, it } from "vitest";
import { itFailsBecause } from "../../../../scripts/lib/expectedFailure.mjs";
import { readChangeBundle } from "../services/stampedBundle.js";
import { bundleOf, readHave, type Have } from "../spine/stampedBundle.js";
import type { ChangeBundle } from "../spine/snapshotSql.js";
import { SYNC_DATA_SHAPE_VERSION } from "../spine/syncDataShape.js";
import { q } from "../db.js";
import { onNode, type RealNode } from "./helpers/distSim/realNode.js";
import { inSeedOrder } from "./helpers/distSim/rng.js";
import { buildSourceWorld, capture, fillFrom, headsOfWorkspace, openNode } from "./helpers/stampedWorld.js";
import { admit, expectSame, makeRng, markWorld, peerOf, peerStateOf, take, writeFor, type Peer } from "./helpers/stampedBundleWorld.js";
import { fixedCase } from "./helpers/propsConfig.js";

const isTestDb = /_test\b/.test(process.env.DATABASE_URL ?? "");
const HAND = "a hand-written scenario";
const noNew = { weights: { title: 0, body: 0, move: 0, reorder: 0, trash: 0, undelete: 0, purge: 0, recreate: 0 } } as const;
/** Writes whose effect on another device is easy to see: new notes and titles. */
const PLAIN = { weights: { create: 1, title: 1, body: 1, move: 0, reorder: 0, trash: 0, undelete: 0, purge: 0, recreate: 0 } } as const;

type Pack = { from: Peer; n: number; bundle: ChangeBundle };
type Device = Peer & { put: Have; read: Set<Pack> };

/** The mailbox: it keeps packs and hands them out. It neither merges nor checks. */
class Mailbox {
  readonly packs: Pack[] = [];
  /** `from` puts what it holds beyond what it put before, as its next number. */
  async put(from: Device): Promise<Pack> {
    const bundle = await onNode(from.node, async () => bundleOf(JSON.parse(JSON.stringify(await readChangeBundle(from.owner, from.ws, from.put, { realign: [], to: null, before: null })))));
    from.put = bundle.upTo;
    const pack = { from, n: this.packs.filter((p) => p.from === from).length + 1, bundle };
    this.packs.push(pack);
    return pack;
  }
  unread(by: Device): Pack[] { return this.packs.filter((p) => p.from !== by && !by.read.has(p)); }
}

const refusal = async (p: Promise<unknown>) => p.then(() => null, (e: { code?: string }) => e.code ?? String(e));

async function open1(by: Device, pack: Pack): Promise<void> {
  await take(by, pack.bundle);
  by.read.add(pack);
}

/** The receiving rule under test: try every unread pack, in the given order; one that does not connect or cannot be read stays for later; go on while any was taken. */
async function drain(box: Mailbox, by: Device, order: (packs: Pack[]) => Pack[] = (p) => p): Promise<void> {
  for (let took = true; took;) {
    took = false;
    for (const pack of order(box.unread(by))) {
      const why = await refusal(open1(by, pack));
      if (why === null) took = true;
      else if (why !== "bundle_gap" && why !== "bundle_data_shape") throw new Error(`pack ${pack.from.name}#${pack.n} at ${by.name}: ${why}`);
    }
  }
}

const open: RealNode[] = [];
afterEach(async () => { for (const n of open.splice(0)) await n.close().catch(() => undefined); });

/** A holds the world and some notes; B and C join A by snapshot. `meet` false: only that star, as today (nobody admitted B and C to each other). */
async function cluster(seed: number, meet = true): Promise<{ a: Device; b: Device; c: Device; box: Mailbox }> {
  const [na, nb, nc] = [await openNode("a"), await openNode("b"), await openNode("c")];
  open.push(na, nb, nc);
  const world = await buildSourceWorld(na);
  const a = peerOf("A", na, world);
  await markWorld(a);
  await writeFor(a, makeRng(700 + seed), 8, noNew);
  const cap = await capture(na, world, 12_000);
  await fillFrom(nb, world, cap);
  await fillFrom(nc, world, cap);
  const b = peerOf("B", nb, world), c = peerOf("C", nc, world);
  await admit(a, b);
  await admit(a, c);
  if (meet) { await admit(b, c); await admit(c, b); }
  const device = async (p: Peer): Promise<Device> => Object.assign(p, { put: await onNode(p.node, () => readHave(p.ws)) as Have, read: new Set<Pack>() });
  return { a: await device(a), b: await device(b), c: await device(c), box: new Mailbox() };
}

const state = async (p: Peer) => JSON.stringify(await peerStateOf(p));

async function allSame(a: Device, b: Device, c: Device): Promise<void> {
  await expectSame(a, b, "A and B");
  await expectSame(a, c, "A and C");
}

describe.skipIf(!isTestDb)("sealed mailbox: three devices, no centre", () => {
  it("devices that only joined A refuse each other's packs until they admit each other", async () => {
    const { b, c, box } = await cluster(1, false);
    await writeFor(c, makeRng(fixedCase(701, HAND)), 3, PLAIN);
    const pack = await box.put(c);
    expect(await refusal(open1(b, pack))).toBe("bundle_unknown_sender");
    await admit(b, c);
    expect(await refusal(open1(b, pack))).toBeNull();
  }, 300_000);

  it("all three write, put and take in different orders, for two rounds: the same rows and stamps everywhere", async () => {
    const { a, b, c, box } = await cluster(2);
    const rng = makeRng(fixedCase(702, HAND));
    const shuffled = (packs: Pack[]) => inSeedOrder(packs, (p) => `${p.from.name}${p.n}`).map((p) => [rng.int(1_000_000), p] as const).sort((x, y) => x[0] - y[0]).map((x) => x[1]);
    for (let round = 0; round < 2; round++) {
      for (const d of [a, b, c]) await writeFor(d, rng, 12);
      for (const d of [b, c, a]) await box.put(d);
      // two more exchanges: a write made while taking a pack (a re-send, README of stampedMerge) travels in the next one
      for (let leg = 0; leg < 3; leg++) {
        for (const d of [a, b, c]) { await drain(box, d, shuffled); await box.put(d); }
      }
      for (const d of [a, b, c]) await drain(box, d, shuffled);
      await allSame(a, b, c);
    }
  }, 600_000);

  // Compared and counted: three devices that all dropped the same version would still agree.
  it("all three change one note's title and body before any of them has the others': each keeps every version that did not win, and its history", async () => {
    const { a, b, c, box } = await cluster(10);
    const note = await onNode(a.node, async () => (await a.call("POST", "/api/nodes", { title: "shared", markdown: "as made", space_id: a.space })).id as string);
    await box.put(a);
    await drain(box, b); await drain(box, c);
    for (const d of [a, b, c]) await onNode(d.node, () => d.call("PATCH", `/api/nodes/${note}`, { title: `${d.name}'s title`, markdown: `${d.name}'s body` }));
    for (const d of [a, b, c]) await box.put(d);
    for (const d of [a, b, c]) await drain(box, d);
    await allSame(a, b, c);
    for (const d of [a, b, c]) {
      const lost = (await onNode(d.node, () => headsOfWorkspace(null, d))).filter((h) => h.row_key === note && (h.field === "title" || h.field === "body")).map((h) => String(h.field));
      expect(lost.sort(), d.name).toEqual(["body", "body", "title", "title"]);
      // the text as made, and the three written on it
      const history = (await onNode(d.node, () => q(`SELECT 1 FROM note_versions WHERE note_id = $1 AND unit = 'body'`, [note]))).rows;
      expect(history.length, d.name).toBe(4);
    }
  }, 300_000);

  it("relay: A passes on what it read from C; B takes A's pack without having read C's, and C's own pack later changes nothing", async () => {
    const { a, b, c, box } = await cluster(3);
    await writeFor(c, makeRng(fixedCase(703, HAND)), 4, PLAIN);
    const fromC = await box.put(c);
    await open1(a, fromC);
    await writeFor(a, makeRng(fixedCase(704, HAND)), 4, PLAIN);
    const fromA = await box.put(a);
    expect(await refusal(open1(b, fromA))).toBeNull();
    await expectSame(a, b, "B has C's writes through A");
    const before = await state(b);
    expect(await refusal(open1(b, fromC))).toBeNull();
    expect(await state(b)).toBe(before);
  }, 300_000);

  it("relay counts as read: after C's first pack through A, B takes C's second straight from C", async () => {
    const { a, b, c, box } = await cluster(11);
    await writeFor(c, makeRng(fixedCase(714, HAND)), 4, PLAIN);
    await open1(a, await box.put(c));
    await writeFor(a, makeRng(fixedCase(715, HAND)), 4, PLAIN);
    await open1(b, await box.put(a));
    await writeFor(c, makeRng(fixedCase(716, HAND)), 4, PLAIN);
    expect(await refusal(open1(b, await box.put(c)))).toBeNull();
    await drain(box, a); await drain(box, c);
    await allSame(a, b, c);
  }, 300_000);

  it("out of order and a missing number: the later pack is refused whole, another device's packs still come in, and all is taken once the missing one arrives", async () => {
    const { a, b, c, box } = await cluster(4);
    await writeFor(a, makeRng(fixedCase(705, HAND)), 4, PLAIN);
    const first = await box.put(a);
    await writeFor(a, makeRng(fixedCase(706, HAND)), 4, PLAIN);
    const second = await box.put(a);
    const before = await state(b);
    expect(await refusal(open1(b, second))).toBe("bundle_gap");
    expect(await state(b)).toBe(before);
    await writeFor(c, makeRng(fixedCase(707, HAND)), 4, PLAIN);
    expect(await refusal(open1(b, await box.put(c)))).toBeNull();
    expect(await refusal(open1(b, first))).toBeNull();
    expect(await refusal(open1(b, second))).toBeNull();
    await drain(box, a); await drain(box, c);
    await allSame(a, b, c);
  }, 300_000);

  /** A mailbox that does not carry again what another device already put there: A counts C's pack as put once it has read it. */
  async function withoutRepeating(seed: number): Promise<{ b: Device; fromA: Pack; fromC: Pack }> {
    const { a, b, c, box } = await cluster(seed);
    await writeFor(c, makeRng(fixedCase(708, HAND)), 4, PLAIN);
    const fromC = await box.put(c);
    await open1(a, fromC);
    a.put = await onNode(a.node, () => readHave(a.ws)); // A has put nothing of its own yet, so this only marks C's as already there
    await writeFor(a, makeRng(fixedCase(709, HAND)), 4, PLAIN);
    return { b, fromA: await box.put(a), fromC };
  }

  it("if a device does not put again what is already in the mailbox, its pack is refused until the other device's is read", async () => {
    const { b, fromA, fromC } = await withoutRepeating(5);
    expect(await refusal(open1(b, fromA))).toBe("bundle_gap");
    expect(await refusal(open1(b, fromC))).toBeNull();
    expect(await refusal(open1(b, fromA))).toBeNull();
  }, 300_000);

  // known failure: the engine takes no pack that carries "only my own writes" past something the receiver has not read from a third device (plan §3.1 row 1)
  itFailsBecause(/starts after what this node holds/)("without putting it again, B takes A's pack before it has read C's", async () => {
    const { b, fromA } = await withoutRepeating(6);
    await open1(b, fromA);
  }, 300_000);

  it("a newer version's pack is refused whole and kept; the other device's packs still come in; after the upgrade everything connects", async () => {
    const { a, b, c, box } = await cluster(7);
    await writeFor(a, makeRng(fixedCase(710, HAND)), 4, PLAIN);
    const newer = await box.put(a);
    const readable = newer.bundle;
    newer.bundle = { ...readable, dataShape: SYNC_DATA_SHAPE_VERSION + 1 };
    await writeFor(c, makeRng(fixedCase(711, HAND)), 4, PLAIN);
    await box.put(c);
    const before = await state(b);
    expect(await refusal(open1(b, newer))).toBe("bundle_data_shape");
    expect(await state(b)).toBe(before);
    await drain(box, b);
    expect(box.unread(b)).toEqual([newer]);
    newer.bundle = readable; // B was upgraded: the same pack reads
    await drain(box, b); await drain(box, a); await drain(box, c);
    expect(box.unread(b)).toEqual([]);
    await box.put(b);
    await drain(box, a); await drain(box, c);
    await allSame(a, b, c);
  }, 300_000);

  /** A put a pack before B was upgraded: B has the newer shape and the pack stays in the older one. */
  async function oldPack(seed: number): Promise<{ a: Device; b: Device; box: Mailbox; old: Pack; putBefore: Have }> {
    const { a, b, box } = await cluster(seed);
    const putBefore = a.put;
    await writeFor(a, makeRng(fixedCase(712, HAND)), 4, PLAIN);
    const old = await box.put(a);
    old.bundle = { ...old.bundle, dataShape: SYNC_DATA_SHAPE_VERSION - 1 };
    return { a, b, box, old, putBefore };
  }

  it("an old-format pack: A's next pack does not connect, until A puts again from before the old one", async () => {
    const { a, b, box, old, putBefore } = await oldPack(8);
    await writeFor(a, makeRng(fixedCase(713, HAND)), 4, PLAIN);
    const next = await box.put(a);
    expect(await refusal(open1(b, next))).toBe("bundle_gap");
    a.put = putBefore;
    await box.put(a);
    await drain(box, b);
    expect(box.unread(b)).toEqual([old]);
    await expectSame(a, b, "A and B");
  }, 300_000);

  // known failure: a pack put before an upgrade is never taken (plan §3.1 row 2); someone has to put its content again
  itFailsBecause(/the bundle has data shape/)("a pack put before the upgrade is taken after it", async () => {
    const { b, old } = await oldPack(9);
    await open1(b, old);
  }, 300_000);

});
