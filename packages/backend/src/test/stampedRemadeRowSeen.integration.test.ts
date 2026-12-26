// Issue #2566, the first of its causes (stepwise seeds 775411 and 893062), written out. A value of a note is removed and set again on one node: the person doing
// it had seen the old value. Another node that holds the old value must take the new one in its place, not keep both as a conflict (migration 333).
import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { q } from "../db.js";
import { restoreEvent } from "../services/eventRestore/restore.js";
import { RealNode, onNode } from "./helpers/distSim/realNode.js";
import { exchange, resendAll, threePeers, type Peer } from "./helpers/stampedBundleWorld.js";
import { assertCanonicalStores } from "./helpers/canonicalStore.js";

const isTestDb = /_test\b/.test(process.env.DATABASE_URL ?? "");
const open: RealNode[] = [];
afterEach(async () => { for (const n of open.splice(0)) await n.close().catch(() => undefined); });

/** The value's row on `p`, and every write of its `value` unit that `p` holds (more than one is a conflict a person is shown). */
const colourOn = (p: Peer, note: string) => onNode(p.node, async () => ({
  value: (await q<{ value: string }>(`SELECT value FROM node_attributes WHERE node_id = $1 AND key = 'colour'`, [note])).rows[0]?.value,
  writes: (await q<{ w: string }>(
    `SELECT origin || ':' || seq AS w FROM sync_stamps WHERE workspace_id = $1 AND table_name = 'node_attributes' AND row_key = $2 AND field = 'value'
     UNION ALL SELECT origin || ':' || seq FROM sync_stamp_heads WHERE workspace_id = $1 AND table_name = 'node_attributes' AND row_key = $2 AND field = 'value' ORDER BY 1`,
    [p.ws, `${note}/colour`])).rows.length,
}));

/** The value shown on `p`, and every value of the unit that `p` still holds (shown, in the history of a conflict, or waiting beside it). */
const heldOn = (p: Peer, note: string) => onNode(p.node, async () => {
  const value = (await q<{ value: string }>(`SELECT value FROM node_attributes WHERE node_id = $1 AND key = 'colour'`, [note])).rows[0]?.value;
  const kept = (await q<{ v: string | null }>(
    `SELECT kept_value ->> 'text' AS v FROM sync_stamps WHERE workspace_id = $1 AND table_name = 'node_attributes' AND row_key = $2 AND field = 'value'
     UNION ALL SELECT value FROM sync_stamp_heads WHERE workspace_id = $1 AND table_name = 'node_attributes' AND row_key = $2 AND field = 'value'`,
    [p.ws, `${note}/colour`])).rows.map((r) => r.v);
  return { value, values: [...new Set([value, ...kept].filter((v): v is string => typeof v === "string"))].sort() };
});

/** Undo the latest removal of a value on `p`. */
const undoRemoval = (p: Peer) => onNode(p.node, async () => {
  const event = (await q<{ id: string }>(`SELECT id::text FROM domain_events WHERE workspace_id = $1 AND event_type = 'ATTRIBUTE_DELETED' ORDER BY domain_events.id DESC LIMIT 1`, [p.ws])).rows[0]!;
  await restoreEvent(event.id, { actor: p.owner, workspaceId: p.ws, cascade: false });
});

