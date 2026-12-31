// A change that takes public content off the site is whole or not at all (#3693,
// owner 2026-12-31): when the database cannot store the site's rebuild request,
// the change is rolled back and answered as failed, and doing it again works.
// A change that takes nothing down stands, as before.
//
// SAFETY: only runs against a *_test database; skips otherwise.

import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import pg from "pg";
import { apiOnError } from "../httpError.js";
import { log } from "../logger.js";
import { q } from "../db.js";
import nodesRouter from "../routes/nodes.js";
import tagsRouter from "../routes/tags.js";
import spacesRouter from "../routes/spaces.js";
import workspaceRouter from "../routes/workspace.js";
import publishRouter from "../modules/website/routes.js";
import type { ActorCtx } from "../types.js";
import { persistActor } from "./helpers/persistActor.js";
import { registerShippedModules } from "./helpers/registerShippedModules.js";
import { setModulesOn } from "./helpers/setModulesOn.js";
import { seedQ } from "./helpers/seedQ.js";
import { makeSpace, publishDefaultSpace } from "./helpers/spaceFixtures.js";
import { postVia, publishWithPreview } from "./helpers/publishWithPreview.js";
import { isTestDatabase } from "./helpers/testDatabase.js";

let WS = "";
vi.mock("../db.js", async (original) => ({ ...await original<typeof import("../db.js")>(), getWorkspaceId: async () => WS }));
vi.mock("../services/workspaceId.js", async (original) => ({ ...await original<typeof import("../services/workspaceId.js")>(), getWorkspaceId: async () => WS }));

registerShippedModules();

const owner: ActorCtx = { id: "takedown-owner", name: "Owner", role: "admin", type: "human" };
const app = new Hono<{ Variables: { actor: ActorCtx | null } }>();
app.onError(apiOnError);
app.use("*", async (c, next) => { c.set("actor", owner); await next(); });
app.route("/api/nodes", nodesRouter);
app.route("/api/tags", tagsRouter);
app.route("/api/spaces", spacesRouter);
app.route("/api/workspace", workspaceRouter);
app.route("/api", publishRouter);

