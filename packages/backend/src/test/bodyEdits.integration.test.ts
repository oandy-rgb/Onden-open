// The edit log of a note's text (migration 307 note_body_edits, services/bodyEdits.ts; docs/architecture/proposals/eg-walker-step1-2026-12-13.md §2 and
// §4 batch 1). The batch's acceptance, each case with what it pins:
//   ① every write path of §2.5's table records one row for its version, with the source it should have (typed, derived, system), and the count of
//     versions without an edit (sync_clock.body_edit_misses) stays 0 on each; a set-aside text, a change of the title alone (ops []) and two versions
//     of one transaction have theirs too; a raw write that mints a version and no edit is counted (control);
//   ② an exact row is its parent's text with the ops (the property test is bodyEdits.property.integration.test.ts; here on every row each test makes);
//   ③ a note deleted for good takes its edits with it (looked up in note_body_edits itself, not only the versions), and the note made again under its id
//     is a new generation whose first edit is not based on the old one;
//   recording the log never fails a save: an edit that cannot be recorded leaves the save as it was and is counted.
// Both engines: every node is a database of its own (helpers/stampedWorld.ts openNode), a PGlite or a database of the real server.
// realPostgresAlso: the commit-time count reads what the save's own connection wrote, and the save path spans two connections on a server
import { ChangeSet } from "@codemirror/state";
import { makePatch } from "@onden/markdown";
import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { q } from "../db.js";
import { updateTask } from "../modules/tasks/update.js";
import { createTaskNode } from "../services/tasksStore.js";
import { finishNewNote } from "../services/newNoteDerived.js";
import { namingNotesFollow } from "../services/spaces.js";
import { importMarkdownNote } from "../modules/importers/markdown/note.js";
import { applyBodyEditOps, type BodyEditOp } from "../spine/bodyEditOps.js";
import { countBodyEditMisses } from "../services/bodyEdits.js";
import { putBlob } from "../services/blobs.js";
import { repairBlockMarkers } from "../services/blockMarkerRepair.js";
import { restoreEvent } from "../services/eventRestore/restore.js";
import { updateNode } from "../services/nodeUpdate.js";
import { withEventTransaction } from "../spine/eventTransaction.js";
import { mutate } from "../spine/mutate.js";
import { countVersionMisses, recordVersion } from "../spine/noteVersions.js";
import { RealNode, onNode } from "./helpers/distSim/realNode.js";
import { registerShippedModules } from "./helpers/registerShippedModules.js";
import { seedQ } from "./helpers/seedQ.js";
import { setModulesOn } from "./helpers/setModulesOn.js";
import { buildSourceWorld, openNode, type SourceWorld } from "./helpers/stampedWorld.js";
import { isTestDatabase } from "./helpers/testDatabase.js";

registerShippedModules();

const open: RealNode[] = [];
afterEach(async () => { for (const n of open.splice(0)) await n.close().catch(() => undefined); });
const node = async (name: string) => { const n = await openNode(name); open.push(n); return n; };

type Edit = {
  version_key: string; kind: string; parent_keys: string[]; parent_by: string; source: string; lands: string; ops: BodyEditOp[]; gen: number;
  text: string; parent_text: string | null;
};
/** A note's body versions in the order they were made, each with its edit (null fields: none) and the texts of it and its parent. */
const editsOf = async (noteId: string): Promise<Array<Edit & { has_edit: boolean }>> => (await q<Edit & { has_edit: boolean }>(
  `SELECT v.version_key, v.kind, e.parent_keys, e.parent_by, e.source, e.lands, e.ops, e.gen, b.content AS text, e.version_key IS NOT NULL AS has_edit,
          (SELECT pb.content FROM note_versions p JOIN blobs pb ON pb.hash = p.content_hash
            WHERE p.note_id = v.note_id AND p.unit = 'body' AND p.version_key = e.parent_keys[1]) AS parent_text
     FROM note_versions v JOIN blobs b ON b.hash = v.content_hash
     LEFT JOIN note_body_edits e ON e.note_id = v.note_id AND e.version_key = v.version_key
    WHERE v.note_id = $1 AND v.unit = 'body' ORDER BY v.clock_wall NULLS FIRST, v.clock_counter, v.ordinal`, [noteId])).rows;
