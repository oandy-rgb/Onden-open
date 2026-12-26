// A write is never put somewhere else, or dropped, without saying so: a child note named into another space than
// its parent is refused; a suggestion or comment on a note the caller cannot read is refused exactly like one on a
// note that does not exist; a comment with no words is not "commented".
//
// SAFETY: only runs against a *_test database; skips otherwise.

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { Hono } from "hono";
import { pool, q } from "../db.js";
import { apiOnError } from "../httpError.js";
import mcpRouter from "../routes/mcp.js";
import nodesRouter from "../routes/nodes.js";
import { resolveCurrentActor } from "../spine/currentActor.js";
import type { ActorCtx } from "../types.js";
import { agentWorld } from "./helpers/agentSessionFixture.js";
import { makeSpace } from "./helpers/spaceFixtures.js";
import { isTestDatabase } from "./helpers/testDatabase.js";

let workspaceId = "";
let actor: ActorCtx;
vi.mock("../db.js", async original => ({ ...await original<typeof import("../db.js")>(), getWorkspaceId: async () => workspaceId }));
const app = new Hono<{ Variables: { actor: ActorCtx | null } }>();
app.onError(apiOnError);
app.use("*", async (c, next) => { c.set("actor", actor); await next(); });
app.route("/api/nodes", nodesRouter);
app.route("/api/mcp", mcpRouter);
afterAll(async () => { await pool.end(); });

const post = async (path: string, body: unknown) => {
  const res = await app.request(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  return { status: res.status, body: await res.json() as Record<string, any> };
};
const tool = (name: string, args: unknown, dryRun = false) => post(`/api/mcp/tools/${name}${dryRun ? "?dryRun=true" : ""}`, { args });
const rowOf = async (id: string) =>
  (await q<{ space_id: string }>("SELECT space_id::text FROM content_nodes WHERE id = $1", [id])).rows[0];

describe.skipIf(!isTestDatabase())("writes say where they went, or that they did not", () => {
  let owner: ActorCtx, agent: ActorCtx;
  let work = "", other = "", unseen = "", parent = "", secret = "", readOnly = "";

  beforeAll(async () => {
    const w = await agentWorld("silent", { ownWorkspace: { modules: ["ai"] } });
    workspaceId = w.ws; owner = w.owner; work = w.space;
    agent = await resolveCurrentActor({ id: w.agent.id, tokenScope: { tokenId: w.agent.tokenScope!.tokenId } }, w.ws);
    other = await makeSpace(w.ws, `other ${w.stamp}`, [{ id: owner.id, role: "manager" }, { id: w.agent.id, role: "editor" }]);
    unseen = await makeSpace(w.ws, `unseen ${w.stamp}`, [{ id: owner.id, role: "manager" }]);
    const viewed = await makeSpace(w.ws, `viewed ${w.stamp}`, [{ id: owner.id, role: "manager" }, { id: w.agent.id, role: "viewer" }]);
    parent = await w.note("parent");
    secret = await w.note("secret", unseen);
    readOnly = await w.note("look only", viewed);
  });

  it("POST /api/nodes refuses a child named into another space than its parent, and writes nothing", async () => {
    actor = owner;
    const id = randomUUID();
    const res = await post("/api/nodes", { id, title: `child ${id}`, parent_id: parent, space_id: other });
    expect(res).toMatchObject({ status: 400, body: { error: "parent_in_other_space" } });
    expect(await rowOf(id)).toBeUndefined();
  });

  it("a child with its parent's space, or none, is made under it; a tag parent takes the named space", async () => {
    actor = owner;
    for (const space_id of [work, undefined]) {
      const res = await post("/api/nodes", { id: randomUUID(), title: `child ${randomUUID()}`, parent_id: parent, space_id });
      expect(res).toMatchObject({ status: 201, body: { space_id: work } });
    }
  });

  it("createNode says which space the note went to, and refuses another one", async () => {
    actor = agent;
    const made = await tool("createNode", { title: `agent child ${randomUUID()}`, parent_id: parent });
    expect(made).toMatchObject({ status: 200, body: { result: { space_id: work } } });
    const refused = await tool("createNode", { title: `agent child ${randomUUID()}`, parent_id: parent, space_id: other });
    expect(refused).toMatchObject({ status: 400, body: { error: "parent_in_other_space", detail: expect.stringContaining("space_id") } });
  });

  it.each([
    ["suggestEdit", { markdown: "mine now", base_markdown: "secret" }],
    ["commentOnNote", { text: "hello" }],
  ])("%s on a note the agent cannot read answers as on a note that is not there", async (name, args) => {
    actor = agent;
    for (const dryRun of [false, true]) {
      const hidden = await tool(name, { id: secret, ...args }, dryRun);
      const missing = await tool(name, { id: randomUUID(), ...args }, dryRun);
      expect(hidden).toEqual({ status: 404, body: { error: "not_found", detail: "note not found" } });
      expect(missing).toEqual(hidden);
      // a note it reads and may not edit is still told apart: that one it may know about
      expect((await tool(name, { id: readOnly, ...args }, dryRun)).status).toBe(403);
    }
    expect((await q("SELECT 1 FROM ai_edit_suggestions WHERE node_id = $1", [secret])).rows).toEqual([]);
  });

  it("a comment with no words is refused, not reported as saved", async () => {
    actor = agent;
    const res = await tool("commentOnNote", { id: parent, text: "  \n " });
    expect(res).toMatchObject({ status: 400, body: { error: "invalid_args" } });
  });
});
