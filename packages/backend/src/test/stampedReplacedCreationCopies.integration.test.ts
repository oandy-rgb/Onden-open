// Issue #2756, written out with no randomness. Two nodes make one value of a note apart and C removes its own: the other creation was not seen by that removal, so
// C (which does not hold the row) keeps what it gave as copies on field stamps. When C makes the row again, those copies used to stay without their creation: C's
// next bundle was refused whole ("one write says it wrote 1 parts and the package holds 2"). The person on C never had B's value in front of them, so the row made
// again stands beside B's creation (migration 333): the copies travel with their creation, every bundle is taken and B's value is on every node.
import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { q } from "../db.js";
import { RealNode, onNode } from "./helpers/distSim/realNode.js";
import { exchange, peerStateOf, resendAll, threePeers, type Peer } from "./helpers/stampedBundleWorld.js";
import { assertCanonicalStores } from "./helpers/canonicalStore.js";

const isTestDb = /_test\b/.test(process.env.DATABASE_URL ?? "");
const open: RealNode[] = [];
afterEach(async () => { for (const n of open.splice(0)) await n.close().catch(() => undefined); });

/** Every value of the `value` unit that `p` still holds beside the one shown. */
const keptOn = (p: Peer, note: string) => onNode(p.node, async () => (await q<{ v: string }>(
  `SELECT kept_value ->> 'text' AS v FROM sync_stamps WHERE workspace_id = $1 AND table_name = 'node_attributes' AND row_key = $2 AND field = 'value' AND kept_value ? 'text'
   UNION SELECT value FROM sync_stamp_heads WHERE workspace_id = $1 AND table_name = 'node_attributes' AND row_key = $2 AND field = 'value' AND value IS NOT NULL ORDER BY 1`,
  [p.ws, `${note}/colour`])).rows.map((r) => r.v));
const valueOn = (p: Peer, note: string) => onNode(p.node, async () => (await q<{ value: string }>(
  `SELECT value FROM node_attributes WHERE node_id = $1 AND key = 'colour'`, [note])).rows[0]?.value);

describe.skipIf(!isTestDb)("a creation's copied values travel with their creation", () => {
  it("made on two nodes, removed on one, made again there: every bundle is taken, the value the removal had not seen is kept, all three settle alike", async () => {
    const peers = await threePeers(open);
    const [a, b, c] = peers as unknown as [Peer, Peer, Peer];
    const note = randomUUID();
    const set = (p: Peer, value: string) => onNode(p.node, () => p.call("PUT", `/api/nodes/${note}/attributes/colour`, { value }));
    await onNode(b.node, () => b.call("POST", "/api/nodes", { id: note, title: "N", markdown: "x", space_id: b.space }));
    await exchange(b, a); await exchange(b, c);
    await set(b, "from B");
    await set(c, "from C");
    await exchange(c, b);
    await onNode(c.node, () => c.call("DELETE", `/api/nodes/${note}/attributes/colour`));
    await exchange(b, c);
    await exchange(c, a);
    await set(c, "made again");
    // before: BundleRefused, one write says it wrote 1 parts and the package holds 4
    expect(await exchange(c, a).then(() => "taken", (e: Error) => e.message), "C's bundle after it made the row again").toBe("taken");
    for (let r = 0; r < 2; r++) for (const x of [a, b, c]) for (const y of [a, b, c]) if (x !== y) await exchange(x, y);
    for (const p of [a, b, c]) {
      expect(await valueOn(p, note), p.name).toBe("made again");
      expect(await keptOn(p, note), p.name).toEqual(["from B"]);
    }
    await assertCanonicalStores(peers, { label: "made again" });
    const stamps = async (p: Peer) => JSON.stringify([(await peerStateOf(p)).stamps, (await peerStateOf(p)).heads]);
    expect(await stamps(b)).toEqual(await stamps(a));
    expect(await stamps(c)).toEqual(await stamps(a));
    for (const x of [a, b, c]) for (const y of [a, b, c]) if (x !== y) {
      const all = await resendAll(x, y);
      expect({ stored: all.stored, created: all.created, removed: all.removed }, `${x.name} to ${y.name}, everything again`).toEqual({ stored: 0, created: 0, removed: 0 });
    }
  }, 600_000);
});