/** The last version's edit. */
const lastEdit = async (noteId: string) => (await editsOf(noteId)).at(-1)!;
/** ② on every row: an exact edit is its parent's text with the ops; every version but `created` has its edit; nothing is counted as missed. */
async function expectLogHolds(noteId: string): Promise<void> {
  for (const e of await editsOf(noteId)) {
    expect(e.has_edit, `${e.kind} ${e.version_key} has its edit`).toBe(e.kind !== "created");
    if (!e.has_edit) continue;
    expect(e.parent_text, `the parent of ${e.version_key} is a stored version`).not.toBeNull();
    if (e.lands === "exact") expect(applyBodyEditOps(e.parent_text!, e.ops), `${e.version_key}: parent + ops = its text`).toBe(e.text);
  }
  expect(await countBodyEditMisses()).toBe(0);
  expect(await countVersionMisses()).toBe(0);
}
const changesOf = (from: number, to: number, insert: string, length: number) => ({ changes: ChangeSet.of([{ from, to, insert }], length).toJSON(), device: "test-device" });
const newNote = async (world: SourceWorld, markdown: string, title = "Note") =>
  (await world.call("POST", "/api/nodes", { title, markdown, space_id: world.spaceA })).id as string;

describe.skipIf(!isTestDatabase())("each write path records the edit of its version (①)", () => {
  it("an editor save with its ChangeSet is typed; without one, or with one for another text, it is worked out; a title alone is an empty edit", async () => {
    const n = await node("edits-editor");
    const world = await buildSourceWorld(n);
    await onNode(n, async () => {
      const id = await newNote(world, "Hello world");
      const created = (await editsOf(id))[0]!;
      expect([created.kind, created.has_edit], "the version made with the note holds its whole text: no edit").toEqual(["created", false]);
      await world.call("PATCH", `/api/nodes/${id}`, { markdown: "Hello, world", base_markdown: "Hello world", body_change: changesOf(5, 5, ",", 11) });
      expect(await lastEdit(id)).toMatchObject({ source: "typed", lands: "exact", parent_by: "hash", parent_keys: [created.version_key], ops: [[5, 0, ","]] });
      const typed = (await lastEdit(id)).version_key;
      await world.call("PATCH", `/api/nodes/${id}`, { markdown: "Hello, world!" });
      expect(await lastEdit(id)).toMatchObject({ source: "derived", lands: "exact", parent_keys: [typed], ops: [[12, 0, "!"]] });
      // a ChangeSet for another text (a stale queue): not taken, worked out instead
      await world.call("PATCH", `/api/nodes/${id}`, { markdown: "Hello, world!?", base_markdown: "Hello, world!", body_change: changesOf(0, 0, "X", 3) });
      expect(await lastEdit(id)).toMatchObject({ source: "derived", ops: [[13, 0, "?"]] });
      const beforeRename = (await lastEdit(id)).version_key;
      await world.call("PATCH", `/api/nodes/${id}`, { title: "Renamed" });
      expect(await lastEdit(id), "the title alone: an empty edit on the version before").toMatchObject({ ops: [], parent_keys: [beforeRename], lands: "exact" });
      // edits a few characters apart stay apart (the anchors' diff joins them): a character that did not change keeps its identity
      await world.call("PATCH", `/api/nodes/${id}`, { markdown: "Hallo, warld!?" });
      expect((await lastEdit(id)).ops).toEqual([[1, 1, "a"], [8, 1, "a"]]);
      await expectLogHolds(id);
    });
  }, 120_000);

  it("an offline save based on an older text that the server merges with a newer one keeps the writer's edit as made: typed, merged, on the version it started from", async () => {
    const n = await node("edits-merged");
    const world = await buildSourceWorld(n);
    await onNode(n, async () => {
      const id = await newNote(world, "a\nb\nc");
      const base = (await editsOf(id))[0]!.version_key;
      await world.call("PATCH", `/api/nodes/${id}`, { markdown: "a\nB\nc", base_markdown: "a\nb\nc", body_change: changesOf(2, 3, "B", 5) });
      const held = (await lastEdit(id)).version_key;
      // the queued save of another device, made on "a\nb\nc"
      await world.call("PATCH", `/api/nodes/${id}`, { markdown: "a\nb\nC", base_markdown: "a\nb\nc", body_change: changesOf(4, 5, "C", 5) });
      expect((await q<{ markdown: string }>(`SELECT markdown FROM content_nodes WHERE id = $1`, [id])).rows[0]!.markdown).toBe("a\nB\nC");
      expect(await lastEdit(id)).toMatchObject({ source: "typed", lands: "merged", parent_by: "hash", parent_keys: [base, held], ops: [[4, 1, "C"]] });
      // the edit is on the version it started from; after it, the version the server merged it with (spine/bodyParents.ts)
      expect(applyBodyEditOps("a\nb\nc", (await lastEdit(id)).ops), "the edit applies to the text it was made on").toBe("a\nb\nC");
      await expectLogHolds(id);
    });
  }, 120_000);

  it("a save over a newer text that the writer wins whole is still a server merge: the edit log says merged, though the text stored is the writer's own", async () => {
    const n = await node("edits-won-whole");
    const world = await buildSourceWorld(n);
    await onNode(n, async () => {
      const id = await newNote(world, "a one\n\nb two");
      await world.call("PATCH", `/api/nodes/${id}`, { markdown: "a FIRST\n\nb two" });
      await world.call("PATCH", `/api/nodes/${id}`, { markdown: "a SECOND\n\nb two", base_markdown: "a one\n\nb two" });
      expect(await lastEdit(id)).toMatchObject({ text: "a SECOND\n\nb two", lands: "merged" });
      await expectLogHolds(id);
    });
  }, 120_000);

  it("a writer that knows the version it started from (a collaboration room) names it: parent_by editor; a key that does not hold that text is not taken", async () => {
    const n = await node("edits-named");
    const world = await buildSourceWorld(n);
    await onNode(n, async () => {
      const id = await newNote(world, "one");
      const made = (await editsOf(id))[0]!.version_key;
      await world.call("PATCH", `/api/nodes/${id}`, { markdown: "one two" });
      const second = (await lastEdit(id)).version_key;
      // the room's save: its confirmed ChangeSet on the text of the version it names
      await updateNode(world.ws, id, { markdown: "one two three" }, { actor: world.owner, baseMarkdown: "one two", basedOnVersion: second,
        bodyChange: changesOf(7, 7, " three", 7) });
      expect(await lastEdit(id)).toMatchObject({ parent_by: "editor", parent_keys: [second], source: "typed", lands: "exact", ops: [[7, 0, " three"]] });
      // a key whose text is not the base: found by the text instead
      await updateNode(world.ws, id, { markdown: "one two three four" }, { actor: world.owner, baseMarkdown: "one two three", basedOnVersion: made });
      expect(await lastEdit(id)).toMatchObject({ parent_by: "hash", parent_keys: [(await editsOf(id)).at(-2)!.version_key] });
      await expectLogHolds(id);
    });
  }, 120_000);

  it("a save that keeps the note's text where both changed: the set-aside text and the save each have their edit, both on the text the save started from", async () => {
    const n = await node("edits-set-aside");
    const world = await buildSourceWorld(n);
    await onNode(n, async () => {
      const id = await newNote(world, "a\nb\nc\nd\ne");
      const base = (await editsOf(id))[0]!.version_key;
      await world.call("PATCH", `/api/nodes/${id}`, { markdown: "a\nX\nc\nd\ne" });
      // the note keeps "X" and its text does not change, so the save mints no version of it: the text set aside is the version, on the text the save started from
      await updateNode(world.ws, id, { markdown: "a\nY\nc\nd\ne" }, { actor: world.owner, baseMarkdown: "a\nb\nc\nd\ne", keepOnConflict: "current" });
      const edits = await editsOf(id);
      expect(edits.map((e) => e.kind)).toEqual(["created", "updated", "set_aside"]);
      expect(edits[2]).toMatchObject({ lands: "exact", parent_keys: [base], source: "derived", text: "a\nY\nc\nd\ne", ops: [[2, 1, "Y"]] });
      // one that keeps the note's text on one line and changes another: both the set-aside text and the save have their edit
      await updateNode(world.ws, id, { markdown: "a\nZ\nc\nd\ne!" }, { actor: world.owner, baseMarkdown: "a\nb\nc\nd\ne", keepOnConflict: "current" });
      const [, , , aside, save] = await editsOf(id);
      expect(aside).toMatchObject({ kind: "set_aside", lands: "exact", parent_keys: [base], text: "a\nZ\nc\nd\ne!" });
      expect(save).toMatchObject({ kind: "updated", lands: "merged", parent_keys: [base], text: "a\nX\nc\nd\ne!" });
      expect(applyBodyEditOps("a\nb\nc\nd\ne", save!.ops), "the save's edit is the writer's, on the text it started from").toBe("a\nZ\nc\nd\ne!");
      await expectLogHolds(id);
    });
  }, 120_000);

  it("an AI's text patch, an import that updates a note, a task's line and a version restore or undo are worked out (derived)", async () => {
    const n = await node("edits-paths");
    const world = await buildSourceWorld(n);
    await onNode(n, async () => {
      await setModulesOn(world.ws, null);
      // AI: a text patch against the text it read (the MCP tool's write; services/patchedValue.ts resolves it under the lock)
      const ai = await newNote(world, "the plan for today");
      await updateNode(world.ws, ai, {}, { actor: world.owner, source: "agent", markdownPatch: makePatch("the plan for today", "the plan for tomorrow") });
      expect(await lastEdit(ai)).toMatchObject({ source: "derived", lands: "exact", text: "the plan for tomorrow" });
      await expectLogHolds(ai);

      // an import that updates the note it made before (re-import of the same file)
      const source = { id: randomUUID(), name: "edits" };
      const path = `edits-${randomUUID().slice(0, 6)}.md`;
      const first = await importMarkdownNote({ actor: world.owner, workspaceId: world.ws, source, file: { path, content: "first body" }, parentId: null, reuse: true });
      const imported = (first as { nodeId: string }).nodeId;
      await importMarkdownNote({ actor: world.owner, workspaceId: world.ws, source, file: { path, content: "first body, then more" }, parentId: null, reuse: true });
      expect(await lastEdit(imported)).toMatchObject({ source: "derived", lands: "exact", text: "first body, then more" });
      await expectLogHolds(imported);

      // the task page checks a task off: its line in the note changes
      const host = await newNote(world, "- [ ] water the plants {task}\n");
      const task = (await q<{ t: string }>(`SELECT task_id::text AS t FROM block_nodes WHERE note_id = $1 AND task_id IS NOT NULL`, [host])).rows[0]?.t;
      expect(task, "the line made a task").toBeTruthy();
      await updateTask(world.owner, task!, { status: "done" });
      expect((await lastEdit(host)).text).toContain("[x]");
      expect(await lastEdit(host)).toMatchObject({ source: "derived", lands: "exact" });
      await expectLogHolds(host);

      // a version restore and the undo of an edit
      const r = await newNote(world, "first");
      await world.call("PATCH", `/api/nodes/${r}`, { markdown: "second" });
      const created = (await q<{ id: string }>(`SELECT id::text FROM domain_events WHERE target_id = $1 AND event_type = 'NODE_CREATED'`, [r])).rows[0]!.id;
      await world.call("POST", `/api/nodes/${r}/versions/${created}/restore`, {});
      expect(await lastEdit(r)).toMatchObject({ kind: "restored", source: "derived", lands: "exact", text: "first" });
      const restoreEventId = (await q<{ id: string }>(`SELECT id::text FROM domain_events WHERE target_id = $1 AND event_type = 'NODE_RESTORED'`, [r])).rows[0]!.id;
      const undone = await restoreEvent(restoreEventId, { actor: world.owner, workspaceId: world.ws, cascade: false });
      expect("code" in undone ? undone : null).toBeNull();
      expect(await lastEdit(r)).toMatchObject({ source: "derived", lands: "exact", text: "second" });
      await expectLogHolds(r);
    });
  }, 180_000);

  it("a board's rename and a task's rename are empty edits on the version before; two saves of one note in one transaction chain, the second on the first", async () => {
    const n = await node("edits-renames");
    const world = await buildSourceWorld(n);
    await onNode(n, async () => {
      await setModulesOn(world.ws, null);
      const board = (await world.call("POST", "/api/canvases", { title: "Board" })).id as string;
      await world.call("PATCH", `/api/canvases/${board}`, { title: "Board two" });
      const [boardMade, boardRenamed] = await editsOf(board);
      expect(boardRenamed).toMatchObject({ ops: [], parent_keys: [boardMade!.version_key], lands: "exact" });
      await expectLogHolds(board);

      const task = await createTaskNode({ followNamingNotes: namingNotesFollow, workspaceId: world.ws, actor: world.owner, hostId: null, spaceId: world.spaceA,
        title: "call the dentist", markdown: "the one on the corner", finishBody: finishNewNote });
      await updateTask(world.owner, task, { title: "call the dentist at nine" });
      await expectLogHolds(task);
      expect((await editsOf(task)).filter((e) => e.has_edit).every((e) => e.ops.length === 0), "a task's rename leaves its text").toBe(true);

      const twice = await newNote(world, "a");
      await withEventTransaction(world.ws, async () => {
        await updateNode(world.ws, twice, { markdown: "a b" }, { actor: world.owner });
        await updateNode(world.ws, twice, { markdown: "a b c" }, { actor: world.owner });
      });
      const [made, first, second] = await editsOf(twice);
      expect(first).toMatchObject({ parent_keys: [made!.version_key], ops: [[1, 0, " b"]] });
      expect(second).toMatchObject({ parent_keys: [first!.version_key], ops: [[3, 0, " c"]] });
      await expectLogHolds(twice);
    });
  }, 180_000);

  it("the first version of a note this node holds is where a replay starts, as a created one is: a tag's first description has no edit and none is counted; its next has", async () => {
    const n = await node("edits-first");
    const world = await buildSourceWorld(n);
    await onNode(n, async () => {
      const tag = (await world.call("POST", "/api/tags", { name: `described-${randomUUID().slice(0, 6)}` })).id as string;
      await world.call("PATCH", `/api/nodes/${tag}`, { markdown: "what the tag is for" });
      expect((await editsOf(tag)).map((e) => [e.kind, e.has_edit]), "a tag's name is no version: its first description is the first here").toEqual([["updated", false]]);
      expect(await countBodyEditMisses()).toBe(0);
      await world.call("PATCH", `/api/nodes/${tag}`, { markdown: "what the tag is for, and when" });
      const [first, second] = await editsOf(tag);
      expect(second).toMatchObject({ has_edit: true, parent_keys: [first!.version_key], ops: [[19, 0, ", and when"]] });
      expect(await countBodyEditMisses()).toBe(0);
    });
  }, 120_000);

  it("a system job's change of a text (the block-marker repair) is marked system", async () => {
    const n = await node("edits-system");
    const world = await buildSourceWorld(n);
    await onNode(n, async () => {
      // a note as the app wrote it before block ids left the text, with the baseline version migration 220 gave it
      const id = randomUUID();
      const text = "段落 {考點} ^bb22\n";
      await seedQ(`INSERT INTO content_nodes (id, workspace_id, space_id, source_type, node_type, title, slug, markdown, anchor_form)
                   VALUES ($1, $2, $3, 'manual', 'content', 'Legacy', $4, $5, 0)`, [id, world.ws, world.spaceA, `legacy-${id.slice(0, 8)}`, text]);
      const hash = await putBlob(text);
      await seedQ(`INSERT INTO note_versions (workspace_id, note_id, unit, version_key, kind, title, content_hash, at, ordinal, recorded_by, author_kind)
                   VALUES ($1, $2, 'body', 'b:legacy', 'baseline', 'Legacy', $3, '2026-01-01T00:00:00.000000Z', 0, 'here', 'automatic')`, [world.ws, id, hash]);
      await repairBlockMarkers({ workspaceId: world.ws });
      expect(await lastEdit(id)).toMatchObject({ source: "system", lands: "exact", parent_keys: ["b:legacy"], text: "段落 {考點}\n" });
      expect(await countBodyEditMisses()).toBe(0);
    });
  }, 120_000);

  it("control: a raw write that mints a version and records no edit is counted (and the save stands); the counter is per workspace", async () => {
    const n = await node("edits-counted");
    const world = await buildSourceWorld(n);
    await onNode(n, async () => {
      const id = await newNote(world, "as it was");
      expect(await countBodyEditMisses()).toBe(0);
      await withEventTransaction(world.ws, () => mutate({
        actor: world.owner, workspaceId: world.ws, authority: { kind: "node", nodeId: id, op: "write_node" },
        event: { type: "NODE_UPDATED", targetType: "node", targetId: id, payload: { title: "Note" } },
        apply: async () => {
          await q(`UPDATE content_nodes SET markdown = 'changed behind the log' WHERE id = $1`, [id]);
          await recordVersion({ workspaceId: world.ws, noteId: id, unit: "body", contentHash: await putBlob("changed behind the log"), kind: "updated", title: "Note" });
        },
      }));
      expect((await q<{ markdown: string }>(`SELECT markdown FROM content_nodes WHERE id = $1`, [id])).rows[0]!.markdown).toBe("changed behind the log");
      expect(await countBodyEditMisses(world.ws)).toBe(1);
      expect(await countBodyEditMisses("00000000-0000-4000-8000-000000000000")).toBe(0);
      expect(await countVersionMisses()).toBe(0);
    });
  }, 120_000);

  it("recording never fails the save: an edit the database refuses leaves the save stored and is counted", async () => {
    const n = await node("edits-refused");
    const world = await buildSourceWorld(n);
    await onNode(n, async () => {
      const id = await newNote(world, "before");
      // the log's table refuses every row (as a broken database would): the save still commits
      await seedQ(`ALTER TABLE note_body_edits ADD CONSTRAINT refuse_all CHECK (false) NOT VALID`);
      await world.call("PATCH", `/api/nodes/${id}`, { markdown: "after" });
      expect((await q<{ markdown: string }>(`SELECT markdown FROM content_nodes WHERE id = $1`, [id])).rows[0]!.markdown).toBe("after");
      expect((await editsOf(id)).map((e) => [e.kind, e.has_edit])).toEqual([["created", false], ["updated", false]]);
      expect(await countBodyEditMisses()).toBe(1);
      expect(await countVersionMisses()).toBe(0);
      await seedQ(`ALTER TABLE note_body_edits DROP CONSTRAINT refuse_all`);
      await world.call("PATCH", `/api/nodes/${id}`, { markdown: "after, again" });
      expect(await lastEdit(id), "once the table takes rows: the next save's edit is on the version before").toMatchObject({ has_edit: true, ops: [[5, 0, ", again"]] });
    });
  }, 120_000);
});

