// Task lines (B4, docs/architecture/block-nodes.md): `- [ ] text {task}` in a
// note is a task, both ways —
//   * saving the line makes its task (#task made first when missing);
//   * ticking / unticking the box completes / reopens it; its text is the title;
//   * completing it in Tasks ticks the box; its title is the line's (409 there);
//   * removing {task} trashes the task, putting it back restores it (due kept).
//
// SAFETY: only runs against a *_test database; skips otherwise.
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ChangeSet } from "@codemirror/state";
import { Hono } from "hono";
import { randomUUID } from "node:crypto";
import { q } from "../db.js";
import { apiOnError } from "../httpError.js";
import nodesRouter from "../routes/nodes.js";
import tasksRouter, { addTaskUnderNote } from "../modules/tasks/routes.js";
import { tasksForSavedNote } from "../services/tasksStore.js";
import { withIdempotencyKey } from "../spine/mutate.js";
import type { SavedTasks } from "@onden/contract";
import type { ActorCtx } from "../types.js";
import { persistActor } from "./helpers/persistActor.js";
import { seedQ } from "./helpers/seedQ.js";
import { registerShippedModules } from "./helpers/registerShippedModules.js";

const isTestDb = /_test\b/.test(process.env.DATABASE_URL ?? "");
let workspaceId = "";
let actor: ActorCtx = { id: "block-tasks-admin", name: "Tasks", role: "admin", type: "human" };
vi.mock("../db.js", async (original) => ({ ...await original<typeof import("../db.js")>(), getWorkspaceId: async () => workspaceId }));
const app = new Hono<{ Variables: { actor: ActorCtx | null } }>();
app.onError(apiOnError);
app.use("*", async (c, next) => {
  c.set("actor", actor);
  const key = c.req.header("Idempotency-Key");
  if (key) await withIdempotencyKey(key, next);
  else await next();
});
app.route("/nodes", nodesRouter);
app.route("/tasks", tasksRouter);
app.post("/nodes/:id/tasks", addTaskUnderNote);
registerShippedModules();
const send = (url: string, method: string, body: unknown = {}, headers: Record<string, string> = {}) =>
  app.request(url, { method, headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });
const bodyOf = async (id: string) => (await q<{ markdown: string }>("SELECT markdown FROM content_nodes WHERE id = $1", [id])).rows[0]!.markdown;
type Task = { id: string; title: string; status: string; due: string | null; deleted: boolean; parent_id: string };
const tasksOf = async (noteId: string): Promise<Task[]> => (await q<Task>(
  `SELECT t.id::text, t.title, s.value AS status, d.value AS due, t.deleted_at IS NOT NULL AS deleted, t.parent_id::text
     FROM content_nodes t
     JOIN node_attributes s ON s.node_id = t.id AND s.key = '_task_status'
     LEFT JOIN node_attributes d ON d.node_id = t.id AND d.key = '_task_when'
    WHERE t.parent_id = $1 ORDER BY t.created_at`, [noteId])).rows;
const save = (id: string, markdown: string) => send(`/nodes/${id}`, "PATCH", { markdown });

