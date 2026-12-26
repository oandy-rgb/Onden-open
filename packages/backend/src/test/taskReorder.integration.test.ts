// Task lines moved in bulk keep their tasks (services/blockAnchors/mapping.ts).
import { describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import { randomUUID } from "node:crypto";
import { q } from "../db.js";
import { apiOnError } from "../httpError.js";
import nodesRouter from "../routes/nodes.js";
import tagsRouter from "../routes/tags.js";
import tasksRouter, { addTaskUnderNote } from "../modules/tasks/routes.js";
import { withIdempotencyKey } from "../spine/mutate.js";
import type { ActorCtx } from "../types.js";
import { persistActor } from "./helpers/persistActor.js";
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
app.route("/tags", tagsRouter);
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

describe.skipIf(!isTestDb)("a save that moves more task lines than one save looks up (FIND_BUDGET)", () => {
  const lines = Array.from({ length: 10 }, (_, i) => `- [ ] 第${i}件${["買牛奶", "寫報告初稿", "預約牙醫", "整理書架上層", "回信給老師", "繳電話費", "換腳踏車輪胎", "準備星期五簡報", "洗窗簾", "訂高鐵車票"][i]} {task}`);
  const make = async () => {
    workspaceId = (await q<{ id: string }>("INSERT INTO workspaces(name,slug) VALUES('reorder',$1) RETURNING id", [randomUUID()])).rows[0]!.id;
    actor = await persistActor(workspaceId, { ...actor, id: `reorder-${randomUUID()}` });
    const res = await send("/nodes", "POST", { title: `reorder ${randomUUID()}`, markdown: lines.join("\n") });
    expect(res.status).toBe(201);
    return (await res.json() as { id: string }).id;
  };
  const live = async (id: string) => (await tasksOf(id)).filter((t) => !t.deleted).map((t) => `${t.id} ${t.title}`).sort();

  it("reversing all ten keeps every task", async () => {
    const id = await make();
    const before = await live(id);
    expect(before).toHaveLength(10);
    expect((await save(id, [...lines].reverse().join("\n"))).status).toBe(200);
    expect(await live(id)).toEqual(before);
  });
  it("cutting eight, saving, pasting them back keeps every task", async () => {
    const id = await make();
    const before = await live(id);
    expect((await save(id, lines.slice(8).join("\n"))).status).toBe(200);
    expect((await save(id, [...lines.slice(8), ...lines.slice(0, 8)].join("\n"))).status).toBe(200);
    expect(await live(id)).toEqual(before);
  });
  it("reversing ten indented task lines keeps every task", async () => {
    const id = await make();
    const nested = lines.map((l) => `  ${l}`);
    expect((await save(id, ["- 這週", ...nested].join("\n"))).status).toBe(200);
    const before = await live(id);
    expect(before).toHaveLength(10);
    expect((await save(id, ["- 這週", ...[...nested].reverse()].join("\n"))).status).toBe(200);
    expect(await live(id)).toEqual(before);
  });
});