const send = async (method: string, path: string, body?: unknown) => {
  const res = await app.request(path, {
    method, headers: { "Content-Type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: res.status, body: await res.json() as { error?: string } };
};

const one = async <T,>(sql: string, params: unknown[]): Promise<T> => (await q(sql, params)).rows[0] as T;

/** The database refuses to store this workspace's rebuild request, as a full disk would. */
async function breakRebuilds(): Promise<void> {
  await q(`CREATE OR REPLACE FUNCTION takedown_test_full() RETURNS trigger LANGUAGE plpgsql AS
           $$ BEGIN RAISE EXCEPTION USING ERRCODE = '53100', MESSAGE = 'could not extend file'; END $$`);
  await q(`CREATE TRIGGER takedown_test_full BEFORE INSERT ON outbox FOR EACH ROW
           WHEN (NEW.effect_kind = 'site_rebuild' AND NEW.workspace_id = '${WS}') EXECUTE FUNCTION takedown_test_full()`);
}
const mendRebuilds = () => q(`DROP TRIGGER IF EXISTS takedown_test_full ON outbox`);
const rebuildsQueued = async () => (await one<{ n: number }>(
  `SELECT count(*)::int AS n FROM outbox WHERE workspace_id = $1 AND effect_kind = 'site_rebuild'`, [WS])).n;

async function newWorkspace(): Promise<void> {
  WS = (await one<{ id: string }>(`INSERT INTO workspaces (name, slug) VALUES ('Takedown', $1) RETURNING id`, [randomUUID()])).id;
  await publishDefaultSpace(WS);
  await setModulesOn(WS, null);
  Object.assign(owner, await persistActor(WS, { ...owner, id: "takedown-owner" }));
  await q(`UPDATE workspaces SET owner_actor_id = $2 WHERE id = $1`, [WS, owner.id]);
}

const note = async (title = `n-${randomUUID()}`): Promise<string> => {
  const res = await send("POST", "/api/nodes", { title, markdown: "public words", node_type: "content", source_type: "manual" });
  expect(res.status).toBeLessThan(300);
  const { id } = res.body as unknown as { id: string };
  // in the space that publishes (a new note of the owner starts in their own, which does not)
  await seedQ(`UPDATE content_nodes SET space_id = (SELECT id FROM spaces WHERE workspace_id = $2 AND is_default) WHERE id = $1`, [id, WS]);
  return id;
};
const tag = async (name: string): Promise<string> => {
  const res = await send("POST", "/api/tags", { name });
  expect(res.status).toBeLessThan(300);
  return (res.body as unknown as { id: string }).id;
};
const publish = async () => expect((await publishWithPreview(postVia(app))).status).toBe(201);
const attribute = (id: string, value: string) => send("PUT", `/api/nodes/${id}/attributes/_published`, { value, value_type: "bool" });

type Case = {
  name: string;
  /** Makes the public content; returns the request that takes it down and what reads true once it has. */
  arrange: () => Promise<{ act: () => ReturnType<typeof send>; done: () => Promise<boolean> }>;
};
const trashed = (id: string) => async () => (await one<{ gone: boolean }>(`SELECT deleted_at IS NOT NULL AS gone FROM content_nodes WHERE id = $1`, [id])).gone;

const TAKEDOWNS: Case[] = [
  { name: "moving a note to the trash", arrange: async () => {
    const id = await note();
    return { act: () => send("DELETE", `/api/nodes/${id}`), done: trashed(id) };
  } },
  { name: "moving a tag to the trash", arrange: async () => {
    const id = await tag(`t${Date.now()}`);
    return { act: () => send("DELETE", `/api/nodes/${id}`), done: trashed(id) };
  } },
  { name: "merging a tag into another", arrange: async () => {
    const [from, into, on] = [await tag(`a${Date.now()}`), await tag(`b${Date.now()}`), await note()];
    expect((await send("PUT", `/api/nodes/${on}/tags/${from}`, {})).status).toBeLessThan(300);
    return { act: () => send("POST", `/api/tags/${from}/merge`, { target_id: into }), done: trashed(from) };
  } },
  { name: "turning a note's publishing off", arrange: async () => {
    const id = await note();
    return { act: () => attribute(id, "false"), done: async () => !!(await one(`SELECT 1 FROM node_attributes WHERE node_id = $1 AND key = '_published' AND value = 'false'`, [id])) };
  } },
  { name: "hiding a tag", arrange: async () => {
    const [on, label] = [await note(), await tag(`h${Date.now()}`)];
    expect((await send("PUT", `/api/nodes/${on}/tags/${label}`, {})).status).toBeLessThan(300);
    return { act: () => send("PATCH", `/api/nodes/${label}`, { hidden: true }), done: async () => (await one<{ hidden: boolean }>(`SELECT hidden FROM content_nodes WHERE id = $1`, [label])).hidden };
  } },
  { name: "taking a tag off a note", arrange: async () => {
    const [on, label] = [await note(), await tag(`c${Date.now()}`)];
    expect((await send("PUT", `/api/nodes/${on}/tags/${label}`, {})).status).toBeLessThan(300);
    return { act: () => send("DELETE", `/api/nodes/${on}/tags/${label}`), done: async () => !(await one(`SELECT 1 FROM node_tags WHERE node_id = $1`, [on])) };
  } },
  { name: "moving a note to a space that does not publish", arrange: async () => {
    const id = await note();
    const space = await makeSpace(WS, `s-${randomUUID().slice(0, 8)}`, [{ id: owner.id, permission: "edit" }]);
    const epoch = (await one<{ e: string }>(`SELECT membership_epoch::text AS e FROM workspaces WHERE id = $1`, [WS])).e;
    return {
      act: () => send("POST", "/api/spaces/move", { node_id: id, to_space_id: space, membership_epoch: epoch }),
      done: async () => (await one<{ s: string }>(`SELECT space_id::text AS s FROM content_nodes WHERE id = $1`, [id])).s === space,
    };
  } },
  { name: "turning a space's publishing off", arrange: async () => {
    const space = await makeSpace(WS, `p-${randomUUID().slice(0, 8)}`, [{ id: owner.id, permission: "edit" }], { publish: true, backup: true });
    const id = await note();
    await seedQ(`UPDATE content_nodes SET space_id = $2 WHERE id = $1`, [id, space]);
    return {
      act: () => send("PATCH", `/api/spaces/${space}`, { capabilities: { publish: false, backup: true } }),
      done: async () => (await one<{ p: string }>(`SELECT capabilities->>'publish' AS p FROM spaces WHERE id = $1`, [space])).p === "false",
    };
  } },
  { name: "emptying a public note", arrange: async () => {
    const id = await note();
    return { act: () => send("PATCH", `/api/nodes/${id}`, { markdown: "" }), done: async () => (await one<{ m: string }>(`SELECT markdown AS m FROM content_nodes WHERE id = $1`, [id])).m === "" };
  } },
];

/** Every statement that matches times out in the database, each time it is run
 *  (a real error, so the transaction is left as a timeout leaves it). */
function failEvery(statement: RegExp) {
  const run = pg.Client.prototype.query as (this: pg.Client, ...args: unknown[]) => unknown;
  return vi.spyOn(pg.Client.prototype, "query").mockImplementation(function (this: pg.Client, ...args: unknown[]) {
    const text = typeof args[0] === "string" ? args[0] : (args[0] as { text?: string }).text ?? "";
    return run.apply(this, statement.test(text)
      ? [`DO $$ BEGIN RAISE EXCEPTION USING ERRCODE = '57014', MESSAGE = 'statement timeout'; END $$`]
      : args) as never;
  });
}

/** The statements that fail while the takedown is judged: the comparison of the
 *  latest snapshot with what may be public, then any read of the snapshots. */
const UNANSWERABLE: [string, RegExp, string[]][] = [
  ["the snapshot comparison", /NOT \(coalesce\(p\.payload->'taken_down'/, [
    "turning a note's publishing off", "moving a note to a space that does not publish", "turning a space's publishing off",
  ]],
  ["every read of the snapshots", /(FROM|JOIN)\s+"?publish_snapshots\b/i, [
    "turning a note's publishing off", "moving a note to a space that does not publish", "turning a space's publishing off",
    "hiding a tag", "moving a note to the trash",
  ]],
];

describe.skipIf(!isTestDatabase())("a takedown the site would not hear of fails as a whole (DB)", () => {
  beforeAll(async () => { await newWorkspace(); });
  afterEach(async () => { await mendRebuilds(); });
  afterAll(async () => { await q(`DROP FUNCTION IF EXISTS takedown_test_full() CASCADE`); });

  it.each(TAKEDOWNS)("$name: not recorded, not done; done the second time", async ({ arrange }) => {
    const { act, done } = await arrange();
    await publish();
    await breakRebuilds();
    const refused = await act();
    expect(refused).toMatchObject({ status: 500, body: { error: "site_takedown_not_recorded" } });
    expect(JSON.stringify(refused.body)).not.toContain("extend file");
    expect(await done()).toBe(false);
    await mendRebuilds();
    const before = await rebuildsQueued();
    expect((await act()).status).toBeLessThan(300);
    expect(await done()).toBe(true);
    expect(await rebuildsQueued()).toBeGreaterThanOrEqual(Math.max(before, 1));
  });

  describe.each(UNANSWERABLE)("%s times out every time", (_what, statement, names) => {
    it.each(TAKEDOWNS.filter((c) => names.includes(c.name)))("$name: not done; done the second time", async ({ arrange }) => {
      const { act, done } = await arrange();
      await publish();
      const failing = failEvery(statement);
      const refused = await act().finally(() => failing.mockRestore());
      expect(refused).toMatchObject({ status: 500, body: { error: "site_takedown_not_recorded" } });
      expect(await done()).toBe(false);
      expect((await act()).status).toBeLessThan(300);
      expect(await done()).toBe(true);
    });
  });

  it("changes that take nothing down stand when the request cannot be stored", async () => {
    const [back, hidden, marked, labelled] = [await note(), await note(), await note(), await note()];
    const label = await tag(`d${Date.now()}`);
    const space = await makeSpace(WS, `q-${randomUUID().slice(0, 8)}`, [{ id: owner.id, permission: "edit" }]);
    expect((await send("DELETE", `/api/nodes/${back}`)).status).toBe(200);
    await seedQ(`UPDATE content_nodes SET hidden = true WHERE id = $1`, [hidden]); // as a card of a board is
    await publish();
    await breakRebuilds();
    const warned = vi.spyOn(log, "warn");
    const lost = () => warned.mock.calls.filter(([where]) => where === "nodeHooks").length;
    for (const [what, act] of [
      ["putting a note back from the trash", () => send("POST", `/api/nodes/${back}/undelete`, {})],
      ["putting a hidden note back on the tree", () => send("POST", `/api/nodes/${hidden}/promote`, {})],
      ["marking a note to publish", () => attribute(marked, "true")],
      ["adding a tag", () => send("PUT", `/api/nodes/${labelled}/tags/${label}`, {})],
      ["turning a space's publishing on", () => send("PATCH", `/api/spaces/${space}`, { capabilities: { publish: true, backup: true } })],
      ["changing the site's address", () => send("PATCH", "/api/workspace/config", { config: { custom_domain: "notes.example.com" } })],
    ] as const) {
      const before = lost();
      expect((await act()).status, what).toBeLessThan(300);
      expect(lost(), `${what}: the request was tried and could not be stored`).toBeGreaterThan(before);
    }
    warned.mockRestore();
  });

  it("a workspace that never published is not affected", async () => {
    await newWorkspace();
    const id = await note();
    await breakRebuilds();
    expect((await send("DELETE", `/api/nodes/${id}`)).status).toBe(200);
    expect(await trashed(id)()).toBe(true);
  });
});
