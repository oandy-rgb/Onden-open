// A repeating task ticked on its line in a journal note: the line goes to the next occurrence with an empty box, and
// ticking that same box again does not finish an occurrence whose day has not come.
// SAFETY: only runs against a *_test database; skips otherwise.
import { beforeAll, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import { randomUUID } from "node:crypto";
import { addDays, derivedIdName } from "@onden/markdown";
import { q } from "../db.js";
import { apiOnError } from "../httpError.js";
import { localDayId } from "../localDay.js";
import nodesRouter from "../routes/nodes.js";
import tasksRouter from "../modules/tasks/routes.js";
import { updateTask } from "../modules/tasks/update.js";
import { derivedId } from "../services/derivedIds.js";
import type { ActorCtx } from "../types.js";
import { persistActor } from "./helpers/persistActor.js";
import { registerShippedModules } from "./helpers/registerShippedModules.js";
import { isTestDatabase } from "./helpers/testDatabase.js";

let workspaceId = "";
let actor: ActorCtx = { id: "journal-line-admin", name: "Journal", role: "admin", type: "human" };
vi.mock("../db.js", async (original) => ({ ...await original<typeof import("../db.js")>(), getWorkspaceId: async () => workspaceId }));
const app = new Hono<{ Variables: { actor: ActorCtx | null } }>();
app.onError(apiOnError);
app.use("*", async (c, next) => { c.set("actor", actor); await next(); });
app.route("/nodes", nodesRouter);
app.route("/tasks", tasksRouter);
registerShippedModules();

const send = (url: string, method: string, body: unknown) =>
  app.request(url, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
const shown = async (id: string) => ((await (await app.request(`/nodes/${id}`)).json()) as { markdown: string }).markdown;
const tick = async (id: string) => {
  const body = await shown(id);
  expect(body).toContain("[ ]");
  expect((await send(`/nodes/${id}`, "PATCH", { markdown: body.replace("[ ]", "[x]"), base_markdown: body })).status).toBe(200);
};
const next = (id: string) => derivedId(derivedIdName.taskSuccessor(id));
const status = async (id: string) => (await q<{ v: string }>(`SELECT value AS v FROM node_attributes WHERE node_id = $1 AND key = '_task_status'`, [id])).rows[0]?.v;
const lined = async (note: string) => (await q<{ t: string }>(`SELECT task_id::text AS t FROM block_nodes WHERE note_id = $1`, [note])).rows[0]!.t;

describe.skipIf(!isTestDatabase())("a repeating task line in a journal note", () => {
  beforeAll(async () => {
    workspaceId = (await q<{ id: string }>("INSERT INTO workspaces(name,slug) VALUES('Journal lines',$1) RETURNING id", [randomUUID()])).rows[0]!.id;
    actor = await persistActor(workspaceId, actor);
  });

  it("ticked twice, it finishes one occurrence only", async () => {
    const res = await send("/nodes", "POST", { title: "2026-12-20", markdown: "- [ ] run {task}\n" });
    expect(res.status).toBe(201);
    const note = ((await res.json()) as { id: string }).id;
    const first = await lined(note);
    await updateTask(actor, first, { recur: "1d", when_date: localDayId() });
    await tick(note);
    expect(await status(first)).toBe("done");
    expect(await lined(note)).toBe(next(first));
    await tick(note);
    expect(await status(next(first))).toBe("todo");
    expect(await status(next(next(first)))).toBeUndefined();
    expect(await shown(note)).toContain("[ ]");
  });

  // The box drawn on a note line writes the task itself: PATCH /tasks/:id with `line_box`, not the note's text.
  const press = (id: string, line_box = true) => send(`/tasks/${id}`, "PATCH", { status: "done", ...(line_box ? { line_box } : {}) });
  const repeating = async (title: string, when: string) => {
    const res = await send("/nodes", "POST", { title, markdown: "- [ ] run {task}\n" });
    expect(res.status).toBe(201);
    const note = ((await res.json()) as { id: string }).id;
    const task = await lined(note);
    await updateTask(actor, task, { recur: "1d", when_date: when });
    return { note, task };
  };
  const tomorrow = () => addDays(localDayId(), 1);

  it("pressed twice on the drawn box, it finishes one occurrence only; the Tasks page may still finish it early", async () => {
    const { note, task } = await repeating("2026-12-21", localDayId());
    expect((await press(task)).status).toBe(200);
    expect(await lined(note)).toBe(next(task));
    const second = await press(next(task));
    expect(second.status).toBe(409);
    expect(((await second.json()) as { error: string }).error).toBe("task_not_due_yet");
    expect(await status(next(task))).toBe("todo");
    expect(await status(next(next(task)))).toBeUndefined();
    expect((await press(next(task), false)).status).toBe(200);
    expect(await status(next(task))).toBe("done");
  });

  it("the drawn box of a line in an ordinary note finishes a later day's occurrence", async () => {
    const { task } = await repeating("Plans", tomorrow());
    expect((await press(task)).status).toBe(200);
    expect(await status(task)).toBe("done");
  });
});
