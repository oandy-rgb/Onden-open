// Where an AI stands in a space is one choice (只能看／建議／直接寫), stored as two columns that travel as ONE unit
// (space_members permission+ai_write_mode): the later choice wins on every node, and the upgrade from the AI-wide setting
// (migration 362) leaves every space on 「建議」.
//
// THE UPGRADE TESTS start from nodes stepped back to the 361 shape of space_members: no ai_write_mode column, and the three stamp
// triggers as migration 199 makes them. What changes there is written with those triggers, then 362 runs, then the nodes sync.
// The rest of a node is not built from 361: the world these tests stand on is made by today's services, the snapshot fill and the
// sync code, which all name the new column and so cannot run on a 361 database.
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

const migration = (name: string) => readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../../db/migrations", name), "utf8");
const UPGRADE = migration("362_ai_write_mode_per_space.sql");
/** space_members' three stamp triggers as the last migration before 362 makes them. */
const OLD_TRIGGERS = migration("199_stamps_s3.sql").match(/^CREATE OR REPLACE TRIGGER space_members_sync_stamp_[\s\S]*?;$/gm)!;

type Standing = { permission: "view" | "edit"; aiWrite?: "suggest" | "apply" };

/** Two nodes that hold the same AI in the same space, where it may edit and only suggests. */
async function twoNodes(writeMode: "suggest" | "apply" = "suggest") {
  const [na, nb] = [await openNode("a"), await openNode("b")];
  open.push(na, nb);
  const world = await buildSourceWorld(na);
  const a = peerOf("A", na, world);
  const agent = randomUUID(), space = a.space;
  await onNode(a.node, async () => {
    await writeAsOwner(a, `INSERT INTO actors (id, workspace_id, name, type, write_mode) VALUES ($1, $2, 'Helper AI', 'agent', $3)`, [agent, a.ws, writeMode]);
    await setMember(a.owner, a.ws, space, agent, "edit");
  });
  const b = peerOf("B", nb, world);
  await fillFrom(nb, world, await capture(na, world, 1_000_000));
  await admit(a, b); await admit(b, a);

  const set = (p: Peer, { permission, aiWrite }: Standing) =>
    onNode(p.node, () => setMember(p.owner, p.ws, space, agent, permission, aiWrite));
  const stored = async () => Promise.all([a, b].map((p) => onNode(p.node, async () => (await q<{ standing: string }>(
    `SELECT permission || '+' || ai_write_mode AS standing FROM space_members WHERE space_id = $1 AND actor_id = $2`, [space, agent])).rows[0]!.standing)));
  /** Both nodes as they were before 362. */
  const stepBack = async () => { for (const p of [a, b]) await onNode(p.node, async () => {
    await q(`DROP TRIGGER space_members_sync_stamp_update ON space_members`);
    await q(`ALTER TABLE space_members DROP COLUMN ai_write_mode`);
    for (const trigger of OLD_TRIGGERS) await q(trigger);
  }); };
  /** A permission chosen on a node that has not upgraded. */
  const oldSet = (p: Peer, permission: "view" | "edit") => onNode(p.node, () =>
    writeAsOwner(p, `UPDATE space_members SET permission = $3 WHERE space_id = $1 AND actor_id = $2`, [space, agent, permission]));
  /** The AI-wide setting, which alone decided before 362. */
  const oldWriteMode = (p: Peer, mode: "suggest" | "apply") => onNode(p.node, () =>
    writeAsOwner(p, `UPDATE actors SET write_mode = $2 WHERE id = $1`, [agent, mode]));
  const upgrade = (p: Peer) => onNode(p.node, async () => {
    const client = await pool.connect();
    try { await client.query("BEGIN"); await client.query(portableMigrationSql(UPGRADE)); await client.query("COMMIT"); } finally { client.release(); }
  });
  /** The AI is added to a second space on a node that has not upgraded: its standing there, on both nodes. */
  const oldJoin = (p: Peer) => onNode(p.node, () =>
    writeAsOwner(p, `INSERT INTO space_members (space_id, actor_id, permission) VALUES ($1, $2, 'edit')`, [world.spaceB, agent]));
  const storedThere = async () => Promise.all([a, b].map((p) => onNode(p.node, async () => (await q<{ standing: string }>(
    `SELECT permission || '+' || ai_write_mode AS standing FROM space_members WHERE space_id = $1 AND actor_id = $2`, [world.spaceB, agent])).rows[0]?.standing)));
  return { a, b, agent, space, oldJoin, storedThere, set, stored, stepBack, oldSet, oldWriteMode, upgrade };
}

