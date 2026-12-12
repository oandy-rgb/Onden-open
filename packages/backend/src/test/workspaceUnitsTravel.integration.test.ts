// Columns some code writes after their row was made, that did not travel (A57 of docs/research/sync-stage1-remaining-2026-12-09.md; the guard is
// carriedColumns.integration.test.ts): on two real databases that joined from one snapshot,
//   - the workspace's home note chosen on one device is the home on the other (the unit `home` of workspaces);
//   - a home note deleted for good on one device while the other chose it: both end with the same home id, read as no home (the column keeps the id its writer
//     wrote, migration 293; a reader takes a note that is not here as none), and nothing is refused.
// Negative control: a column that is still a node's own (the workspace's name) stays where it was written.
import { afterEach, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { q } from "../db.js";
import { RealNode, onNode } from "./helpers/distSim/realNode.js";
import { buildSourceWorld, capture, fillFrom, openNode } from "./helpers/stampedWorld.js";
import { admit, exchange, expectSame, peerOf, resendAll, writeAsOwner, type Peer } from "./helpers/stampedBundleWorld.js";
import { isTestDatabase } from "./helpers/testDatabase.js";
import { setHomeNode } from "../services/workspaceSettings.js";
import { workspaceColumnsSql } from "../services/syncProjection.js";

const open: RealNode[] = [];
afterEach(async () => { for (const n of open.splice(0)) await n.close().catch(() => undefined); });

/** Two nodes holding one workspace (B joined from A's snapshot), each taking the other's bundles. `before`: run on A before the snapshot is taken. */
async function pair(before?: (a: Peer) => Promise<unknown>): Promise<{ a: Peer; b: Peer }> {
  const [na, nb] = [await openNode("a"), await openNode("b")];
  open.push(na, nb);
  const world = await buildSourceWorld(na);
  const a = peerOf("A", na, world);
  if (before) await onNode(na, () => before(a));
  await fillFrom(nb, world, await capture(na, world, 1_000_000));
  const b = peerOf("B", nb, world);
  await admit(a, b); await admit(b, a);
  return { a, b };
}
async function settle(first: Peer, second: Peer, label: string): Promise<void> {
  await exchange(first, second); await exchange(second, first); await exchange(first, second);
  await expectSame(first, second, label);
  expect((await exchange(second, first)).stored, `${label}: one more round`).toBe(0);
  expect((await resendAll(first, second)).stored, `${label}: a full resend`).toBe(0);
}
const note = (p: Peer, title: string) => onNode(p.node, async () => (await p.call("POST", "/api/nodes", { id: randomUUID(), title, markdown: title, space_id: p.space })).id as string);
const homeColumn = (p: Peer) => onNode(p.node, async () => (await q<{ h: string | null }>(`SELECT home_node_id::text AS h FROM workspaces WHERE id = $1`, [p.ws])).rows[0]!.h);
/** The home the app is given: the workspace row as bootstrap and the sync delta read it (services/syncProjection.ts workspaceColumnsSql). A read only. */
const homeShown = (p: Peer) => onNode(p.node, async () => (await q<{ home_node_id: string | null }>(`SELECT ${workspaceColumnsSql("w")} FROM workspaces w WHERE w.id = $1`, [p.ws])).rows[0]!.home_node_id);

describe.skipIf(!isTestDatabase())("columns written after their row was made travel (A57)", () => {
  it("the home note chosen on one device is the home on the other", async () => {
    const { a, b } = await pair();
    const home = await note(a, "Home");
    await onNode(a.node, () => setHomeNode(a.owner, a.ws, home));
    await settle(a, b, "home chosen on A");
    expect(await homeColumn(b)).toBe(home);
    expect(await homeShown(b)).toBe(home);
    // and back: cleared on B
    await onNode(b.node, () => setHomeNode(b.owner, b.ws, null));
    await settle(b, a, "home cleared on B");
    expect(await homeColumn(a)).toBeNull();
  }, 600_000);

  it("a home deleted for good on one device while the other chose it: the same id on both, read as no home, nothing refused", async () => {
    const { a, b } = await pair();
    const home = await note(a, "Soon purged");
    await exchange(a, b);
    await onNode(b.node, () => setHomeNode(b.owner, b.ws, home));
    await onNode(a.node, async () => { await a.call("DELETE", `/api/nodes/${home}`); await a.call("POST", `/api/nodes/${home}/purge`, { expected_ids: [home] }); });
    await settle(a, b, "home purged on A, chosen on B");
    expect(await homeColumn(a)).toBe(await homeColumn(b));
    expect(await homeShown(a)).toBeNull();
    expect(await homeShown(b)).toBeNull();
  }, 600_000);

  it("negative control: the workspace's name is still each node's own", async () => {
    const { a, b } = await pair();
    await onNode(a.node, () => writeAsOwner(a, `UPDATE workspaces SET name = 'Renamed on A' WHERE id = $1`, [a.ws]));
    await exchange(a, b);
    const name = await onNode(b.node, async () => (await q<{ name: string }>(`SELECT name FROM workspaces WHERE id = $1`, [b.ws])).rows[0]!.name);
    expect(name).not.toBe("Renamed on A");
  }, 600_000);
});
