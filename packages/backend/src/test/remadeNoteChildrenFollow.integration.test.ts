// A note made here again under an id that notes still name (another device made them under it, and the note was deleted for good before they arrived) gets
// them back, and their subtree takes its space (a note is in its parent's space: content_nodes_check_space). That move is a domain operation like any move
// to a space (A3 of docs/research/sync-stage1-remaining-2026-12-09.md; services/spaces.ts): it is checked against the maker's current permissions (they may
// take each note out of its space and write the new one), records a NODE_SPACE_CHANGED for each note it moves, chained to the creation, and moves the
// workspace's membership_epoch (who can read those notes changed). A maker who may not move them is refused, and nothing is written.
// Negative controls: notes already in the new note's space, and a note made with no note naming it, move nothing, record nothing and leave the epoch.
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { q } from "../db.js";
import type { ActorCtx } from "../types.js";
import { createNote } from "../services/noteCreate.js";
import { createTaskNode } from "../services/tasksStore.js";
import { AuthorityError } from "../spine/mutate.js";
import { makeSpace } from "./helpers/spaceFixtures.js";
import { deleteWorkspaceActors } from "./helpers/setOwner.js";
import { seedQ } from "./helpers/seedQ.js";
import { persistActor } from "./helpers/persistActor.js";
import { setModulesOn } from "./helpers/setModulesOn.js";
import { registerShippedModules } from "./helpers/registerShippedModules.js";
import { systemActorFor } from "../spine/systemJobs.js";
import { mutate } from "../spine/mutate.js";
import { insertTaskNodeTx } from "../services/tasksStore.js";

registerShippedModules();
import { namingNotesFollow } from "../services/spaces.js";

