// A change bundle taken from another device is announced on the node that takes it, like a local write (migration 257's trigger sees
// spine/stampedImport.ts write the rows; nothing there calls it). The rest of the row-change contract: rowsChangedNotify.integration.test.ts.
// Nodes are PGlites, or databases of the real server of DATABASE_URL (helpers/distSim/realNode.ts); the same test body runs on both.
// SAFETY: only runs against a *_test database; nodes are made from the migrated template and closed after.
// realPostgresAlso: on a real Postgres the listener holds a connection of its own to the receiving node's database.
import { afterEach, describe, expect, it } from "vitest";
import { q } from "../db.js";
import { startRowChangeListener } from "../services/rowsChanged.js";
import { subscribeRealtime, type RealtimeTick } from "../services/realtime.js";
import { RealNode, onNode } from "./helpers/distSim/realNode.js";
import { buildSourceWorld, capture, fillFrom, openNode } from "./helpers/stampedWorld.js";
import { admit, exchange, markWorld, peerOf } from "./helpers/stampedBundleWorld.js";

const isTestDb = /_test\b/.test(process.env.DATABASE_URL ?? "");

async function settle(heard: unknown[], quietMs = 150, maxMs = 3_000): Promise<void> {
  const until = Date.now() + maxMs;
  let seen = -1;
  while (Date.now() < until && seen !== heard.length) {
    seen = heard.length;
    await new Promise((resolve) => setTimeout(resolve, quietMs));
  }
}
type RowTick = Extract<RealtimeTick, { kind: "rows" }>;
const idsOf = (heard: RowTick[], table: string): Set<string> =>
  new Set(heard.filter((tick) => tick.table === table).flatMap((tick) => ("ids" in tick ? tick.ids : [])));

describe.skipIf(!isTestDb)("a change bundle from another device is announced on the node that takes it", () => {
  const open: RealNode[] = [];
  afterEach(async () => { for (const node of open.splice(0)) await node.close().catch(() => undefined); });

  it("B hears the note A wrote, when B takes A's bundle", async () => {
    const [na, nb] = [await openNode("rows-a"), await openNode("rows-b")];
    open.push(na, nb);
    const world = await buildSourceWorld(na);
    const a = peerOf("A", na, world);
    await markWorld(a);
    await fillFrom(nb, world, await capture(na, world, 12_000));
    const b = peerOf("B", nb, world);
    await admit(a, b);

    const made = await onNode(na, () => a.call("POST", "/api/nodes", { title: "從 A 來的", markdown: "- [ ] 從 A 來的任務 {task}\n", space_id: world.spaceA }));
    const heard: RowTick[] = [];
    const unsubscribe = subscribeRealtime((tick) => { if (tick.kind === "rows") heard.push(tick); });
    const stop = await onNode(nb, () => startRowChangeListener()); // listening on B's database
    try {
      await exchange(a, b);
      // PGlite hands a notification over after the query that carried it; one more query on B makes sure it was read
      await onNode(nb, () => q("SELECT 1"));
      await settle(heard);
    } finally { await stop(); unsubscribe(); }
    expect(idsOf(heard, "content_nodes")).toContain(made.id);
    expect(idsOf(heard, "block_nodes")).toContain(made.id);
  }, 60_000); // two nodes from the template, a snapshot join and a bundle: several seconds on PGlite, more beside other files
});
