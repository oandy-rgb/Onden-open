// One stamp number is one write (spine/stamps.ts stampTransaction, STAMP_NUMBER_CLASH_SQL): every stamp and head of one (origin, seq) says the same clock
// reading, author and device, or a node that is joined from this one refuses the whole workspace at the end (join_stamp_conflict).
//
// The case that broke it (production, 2026-11-23, one write of five stamps): deleting a task that was a line of a note. takeLineOut (modules/tasks/placement.ts)
// then cut the line's task link and retired its anchor BEFORE the note's save, outside any root: those writes got the trigger's stamp (no author, no device),
// and the save's root kept that stamp's number and named its author only from there on. So block_nodes.task and the note's anchors row (`*`) said nobody,
// the body, the anchors' places and the trashed task said the person. #2370 (f5cb40a2c, 2026-12-04) moved those writes into the save; stampTransaction now
// also names the root's author on what the transaction stamped before it, so a write outside the roots followed by a root can no longer split one number.
//
// SAFETY: only runs against a *_test database; skips otherwise.
import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import { q } from "../db.js";
import { db } from "../dbKysely.js";
import { apiOnError } from "../httpError.js";
import nodesRouter from "../routes/nodes.js";
import { withRequestDevice } from "../requestContext.js";
import { withEventTransaction } from "../spine/eventTransaction.js";
import { countWritesWithoutStamp } from "../spine/stamps.js";
import { retireAnchor } from "../services/blockAnchors/index.js";
import { updateNode } from "../services/nodeUpdate.js";
import { trashNode } from "../services/nodeTrash.js";
import { snapshotSourceNode } from "../services/stampedSnapshot.js";
import type { ActorCtx } from "../types.js";
import { persistActor } from "./helpers/persistActor.js";
import { registerShippedModules } from "./helpers/registerShippedModules.js";
import { expectOneContentPerStampNumber, stampNumberClashes } from "./helpers/stampInvariant.js";
import { isTestDatabase } from "./helpers/testDatabase.js";