describe.skipIf(!isTestDb)("task lines (B4)", () => {
  let noteId = "";
  beforeAll(async () => {
    workspaceId = (await q<{ id: string }>("INSERT INTO workspaces(name,slug) VALUES('Block tasks',$1) RETURNING id", [randomUUID()])).rows[0]!.id;
    actor = await persistActor(workspaceId, actor);
  });
  // A fresh note per test: none starts from the line another test ticked,
  // renamed or untasked.
  beforeEach(async () => {
    const res = await send("/nodes", "POST", { title: `習慣 ${randomUUID().slice(0, 6)}`, markdown: "- [ ] 寫下三個想培養的習慣 {task}\n- [ ] 只是勾選框\n" });
    expect(res.status).toBe(201);
    const created = await res.json() as { id: string };
    expect(created).not.toHaveProperty("saved_tasks");
    noteId = created.id;
  });

  it("returns visible tasks on request when rescued text is kept as a new note", async () => {
    const id = randomUUID();
    const response = await send("/nodes", "POST", {
      id, title: "Recovered", markdown: "Reading\n- [ ] Read chapter nine {task}", return_tasks: true,
    });
    expect(response.status).toBe(201);
    const saved = await response.json() as { id: string; saved_tasks?: SavedTasks };
    expect(saved.id).toBe(id);
    const tasks = await tasksOf(id);
    expect(tasks).toEqual([expect.objectContaining({ title: "Read chapter nine", deleted: false })]);
    expect(saved.saved_tasks?.rows).toEqual([expect.objectContaining({ id: tasks[0]!.id, node_id: id, title: "Read chapter nine" })]);
    expect(saved.saved_tasks?.head).toMatch(/^[1-9]\d*$/);
  });

  it.each([
    ["closing on the last line of the formula", "$$\\begin{aligned}\na &= b\n\\end{aligned}$$"],
    ["a closing `$$` after text", "$$\nx = 1 $$"],
    ["a line that only starts with `$$`", "$$ 很貴"],
    ["a formula saved halfway", "$$\n\\frac{a}{7}"],
  ])("a formula typed above task lines (%s) leaves the tasks as they were", async (_name, formula) => {
    const before = await tasksOf(noteId);
    expect(before).toHaveLength(1);
    const lines = await bodyOf(noteId);
    for (const typed of ["$$", formula]) {
      expect((await save(noteId, `${typed}\n\n${lines}`)).status).toBe(200);
      expect(await tasksOf(noteId)).toEqual(before);
    }
  });

  // The words kept of a line that was without its tag for a save have no tag, and the time is over half of a short line.
  describe.each(["tel", "買牛奶"])("a short title, %s, whose tag was taken off and put back", (title) => {
    const TIMED = `- [ ] 15:00–16:00 ${title} {task}\n`;
    const PLAIN = `- [ ] ${title} {task}\n`;
    const taggedAgain = async (body: string) => {
      const res = await send("/nodes", "POST", { title: randomUUID(), markdown: body });
      expect(res.status).toBe(201);
      noteId = (await res.json() as { id: string }).id;
      for (const text of [body.replace(" {task}", ""), body]) expect((await save(noteId, text)).status).toBe(200);
      const live = (await tasksOf(noteId)).filter((row) => !row.deleted);
      expect(live.map((row) => row.title)).toEqual([title]);
      return live[0]!.id;
    };
    const expectSame = async (id: string, body: string) => {
      expect(await bodyOf(noteId)).toBe(body);
      expect((await tasksOf(noteId)).filter((row) => !row.deleted).map((row) => row.id)).toEqual([id]);
    };

    it.each([
      ["gets a time in the app", PLAIN, { time: "15:00", until: "16:00" }, TIMED],
      ["loses its time in the app", TIMED, { time: null }, PLAIN],
    ])("stays the same task when it %s", async (_, from, change, to) => {
      const id = await taggedAgain(from);
      expect((await send(`/tasks/${id}`, "PATCH", change)).status).toBe(200);
      await expectSame(id, to);
    });

    it("stays the same task when its time is typed or deleted on the line", async () => {
      const id = await taggedAgain(TIMED);
      expect((await save(noteId, PLAIN)).status).toBe(200);
      await expectSame(id, PLAIN);
      expect((await save(noteId, TIMED)).status).toBe(200);
      await expectSame(id, TIMED);
    });
  });

  describe("a title selected and typed over in the editor", () => {
    const newNote = async (markdown: string) => {
      const res = await send("/nodes", "POST", { title: randomUUID(), markdown });
      expect(res.status).toBe(201);
      noteId = (await res.json() as { id: string }).id;
      return (await tasksOf(noteId)).map((row) => row.id);
    };
    const edit = async (body: string, change: { from: number; to: number; insert: string }) => {
      const markdown = body.slice(0, change.from) + change.insert + body.slice(change.to);
      const res = await send(`/nodes/${noteId}`, "PATCH", { markdown, base_markdown: body, body_change: { changes: ChangeSet.of(change, body.length).toJSON(), device: "test" } });
      expect(res.status).toBe(200);
      return (await tasksOf(noteId)).map((row) => [row.id, row.title, row.deleted]);
    };

    it.each([["寫下三個想培養的習慣", "打電話給房東"], ["Write three habits I want", "Call the landlord"]])("keeps the task of %s, now %s", async (was, now) => {
      const body = `- [ ] ${was} {task}\n`;
      const [id] = await newNote(body);
      expect(await edit(body, { from: 6, to: 6 + was.length, insert: now })).toEqual([[id, now, false]]);
    });

    it("does not give a deleted line's task to the one written in its place", async () => {
      const line = "- [ ] 寫下三個想培養的習慣 {task}\n";
      const body = `${line}- [ ] 別的事 {task}\n`;
      const [gone, other] = await newNote(body);
      const rows = await edit(body, { from: 0, to: line.length, insert: "- [ ] 打電話給房東 {task}\n" });
      expect(rows.find(([id]) => id === gone)).toEqual([gone, "寫下三個想培養的習慣", true]);
      expect(rows.find(([id]) => id === other)).toEqual([other, "別的事", false]);
    });
  });

  it("keeps the ordinary create response when there is no initial body", async () => {
    const response = await send("/nodes", "POST", { title: "Blank", return_tasks: true });
    expect(response.status).toBe(201);
    expect(await response.json()).not.toHaveProperty("saved_tasks");
  });

  it("a text save can return the note’s visible tasks at the commit, including the last removal", async () => {
    const change = async (markdown: string) => {
      const response = await send(`/nodes/${noteId}`, "PATCH", { markdown, return_tasks: true });
      expect(response.status).toBe(200);
      return await response.json() as { saved_tasks: SavedTasks };
    };
    const added = await change("- [ ] 練琴 {task}\n- [ ] 游泳 {task}\n");
    expect(added.saved_tasks.head).toMatch(/^[1-9]\d*$/);
    expect(added.saved_tasks.rows.map(row => row.node_id)).toEqual([noteId, noteId]);
    expect(added.saved_tasks.rows.map(row => row.title).sort()).toEqual(["游泳", "練琴"]);
    const removed = await change("今天休息");
    expect(removed.saved_tasks.rows).toEqual([]);
    expect(BigInt(removed.saved_tasks.head)).toBeGreaterThan(BigInt(added.saved_tasks.head));
    const ordinary = await save(noteId, "沒有要求回傳任務");
    expect(await ordinary.json()).not.toHaveProperty("saved_tasks");
  });

  it("merged saves return the merged tasks alongside body_version; noop and title-only saves omit saved_tasks", async () => {
    const base = "- [ ] 甲 {task}\n- [ ] 乙 {task}\n";
    const first = await send(`/nodes/${noteId}`, "PATCH", { markdown: base, return_tasks: true });
    expect(first.status).toBe(200);
    expect(await first.json()).toHaveProperty("body_version");
    expect((await save(noteId, `${base}- [ ] 丙 {task}\n`)).status).toBe(200);
    // Second writer starts from the older base and adds a task on another line: three-way merge keeps both.
    const merged = await send(`/nodes/${noteId}`, "PATCH", {
      markdown: `- [ ] 丁 {task}\n${base}`,
      base_markdown: base,
      return_tasks: true,
    });
    expect(merged.status).toBe(200);
    const mergedBody = await merged.json() as { body_version?: string; saved_tasks?: { rows: Task[] } };
    expect(mergedBody.body_version).toBeTruthy();
    expect(mergedBody.saved_tasks?.rows.map(row => row.title).sort()).toEqual(["丁", "丙", "乙", "甲"]);
    // Re-saving the stored text is a noop: body_version is returned, saved_tasks is omitted.
    const current = await bodyOf(noteId);
    const noop = await send(`/nodes/${noteId}`, "PATCH", { markdown: current, return_tasks: true });
    expect(noop.status).toBe(200);
    const noopBody = await noop.json() as Record<string, unknown>;
    expect(noopBody.noop).toBe(true);
    expect(noopBody).toHaveProperty("body_version");
    expect(noopBody).not.toHaveProperty("saved_tasks");
    // Title-only save does not touch markdown, so saved_tasks is omitted even when requested.
    const renamed = await send(`/nodes/${noteId}`, "PATCH", { title: `改名 ${randomUUID().slice(0, 6)}`, return_tasks: true });
    expect(renamed.status).toBe(200);
    expect(await renamed.json()).not.toHaveProperty("saved_tasks");
  });

  it("an Idempotency-Key retry short-circuits with deduped without overwriting saved tasks", async () => {
    const key = randomUUID();
    const first = await send(`/nodes/${noteId}`, "PATCH", { markdown: "- [ ] 練琴 {task}\n- [ ] 游泳 {task}\n", return_tasks: true }, { "Idempotency-Key": key });
    expect(first.status).toBe(200);
    expect(((await first.json()) as { saved_tasks: { rows: Task[] } }).saved_tasks.rows.map(row => row.title).sort()).toEqual(["游泳", "練琴"]);
    const replay = await send(`/nodes/${noteId}`, "PATCH", { markdown: "重送不該蓋掉", return_tasks: true }, { "Idempotency-Key": key });
    expect(replay.status).toBe(200);
    expect(await replay.json()).toEqual({ deduped: true });
    expect((await tasksOf(noteId)).filter(row => !row.deleted).map(row => row.title).sort()).toEqual(["游泳", "練琴"]);
  });

  it("tasksForSavedNote returns nothing to an actor who cannot read the note’s space", async () => {
    expect((await save(noteId, "- [ ] 練琴 {task}\n- [ ] 游泳 {task}\n")).status).toBe(200);
    const outsider: ActorCtx = { id: randomUUID(), name: "Outsider", role: "member", type: "human" };
    expect(await tasksForSavedNote(outsider, workspaceId, noteId)).toEqual([]);
    expect((await tasksForSavedNote(actor, workspaceId, noteId)).map(row => row.title).sort()).toEqual(["游泳", "練琴"]);
  });

  it("a `- [ ] … {task}` line makes its task (referencing the tasks function, and no tag); a plain box does not", async () => {
    const tasks = await tasksOf(noteId);
    expect(tasks).toHaveLength(1);
    expect(tasks[0]).toMatchObject({ title: "寫下三個想培養的習慣", status: "todo", deleted: false, parent_id: noteId });
    expect((await q("SELECT 1 FROM function_refs WHERE holder_node_id=$1 AND function_id='tasks'", [tasks[0]!.id])).rows).toHaveLength(1);
    expect((await q("SELECT 1 FROM node_tags WHERE node_id=$1", [tasks[0]!.id])).rows).toHaveLength(0);
    // `{task}` is a reserved word, never a tag: the save made no `task` tag and the block holds none.
    expect((await q("SELECT 1 FROM content_nodes WHERE workspace_id=$1 AND node_type='class_tag' AND lower(title)='task'", [workspaceId])).rows).toHaveLength(0);
    expect((await q("SELECT 1 FROM block_node_tags bt JOIN block_nodes b ON b.id=bt.block_node_id WHERE b.note_id=$1", [noteId])).rows).toHaveLength(0);
    expect((await q("SELECT 1 FROM block_nodes WHERE note_id=$1 AND task_id=$2", [noteId, tasks[0]!.id])).rows).toHaveLength(1);
  });

  it("ticking the box completes it; editing the text renames it; unticking reopens it", async () => {
    const body = await bodyOf(noteId);
    expect((await save(noteId, body.replace("- [ ] 寫下三個想培養的習慣", "- [x] 寫下三個想培養的習慣"))).status).toBe(200);
    expect((await tasksOf(noteId))[0]).toMatchObject({ status: "done" });
    const ticked = await bodyOf(noteId);
    expect((await save(noteId, ticked.replace("- [x] 寫下三個想培養的習慣", "- [ ] 寫下五個習慣"))).status).toBe(200);
    expect((await tasksOf(noteId))[0]).toMatchObject({ title: "寫下五個習慣", status: "todo" });
  });

  it("completing it in Tasks ticks the line; its title is refused there (409)", async () => {
    const [task] = await tasksOf(noteId);
    expect((await send(`/tasks/${task!.id}`, "PATCH", { status: "done" })).status).toBe(200);
    expect(await bodyOf(noteId)).toMatch(/^- \[x\] 寫下三個想培養的習慣 \{task\}/);
    expect((await send(`/tasks/${task!.id}`, "PATCH", { status: "todo" })).status).toBe(200);
    expect(await bodyOf(noteId)).toMatch(/^- \[ \] 寫下三個想培養的習慣 \{task\}/);
    const renamed = await send(`/tasks/${task!.id}`, "PATCH", { title: "別的" });
    expect(renamed.status).toBe(409);
    expect(await renamed.json()).toEqual({ error: "task_is_a_line" });
    // Its due date is the task's own (the line doesn't carry one).
    expect((await send(`/tasks/${task!.id}`, "PATCH", { due_date: "2026-10-20" })).status).toBe(200);
  });

  it("removing {task} trashes the task; putting it back restores it with its due date", async () => {
    const [task] = await tasksOf(noteId);
    expect((await send(`/tasks/${task!.id}`, "PATCH", { due_date: "2026-10-20" })).status).toBe(200);
    const body = await bodyOf(noteId);
    expect((await save(noteId, body.replace(" {task}", ""))).status).toBe(200);
    expect((await tasksOf(noteId))[0]).toMatchObject({ deleted: true });
    expect((await save(noteId, body)).status).toBe(200);
    expect((await tasksOf(noteId))[0]).toMatchObject({ deleted: false, due: "2026-10-20", title: "寫下三個想培養的習慣" });
    expect(await tasksOf(noteId)).toHaveLength(1);
  });

  // A `{task}` paragraph with no box (tagged before the box came with the tag, AI/MCP writes, imports) heals on its first tick or time.
  describe("a {task} line with no box", () => {
    // The task of a `{task}` line is only ever made from a boxed line, so the state is made as it was left by older
    // versions: the task exists, linked, and the note's line lost (or never had) its box.
    const boxless = async () => {
      const res = await send("/nodes", "POST", { title: `無框 ${randomUUID().slice(0, 6)}`, markdown: "- [ ] 給你可以 {task}\n" });
      expect(res.status).toBe(201);
      const id = ((await res.json()) as { id: string }).id;
      const [task] = await tasksOf(id);
      expect(task).toBeDefined();
      // Saving it without the box trashes the task (it is no longer a task line); bring the task back, still linked.
      expect((await save(id, "給你可以 {task}\n")).status).toBe(200);
      await seedQ("UPDATE content_nodes SET deleted_at = NULL WHERE id = $1", [task!.id]);
      return { id, task: task! };
    };
    const linked = async (id: string, taskId: string) =>
      (await q("SELECT 1 FROM block_nodes WHERE note_id=$1 AND task_id=$2 AND hidden_at IS NULL", [id, taskId])).rows.length;

    it("ticking it in Tasks adds the box, ticked, and the task stays the same one", async () => {
      const { id, task } = await boxless();
      expect((await send(`/tasks/${task.id}`, "PATCH", { status: "done" })).status).toBe(200);
      expect(await bodyOf(id)).toBe("- [x] 給你可以 {task}\n");
      expect(await tasksOf(id)).toMatchObject([{ id: task.id, status: "done", deleted: false }]);
      expect(await linked(id, task.id)).toBe(1);
      // Ticking the new box in the note reopens that same task.
      expect((await save(id, "- [ ] 給你可以 {task}\n")).status).toBe(200);
      expect(await tasksOf(id)).toMatchObject([{ id: task.id, status: "todo" }]);
    });

    it("giving it a time adds the box and writes the time", async () => {
      const { id, task } = await boxless();
      expect((await send(`/tasks/${task.id}`, "PATCH", { time: "15:00" })).status).toBe(200);
      expect(await bodyOf(id)).toBe("- [ ] 15:00 給你可以 {task}\n");
      expect(await linked(id, task.id)).toBe(1);
    });

    it("a paragraph of several lines is split into one task per line, and this task stays the first line's", async () => {
      const { id, task } = await boxless();
      expect((await save(id, "給你可以\n交報告 {task}\n")).status).toBe(200);
      await seedQ("UPDATE content_nodes SET deleted_at = NULL WHERE id = $1", [task.id]);
      expect((await send(`/tasks/${task.id}`, "PATCH", { status: "done" })).status).toBe(200);
      expect(await bodyOf(id)).toBe("- [x] 給你可以 {task}\n- [ ] 交報告 {task}\n");
      expect((await tasksOf(id)).filter((t) => !t.deleted)).toHaveLength(2);
    });

    it("cancelling alone leaves the line as it is", async () => {
      const { id, task } = await boxless();
      expect((await send(`/tasks/${task.id}`, "PATCH", { status: "cancelled" })).status).toBe(200);
      expect(await bodyOf(id)).toBe("給你可以 {task}\n");
    });
  });
});