describe.skipIf(!/_test\b/.test(process.env.DATABASE_URL ?? ""))("a note made again takes back the notes that name it, through the domain operation (A3)", () => {
  let workspaceId: string, owner: ActorCtx, member: ActorCtx, here: string, there: string, readOnly: string, keptIn: string;
  beforeAll(async () => {
    workspaceId = (await q<{ id: string }>("INSERT INTO workspaces(name,slug) VALUES('Remade note',$1) RETURNING id", [randomUUID()])).rows[0]!.id;
    await setModulesOn(workspaceId, null); // the modules' halves of a move (the site's rebuild, a task's line) run as in a workspace in use
    owner = await persistActor(workspaceId, { id: "", name: "Owner", role: "admin", type: "human" }); // the first actor is the owner
    member = (await q<ActorCtx>("INSERT INTO actors(workspace_id,name,type) VALUES($1,'Member','human') RETURNING id,name,type", [workspaceId])).rows[0]!;
    // a member takes a note out of a shared space where the space lets members move notes out (services/spaces.ts sourceAuthority)
    const moveOut = { publish: false, external_ai: true, backup: true, members_can_move_out: true };
    here = await makeSpace(workspaceId, "Here", [{ id: member.id, permission: "edit" }], moveOut);
    there = await makeSpace(workspaceId, "There", [{ id: member.id, permission: "edit" }], moveOut);
    readOnly = await makeSpace(workspaceId, "Read only", [{ id: member.id, permission: "view" }], moveOut);
    // a space whose members may edit but not take notes out (only who manages it may: services/spaces.ts sourceAuthority)
    keptIn = await makeSpace(workspaceId, "Kept in", [{ id: member.id, permission: "edit" }]);
    await seedQ(`INSERT INTO space_members (space_id, actor_id, permission) VALUES ($1, $2, 'edit')`, [readOnly, owner.id]); // the owner writes the host note there
  });
  afterAll(async () => {
    await seedQ("DELETE FROM content_nodes WHERE workspace_id=$1", [workspaceId]);
    await deleteWorkspaceActors(workspaceId);
  });

  /** A note in `space` with a child and a grandchild, then the note alone deleted for good (what a permanent delete that had not held the child leaves):
   *  the child names a note that is not here. */
  async function orphans(space: string): Promise<{ parent: string; child: string; grandchild: string }> {
    const [parent, child, grandchild] = [randomUUID(), randomUUID(), randomUUID()];
    const insert = (id: string, title: string, parentId: string | null) => seedQ(
      `INSERT INTO content_nodes(id,workspace_id,source_type,node_type,title,slug,markdown,parent_id,space_id) VALUES($1,$2,'manual','content',$3,$6,'',$4,$5)`,
      [id, workspaceId, title, parentId, space, `slug-${id}`]);
    await insert(parent, "Parent", null);
    await insert(child, "Child", parent);
    await insert(grandchild, "Grandchild", child);
    await seedQ("DELETE FROM content_nodes WHERE id = $1", [parent]);
    return { parent, child, grandchild };
  }
  const spaceOf = async (id: string) => (await q<{ s: string | null }>("SELECT space_id::text AS s FROM content_nodes WHERE id = $1", [id])).rows[0]?.s ?? null;
  const epoch = async () => (await q<{ e: string }>("SELECT membership_epoch::text AS e FROM workspaces WHERE id = $1", [workspaceId])).rows[0]!.e;
  const spaceChanges = async (ids: string[]) => (await q<{ target_id: string; triggered_by_event_id: string | null; actor_id: string }>(
    `SELECT target_id, triggered_by_event_id::text, actor_id FROM domain_events WHERE workspace_id = $1 AND event_type = 'NODE_SPACE_CHANGED' AND target_id = ANY($2::text[]) ORDER BY id`,
    [workspaceId, ids])).rows;
  const remake = (parent: string, space: string) => createNote({ actor: member, workspaceId, id: parent, title: "Parent", spaceId: space, event: { uiContext: "test.remake" } });

  it("the subtree takes the new note's space: one NODE_SPACE_CHANGED per note, chained to the creation, by the maker; the epoch moves", async () => {
    const { parent, child, grandchild } = await orphans(here);
    const before = await epoch();
    const made = await remake(parent, there);
    expect(await spaceOf(child)).toBe(there);
    expect(await spaceOf(grandchild)).toBe(there);
    const changes = await spaceChanges([child, grandchild]);
    expect(changes.map((c) => c.target_id).sort()).toEqual([child, grandchild].sort());
    for (const c of changes) {
      expect(c.actor_id).toBe(member.id);
      expect(c.triggered_by_event_id).toBe(made.eventId);
    }
    expect(BigInt(await epoch())).toBeGreaterThan(BigInt(before));
  });

  it("a maker who may not take the notes out of their space is refused, and nothing is written", async () => {
    const { parent, child, grandchild } = await orphans(readOnly);
    const before = await epoch();
    await expect(remake(parent, there)).rejects.toBeInstanceOf(AuthorityError); // 403 (httpError.ts)
    expect(await spaceOf(parent)).toBeNull();
    expect(await spaceOf(child)).toBe(readOnly);
    expect(await spaceOf(grandchild)).toBe(readOnly);
    expect(await spaceChanges([child, grandchild])).toEqual([]);
    expect(await epoch()).toBe(before);
  });

  it("an editor of a space that keeps its notes in (moving out needs who manages it) is refused too", async () => {
    const { parent, child } = await orphans(keptIn);
    const before = await epoch();
    await expect(remake(parent, there)).rejects.toBeInstanceOf(AuthorityError);
    expect(await spaceOf(parent)).toBeNull();
    expect(await spaceOf(child)).toBe(keptIn);
    expect(await epoch()).toBe(before);
  });

  it("a task made again under its id (a repeating task's next occurrence has a derived one) takes them back the same way", async () => {
    const { parent, child, grandchild } = await orphans(here);
    const before = await epoch();
    await createTaskNode({ followNamingNotes: namingNotesFollow, workspaceId, actor: member, id: parent, hostId: null, spaceId: there, title: "Task again" });
    expect(await spaceOf(child)).toBe(there);
    expect(await spaceOf(grandchild)).toBe(there);
    expect((await spaceChanges([child, grandchild])).map((c) => c.actor_id)).toEqual([member.id, member.id]);
    expect(BigInt(await epoch())).toBeGreaterThan(BigInt(before));
  });

  it("the published site is asked to rebuild with the move (who reads those notes changed), as after any move to a space", async () => {
    const { parent } = await orphans(here);
    const rebuilds = async () => (await q(`SELECT 1 FROM outbox WHERE workspace_id = $1 AND effect_kind = 'site_rebuild'`, [workspaceId])).rowCount;
    await seedQ(`DELETE FROM outbox WHERE workspace_id = $1 AND effect_kind = 'site_rebuild'`, [workspaceId]);
    await remake(parent, there);
    expect(await rebuilds()).toBe(1);
  });

  it("a note in a space that is gone (deleted) is refused as not found, never moved without its permission asked", async () => {
    const gone = await makeSpace(workspaceId, `Gone ${randomUUID().slice(0, 6)}`, [{ id: member.id, permission: "edit" }],
      { publish: false, external_ai: true, backup: true, members_can_move_out: true });
    const { parent, child } = await orphans(gone);
    await seedQ(`UPDATE spaces SET written_deleted_at = now(), deleted_at = now() WHERE id = $1`, [gone]);
    const before = await epoch();
    await expect(remake(parent, there)).rejects.toMatchObject({ status: 404, code: "not_found" });
    expect(await spaceOf(parent)).toBeNull();
    expect(await spaceOf(child)).toBe(gone);
    expect(await epoch()).toBe(before);
  });

  it("a task that is a line of a note the maker may not edit is refused (403), and the note keeps its line", async () => {
    const host = (await createNote({ actor: owner, workspaceId, title: "Locked host", markdown: "- [ ] Locked line {task}\n", spaceId: readOnly, event: { uiContext: "test.host" } })).node.id;
    const task = (await q<{ id: string }>(`SELECT id::text FROM content_nodes WHERE parent_id = $1 AND hidden`, [host])).rows[0]!.id;
    const parent = randomUUID();
    await seedQ(`INSERT INTO content_nodes(id,workspace_id,source_type,node_type,title,slug,markdown,space_id) VALUES($1,$2,'manual','content','Parent',$3,'',$4)`,
      [parent, workspaceId, `slug-${parent}`, here]);
    await seedQ(`UPDATE content_nodes SET parent_id = $2, space_id = $3 WHERE id = $1`, [task, parent, here]);
    await seedQ("DELETE FROM content_nodes WHERE id = $1", [parent]);
    const err = await remake(parent, there).then(() => null, (e: unknown) => e as { status?: number; code?: string });
    expect(err).toMatchObject({ status: 403, code: "task_line_note_not_writable" });
    expect(await spaceOf(parent)).toBeNull();
    expect(await spaceOf(task)).toBe(here);
    expect((await q(`SELECT 1 FROM block_nodes WHERE note_id = $1 AND task_id = $2`, [host, task])).rows).toHaveLength(1);
  });

  it("the task scheduler making a repeating task's next occurrence again holds its system authority: the notes follow without a space permission", async () => {
    const { parent, child } = await orphans(readOnly); // a space no person here may take notes out of but its owner
    const scheduler = systemActorFor("task-scheduler");
    await mutate({
      actor: scheduler, workspaceId, authority: { kind: "system" },
      event: { type: "NODE_CREATED", targetType: "node", targetId: parent, payload: { task: true } },
      apply: () => insertTaskNodeTx({ workspaceId, id: parent, maker: { actor: scheduler, follow: namingNotesFollow }, hostId: null, spaceId: there, title: "Next" }),
    });
    expect(await spaceOf(child)).toBe(there);
    expect((await spaceChanges([child])).map((c) => c.actor_id)).toEqual([scheduler.id]);
  });

  it("negative control: notes already in the new note's space move nothing, record nothing, and leave the epoch", async () => {
    const { parent, child } = await orphans(there);
    const before = await epoch();
    await remake(parent, there);
    expect(await spaceOf(child)).toBe(there);
    expect(await spaceChanges([child])).toEqual([]);
    expect(await epoch()).toBe(before);
  });

  it("negative control: a note no note names is made as before", async () => {
    const before = await epoch();
    const made = await remake(randomUUID(), there);
    expect(made.node.space_id).toBe(there);
    expect(await epoch()).toBe(before);
  });
});
