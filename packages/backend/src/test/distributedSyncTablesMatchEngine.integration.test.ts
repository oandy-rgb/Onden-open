// Distributed sync step 2a: each node's real tables say what its engine derived, in the four ways the random three-backend run
// (distributedSyncRealSim) found them apart. Each case is the smallest order of writes that shows one cause:
//   1. a note the agreed history never made valid is in the trash here, and someone brings it back (capture: the engine holds it too);
//   2. a note another node wrote into is in the trash here, and the projection brings it back to make room (projection: it goes back);
//   3. a note moved under itself (updateNode: it goes to the top level, and its event says so);
//   4. a note that changed elsewhere while in the trash here is brought back here (capture: the row catches up, nothing older is sent);
//   5. a parent in the trash here under a note deleted apart from it (projection: the parent itself is brought back, with what is above).
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { isTestDatabase } from "./helpers/testDatabase.js";
import { q } from "../db.js";
import { createSharedSpace, setMember } from "../services/spaces.js";
import { createNote } from "../services/noteCreate.js";
import { updateNode } from "../services/nodeUpdate.js";
import { createTag } from "../services/tagHierarchy.js";
import { applyTagToNode } from "../services/tagMembershipWrites.js";
import { trashNode, undeleteNode } from "../services/nodeTrash.js";
import type { ActorCtx } from "../types.js";
import { RealCluster } from "./helpers/distSim/realCluster.js";

vi.setConfig({ testTimeout: 300_000 });
const enabled = process.env.ONDEN_DB_DRIVER === "pglite" && isTestDatabase();
let ws: string, alice: ActorCtx, bob: ActorCtx, team: string, plan: string, other: string, red: string;
async function seedWorld(): Promise<string> {
  ws = (await q<{ id: string }>("INSERT INTO workspaces(name,slug) VALUES('Match',$1) RETURNING id", [randomUUID()])).rows[0]!.id;
  const person = async (name: string) => (await q<ActorCtx>("INSERT INTO actors(workspace_id,name,type) VALUES($1,$2,'human') RETURNING id,name,type", [ws, name])).rows[0]!;
  alice = await person("alice"); bob = await person("bob");
  team = (await createSharedSpace(alice, ws, "team")).id;
  await setMember(alice, ws, team, bob.id, "edit");
  plan = (await createNote({ actor: alice, workspaceId: ws, title: "Plan", markdown: "a\nb", spaceId: team, event: { uiContext: "seed" } })).node.id;
  other = (await createNote({ actor: alice, workspaceId: ws, title: "Other", markdown: "x", spaceId: team, event: { uiContext: "seed" } })).node.id;
  red = (await createTag({ actor: alice, workspaceId: ws, name: "red" })).id;
  return ws;
}

type Row = { title: string; parent_id: string | null; deleted: boolean; tags: string[] };
async function row(cluster: RealCluster, node: string, id: string): Promise<Row | null> {
  return cluster.on(node, async () => {
    const r = (await q<{ title: string; parent_id: string | null; deleted: boolean }>("SELECT title, parent_id, deleted_at IS NOT NULL AS deleted FROM content_nodes WHERE id = $1", [id])).rows[0];
    const tags = (await q<{ tag_id: string }>("SELECT tag_id FROM node_tags WHERE node_id = $1 ORDER BY tag_id", [id])).rows.map((t) => t.tag_id);
    return r ? { ...r, tags } : null;
  });
}

