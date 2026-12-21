// A save whose body is rewritten inside its own transaction (a ticked repeating task line moves on to its next occurrence, modules/tasks/lines.ts)
// still derives its attributes: the queued derivation reads the body as stored (bodySideEffects passes it), not the text the request sent.
//
// SAFETY: skips entirely unless DATABASE_URL points at a *_test database.

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import { randomUUID } from "node:crypto";
import { pool, q } from "../db.js";
import { apiOnError } from "../httpError.js";
import nodesRouter from "../routes/nodes.js";
import tasksRouter from "../modules/tasks/routes.js";
import { awaitAllDispatchers } from "../services/dispatcherQueue.js";
import type { ActorCtx } from "../types.js";
import { persistActor } from "./helpers/persistActor.js";
import { registerShippedModules } from "./helpers/registerShippedModules.js";

// What the after-commit derivation is handed as the text of the save (services/bodySideEffects.ts): recorded, then run as it is.
const queued = vi.hoisted(() => ({ saved: [] as string[] }));
vi.mock("../services/nodes.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../services/nodes.js")>();
  return {
    ...real,
    syncQueuedNodeAttributes: (...args: Parameters<typeof real.syncQueuedNodeAttributes>) => {
      queued.saved.push(args[2]);
      return real.syncQueuedNodeAttributes(...args);
    },
  };
});

const isTestDb = /_test\b/.test(process.env.DATABASE_URL ?? "");
let workspaceId = "";
let actor: ActorCtx = { id: "saved-body-admin", name: "SavedBody", role: "admin", type: "human" };
vi.mock("../db.js", async (original) => ({ ...await original<typeof import("../db.js")>(), getWorkspaceId: async () => workspaceId }));
const app = new Hono<{ Variables: { actor: ActorCtx | null } }>();
app.onError(apiOnError);
app.use("*", async (c, next) => { c.set("actor", actor); await next(); });
app.route("/nodes", nodesRouter);
app.route("/tasks", tasksRouter);
registerShippedModules();
const send = (url: string, method: string, body: unknown = {}) =>
  app.request(url, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
const bodyOf = async (id: string) => (await q<{ markdown: string }>(`SELECT markdown FROM content_nodes WHERE id = $1`, [id])).rows[0]!.markdown;

afterAll(async () => { await pool.end(); });

describe.skipIf(!isTestDb)("a save that rewrites its own body derives from the body as stored", () => {
  beforeAll(async () => {
    workspaceId = (await q<{ id: string }>(`INSERT INTO workspaces(name,slug) VALUES('SavedBody',$1) RETURNING id`, [randomUUID()])).rows[0]!.id;
    actor = await persistActor(workspaceId, actor);
  });

  it("ticking a repeating task line: the body is stored differently from the request, and the attributes of the stored body are derived", async () => {
    const created = await send("/nodes", "POST", { title: `重複 ${randomUUID().slice(0, 6)}`, markdown: "# 筆記\n\n- [ ] 交報告 {task}\n" });
    expect(created.status).toBe(201);
    const id = ((await created.json()) as { id: string }).id;
    const taskId = (await q<{ task_id: string }>(`SELECT task_id::text FROM block_nodes WHERE note_id = $1 AND task_id IS NOT NULL`, [id])).rows[0]!.task_id;
    expect((await send(`/tasks/${taskId}`, "PATCH", { due_date: "2026-11-20" })).status).toBe(200);
    expect((await send(`/tasks/${taskId}`, "PATCH", { recur: "1w" })).status).toBe(200);
    await awaitAllDispatchers();

    queued.saved.length = 0;
    const sent = (await bodyOf(id)).replace("- [ ] 交報告 {task}", "- [x] 交報告 {task}") + "\n[owner:: ann]\n";
    expect((await send(`/nodes/${id}`, "PATCH", { markdown: sent })).status).toBe(200);
    await awaitAllDispatchers();

    const stored = await bodyOf(id);
    expect(stored).not.toBe(sent); // the save did rewrite its own body (the box cleared / the time moved on)
    // The rewrite changes the box, never an attribute, so the attributes alone cannot tell the stored body from the text sent: what is handed to the
    // derivation can. It is the body as stored (the rows, the backup and the search index read it too), not the text the request carried.
    // (two saves queued one: the one the request made and the one the task line made inside it; both end in the body as stored)
    expect(queued.saved.length).toBeGreaterThan(0);
    expect(new Set(queued.saved)).toEqual(new Set([stored]));
    expect((await q(`SELECT value FROM node_attributes WHERE node_id = $1 AND key = 'owner'`, [id])).rows).toEqual([{ value: "ann" }]);
    expect((await q(`SELECT 1 FROM domain_events WHERE event_type = 'DISPATCHER_FAILED' AND target_id = $1`, [id])).rows).toEqual([]);
    expect((await q(`SELECT 1 FROM domain_events WHERE event_type = 'ATTRIBUTE_SET' AND target_id = $1`, [id])).rows).toHaveLength(1);
  });
});
