// The note editor's own edits around a task line, saved as the editor saves them (the text and its ChangeSet):
// the line keeps the same task, with its date.
//
// SAFETY: only runs against a *_test database; skips otherwise.
import { beforeAll, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { EditorState, type ChangeSpec, type Extension, type Facet } from "@codemirror/state";
import { q } from "../db.js";
import { apiOnError } from "../httpError.js";
import nodesRouter from "../routes/nodes.js";
import tasksRouter from "../modules/tasks/routes.js";
import type { ActorCtx } from "../types.js";
import { persistActor } from "./helpers/persistActor.js";
import { registerShippedModules } from "./helpers/registerShippedModules.js";

// The editor's own module, by a path the type check does not follow: frontend sources import without extensions.
const editorModule = join(import.meta.dirname, "../../../frontend/src/lib/editorBlocks.ts");
const { blockTaskWords, editorBlocks } = await import(editorModule) as { blockTaskWords: Facet<string[], readonly string[]>; editorBlocks: Extension };

const isTestDb = /_test\b/.test(process.env.DATABASE_URL ?? "");
let workspaceId = "";
let actor: ActorCtx = { id: "block-tasks-join-admin", name: "Tasks", role: "admin", type: "human" };
vi.mock("../db.js", async (original) => ({ ...await original<typeof import("../db.js")>(), getWorkspaceId: async () => workspaceId }));
const app = new Hono<{ Variables: { actor: ActorCtx | null } }>();
app.onError(apiOnError);
app.use("*", async (c, next) => { c.set("actor", actor); await next(); });
app.route("/nodes", nodesRouter);
app.route("/tasks", tasksRouter);
registerShippedModules();
const send = (url: string, method: string, body: unknown) =>
  app.request(url, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
const tasksOf = async (noteId: string) => (await q<{ id: string; title: string; due: string | null; deleted: boolean }>(
  `SELECT t.id::text, t.title, d.value AS due, t.deleted_at IS NOT NULL AS deleted FROM content_nodes t
     LEFT JOIN node_attributes d ON d.node_id = t.id AND d.key = '_task_when'
    WHERE t.parent_id = $1 ORDER BY t.created_at`, [noteId])).rows;

const LINE = "- [ ] 交作業 {task}";

describe.skipIf(!isTestDb)("editing around a task line keeps the same task", () => {
  beforeAll(async () => {
    workspaceId = (await q<{ id: string }>("INSERT INTO workspaces(name,slug) VALUES('Join',$1) RETURNING id", [randomUUID()])).rows[0]!.id;
    actor = await persistActor(workspaceId, actor);
  });

  const joined = (words: string, gap: string, key: "Backspace" | "Delete" | "selection" | "type-over"): [string, string, ChangeSpec, string] => {
    const doc = `${LINE}${gap}${words}`;
    const below = LINE.length + gap.length;
    const change = key === "Backspace" ? { from: below - 1, to: below }
      : key === "Delete" ? { from: LINE.length, to: LINE.length + (gap === "\n- " ? 3 : 1) }
      : { from: LINE.length, to: below, insert: key === "type-over" ? "和" : "" };
    const event = key === "Delete" ? "delete.forward" : key === "type-over" ? "input.type" : "delete.backward";
    return [`${key}, ${JSON.stringify(gap)}, ${words}`, doc, change, event];
  };
  const cases = ["甲", "帶筆電", "記得附上封面和參考資料"].flatMap((words) => [
    joined(words, "\n\n", "Backspace"), joined(words, "\n\n", "Delete"), joined(words, "\n\n", "selection"), joined(words, "\n\n", "type-over"),
    // The next item of the same list: one line break between the two.
    joined(words, "\n- ", "Delete"), joined(words, "\n- ", "selection"),
  ]);
  cases.push(["deleting the line between", `${LINE}\n- 小點\n說明`, { from: LINE.length, to: LINE.length + "\n- 小點".length }, "delete.selection"]);

  it.each(cases)("%s", async (_name, doc, change, userEvent) => {
    const res = await send("/nodes", "POST", { title: `併行 ${randomUUID().slice(0, 8)}`, markdown: doc });
    expect(res.status).toBe(201);
    const { id } = await res.json() as { id: string };
    const [made] = await tasksOf(id);
    expect((await send(`/tasks/${made!.id}`, "PATCH", { due_date: "2026-12-31" })).status).toBe(200);
    const state = EditorState.create({ doc, extensions: [editorBlocks, blockTaskWords.of(["task"])] });
    const tr = state.update({ changes: change, userEvent });
    if (!tr.docChanged) return;
    const saved = await send(`/nodes/${id}`, "PATCH", { markdown: tr.newDoc.toString(), body_change: { changes: tr.changes.toJSON(), device: "test" } });
    expect(saved.status).toBe(200);
    expect(await tasksOf(id)).toEqual([{ id: made!.id, title: "交作業", due: "2026-12-31", deleted: false }]);
  });
});