describe.skipIf(!enabled)("each node's tables say what its engine derived", () => {
  let cluster: RealCluster | null = null;
  beforeAll(() => { process.env.ONDEN_DISTRIBUTED_SYNC = "1"; });
  afterEach(async () => { await cluster?.close(); cluster = null; });

  // Bob writes a note on B; alice had taken his access away on A just before (earlier in the agreed order), so the engine holds
  // his create as invalid and B's projection puts the note in the trash. Alice, who may edit, brings it back on B: the tables now
  // hold a live note. Capture makes the engine hold it too (alice's create, from the row), so every node ends with it.
  it("1. a note brought back from the trash that the agreed history never made valid: every engine holds it, as the one who brought it back", async () => {
    cluster = await RealCluster.create(["A", "B"], seedWorld);
    await cluster.on("A", () => setMember(alice, ws, team, bob.id, null));
    const note = (await cluster.on("B", () => createNote({ actor: bob, workspaceId: ws, title: "Bob's", markdown: "b", spaceId: team, event: { uiContext: "t" } }))).node.id;
    await cluster.quiesce();
    expect((await row(cluster, "B", note))?.deleted, "the projection trashed what the agreed history does not make valid").toBe(true);
    await cluster.on("B", () => undeleteNode(alice, ws, note));
    await cluster.quiesce();
    expect(await cluster.checkConverged()).toEqual([]);
    for (const node of ["A", "B"]) expect(await row(cluster, node, note), node).toMatchObject({ title: "Bob's", deleted: false });
    const create = (await cluster.ops("A")).filter((o) => o.body.kind === "note.create" && o.body.note === note).map((o) => o.author);
    expect(create, "bob's invalid create, then alice's").toEqual([bob.id, alice.id]);
  });

  // A writes a note under Plan; B puts Plan in the trash just after (later in the agreed order). When B takes A's note it brings Plan
  // back for a moment so the note has a live parent; the agreed state deletes Plan, so it goes back into the trash with the note.
  it("2. a parent the projection brought back to make room goes back into the trash when the state deletes it", async () => {
    cluster = await RealCluster.create(["A", "B"], seedWorld);
    const child = (await cluster.on("A", () => createNote({ actor: alice, workspaceId: ws, title: "Child", markdown: "c", parentId: plan, event: { uiContext: "t" } }))).node.id;
    await cluster.on("B", () => trashNode(bob, ws, plan));
    await cluster.quiesce();
    expect(await cluster.checkConverged()).toEqual([]);
    for (const node of ["A", "B"]) {
      expect((await row(cluster, node, plan))?.deleted, `${node}: Plan`).toBe(true);
      expect((await row(cluster, node, child))?.deleted, `${node}: Child`).toBe(true);
    }
  });

  // updateNode takes a note named as its own parent as "to the top level". The event is what other nodes replay, so it names
  // the parent the row has, not the one the request named.
  it("3. a note moved under itself goes to the top level, and its event says so", async () => {
    cluster = await RealCluster.create(["A", "B"], seedWorld);
    await cluster.on("A", () => updateNode(ws, other, { parent_id: plan }, { actor: alice }));
    await cluster.on("A", () => updateNode(ws, other, { parent_id: other }, { actor: alice }));
    const payload = await cluster.on("A", async () => (await q<{ payload: Record<string, unknown> }>(
      "SELECT payload FROM domain_events WHERE target_id = $1 AND event_type = 'NODE_UPDATED' ORDER BY id DESC LIMIT 1", [other])).rows[0]!.payload);
    expect(payload.parent_id).toBeNull();
    await cluster.quiesce();
    expect(await cluster.checkConverged()).toEqual([]);
    for (const node of ["A", "B"]) expect((await row(cluster, node, other))?.parent_id, node).toBeNull();
  });

  // A renames Plan, moves it under Other and tags it; B put Plan in the trash just after, so B's projection did not write those into
  // the trashed row (a trashed note is not edited). Bob brings Plan back on B: the row catches up with the agreed state, and nothing
  // the row held while in the trash is sent as a new change (it would undo A's).
  it("4. a note brought back here after it changed elsewhere while in the trash here: the row catches up, A's changes stay", async () => {
    cluster = await RealCluster.create(["A", "B"], seedWorld);
    await cluster.on("A", async () => {
      await updateNode(ws, plan, { title: "Plan, renamed on A", parent_id: other }, { actor: alice });
      await applyTagToNode({ workspaceId: ws, actor: alice, nodeId: plan, tagId: red });
    });
    await cluster.on("B", () => trashNode(bob, ws, plan));
    await cluster.quiesce();
    expect(await row(cluster, "B", plan), "B kept the trashed row as it was").toMatchObject({ title: "Plan", parent_id: null, deleted: true, tags: [] });
    await cluster.on("B", () => undeleteNode(bob, ws, plan));
    await cluster.quiesce();
    expect(await cluster.checkConverged()).toEqual([]);
    for (const node of ["A", "B"]) expect(await row(cluster, node, plan), node).toEqual({ title: "Plan, renamed on A", parent_id: other, deleted: false, tags: [red] });
  });

  // On B, Step (under Plan) went into the trash, then Plan, in two deletes. A wrote a note under Step before both (earlier in the
  // agreed order). Bringing back only Plan (the top of the trashed chain) leaves Step in the trash, since the two were deleted apart, and
  // the note has nowhere to go; bringing back Step brings Plan with it. Both go back into the trash, the note with them.
  it("5. a note written under a parent that is in the trash apart from the note above it", async () => {
    cluster = await RealCluster.create(["A", "B"], seedWorld);
    const stepNote = (await cluster.on("A", () => createNote({ actor: alice, workspaceId: ws, title: "Step", markdown: "s", parentId: plan, event: { uiContext: "t" } }))).node.id;
    await cluster.quiesce();
    const child = (await cluster.on("A", () => createNote({ actor: alice, workspaceId: ws, title: "Child", markdown: "c", parentId: stepNote, event: { uiContext: "t" } }))).node.id;
    await cluster.on("B", () => trashNode(bob, ws, stepNote));
    await cluster.on("B", () => trashNode(bob, ws, plan));
    await cluster.quiesce();
    expect(await cluster.checkConverged()).toEqual([]);
    for (const node of ["A", "B"]) for (const [name, id] of [["Plan", plan], ["Step", stepNote], ["Child", child]] as const) {
      expect((await row(cluster, node, id))?.deleted, `${node}: ${name}`).toBe(true);
    }
  });
});
