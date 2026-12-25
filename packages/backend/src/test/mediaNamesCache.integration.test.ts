// services/workspaceMedia.ts keeps the names a workspace's notes refer to under a key of its event head and note
// count. Removing a reference is an edit like any other: the key moves, and the name is no longer listed.
// SAFETY: only runs against a *_test database; skips otherwise.
import { afterAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { Hono } from "hono";
import { apiOnError } from "../httpError.js";
import { pool } from "../db.js";
import nodesRouter from "../routes/nodes.js";
import { referencedAmong, referencedMedia } from "../services/workspaceMedia.js";
import type { ActorCtx } from "../types.js";
import { persistActor } from "./helpers/persistActor.js";
import { makeSpace } from "./helpers/spaceFixtures.js";
import { registerShippedModules } from "./helpers/registerShippedModules.js";
import { isTestDatabase } from "./helpers/testDatabase.js";

registerShippedModules();

let ws = "";
vi.mock("../db.js", async (original) => ({ ...await original<typeof import("../db.js")>(), getWorkspaceId: async () => ws }));

afterAll(async () => { await pool.end(); });

describe.skipIf(!isTestDatabase())("the names a workspace refers to, after a reference is removed", () => {
  it("is not listed any more", async () => {
    ws = (await pool.query<{ id: string }>(`INSERT INTO workspaces(name,slug) VALUES('media names',$1) RETURNING id::text`, [`media-names-${randomUUID()}`])).rows[0]!.id;
    const actor: ActorCtx = await persistActor(ws, { id: "", name: "Writer", type: "human", role: "admin" });
    const space = await makeSpace(ws, "notes", [{ id: actor.id, permission: "edit" }]);
    const app = new Hono<{ Variables: { actor: ActorCtx | null } }>();
    app.onError(apiOnError);
    app.use("*", async (c, next) => { c.set("actor", actor); await next(); });
    app.route("/api/nodes", nodesRouter);
    const send = async (method: string, path: string, body: unknown) => {
      const res = await app.request(path, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      expect(res.status, await res.clone().text()).toBeLessThan(300);
      return (await res.json()) as { id: string };
    };
    const name = `${randomUUID().replaceAll("-", "")}.png`;
    const markdown = `![](/api/media/${name})`;
    const note = await send("POST", "/api/nodes", { title: "with a picture", markdown, space_id: space });
    expect([...await referencedAmong(ws, [name])]).toEqual([name]);
    await send("PATCH", `/api/nodes/${note.id}`, { markdown: "the picture is gone", base_markdown: markdown });
    expect([...await referencedAmong(ws, [name])]).toEqual([]);
    expect(await referencedMedia(ws)).toEqual([]);
  });
});
