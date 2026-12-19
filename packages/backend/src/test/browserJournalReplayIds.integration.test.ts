// A logged create replayed after a reload makes the row the page was answered with (src/browser/journal.ts withCallerId, worker.ts answer).
// The browser app runs a write, answers the page, and saves a copy of its database a moment later; a reload in between opens the older
// copy and runs the logged request again. Here: a node is the live database, a copy of it taken before the write is the saved copy, and
// the request as withCallerId leaves it is run on both. The page keeps the id of the first answer (it opens ?node=<id>, edits it), so the
// replay must make that same row: before, a create with no `id` got a new one on replay and the page's id answered 404.
// What this does not go through: the worker itself (worker.ts answer calls withCallerId before it logs and runs a request); that line is
// covered by the browser end-to-end run (packages/frontend/e2e/browser-app/localNodeAccount.mjs, a note made with no id opened by its id).
// SAFETY: node databases (a PGlite each, or a database of the test server on a real Postgres), closed after each test.
import { randomUUID } from "node:crypto";
import { Hono } from "hono";
import { afterEach, describe, expect, it } from "vitest";
import { getWorkspaceId } from "../db.js";
import { apiOnError } from "../httpError.js";
import { withCallerId } from "../browser/journal.js";
import nodeRouter from "../routes/nodes.js";
import edgeRouter from "../routes/edges.js";
import canvasRouter from "../routes/canvases.js";
import tagRouter from "../routes/tags.js";
import { tasksModule } from "../modules/tasks/index.js";
import { rssModule } from "../modules/rss/index.js";
import { externalCalendarsModule } from "../modules/external_calendars/index.js";
import { RealNode, onNode } from "./helpers/distSim/realNode.js";
import { persistActor } from "./helpers/persistActor.js";
import { setModulesOn } from "./helpers/setModulesOn.js";
import { openNode } from "./helpers/stampedWorld.js";
import type { ActorCtx } from "../types.js";

const isTestDb = /_test\b/.test(process.env.DATABASE_URL ?? "");
const open: RealNode[] = [];
afterEach(async () => { for (const n of open.splice(0).reverse()) await n.close().catch(() => undefined); });

const bytes = (body: unknown) => new TextEncoder().encode(JSON.stringify(body)).buffer as ArrayBuffer;
const bodyOf = (body: ArrayBuffer | null): unknown => (body && body.byteLength ? JSON.parse(new TextDecoder().decode(body)) : undefined);

