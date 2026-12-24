// Real PostgreSQL, real routes: a note restored from the trash reaches the other devices with all its attributes. A
// device drops a note's attribute rows with the note, and no ATTRIBUTE_* event says them again.
import { beforeAll, afterAll, describe, it, expect, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { Hono } from "hono";
import * as db from "../db.js";
import { apiOnError } from "../httpError.js";
import syncRouter from "../routes/sync.js";
import nodeRouter from "../routes/nodes.js";
import { mutate } from "../spine/mutate.js";
import type { ActorCtx } from "../types.js";
import { persistActor } from "./helpers/persistActor.js";
import { putInSpace } from "./helpers/spaceFixtures.js";
import { seedQ } from "./helpers/seedQ.js";

let ws: string;
vi.mock("../db.js", async (original) => ({ ...await original<typeof import("../db.js")>(), getWorkspaceId: async () => ws }));
let admin: ActorCtx = { id: "restored-attrs-admin", name: "Test", role: "admin", type: "human" };

type Delta = { attributes: { upsert: Array<{ node_id: string; key: string; value: string }>; delete: unknown[] } };

const app = new Hono<{ Variables: { actor: ActorCtx | null } }>();
app.onError(apiOnError);
app.use("*", async (c, next) => { c.set("actor", admin); await next(); });
app.route("/api/sync", syncRouter);
app.route("/api/nodes", nodeRouter);

async function cursor(): Promise<string> {
  return (await db.q<{ id: string }>("SELECT COALESCE(MAX(id),0)::text AS id FROM domain_events WHERE workspace_id=$1", [ws])).rows[0].id;
}
async function pull(since: string): Promise<Delta> {
  const res = await app.request("/api/sync", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ since }) });
  expect(res.status).toBe(200);
  return res.json() as Promise<Delta>;
}

describe.skipIf(!/_test\b/.test(process.env.DATABASE_URL ?? ""))("a restored note in sync", () => {
  const id = randomUUID();

  beforeAll(async () => {
    ws = (await db.q<{ id: string }>("INSERT INTO workspaces(name,slug) VALUES('Sync restored attributes',$1) RETURNING id", [randomUUID()])).rows[0].id;
    admin = await persistActor(ws, admin);
    await mutate({
      actor: admin, workspaceId: ws, authority: { kind: "principal_admin" },
      event: { type: "NODE_CREATED", targetType: "node", targetId: id, payload: { title: "kept off" } },
      apply: async () => {
        await seedQ(`INSERT INTO content_nodes(id,workspace_id,source_type,node_type,title,slug,markdown)
          VALUES($1::uuid,$2,'manual','content','kept off',$3,'')`, [id, ws, `kept-off-${id}`]);
      },
    });
    await putInSpace(id, (await db.q<{ id: string }>("SELECT id FROM spaces WHERE workspace_id=$1 AND is_default", [ws])).rows[0].id);
    for (const [key, value] of [["_published", "false"], ["mood", "calm"]]) {
      const res = await app.request(`/api/nodes/${id}/attributes/${key}`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ value, value_type: "text" }) });
      expect(res.status).toBe(200);
    }
  });
  afterAll(async () => { await seedQ("DELETE FROM content_nodes WHERE workspace_id=$1", [ws]); });

  it("ships every attribute of the note in the delta that brings it back", async () => {
    expect((await app.request(`/api/nodes/${id}`, { method: "DELETE" })).status).toBe(200);
    const since = await cursor();
    expect((await app.request(`/api/nodes/${id}/undelete`, { method: "POST" })).status).toBe(200);
    const rows = (await pull(since)).attributes.upsert.filter((a) => a.node_id === id);
    expect(rows.map((a) => `${a.key}=${a.value}`).sort()).toEqual(["_published=false", "mood=calm"]);
  });
});