describe.skipIf(!isTestDatabase())("a note deleted for good takes its edits with it (③)", () => {
  it("purged: no row of it in note_body_edits; made again under its id: generation 2, its first edit on the new note's own version", async () => {
    const n = await node("edits-purge");
    const world = await buildSourceWorld(n);
    await onNode(n, async () => {
      const X = randomUUID();
      await world.call("POST", "/api/nodes", { id: X, title: "X", markdown: "a secret line", space_id: world.spaceA });
      await world.call("PATCH", `/api/nodes/${X}`, { markdown: "a secret line, and another secret" });
      expect((await q(`SELECT 1 FROM note_body_edits WHERE note_id = $1`, [X])).rows).toHaveLength(1);
      await world.call("DELETE", `/api/nodes/${X}`);
      const plan = (await world.call("GET", `/api/nodes/${X}/purge-preview`)) as { ids: string[] };
      await world.call("POST", `/api/nodes/${X}/purge`, { expected_ids: plan.ids });
      expect((await q(`SELECT 1 FROM note_body_edits WHERE note_id = $1`, [X])).rows, "not a row of it is left").toEqual([]);
      expect((await q(`SELECT 1 FROM note_body_edits WHERE ops::text LIKE '%another secret%'`)).rows, "nor a word it inserted").toEqual([]);

      await world.call("POST", "/api/nodes", { id: X, title: "X again", markdown: "a secret line", space_id: world.spaceA });
      await world.call("PATCH", `/api/nodes/${X}`, { markdown: "a new line" });
      const [made, edited] = await editsOf(X);
      expect(edited).toMatchObject({ gen: 2, parent_keys: [made!.version_key] });
      await expectLogHolds(X);
    });
  }, 300_000);

  it("an edit naming another generation than its version's is refused (OD266); control: its own is stored", async () => {
    const n = await node("edits-gen");
    const world = await buildSourceWorld(n);
    await onNode(n, async () => {
      const id = await newNote(world, "one");
      await world.call("PATCH", `/api/nodes/${id}`, { markdown: "one two" });
      const { version_key: key } = await lastEdit(id);
      await seedQ(`DELETE FROM note_body_edits WHERE note_id = $1`, [id]);
      const insert = (gen: number) => seedQ(`INSERT INTO note_body_edits (workspace_id, note_id, version_key, gen, parent_keys, parent_by, source, lands, ops)
        VALUES ($1, $2, $3, $4, '{}', 'hash', 'derived', 'exact', '[]')`, [world.ws, id, key, gen]);
      expect(await insert(2).then(() => null, (error: { code?: string }) => error.code)).toBe("OD266");
      await insert(1);
      expect((await lastEdit(id)).gen).toBe(1);
    });
  }, 120_000);
});
