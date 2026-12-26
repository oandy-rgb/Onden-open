// Short histories of three nodes that did not settle alike (issues #3441, #3442), cut down from random ones: two nodes pin one note under another, set one
// value, or delete a note for good and make it again, and exchange in one fixed order. In the end the three hold the same rows, stamps and heads, and everything
// sent again stores nothing.
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { q } from "../db.js";
import { RealNode, onNode } from "./helpers/distSim/realNode.js";
import { exchange, expectSame, peerStateOf, resendAll, threePeers, type Peer } from "./helpers/stampedBundleWorld.js";
import { assertCanonicalStores } from "./helpers/canonicalStore.js";

const isTestDb = /_test\b/.test(process.env.DATABASE_URL ?? "");

describe.skipIf(!isTestDb)("three nodes settle alike after these short histories", () => {
  const open: RealNode[] = [];
  let peers: Peer[];
  beforeEach(async () => { peers = [...await threePeers(open)] as Peer[]; }, 600_000);
  afterEach(async () => { for (const n of open.splice(0)) await n.close().catch(() => undefined); });

  const by = (name: string) => peers.find((p) => p.name === name)!;
  /**
   * Runs `ops` over two notes `n` and `par` that all three hold, then exchanges every pair in `order` until everyone has everything. An op: `A>B` (B takes what
   * A has), or `A:<verb> <note>`: `purge` (to the trash, then for good), `remake` (the same id again), `pin` (a shortcut to n under par, titled after the
   * node; `pintop`: with no parent), `unpin`, `set` (the attribute `colour`, to the op's number). Returns the two ids.
   */
  const run = async (ops: string, order: string) => {
    const ids = { n: randomUUID(), par: randomUUID() }, b = by("B");
    for (const [title, id] of Object.entries(ids)) await onNode(b.node, () => b.call("POST", "/api/nodes", { id, title, markdown: "x", space_id: b.space }));
    for (const p of peers) if (p !== b) await exchange(b, p);
    for (const [i, op] of ops.split(", ").entries()) {
      const [from, to] = op.split(">");
      if (to) { await exchange(by(from!), by(to)); continue; }
      const [who, rest] = op.split(":") as [string, string], p = by(who), [verb, name = "n"] = rest.split(" ") as [string, keyof typeof ids | undefined], id = ids[name];
      await onNode(p.node, async () => {
        if (verb === "purge") { await p.call("DELETE", `/api/nodes/${id}`); await p.call("POST", `/api/nodes/${id}/purge`, { expected_ids: [id] }); }
        else if (verb === "remake") await p.call("POST", "/api/nodes", { id, title: `${who} again`, markdown: "y", space_id: p.space });
        else if (verb === "pin" || verb === "pintop") await p.call("POST", "/api/pointers", { target_id: ids.n, parent_id: verb === "pin" ? ids.par : null, display_prefix: who });
        else if (verb === "unpin") for (const r of (await q<{ id: string }>(`SELECT id::text FROM note_pointers WHERE target_id = $1`, [ids.n])).rows) await p.call("DELETE", `/api/pointers/${r.id}`);
        else await p.call("PUT", `/api/nodes/${id}/attributes/colour`, { value: i });
      });
    }
    const turn = [...order].map(by);
    for (let round = 0; round < 3; round++) for (const x of turn) for (const y of turn) if (x !== y) await exchange(x, y);
    return ids;
  };
  const alike = async () => {
    await expectSame(peers[0]!, peers[1]!);
    await expectSame(peers[0]!, peers[2]!);
    await assertCanonicalStores(peers, { label: "settled" });
    const stamps = await Promise.all(peers.map(async (p) => { const s = await peerStateOf(p); return JSON.stringify([s.stamps, s.heads]); }));
    expect(new Set(stamps).size, "the three hold the same stamps").toBe(1);
    for (const x of peers) for (const y of peers) if (x !== y) {
      const all = await resendAll(x, y);
      expect({ stored: all.stored, created: all.created, removed: all.removed }, `${x.name} to ${y.name}, everything again`).toEqual({ stored: 0, created: 0, removed: 0 });
    }
  };
  const onEach = <T>(sql: string, params: unknown[]) => Promise.all(peers.map((p) => onNode(p.node, async () => (await q(sql, params)).rows as T[])));

  it("#3441: the parent was deleted for good and made again, then pinned there and, unaware, under the old one: every node shows the shortcut of the new parent", async () => {
    const { n } = await run("B:purge par, B:remake par, B:pin, C:pin", "ABC");
    expect(await onEach(`SELECT display_prefix FROM note_pointers WHERE target_id = $1`, [n])).toEqual([[{ display_prefix: "B" }], [{ display_prefix: "B" }], [{ display_prefix: "B" }]]);
    await alike();
  }, 600_000);

  it("#3442: a shortcut whose parent a node deleted for good comes back to that node as stamps only: it ends it as the others do", async () => {
    await run("B:purge n, A:pin, B:remake n, B:pin, A>B, A:purge par, B:unpin", "BCA");
    await alike();
  }, 600_000);

  it("#3442: two nodes made one value and the note was deleted for good beside a later write of it: the node that dropped both creations and the one that did not end alike", async () => {
    await run("A:set, A>C, B:set, B>C, A:set, C:purge n, A>C", "CAB");
    await alike();
  }, 600_000);

  for (const order of ["ABC", "CAB"]) {
    it(`#3442: two nodes made one value, a note's permanent delete held one, and a third write covered what was left: every node keeps the same creations (${order})`, async () => {
      await run("A:set, C:set, A>C, C>B, C:purge n, A:set, A>B, B:set", order);
      await alike();
    }, 600_000);
  }

  it("#3442: a shortcut at the top, held only as stamps, on a note another node deleted for good and this node made again: it ends the pin that delete held", async () => {
    await run("B:pintop, B>A, C:purge n, A:purge n, C:remake n", "CBA");
    await alike();
  }, 600_000);

  it("a note two nodes made again, and a later delete of the earlier one: every node takes the creation time of the creation shown", async () => {
    const { n } = await run("C:purge n, C:remake n, B:purge n, B:remake n, A:purge n", "ABC");
    const made = await onEach<{ t: string }>(`SELECT created_at::text AS t FROM content_nodes WHERE id = $1`, [n]);
    expect(new Set(made.map((r) => r[0]!.t)).size).toBe(1);
    await alike();
  }, 600_000);
});