describe.skipIf(!isTestDb)("a value removed and set again replaces the value the person had seen", () => {
  type Three = { a: Peer; b: Peer; c: Peer; note: string; set: (p: Peer, value: string) => Promise<unknown>; unset: (p: Peer) => Promise<unknown> };
  /** A, B and C hold the value "B 4" of one note. */
  const world = async (): Promise<Three> => {
    const peers = await threePeers(open);
    const [a, b, c] = peers as unknown as [Peer, Peer, Peer];
    const note = randomUUID();
    const set = (p: Peer, value: string) => onNode(p.node, () => p.call("PUT", `/api/nodes/${note}/attributes/colour`, { value }));
    const unset = (p: Peer) => onNode(p.node, () => p.call("DELETE", `/api/nodes/${note}/attributes/colour`));
    await onNode(b.node, () => b.call("POST", "/api/nodes", { id: note, title: "N", markdown: "x", space_id: b.space }));
    await exchange(b, a); await exchange(b, c);
    await set(b, "B 1");
    await set(b, "B 4");
    await exchange(b, c); await exchange(b, a);
    return { a, b, c, note, set, unset };
  };
  /** Every pair exchanges until nothing moves; then everything sent again stores nothing. What each node shows and holds. */
  const settle = async ({ a, b, c, note }: Three) => {
    for (let r = 0; r < 3; r++) for (const x of [a, b, c]) for (const y of [a, b, c]) if (x !== y) await exchange(x, y);
    await assertCanonicalStores([a, b, c] as unknown as Peer[], { label: "remade" });
    for (const x of [a, b, c]) for (const y of [a, b, c]) if (x !== y) {
      const all = await resendAll(x, y);
      expect({ stored: all.stored, created: all.created, removed: all.removed }, `${x.name} to ${y.name}, everything again`).toEqual({ stored: 0, created: 0, removed: 0 });
    }
    return Promise.all([a, b, c].map((p) => colourOn(p, note)));
  };
  const all = (value: string, writes: number) => Array(3).fill({ value, writes });

  it("all three show the new value and hold one write of it", async () => {
    const w = await world();
    await w.unset(w.c);
    await w.set(w.c, "C 2");
    expect(await settle(w)).toEqual(all("C 2", 1));
  }, 600_000);

  // a value written apart from the removal is one the removal never saw: it stays, whichever reaches the remover first — the new value or the news of it
  for (const before of [false, true]) {
    it(`a value written apart from the removal is kept beside the new one when it arrives ${before ? "before" : "after"} the row is made again`, async () => {
      const w = await world();
      await w.unset(w.c);
      await w.set(w.b, "B 5");
      if (before) await exchange(w.b, w.c);
      await w.set(w.c, "C 2");
      expect(await settle(w)).toEqual(all("C 2", 2));
    }, 600_000);
  }

  it("undoing one's own removal keeps a newer value written apart from it", async () => {
    const w = await world();
    await w.unset(w.c);
    await w.set(w.b, "B 5");
    await exchange(w.b, w.c);
    await undoRemoval(w.c);
    expect(await settle(w)).toEqual(all("B 4", 2));
  }, 600_000);

  it("removed on two nodes, made again by one that had both removals: what either had seen is replaced, on every node", async () => {
    const w = await world();
    await w.set(w.b, "B 5");
    await exchange(w.b, w.a); // only A sees B 5
    await w.unset(w.a);
    await w.unset(w.c);
    await exchange(w.a, w.c);
    await w.set(w.c, "C 2");
    expect(await settle(w)).toEqual(all("C 2", 1));
  }, 600_000);

  // a value made again and removed again by the same node is gone: a later remake on a node that never saw it does not bring it back as a conflict, on any node.
  // `sent` is the case made again over a removal; otherwise the value was only changed, sent and removed (the same kind of difference before this rule)
  for (const remade of [true, false]) {
    it(`a value ${remade ? "made again" : "changed"}, sent and removed by one node is not kept beside a later value made apart from it`, async () => {
      const w = await world();
      await w.unset(w.a);
      if (remade) await w.unset(w.c);
      await w.set(w.c, "C 1");
      await exchange(w.c, w.b);
      await w.unset(w.c);
      await w.set(w.a, "A 1");
      const got = await settle(w);
      const held = await Promise.all([w.a, w.b, w.c].map((p) => heldOn(p, w.note)));
      expect({ got, held }).toEqual({ got: all("A 1", 1), held: Array(3).fill({ value: "A 1", values: ["A 1"] }) });
    }, 600_000);
  }

  // a removal that a later removal replaced before it reached a node holding the value it had seen: the later one carries what the earlier had seen, so that
  // node drops the value too. Before, the earlier removal's record was lost with it, and the value stayed on two nodes (one that never had it), not on its own
  it("a value its node removed is gone everywhere when another node removes the row again before that removal reaches the third", async () => {
    const w = await world();
    await w.unset(w.a);
    await w.unset(w.c);
    await w.set(w.c, "C 1");
    await exchange(w.c, w.b); // B holds C 1
    await w.unset(w.c); // C's removal has seen C 1
    await w.set(w.a, "A 1");
    await exchange(w.c, w.a); // A takes C's removal
    await w.unset(w.a); // A's removal replaces C's; A never held C 1
    await exchange(w.a, w.b); // only now does B learn of a removal
    await settle(w);
    const held = await Promise.all([w.a, w.b, w.c].map((p) => heldOn(p, w.note)));
    expect(held).toEqual(Array(3).fill({ value: undefined, values: [] }));
  }, 600_000);

  // Values written apart from the removal, one of them changed after it was made, reach the remover before the row is made again. The changed
  // value stays beside the new one on every node; before this rule, nodes settled silently on different values, or the whole package was refused
  for (const retyped of [false, true]) {
    it(`made apart on three nodes, one value changed (${retyped ? "value and type" : "value"}), removed and made again: every bundle is taken and all three show the same`, async () => {
      const peers = await threePeers(open);
      const [a, b, c] = peers as unknown as [Peer, Peer, Peer];
      const note = randomUUID();
      const put = (p: Peer, body: object) => onNode(p.node, () => p.call("PUT", `/api/nodes/${note}/attributes/colour`, body));
      await onNode(b.node, () => b.call("POST", "/api/nodes", { id: note, title: "N", markdown: "x", space_id: b.space }));
      await exchange(b, a); await exchange(b, c);
      await put(a, { value: "a1" });
      await put(a, retyped ? { value: "2026-01-01", value_type: "date" } : { value: "2026-01-01" });
      await put(b, { value: "b1" });
      await put(c, { value: "c1" });
      await onNode(c.node, () => c.call("DELETE", `/api/nodes/${note}/attributes/colour`));
      await exchange(a, c); await exchange(b, c);
      await put(c, { value: "made again" });
      const got = await settle({ a, b, c, note, set: async () => null, unset: async () => null });
      expect(got.map((g) => g.value)).toEqual(Array(3).fill("made again"));
      expect(new Set(got.map((g) => g.writes)).size, "and hold as many writes of it").toBe(1);
    }, 600_000);
  }

  // A value another node MADE — set for the first time, set again after its own removal, or brought back by undo — that the
  // removal never saw is not in front of the person who makes the row again. It reaches them before or after that; either way it stays, on every node
  const fromACreation = ["first set", "set again", "undone"] as const;
  for (const kind of fromACreation) for (const before of [false, true]) {
    it(`a value another node ${kind} apart from the removal is kept beside the new one when it arrives ${before ? "before" : "after"} the row is made again`, async () => {
      const peers = await threePeers(open);
      const [a, b, c] = peers as unknown as [Peer, Peer, Peer];
      const note = randomUUID();
      const put = (p: Peer, value: string) => onNode(p.node, () => p.call("PUT", `/api/nodes/${note}/attributes/colour`, { value }));
      const unset = (p: Peer) => onNode(p.node, () => p.call("DELETE", `/api/nodes/${note}/attributes/colour`));
      await onNode(b.node, () => b.call("POST", "/api/nodes", { id: note, title: "N", markdown: "x", space_id: b.space }));
      await exchange(b, a); await exchange(b, c);
      let apart: string;
      if (kind === "first set") {
        await put(b, "B 1"); apart = "B 1";
        await put(c, "C 1"); await unset(c);
      } else {
        await put(b, "B 1");
        await exchange(b, a); await exchange(b, c);
        await unset(b);
        if (kind === "set again") { await put(b, "B 2"); apart = "B 2"; }
        else { await undoRemoval(b); apart = "B 1"; }
        await unset(c);
      }
      if (before) await exchange(b, c);
      expect((await colourOn(c, note)).value, "the person on C sees no value").toBeUndefined();
      await put(c, "C 2");
      await settle({ a, b, c, note, set: async () => null, unset: async () => null });
      const held = await Promise.all([a, b, c].map((p) => heldOn(p, note)));
      expect(held).toEqual(Array(3).fill({ value: "C 2", values: ["C 2", apart].sort() }));
    }, 600_000);
  }
  // the removal is of the note's first generation, and reaches a node that has already made the note again after deleting it for good: the values it had seen are
  // gone all the same. Before, a removal counted only in the generation its note was in, and the removed value stayed as that generation's rescue (stepwise seed 98866)
  for (const removalFirst of [false, true]) {
    it(`a value removed before its node learned the note was deleted for good and made again is no rescue of it (${removalFirst ? "the removal" : "the new note"} travels first)`, async () => {
      const peers = await threePeers(open);
      const [a, b, c] = peers as unknown as [Peer, Peer, Peer];
      const note = randomUUID();
      const make = (p: Peer, title: string) => onNode(p.node, () => p.call("POST", "/api/nodes", { id: note, title, markdown: "x", space_id: p.space }));
      await make(b, "N");
      await exchange(b, a); await exchange(b, c);
      await onNode(b.node, () => b.call("PUT", `/api/nodes/${note}/attributes/colour`, { value: "B 1" }));
      await exchange(b, a);
      await onNode(c.node, async () => {
        await c.call("DELETE", `/api/nodes/${note}`);
        const plan = (await c.call("GET", `/api/nodes/${note}/purge-preview`)) as { ids: string[] };
        await c.call("POST", `/api/nodes/${note}/purge`, { expected_ids: plan.ids });
      });
      await exchange(b, c); // C keeps B's value, which its delete had not seen
      expect((await heldOn(c, note)).values).toEqual(["B 1"]);
      await make(c, "N again");
      await onNode(c.node, () => c.call("PUT", `/api/nodes/${note}/attributes/colour`, { value: "C 5" }));
      await onNode(a.node, () => a.call("PUT", `/api/nodes/${note}/attributes/colour`, { value: "A 4" }));
      await onNode(a.node, () => a.call("DELETE", `/api/nodes/${note}/attributes/colour`));
      if (removalFirst) await exchange(a, c); else await exchange(c, a);
      expect((await heldOn(removalFirst ? c : a, note)).values, "right after the first of the two meets the other").toEqual(["C 5"]);
      await settle({ a, b, c, note, set: async () => null, unset: async () => null });
      expect(await Promise.all([a, b, c].map((p) => heldOn(p, note)))).toEqual(Array(3).fill({ value: "C 5", values: ["C 5"] }));
    }, 600_000);
  }
});