/** The routes of every create withCallerId names, as `actor` calls them (the modules' own under their prefixes, a task also under a note). */
function callerOf(actor: ActorCtx): (method: string, path: string, body?: unknown) => Promise<{ status: number; json: any }> {
  const server = new Hono<{ Variables: { actor: ActorCtx | null } }>();
  server.onError(apiOnError);
  server.use("*", async (c, next) => { c.set("actor", actor); await next(); });
  for (const module of [tasksModule, rssModule, externalCalendarsModule]) module.registerRoutes!(server as never);
  server.route("/api/nodes", nodeRouter);
  server.route("/api/edges", edgeRouter);
  server.route("/api/canvases", canvasRouter);
  server.route("/api/tags", tagRouter);
  return async (method, path, body) => {
    const res = await server.request(path, { method, headers: body === undefined ? {} : { "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const text = await res.text();
    let json: any = text;
    try { json = JSON.parse(text); } catch { /* plain text */ }
    return { status: res.status, json };
  };
}

/** A live node with its owner and two notes, and a copy of it as the last save left it (before the write the test makes). */
async function liveAndSaved() {
  const live = await openNode("live"); open.push(live);
  const notes = [randomUUID(), randomUUID()] as const;
  const owner = await onNode(live, async () => {
    const ws = await getWorkspaceId();
    await setModulesOn(ws, null);
    const actor = await persistActor(ws, { id: "", name: "Owner", role: "admin", type: "human" });
    const call = callerOf(actor);
    for (const id of notes) expect((await call("POST", "/api/nodes", { id, title: `note ${id.slice(0, 4)}`, markdown: "x" })).status).toBe(201);
    return actor;
  });
  const saved = await RealNode.open("saved", live); open.push(saved);
  return { live, saved, call: callerOf(owner), notes };
}

type Notes = readonly [string, string];
describe.skipIf(!isTestDb)("a logged create replayed after a reload (browser/journal.ts withCallerId)", () => {
  it.each<[string, (n: Notes) => string, (n: Notes) => unknown]>([
    ["a note", () => "/api/nodes", () => ({ title: "會被拒絕的筆記", markdown: "原本的字" })],
    ["a copy of a note", (n) => `/api/nodes/${n[0]}/duplicate`, () => null],
    ["a link between two notes", () => "/api/edges", (n) => ({ source_node_id: n[0], target_node_id: n[1], edge_type: "related" })],
    ["a canvas", () => "/api/canvases", () => null],
    ["a task", () => "/api/tasks", () => ({ title: "replayed task" })],
    ["a task under a note", (n) => `/api/nodes/${n[0]}/tasks`, () => ({ title: "replayed task under a note" })],
    ["a focus record", () => "/api/tasks/focus", () => ({})],
    ["a pack's tag", () => "/api/tags/import", () => ({ name: "replayed pack" })],
  ])("%s made with no id: the replay makes it under the id the page was answered with", async (_what, pathOf, bodyFor) => {
    const { live, saved, call, notes } = await liveAndSaved();
    const path = pathOf(notes);
    const body = bodyFor(notes);
    const logged = withCallerId({ method: "POST", path, headers: [["content-type", "application/json"]], body: body === null ? null : bytes(body) });
    const answered = await onNode(live, () => call("POST", path, bodyOf(logged.body)));
    const replayed = await onNode(saved, () => call("POST", path, bodyOf(logged.body)));
    expect([answered.status, replayed.status], JSON.stringify([answered.json, replayed.json]).slice(0, 300)).toEqual([201, 201]);
    expect(replayed.json.id).toBe(answered.json.id);
  }, 120_000);

  // withCallerId leaves a body alone when the key is there at all (`idKey in body`), whatever its value. That is right only because every
  // create on its list refuses a key that is there but is no id: neither the first run nor the replay makes a row.
  it.each<[string, (n: Notes) => string, (n: Notes) => Record<string, unknown>, string]>([
    ["a note", () => "/api/nodes", () => ({ title: "t" }), "id"],
    ["a copy of a note", (n) => `/api/nodes/${n[0]}/duplicate`, () => ({}), "id"],
    ["a link", () => "/api/edges", (n) => ({ source_node_id: n[0], target_node_id: n[1], edge_type: "related" }), "id"],
    ["a canvas", () => "/api/canvases", () => ({}), "id"],
    ["a task", () => "/api/tasks", () => ({ title: "t" }), "id"],
    ["a task under a note", (n) => `/api/nodes/${n[0]}/tasks`, () => ({ title: "t" }), "id"],
    ["a focus record", () => "/api/tasks/focus", () => ({}), "id"],
    ["an article saved as a note", () => `/api/rss/items/${randomUUID()}/save`, () => ({}), "node_id"],
    ["an outside calendar", () => "/api/external-calendars", () => ({ name: "c", color: "#112233", url: "https://example.invalid/c.ics" }), "id"],
    ["a pack's tag", () => "/api/tags/import", () => ({ name: "pack" }), "id"],
  ])("%s with its id key there but no id (null, \"\") is refused 400 and makes nothing", async (_what, pathOf, bodyFor, idKey) => {
    const { live, call, notes } = await liveAndSaved();
    for (const bad of [null, ""]) {
      const logged = withCallerId({ method: "POST", path: pathOf(notes), headers: [], body: bytes({ ...bodyFor(notes), [idKey]: bad }) });
      expect((bodyOf(logged.body) as Record<string, unknown>)[idKey]).toBe(bad);
      const answered = await onNode(live, () => call("POST", pathOf(notes), bodyOf(logged.body)));
      expect(answered.status, JSON.stringify(answered.json).slice(0, 300)).toBe(400);
    }
  }, 120_000);

  it("a request that names its id, one that is no create, a tag, and a body that is not a JSON object go as they came", () => {
    const named = { method: "POST", path: "/api/nodes", headers: [] as Array<[string, string]>, body: bytes({ id: "00000000-0000-4000-8000-000000000001", title: "a" }) };
    expect(withCallerId(named)).toBe(named);
    const patch = { method: "PATCH", path: "/api/nodes/00000000-0000-4000-8000-000000000001", headers: [] as Array<[string, string]>, body: bytes({ title: "b" }) };
    expect(withCallerId(patch)).toBe(patch);
    const end = { method: "POST", path: "/api/tasks/focus/00000000-0000-4000-8000-000000000001/end", headers: [] as Array<[string, string]>, body: bytes({}) };
    expect(withCallerId(end)).toBe(end);
    // a tag with no id gets the same one on every run (tagWrites.ts): it is left to do that
    const tag = { method: "POST", path: "/api/tags", headers: [] as Array<[string, string]>, body: bytes({ name: "t" }) };
    expect(withCallerId(tag)).toBe(tag);
    const list = { method: "POST", path: "/api/edges", headers: [] as Array<[string, string]>, body: bytes([1]) };
    expect(withCallerId(list)).toBe(list);
    const broken = { method: "POST", path: "/api/nodes", headers: [] as Array<[string, string]>, body: new TextEncoder().encode("{not json").buffer as ArrayBuffer };
    expect(withCallerId(broken)).toBe(broken);
  });
});