describe.skipIf(!isTestDatabase())("an AI's way of writing, changed on two nodes", () => {
  it("a later 「建議」 wins over an earlier 「直接寫」 made where it was not seen, starting from 「只能看」", async () => {
    const w = await twoNodes();
    await w.set(w.a, { permission: "view" });
    await settleBoth(w.a, w.b);

    await w.set(w.b, { permission: "edit", aiWrite: "apply" });
    await w.set(w.a, { permission: "edit", aiWrite: "suggest" });
    await settleBoth(w.a, w.b);
    expect(await w.stored()).toEqual(["edit+suggest", "edit+suggest"]);
  }, 600_000);

  it("the same when the later choice went through 「只能看」 and back to 「建議」", async () => {
    const w = await twoNodes();
    await w.set(w.b, { permission: "edit", aiWrite: "apply" });
    await w.set(w.a, { permission: "view" });
    await w.set(w.a, { permission: "edit", aiWrite: "suggest" });
    await settleBoth(w.a, w.b);
    expect(await w.stored()).toEqual(["edit+suggest", "edit+suggest"]);
  }, 600_000);

  it("the upgrade leaves every space on 「建議」, also for an AI that wrote directly", async () => {
    const w = await twoNodes("apply");
    await w.stepBack();

    await w.upgrade(w.a);
    await w.upgrade(w.b);
    expect(await w.stored()).toEqual(["edit+suggest", "edit+suggest"]);
    await settleBoth(w.a, w.b);
    expect(await w.stored()).toEqual(["edit+suggest", "edit+suggest"]);
  }, 600_000);

  it("narrowed AI-wide on one node while the other gave editing back: after the upgrade neither writes directly", async () => {
    const w = await twoNodes("apply");
    await w.stepBack();
    await w.oldWriteMode(w.a, "suggest");
    await w.oldSet(w.b, "view");
    await w.oldSet(w.b, "edit");

    await w.upgrade(w.a);
    await w.upgrade(w.b);
    await settleBoth(w.a, w.b);
    expect(await w.stored()).toEqual(["edit+suggest", "edit+suggest"]);
  }, 600_000);

  it("narrowed AI-wide on one node while the other only added it to a space: after the upgrade neither writes directly", async () => {
    const w = await twoNodes("apply");
    await w.stepBack();
    await w.oldWriteMode(w.a, "suggest");
    await w.oldJoin(w.b);

    await w.upgrade(w.a);
    await w.upgrade(w.b);
    await settleBoth(w.a, w.b);
    expect(await w.stored()).toEqual(["edit+suggest", "edit+suggest"]);
    expect(await w.storedThere()).toEqual(["edit+suggest", "edit+suggest"]);
  }, 600_000);

  it("the upgrade leaves a node with several AI memberships, made at different times, still able to give a whole copy", async () => {
    const w = await twoNodes();
    await w.stepBack();
    await w.oldJoin(w.a);

    await w.upgrade(w.a);
    await onNode(w.a.node, async () => {
      expect(await stampNumberClashes(w.a.ws)).toEqual([]);
      await snapshotSourceNode(w.a.ws);
    });
    await w.upgrade(w.b); // the file's ending exchanges between the two nodes, which needs both upgraded
  }, 600_000);

  it("a narrower permission chosen before the upgrade, stamped by the old triggers, reaches the other node after it", async () => {
    const w = await twoNodes("apply");
    await w.stepBack();
    await w.oldSet(w.b, "view");

    await w.upgrade(w.b);
    await w.upgrade(w.a);
    await settleBoth(w.a, w.b);
    expect(await w.stored()).toEqual(["view+suggest", "view+suggest"]);
  }, 600_000);

  /** A permission alone kept beside the winner, as a node of the older shape holds one after two nodes disagreed. */
  const keptBeside = async (w: Awaited<ReturnType<typeof twoNodes>>) => { for (const p of [w.a, w.b]) await onNode(p.node, () => q(
    `INSERT INTO sync_stamp_heads (workspace_id, table_name, row_key, field, origin, seq, content_hash, hlc_wall, hlc_counter, gen, value)
     VALUES ($1, 'space_members', $2 || '/' || $3, 'permission', 'genesis', 0, sync_genesis_hash(sync_content_text('view')), 0, 0, 1, 'view')`, [w.a.ws, w.space, w.agent])); };

  it("the upgrade rewrites a permission kept beside the winner in the form the unit has now", async () => {
    const w = await twoNodes("apply");
    await w.stepBack();
    await keptBeside(w);

    await w.upgrade(w.a);
    await w.upgrade(w.b);
    const head = await onNode(w.a.node, async () => (await q<{ value: string; named: boolean }>(
      `SELECT value, content_hash = sync_genesis_hash(sync_content_text(value)) AS named FROM sync_stamp_heads WHERE table_name = 'space_members' AND origin = 'genesis'`)).rows);
    expect(head.map((h) => [JSON.parse(h.value), h.named])).toEqual([[{ permission: "view", ai_write_mode: "suggest" }, true]]);
  }, 600_000);

  it("the upgrade goes through where a membership was already in conflict", async () => {
    const w = await twoNodes();
    await w.stepBack();
    await keptBeside(w);

    await w.upgrade(w.a);
    await w.upgrade(w.b);
    await settleBoth(w.a, w.b);
    expect(await w.stored()).toEqual(["edit+suggest", "edit+suggest"]);
  }, 600_000);
});