const isTestDb = isTestDatabase();
const DEVICE = randomUUID();
let workspaceId = "";
let owner: ActorCtx = { id: "one-write-owner", name: "One write", role: "admin", type: "human" };
vi.mock("../db.js", async (original) => ({ ...await original<typeof import("../db.js")>(), getWorkspaceId: async () => workspaceId }));
const app = new Hono<{ Variables: { actor: ActorCtx | null } }>();
app.onError(apiOnError);
app.use("*", async (c, next) => { c.set("actor", owner); await withRequestDevice(DEVICE, next); });
app.route("/nodes", nodesRouter);
registerShippedModules();
const send = async (url: string, method: string, body: unknown = {}) => {
  const res = await app.request(url, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  expect(res.status, `${method} ${url}: ${await res.clone().text()}`).toBeLessThan(300);
  return res.json() as Promise<Record<string, unknown>>;
};
const bodyOf = async (id: string) => (await q<{ markdown: string }>("SELECT markdown FROM content_nodes WHERE id = $1", [id])).rows[0]!.markdown;
/** The task of the line titled `title` in note `noteId`, and the line's anchor. */
const taskOfLine = async (noteId: string, title: string) => (await q<{ task_id: string; block_ref: string }>(
  `SELECT b.task_id::text, b.block_ref FROM block_nodes b JOIN content_nodes t ON t.id = b.task_id
    WHERE b.note_id = $1 AND b.hidden_at IS NULL AND t.title = $2`, [noteId, title])).rows[0]!;
type Part = { table_name: string; row_key: string; field: string; author: string | null; device: string | null; wall: string; counter: number };
/** Every stamp and head of the write that stamped `table`.`row`.`field` last, with what each says of the write. */
const partsOfWriteOf = async (table: string, row: string, field: string): Promise<Part[]> => (await q<Part>(
  `WITH w AS (SELECT origin, seq FROM sync_stamps WHERE workspace_id = $1 AND table_name = $2 AND row_key = $3 AND field = $4)
   SELECT x.table_name, x.row_key, x.field, x.author, x.device::text, x.hlc_wall::text AS wall, x.hlc_counter AS counter FROM w,
     (SELECT table_name, row_key, field, origin, seq, author, device, hlc_wall, hlc_counter FROM sync_stamps WHERE workspace_id = $1
      UNION ALL SELECT table_name, row_key, field, origin, seq, author, device, hlc_wall, hlc_counter FROM sync_stamp_heads WHERE workspace_id = $1) x
    WHERE x.origin = w.origin AND x.seq = w.seq ORDER BY 1, 2, 3`, [workspaceId, table, row, field])).rows;

describe.skipIf(!isTestDb)("one stamp number is one write: every stamp and head of it names the same author, device and time", () => {
  beforeAll(async () => {
    workspaceId = (await q<{ id: string }>("INSERT INTO workspaces(name,slug) VALUES('One write',$1) RETURNING id", [randomUUID()])).rows[0]!.id;
    owner = await persistActor(workspaceId, owner);
  });

  it("the old order of deleting a task line (link and anchor written before the save, then the task trashed) is one write of the person", async () => {
    const noteId = (await send("/nodes", "POST", { title: `筆記 ${randomUUID().slice(0, 6)}`, markdown: "前言\n\n- [ ] 要刪 {task}\n- [ ] 留下 {task}\n" })).id as string;
    const { task_id: taskId, block_ref: ref } = await taskOfLine(noteId, "要刪");
    const before = await countWritesWithoutStamp(workspaceId);
    await withRequestDevice(DEVICE, () => withEventTransaction(workspaceId, async () => {
      // what takeLineOut did before #2370: two writes outside any root, in the transaction of the save
      await db.updateTable("block_nodes").set({ task_id: null }).where("workspace_id", "=", workspaceId).where("task_id", "=", taskId).execute();
      await retireAnchor(workspaceId, noteId, ref);
      const body = await bodyOf(noteId);
      await updateNode(workspaceId, noteId, { markdown: body.replace("- [ ] 要刪 {task}\n", "") }, { actor: owner, baseMarkdown: body });
      await trashNode(owner, workspaceId, taskId);
    }));
    // the writes outside the roots are still counted: the transaction began without one
    expect(await countWritesWithoutStamp(workspaceId)).toBe(before + 1);
    const parts = await partsOfWriteOf("content_nodes", noteId, "body");
    // the write reached the link, the note's body and the task's trash: one number for all of them
    expect(parts.map((p) => `${p.table_name} ${p.field}`)).toEqual(expect.arrayContaining(["block_nodes task", "content_nodes body", "content_nodes deleted"]));
    expect(parts.filter((p) => p.table_name === "content_nodes" && p.field === "deleted").map((p) => p.row_key)).toEqual([taskId]);
    for (const p of parts) expect({ at: `${p.table_name} ${p.row_key} ${p.field}`, author: p.author, device: p.device }).toEqual({ at: `${p.table_name} ${p.row_key} ${p.field}`, author: owner.id, device: DEVICE });
    expect(new Set(parts.map((p) => `${p.wall}/${p.counter}`)).size).toBe(1);
    await expectOneContentPerStampNumber(workspaceId, "a task line deleted in the old order");
  });

  it("deleting a task line today, saving its note with a new task line and another anchor, and trashing a note leave every write whole", async () => {
    const noteId = (await send("/nodes", "POST", { title: `筆記 ${randomUUID().slice(0, 6)}`, markdown: "第一段\n\n- [ ] 一 {task}\n- [ ] 二 {task}\n" })).id as string;
    const other = (await send("/nodes", "POST", { title: `另一則 ${randomUUID().slice(0, 6)}`, markdown: "會被丟掉" })).id as string;
    const { task_id: taskId } = await taskOfLine(noteId, "一");
    await send(`/nodes/${taskId}`, "DELETE");
    // the delete is one write of the person: the task's trash, the note's body without the line, and every part of it name them
    const parts = await partsOfWriteOf("content_nodes", taskId, "deleted");
    expect(parts.some((p) => p.table_name === "content_nodes" && p.field === "body" && p.row_key === noteId)).toBe(true);
    expect(new Set(parts.map((p) => `${p.author}/${p.device}`))).toEqual(new Set([`${owner.id}/${DEVICE}`]));
    await send(`/nodes/${noteId}`, "PATCH", { markdown: `${await bodyOf(noteId)}\n新的一段\n\n- [ ] 三 {task}\n` });
    await send(`/nodes/${other}`, "DELETE");
    await expectOneContentPerStampNumber(workspaceId, "task delete, save, trash");
  });

  it("a write outside any root followed by a root in the same transaction: the first stamps get the root's author and device too", async () => {
    const noteId = (await send("/nodes", "POST", { title: `筆記 ${randomUUID().slice(0, 6)}`, markdown: "x" })).id as string;
    const loose = randomUUID();
    await withRequestDevice(DEVICE, () => withEventTransaction(workspaceId, async () => {
      await q(`INSERT INTO content_nodes (id, workspace_id, source_type, node_type, title, slug, space_id)
               SELECT $1, workspace_id, 'manual', 'content', 'loose', $2, space_id FROM content_nodes WHERE id = $3`, [loose, `loose-${loose}`, noteId]);
      await updateNode(workspaceId, noteId, { markdown: "y" }, { actor: owner });
    }));
    const parts = await partsOfWriteOf("content_nodes", noteId, "body");
    expect(parts.filter((p) => p.row_key === loose).map((p) => [p.field, p.author, p.device])).toEqual([["*", owner.id, DEVICE]]);
    await expectOneContentPerStampNumber(workspaceId, "a loose write before a root");
  });

  it("a workspace holding a split write is no snapshot source: refused before anything is read, naming the write", async () => {
    const noteId = (await send("/nodes", "POST", { title: `筆記 ${randomUUID().slice(0, 6)}`, markdown: "- [ ] 一 {task}\n" })).id as string;
    const [{ origin, seq }] = (await q<{ origin: string; seq: string }>(
      `SELECT origin, seq::text FROM sync_stamps WHERE workspace_id = $1 AND table_name = 'content_nodes' AND row_key = $2 AND field = '*'`, [workspaceId, noteId])).rows as [{ origin: string; seq: string }];
    await expect(snapshotSourceNode(workspaceId)).resolves.toBe(origin);
    // the production data: one part of the write without its author and device (planted; no write makes it any more)
    await q(`UPDATE sync_stamps SET author = NULL, device = NULL WHERE workspace_id = $1 AND table_name = 'content_nodes' AND row_key = $2 AND field = '*'`, [workspaceId, noteId]);
    expect(await stampNumberClashes(workspaceId)).toEqual([`${origin}:${seq}`]);
    await expect(snapshotSourceNode(workspaceId)).rejects.toMatchObject({ status: 409, code: "snapshot_stamp_conflict", message: expect.stringContaining(`${origin}:${seq}`) });
    // put back, for the other tests of this file
    await q(`UPDATE sync_stamps SET author = $3, device = $4 WHERE workspace_id = $1 AND table_name = 'content_nodes' AND row_key = $2 AND field = '*'`, [workspaceId, noteId, owner.id, DEVICE]);
    await expect(snapshotSourceNode(workspaceId)).resolves.toBe(origin);
  });
});
