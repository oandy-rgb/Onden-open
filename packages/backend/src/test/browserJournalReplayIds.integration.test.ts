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
import { createHash } from "node:crypto";
import { withCallerId } from "../browser/journal.js";
import { withIdSeed } from "../services/madeIds.js";
import { q } from "../db.js";
import nodeRouter from "../routes/nodes.js";
import edgeRouter from "../routes/edges.js";
import canvasRouter from "../routes/canvases.js";
import tagRouter from "../routes/tags.js";
import spaceRouter from "../routes/spaces.js";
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
  server.route("/api/spaces", spaceRouter);
  return async (method, path, body) => {
    const res = await server.request(path, { method, headers: body === undefined ? {} : { "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const text = await res.text();
    let json: any = text;
    try { json = JSON.parse(text); } catch { /* plain text */ }
    return { status: res.status, json };
  };
}

/** A live node with its owner and two notes, and a copy of it as the last save left it (before the write the test makes). */
async function liveAndSaved(before?: (call: ReturnType<typeof callerOf>, notes: readonly [string, string]) => Promise<void>) {
  const live = await openNode("live"); open.push(live);
  const notes = [randomUUID(), randomUUID()] as const;
  const owner = await onNode(live, async () => {
    const ws = await getWorkspaceId();
    await setModulesOn(ws, null);
    const actor = await persistActor(ws, { id: "", name: "Owner", role: "admin", type: "human" });
    const call = callerOf(actor);
    for (const id of notes) expect((await call("POST", "/api/nodes", { id, title: `note ${id.slice(0, 4)}`, markdown: "x" })).status).toBe(201);
    await before?.(call, notes);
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

  // The creates whose routes answer in their own shape, and the next request the page makes with the id it was answered.
  type Create = { path: string; body: unknown; next: (id: string) => [string, string, unknown?] };
  type Call = ReturnType<typeof callerOf>;
  const tagId = async (call: Call) => (await call("POST", "/api/tags", { name: "views" })).json.id as string;
  it.each<[string, "id" | "child_id", number, (call: Call, n: Notes) => Promise<Create>]>([
    ["a view on a note", "id", 201, async (_call, n) => ({ path: `/api/nodes/${n[0]}/views`, body: { name: "v", layout: "table" }, next: (id) => ["PATCH", `/api/nodes/${n[0]}/views/${id}`, { name: "w" }] })],
    ["a view on a tag", "id", 201, async (call) => {
      const tag = await tagId(call);
      return { path: `/api/tags/${tag}/views`, body: { name: "v" }, next: (id) => ["PATCH", `/api/tags/${tag}/views/${id}`, { name: "w" }] };
    }],
    ["a space", "id", 201, async () => ({ path: "/api/spaces", body: { name: "replayed space" }, next: (id) => ["PATCH", `/api/spaces/${id}`, { name: "renamed" }] })],
    ["a paragraph made a child note", "child_id", 200, async (_call, n) => ({ path: `/api/nodes/${n[0]}/block-to-child`, body: { selection: { from: 0, to: 1, text: "x" } }, next: (id) => ["PATCH", `/api/nodes/${id}`, { title: "renamed" }] })],
  ])("%s made with no id: after the replay the page's next request finds it", async (_what, key, status, make) => {
    // the tag of the tag's view is made before the copy is saved
    let create!: Create;
    const { live, saved, call, notes } = await liveAndSaved(async (c, n) => { create = await make(c, n); });
    const logged = withCallerId({ method: "POST", path: create.path, headers: [["content-type", "application/json"]], body: bytes(create.body) });
    const answered = await onNode(live, () => call("POST", create.path, bodyOf(logged.body)));
    const replayed = await onNode(saved, () => call("POST", create.path, bodyOf(logged.body)));
    expect([answered.status, replayed.status], JSON.stringify([answered.json, replayed.json]).slice(0, 300)).toEqual([status, status]);
    expect(replayed.json[key]).toBe(answered.json[key]);
    expect((await onNode(saved, () => call(...create.next(answered.json[key])))).status).toBe(200);
    if (key === "child_id") expect(replayed.json.note.markdown).toBe(answered.json.note.markdown);
  }, 120_000);

  // Ids the request cannot name (a paragraph's anchor, the notes a split makes) come from the seed the journal logs with the entry
  // (worker.ts answer and boot run a request inside withIdSeed): both runs draw the same ones.
  async function both(live: RealNode, saved: RealNode, run: () => Promise<{ status: number; json: any }>) {
    const seed = randomUUID();
    const answered = await onNode(live, () => withIdSeed(seed, run));
    const replayed = await onNode(saved, () => withIdSeed(seed, run));
    expect([replayed.status, answered.status], JSON.stringify([answered.json, replayed.json]).slice(0, 300)).toEqual([200, 200]);
    return [answered.json, replayed.json] as const;
  }

  it("an anchor made by a save is the same after the replay: the paragraph made a child note by it is made again", async () => {
    const { live, saved, call, notes } = await liveAndSaved();
    const note = notes[0];
    await both(live, saved, () => call("PATCH", `/api/nodes/${note}`, { markdown: "## 標題 {考點}\n\n內文", base_markdown: "x" }));
    const anchors = () => q<{ anchor_id: string }>("SELECT anchor_id FROM block_anchors WHERE note_id = $1", [note]).then((r) => r.rows.map((a) => a.anchor_id));
    const [ref] = await onNode(live, anchors);
    expect(ref).toBeDefined();
    expect(await onNode(saved, anchors)).toEqual([ref]);
    const child = randomUUID();
    await both(live, saved, () => call("POST", `/api/nodes/${note}/block-to-child`, { block_ref: ref, child_id: child }));
  }, 120_000);

  it("a split note's children keep their ids after the replay", async () => {
    const markdown = "## one\n\nfirst\n\n## two\n\nsecond";
    const { live, saved, call, notes } = await liveAndSaved(async (c, n) => {
      expect((await c("PATCH", `/api/nodes/${n[0]}`, { markdown, base_markdown: "x" })).status).toBe(200);
    });
    const body = { by: { kind: "heading", level: 2 }, keep: "toc", body_hash: createHash("sha256").update(markdown).digest("hex") };
    const [answered, replayed] = await both(live, saved, () => call("POST", `/api/nodes/${notes[0]}/split`, body));
    expect(answered.child_ids).toHaveLength(2);
    expect(replayed.child_ids).toEqual(answered.child_ids);
    expect(replayed.note.markdown).toBe(answered.note.markdown);
  }, 120_000);

  it("a task line's task keeps its id after the replay: ticking it by that id reaches it", async () => {
    const { live, saved, call, notes } = await liveAndSaved();
    await both(live, saved, () => call("PATCH", `/api/nodes/${notes[0]}`, { markdown: "- [ ] buy milk {task}", base_markdown: "x" }));
    const tasks = () => q<{ task_id: string }>("SELECT task_id::text FROM block_nodes WHERE note_id = $1 AND task_id IS NOT NULL", [notes[0]]).then((r) => r.rows.map((row) => row.task_id));
    const [id] = await onNode(live, tasks);
    expect(id).toBeDefined();
    expect(await onNode(saved, tasks)).toEqual([id]);
    await both(live, saved, () => call("PATCH", `/api/tasks/${id}`, { status: "done" }));
  }, 120_000);

  it("a view id is one view's in the whole workspace, whatever the letter case", async () => {
    const { live, call, notes } = await liveAndSaved();
    await onNode(live, async () => {
      const id = randomUUID();
      const tag = await tagId(call);
      expect((await call("POST", `/api/tags/${tag}/views`, { name: "v", id })).status).toBe(201);
      for (const [path, taken] of [[`/api/nodes/${notes[0]}/views`, id], [`/api/nodes/${notes[0]}/views`, id.toUpperCase()], [`/api/tags/${tag}/views`, id.toUpperCase()]] as const) {
        const refused = await call("POST", path, { name: "w", layout: "table", id: taken });
        expect([refused.status, refused.json.error], `${path} ${taken}`).toEqual([409, "already_exists"]);
      }
    });
  }, 120_000);

  it.each<[string, "id" | "child_id", string, (call: Call, n: Notes) => Promise<{ path: string; body: Record<string, unknown> }>]>([
    ["a view on a note", "id", "already_exists", async (_call, n) => ({ path: `/api/nodes/${n[0]}/views`, body: { name: "v", layout: "table" } })],
    ["a view on a tag", "id", "already_exists", async (call) => ({ path: `/api/tags/${await tagId(call)}/views`, body: { name: "v" } })],
    ["a space", "id", "already_exists", async () => ({ path: "/api/spaces", body: { name: "s" } })],
    ["a paragraph made a child note", "child_id", "note_exists", async (_call, n) => ({ path: `/api/nodes/${n[0]}/block-to-child`, body: { selection: { from: 0, to: 1, text: "x" } } })],
  ])("%s named with an id that is taken is refused 409 and writes nothing", async (_what, key, code, make) => {
    const { live, call, notes } = await liveAndSaved();
    await onNode(live, async () => {
      const { path, body } = await make(call, notes);
      let taken: string = notes[1];
      if (key === "id") {
        taken = randomUUID();
        expect((await call("POST", path, { ...body, id: taken })).json.id).toBe(taken);
        if ("layout" in body || path.includes("/tags/")) body.name = "another";
      }
      const before = (await call("GET", `/api/nodes/${notes[0]}`)).json.markdown;
      const refused = await call("POST", path, { ...body, [key]: taken });
      expect([refused.status, refused.json.error]).toEqual([409, code]);
      expect((await call("GET", `/api/nodes/${notes[0]}`)).json.markdown).toBe(before);
    });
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
