// The upgrade that takes away the space switch `external_ai` (migration 364): an AI reads a space only as its member. Two
// nodes that were apart around the upgrade end the same, on the stricter side.
//
// SAFETY: databases made from the migrated template (PGlite, or new databases on a `_test` server); nothing shared is touched.
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { pool, q } from "../db.js";
import { portableMigrationSql } from "../dbMigrations.js";
import { setMember } from "../services/spaces.js";
import { snapshotSourceNode } from "../services/stampedSnapshot.js";
import { stampNumberClashes } from "./helpers/stampInvariant.js";
import { RealNode, onNode } from "./helpers/distSim/realNode.js";
import { buildSourceWorld, capture, fillFrom, openNode } from "./helpers/stampedWorld.js";
import { admit, peerOf, settleBoth, writeAsOwner, type Peer } from "./helpers/stampedBundleWorld.js";
import { registerShippedModules } from "./helpers/registerShippedModules.js";
import { isTestDatabase } from "./helpers/testDatabase.js";

registerShippedModules();

const open: RealNode[] = [];
afterEach(async () => { for (const node of open.splice(0)) await node.close(); });

const UPGRADE = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../../db/migrations/364_ai_reads_as_member.sql"), "utf8");

/** Two nodes with the same space and the same two AIs, neither of them in it, the switch `external_ai` on. */
async function twoNodes() {
  const [na, nb] = [await openNode("a"), await openNode("b")];
  open.push(na, nb);
  const world = await buildSourceWorld(na);
  const a = peerOf("A", na, world);
  const space = a.space;
  const agents: string[] = [randomUUID(), randomUUID()];
  await onNode(a.node, async () => {
    for (const [i, id] of agents.entries()) await writeAsOwner(a, `INSERT INTO actors (id, workspace_id, name, type) VALUES ($1, $2, $3, 'agent')`, [id, a.ws, `Helper ${i}`]);
    await writeAsOwner(a, `UPDATE spaces SET capabilities = capabilities || '{"external_ai": true}' WHERE id = $1`, [space]);
  });
  const b = peerOf("B", nb, world);
  await fillFrom(nb, world, await capture(na, world, 1_000_000));
  await admit(a, b); await admit(b, a);

  const join_ = (p: Peer, agent = agents[0]!) => onNode(p.node, () => setMember(p.owner, p.ws, space, agent, "edit"));
  const switchAi = (p: Peer, on: boolean) => onNode(p.node, () =>
    writeAsOwner(p, `UPDATE spaces SET capabilities = capabilities || jsonb_build_object('external_ai', $2::boolean) WHERE id = $1`, [space, on]));
  const upgrade = (p: Peer) => onNode(p.node, async () => {
    const client = await pool.connect();
    try { await client.query("BEGIN"); await client.query(portableMigrationSql(UPGRADE)); await client.query("COMMIT"); } finally { client.release(); }
  });
  /** Which of the two AIs are members of the space, on each node. */
  const members = async () => Promise.all([a, b].map((p) => onNode(p.node, async () => (await q<{ i: string }>(
    `SELECT actor_id::text AS i FROM space_members WHERE space_id = $1 AND actor_id = ANY($2::uuid[])`, [space, agents])).rows.map((r) => agents.indexOf(r.i)).sort())));
  return { a, b, agents, space, join: join_, switchAi, upgrade, members };
}

describe.skipIf(!isTestDatabase())("the upgrade to 'an AI reads as a member', on two nodes", () => {
  it("removes an AI from a space that did not let AI read", async () => {
    const w = await twoNodes();
    await w.join(w.a);
    await w.switchAi(w.a, false);
    await w.upgrade(w.a);
    expect((await w.members())[0]).toEqual([]);
  }, 600_000);

  it("leaves an AI in a space that let it read", async () => {
    const w = await twoNodes();
    await w.join(w.a);
    await w.upgrade(w.a);
    expect((await w.members())[0]).toEqual([0]);
  }, 600_000);

  it("switched off on one node, not yet synced, while the other had upgraded: the AI is out on both", async () => {
    const w = await twoNodes();
    await w.join(w.a);
    await settleBoth(w.a, w.b);
    await w.upgrade(w.a);
    await w.switchAi(w.b, false);
    await w.upgrade(w.b);
    await settleBoth(w.a, w.b);
    expect(await w.members()).toEqual([[], []]);
  }, 600_000);

  it.each([["a", "b"], ["b", "a"]] as const)("one node adds the AI, the other switches the space off; %s upgrades first: the AI is out on both", async (first, second) => {
    const w = await twoNodes();
    await w.join(w.a);
    await w.switchAi(w.b, false);
    await w.upgrade(w[first]);
    await w.upgrade(w[second]);
    await settleBoth(w.a, w.b);
    expect(await w.members()).toEqual([[], []]);
  }, 600_000);

  it("leaves a node able to give a whole copy, with no two writes under one number", async () => {
    const w = await twoNodes();
    await w.join(w.a);
    await w.join(w.a, w.agents[1]);
    await w.switchAi(w.a, false);
    await w.upgrade(w.a);
    await onNode(w.a.node, async () => {
      expect(await stampNumberClashes(w.a.ws)).toEqual([]);
      await snapshotSourceNode(w.a.ws);
    });
    await w.upgrade(w.b);
    await settleBoth(w.a, w.b);
    expect(await w.members()).toEqual([[], []]);
  }, 600_000);
});
