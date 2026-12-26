// Records sent again (spine/historyLayer.ts seenParentsOf) when there are more than one transfer takes: here a transfer takes one. A node that got versions
// by way of an earlier build still gets every record, one transfer after another.
import { afterEach, describe, expect, it, vi } from "vitest";
import { q } from "../db.js";
import type { RealNode } from "./helpers/distSim/realNode.js";
import { kindOn, mergeWorld, on, savedFrom, views } from "./helpers/noteMergeWorld.js";
import { registerShippedModules } from "./helpers/registerShippedModules.js";
import { bundleFor, exchange, take, type Peer } from "./helpers/stampedBundleWorld.js";
import { isTestDatabase } from "./helpers/testDatabase.js";

vi.mock("../services/eventLog/bodyMerge.js", async (original) => ({
  ...(await original<typeof import("../services/eventLog/bodyMerge.js")>()), CURRENT_BODY_MERGE_RULE: 5,
}));
vi.mock("../services/noteMerge/switches.js", () => ({ PARAGRAPH_MERGE_RULE: 5, SAVE_MERGES_BY_PARAGRAPH: true }));
vi.mock("../spine/bodyParents.js", async (original) => ({ ...(await original<typeof import("../spine/bodyParents.js")>()), MAX_SEEN_PER_PAGE: 1 }));

registerShippedModules();

const open: RealNode[] = [];
afterEach(async () => { for (const n of open.splice(0)) await n.close().catch(() => undefined); });

const add = (p: Peer, id: string, word: string) =>
  savedFrom(p, id, (t) => t.replace(new RegExp(`(${p.name === "A" ? "First" : "Second"} paragraph\\.[^\\n]*)`), `$1 ${word}`));
const records = (p: Peer, id: string) => on(p, async () => (await q<{ n: number }>(
  `SELECT count(*)::int AS n FROM note_body_edits WHERE note_id = $1 AND cardinality(parent_keys) > 1`, [id])).rows[0]!.n);

describe.skipIf(!isTestDatabase())("more records to send again than one transfer takes", () => {
  it("each transfer goes on where the last stopped, until the receiver has them all and shows the same", async () => {
    const { peers, id } = await mergeWorld(open, 4);
    const [a, b, c, old] = peers as [Peer, Peer, Peer, Peer];
    await add(a, id, "a0x");
    await add(b, id, "b0x");
    // several merges, each leaving a record on A; only A writes over them, B stays on its own line
    for (let i = 1; i <= 4; i++) {
      await exchange(b, a);
      await add(a, id, `a${i}x`);
      await add(b, id, `b${i}x`);
    }
    const relay = async (from: Peer, to: Peer) => {
      const bundle = await bundleFor(from, to);
      delete bundle.seenParents;
      await take(to, bundle);
    };
    await relay(a, old);
    await relay(old, c);
    await exchange(b, c);
    await exchange(b, a);
    const held = await records(a, id);
    expect(held).toBeGreaterThan(2);
    expect(await records(c, id)).toBe(0);
    let before = 0;
    for (let round = 0; round < held; round++) {
      await exchange(a, c);
      const now = await records(c, id);
      expect(now, `round ${round}`).toBeGreaterThan(before);
      before = now;
    }
    expect(before).toBe(held);
    expect(await kindOn(c, id)).toBe("merged");
    const [onA, , onC] = await views(peers, id);
    expect(onC).toEqual(onA);
    // the others get theirs the same way, whoever sends (the run's ending expects nothing left to bring)
    const counts = async () => Promise.all(peers.map((p) => records(p, id)));
    for (let pass = 0; pass < 2 * held && new Set(await counts()).size > 1; pass++) for (const from of peers) for (const to of peers) if (from !== to) await exchange(from, to);
    expect(await counts()).toEqual([held, held, held, held]);
  }, 900_000);

  it("each receiver has its own place: transfers to another device in between do not move it", async () => {
    const { peers, id } = await mergeWorld(open, 4);
    const [a, b, c, old] = peers as [Peer, Peer, Peer, Peer];
    await add(a, id, "a0x");
    await add(b, id, "b0x");
    // several merges, each leaving a record on A; only A writes over them, B stays on its own line
    for (let i = 1; i <= 4; i++) {
      await exchange(b, a);
      await add(a, id, `a${i}x`);
      await add(b, id, `b${i}x`);
    }
    const relay = async (from: Peer, to: Peer) => {
      const bundle = await bundleFor(from, to);
      delete bundle.seenParents;
      await take(to, bundle);
    };
    await relay(a, old);
    await relay(old, c);
    await exchange(b, c);
    await exchange(b, a);
    const held = await records(a, id);
    expect(held).toBeGreaterThan(2);
    expect(await records(c, id)).toBe(0);
    let before = 0;
    for (let round = 0; round < held; round++) {
      await take(c, await bundleFor(a, c, { to: "c" }));
      const now = await records(c, id);
      expect(now, `round ${round}`).toBeGreaterThan(before);
      before = now;
      // as many transfers to another device as bring one shared place back to where it was
      for (let k = 0; k < held - 1; k++) await bundleFor(a, c, { to: "another" });
    }
    expect(before).toBe(held);
    // the others get theirs too (the run's ending expects nothing left to bring)
    const counts = async () => Promise.all(peers.map((p) => records(p, id)));
    for (let pass = 0; pass < 2 * held && new Set(await counts()).size > 1; pass++) for (const from of peers) for (const to of peers) if (from !== to) await exchange(from, to);
  }, 180_000);
});
