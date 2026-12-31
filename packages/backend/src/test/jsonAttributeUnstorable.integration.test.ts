// A character the database cannot hold, written inside an attribute value that is itself JSON text, looks like ordinary
// text at every door (issue #3258). No such write may be a 500, and reading, searching and filtering stay possible,
// also over a value stored before this was cleaned.
//
// SAFETY: only runs against a *_test database; skips otherwise.

import { beforeAll, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import { randomUUID } from "node:crypto";
import { q } from "../db.js";
import { apiOnError } from "../httpError.js";
import nodesRouter from "../routes/nodes.js";
import { runFilteredQuery } from "./helpers/runFilteredQuery.js";
import { MERGED_KEYS } from "../services/attributeWrites.js";
import { EDITOR_STORAGE_ATTR_KEYS, PDF_LINES_ATTR, PDF_TEXT_ATTR } from "@onden/markdown/contract";
import type { ActorCtx } from "../types.js";
import { persistActor } from "./helpers/persistActor.js";
import { registerShippedModules } from "./helpers/registerShippedModules.js";
import { seedQ } from "./helpers/seedQ.js";

const isTestDb = /_test\b/.test(process.env.DATABASE_URL ?? "");
let workspaceId = "";
let actor: ActorCtx = { id: "json-attr-admin", name: "J", role: "admin", type: "human" };
vi.mock("../db.js", async (original) => ({ ...await original<typeof import("../db.js")>(), getWorkspaceId: async () => workspaceId }));
const app = new Hono<{ Variables: { actor: ActorCtx | null } }>();
app.onError(apiOnError);
app.use("*", async (c, next) => { c.set("actor", actor); await next(); });
app.route("/nodes", nodesRouter);
const send = (url: string, method: string, body: unknown = {}) => app.request(url, {
  method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
});

const NUL = "\u0000";
const SHAPES = [JSON.stringify({ a: `x${NUL}` }), JSON.stringify({ [`k${NUL}`]: "v" }), JSON.stringify([`Al${NUL}`, "Bob"]), JSON.stringify({ a: "\ud83d" })];

describe.skipIf(!isTestDb)("an unstorable character inside a JSON attribute value (DB)", () => {
  let parent = "", child = "";
  const make = async (body: Record<string, unknown>) => ((await (await send("/nodes", "POST", body)).json()) as { id: string }).id;
  const filtered = async () => (await runFilteredQuery({ workspaceId, parentId: parent, filters: [{ field: "authors", op: "eq", value: "Bob" }], sorts: [], visibleFields: ["authors"], actor, within: null })).rows.map((row) => row.id);

  beforeAll(async () => {
    registerShippedModules();
    workspaceId = (await q<{ id: string }>(`INSERT INTO workspaces(name,slug) VALUES('J',$1) RETURNING id`, [randomUUID()])).rows[0]!.id;
    actor = await persistActor(workspaceId, actor);
    parent = await make({ title: "parent" });
    child = await make({ title: "child", parent_id: parent });
  });

  it.each([...new Set([...EDITOR_STORAGE_ATTR_KEYS, ...MERGED_KEYS, PDF_TEXT_ATTR, PDF_LINES_ATTR, "authors"])])("writing %s is never a 500, and the note still reads", async (key) => {
    for (const value of SHAPES) {
      const res = await send(`/nodes/${child}/attributes/${key}`, "PUT", { value });
      expect(res.status, await res.text()).toBeLessThan(500);
      expect((await app.request(`/nodes/${child}/attributes`)).status).toBe(200);
    }
    await expect(filtered()).resolves.toBeDefined();
  });

  // A title or a plain value is not cleaned: it is the person's text, so the write is refused and their queue keeps it.
  it.each([
    ["a title", "", "PATCH", { title: "half \ud83d" }],
    ["a plain attribute value", "/attributes/plain", "PUT", { value: "half \ud83d" }],
  ])("%s with half an emoji is refused for good, not a 500", async (_what, path, method, body) => {
    const res = await send(`/nodes/${child}${path}`, method, body);
    expect({ status: res.status, body: await res.json() }).toEqual({ status: 400, body: { error: "unstorable_text" } });
  });

  it("a list with such a character is found by its other names", async () => {
    await send(`/nodes/${child}/attributes/authors`, "PUT", { value: JSON.stringify([`Al${NUL}`, "Bob"]) });
    expect(await filtered()).toEqual([child]);
  });

  it("a list stored before this was cleaned does not break the view", async () => {
    await send(`/nodes/${child}/attributes/authors`, "PUT", { value: "[]" });
    await seedQ(`UPDATE node_attributes SET value = $2 WHERE node_id = $1 AND key = 'authors'`, [child, JSON.stringify([`Al${NUL}`, "Bob", "\ud83d"])]);
    expect(await filtered()).toEqual([child]);
  });

  it("leaves text that is not JSON as typed", async () => {
    const value = "[draft] \\u0000 as written";
    expect((await send(`/nodes/${child}/attributes/note_to_self`, "PUT", { value })).status).toBe(200);
    expect((await q<{ value: string }>(`SELECT value FROM node_attributes WHERE node_id = $1 AND key = 'note_to_self'`, [child])).rows[0]!.value).toBe(value);
  });
});
