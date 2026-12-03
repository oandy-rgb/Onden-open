// The notes two devices changed without seeing each other, as the list shows them, and a person keeping the version their device shows (own-node transport batch 7,
// item 4; services/noteConflicts.ts, spine/noteConflicts.ts). The anchors-unit case (the AI write that waits for the choice) is anchorsReplicated's 「round 3, 7」.
// SAFETY: databases made from the migrated template (PGlite, or new databases on a `_test` server); nothing shared is touched.
import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { q } from "../db.js";
import { onNode } from "./helpers/distSim/realNode.js";
import { buildSourceWorld, capture, fillFrom, makeCaller, openNode } from "./helpers/stampedWorld.js";
import { admit, bundleFor, expectSame, peerOf, resendAll, take, type Peer } from "./helpers/stampedBundleWorld.js";

const isTestDb = /_test\b/.test(process.env.DATABASE_URL ?? "");

const conflicts = (p: Peer) => onNode(p.node, () => p.call("GET", "/api/sync/conflicts")).then((r: { notes: unknown[] }) => r.notes);
const titleHeads = (p: Peer, id: string) => onNode(p.node, async () => Number((await q<{ n: string }>(
  `SELECT count(*)::text AS n FROM sync_stamp_heads WHERE workspace_id = $1 AND table_name = 'content_nodes' AND row_key = $2 AND field = 'title'`, [p.ws, id])).rows[0]!.n));
const titleOf = (p: Peer, id: string) => onNode(p.node, async () => (await q<{ title: string }>(`SELECT title FROM content_nodes WHERE id = $1`, [id])).rows[0]!.title);

async function settle(x: Peer, y: Peer): Promise<void> {
  for (let round = 0; round < 6; round++) {
    let stored = 0;
    for (const [from, to] of [[x, y], [y, x]] as const) stored += (await take(to, await bundleFor(from, to))).stored;
    if (stored === 0) return;
  }
  throw new Error("the exchange did not settle");
}

describe.skipIf(!isTestDb)("notes with two versions: the list, and keeping the one this device shows (batch 7, item 4)", () => {
  it("two devices rename one note: both list it as a title that differs; keeping on B ends it on both, and the title is the one B showed", async () => {
    const [na, nb] = [await openNode("a"), await openNode("b")];
    try {
      const world = await buildSourceWorld(na);
      const a = peerOf("A", na, world);
      // in the shared space the friend may read but not edit: they see the note listed, and may not choose
      const id = await onNode(na, () => a.call("POST", "/api/nodes", { id: randomUUID(), title: "Plan", markdown: "Plan", space_id: world.spaceB }).then((r: { id: string }) => r.id));
      // and one in a space the friend is not in: never in the friend's list
      const hidden = await onNode(na, () => a.call("POST", "/api/nodes", { id: randomUUID(), title: "Hidden", markdown: "Hidden", space_id: world.spaceA }).then((r: { id: string }) => r.id));
      await fillFrom(nb, world, await capture(na, world, 12_000));
      const b = peerOf("B", nb, world);
      await admit(a, b);
      expect(await conflicts(a)).toEqual([]);
      for (const [note, title] of [[id, "Plan"], [hidden, "Hidden"]] as const) {
        await onNode(na, () => a.call("PATCH", `/api/nodes/${note}`, { title: `${title} from A` }));
        await new Promise((r) => setTimeout(r, 5));
        await onNode(nb, () => b.call("PATCH", `/api/nodes/${note}`, { title: `${title} from B` }));
      }
      await settle(a, b);
      const shown = await titleOf(a, id);
      const hiddenShown = await titleOf(a, hidden);
      expect(await titleOf(b, id)).toBe(shown);
      for (const p of [a, b]) {
        expect(await conflicts(p), p.name).toEqual([{ note_id: hidden, title: hiddenShown, parts: ["title"] }, { note_id: id, title: shown, parts: ["title"] }]);
      }
      const friend = makeCaller(world.friend);
      expect((await onNode(nb, () => friend("GET", "/api/sync/conflicts"))).notes, "a member who may read the note sees it, and not the one they may not read")
        .toEqual([{ note_id: id, title: shown, parts: ["title"] }]);
      expect(await onNode(nb, () => friend("POST", `/api/sync/conflicts/${id}/keep-shown`, {}).then(() => "kept", (e: Error) => e.message)), "and may not choose: it is a write")
        .toMatch(/→ 403/);
      expect(await titleHeads(b, id), "the refused choice wrote nothing").toBe(1);
      await onNode(nb, () => b.call("POST", `/api/sync/conflicts/${id}/keep-shown`, {}));
      await onNode(nb, () => b.call("POST", `/api/sync/conflicts/${hidden}/keep-shown`, {}));
      expect(await conflicts(b)).toEqual([]);
      expect(await titleHeads(b, id)).toBe(0);
      await settle(a, b);
      for (const p of [a, b]) {
        expect(await conflicts(p), p.name).toEqual([]);
        expect(await titleHeads(p, id), p.name).toBe(0);
        expect(await titleOf(p, id), p.name).toBe(shown);
      }
      // the choice is an event in the note's history (one, by the person), not a change of what the note shows
      const events = await onNode(nb, async () => (await q<{ t: string; a: string }>(`SELECT event_type AS t, actor_type AS a FROM domain_events WHERE target_id = $1 AND event_type = 'NODE_VERSION_CHOSEN'`, [id])).rows);
      expect(events).toEqual([{ t: "NODE_VERSION_CHOSEN", a: "user" }]);
      await expectSame(a, b);
      for (const [x, y] of [[a, b], [b, a]] as const) expect((await resendAll(x, y)).stored).toBe(0);
    } finally { for (const n of [na, nb]) await n.close().catch(() => undefined); }
  }, 300_000);
});
