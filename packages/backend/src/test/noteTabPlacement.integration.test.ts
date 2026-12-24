// Where a tab lands when it is added to a note, or copied with the note: the first tab is what the published site shows, so
// no way of making one may put 「手寫」 first (services/noteViews placeForNewTab, services/noteDuplicate). Through the routes.
//
// SAFETY: only runs against a *_test database; skips otherwise.

import { beforeAll, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import { randomUUID } from "node:crypto";
import { byPinThenName } from "@onden/markdown/contract";
import { opensOnHandwriting } from "@onden/markdown/ink";
import { q } from "../db.js";
import { apiOnError } from "../httpError.js";
import nodesRouter from "../routes/nodes.js";
import type { ActorCtx } from "../types.js";
import { persistActor } from "./helpers/persistActor.js";
import { makeSpace, putInSpace } from "./helpers/spaceFixtures.js";
import { registerShippedModules } from "./helpers/registerShippedModules.js";
import { seedQ } from "./helpers/seedQ.js";

const database = process.env.DATABASE_URL ?? "";
const isTestDb = /onden_test(\?|$)/.test(database) || /_test\b/.test(database);
let workspaceId = "";
vi.mock("../db.js", async (original) => ({ ...await original<typeof import("../db.js")>(), getWorkspaceId: async () => workspaceId }));

let owner: ActorCtx = { id: "place-owner", name: "Owner", role: "admin", type: "human" };
const app = new Hono<{ Variables: { actor: ActorCtx | null } }>();
app.onError(apiOnError);
app.use("*", async (c, next) => { c.set("actor", owner); await next(); });
app.route("/api/nodes", nodesRouter);

const json = { "content-type": "application/json" };
type View = { id: string; name: string; layout: string; pin_order: number; layout_config: { hidden?: boolean } };
const views = async (id: string) => ((await (await app.request(`/api/nodes/${id}/views`)).json()) as { views: View[] }).views.sort(byPinThenName);
const layouts = async (id: string) => (await views(id)).map((v) => v.layout);
const add = async (id: string, layout: string, extra: Record<string, unknown> = {}) => {
  const res = await app.request(`/api/nodes/${id}/views`, { method: "POST", headers: json, body: JSON.stringify({ name: `${layout}-${randomUUID().slice(0, 4)}`, layout, ...extra }) });
  expect(res.status).toBe(201);
};

describe.skipIf(!isTestDb)("where a new or copied tab goes (DB)", () => {
  let space = "";
  async function note(): Promise<string> {
    const id = (await seedQ<{ id: string }>(
      `INSERT INTO content_nodes (workspace_id, source_type, node_type, title, slug, markdown)
       VALUES ($1,'manual','content','Lecture',$2,'Some text') RETURNING id::text`, [workspaceId, `place-${randomUUID().slice(0, 8)}`])).rows[0]!.id;
    await putInSpace(id, space);
    return id;
  }
  const card = (board: string, child: string) =>
    seedQ(`INSERT INTO node_positions (workspace_id, surface, node_id, x, y) VALUES ($1,$2,$3,0,0)`, [workspaceId, board, child]);

  beforeAll(async () => {
    registerShippedModules();
    workspaceId = (await q<{ id: string }>(`INSERT INTO workspaces(name,slug) VALUES('Tab place',$1) RETURNING id`, [randomUUID()])).rows[0]!.id;
    owner = await persistActor(workspaceId, owner);
    space = await makeSpace(workspaceId, `place-${randomUUID()}`, [{ id: owner.id, role: "manager" }]);
  });

  it("「＋」 手寫 with no place named goes after 「內容」, wherever 「內容」 is", async () => {
    const id = await note();
    await add(id, "table", { pin_order: 0 });
    await add(id, "content", { pin_order: 1 });
    await add(id, "handwriting");
    expect(await layouts(id)).toEqual(["table", "content", "handwriting"]);

    // The tabs in front of 「內容」 deleted: it is left at a place above 0.
    const alone = await note();
    await add(alone, "content", { pin_order: 1 });
    await add(alone, "handwriting");
    expect(await layouts(alone)).toEqual(["content", "handwriting"]);
    expect(opensOnHandwriting(await views(alone), false)).toBe(false);
  });

  it("a 手寫 copy that names an earlier place (an older client's 「Make a variation」) still goes last", async () => {
    const id = await note();
    await add(id, "content", { pin_order: 3 });
    await add(id, "handwriting", { pin_order: 4 });
    await add(id, "handwriting", { pin_order: 2 });
    expect(await layouts(id)).toEqual(["content", "handwriting", "handwriting"]);
    expect(opensOnHandwriting(await views(id), false)).toBe(false);
  });

  it("any other tab with no place named goes after the existing ones", async () => {
    const id = await note();
    await add(id, "content", { pin_order: 2 });
    await add(id, "table");
    expect(await layouts(id)).toEqual(["content", "table"]);
  });

  it("「內容」 stored with no place named stays in front, not behind 手寫", async () => {
    const id = await note();
    await add(id, "handwriting");
    await add(id, "content");
    expect(await layouts(id)).toEqual(["content", "handwriting"]);
  });

  it("storing the whiteboard that already shows for its cards leaves it in front of 手寫; a new one goes last", async () => {
    const id = await note();
    await add(id, "handwriting", { pin_order: 0 });
    await add(id, "content", { pin_order: 1 });
    await card(id, await note());
    expect(opensOnHandwriting(await views(id), true)).toBe(false);
    await add(id, "canvas");
    expect(await layouts(id)).toEqual(["canvas", "handwriting", "content"]);

    const plain = await note();
    await add(plain, "content", { pin_order: 0 });
    await add(plain, "canvas");
    expect(await layouts(plain)).toEqual(["content", "canvas"]);
  });

  const copy = async (id: string) => {
    const res = await app.request(`/api/nodes/${id}/duplicate`, { method: "POST", headers: { ...json, "Idempotency-Key": randomUUID() } });
    expect(res.status, await res.clone().text()).toBe(201);
    return ((await res.json()) as { id: string }).id;
  };

  it.each([
    ["a table stood in front", false],
    ["a table stood in front and 「內容」 was removed", true],
  ])("a copied note does not open on 手寫 when its source did not (%s)", async (_name, hidden) => {
    const id = await note();
    await add(id, "table", { pin_order: 0 });
    await add(id, "handwriting", { pin_order: 1 });
    await add(id, "content", { pin_order: 2 });
    if (hidden) await seedQ(`UPDATE function_refs SET config = jsonb_set(config, '{layout_config}', '{"hidden":true}') WHERE holder_node_id = $1 AND function_id = 'content'`, [id]);
    const made = await copy(id);
    expect(opensOnHandwriting(await views(made), false)).toBe(false);
    expect((await views(made)).find((v) => v.layout === "content")?.layout_config.hidden).not.toBe(true);
  });

  it("the same for a board the copy leaves behind", async () => {
    const id = await note();
    await add(id, "handwriting", { pin_order: 0 });
    await add(id, "content", { pin_order: 1 });
    await card(id, await note());
    expect(opensOnHandwriting(await views(await copy(id)), false)).toBe(false);
  });

  it("a copy of a note that opens on 手寫 still does", async () => {
    const id = await note();
    await add(id, "handwriting", { pin_order: 0 });
    await add(id, "content", { pin_order: 1 });
    expect(await layouts(await copy(id))).toEqual(["handwriting", "content"]);
  });
});
