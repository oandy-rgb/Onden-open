// A first open of the browser app lists no empty built-in tags, with sample notes or without (waiting for another device's
// notes), and the database is still one a join accepts. A copy made before is caught up: only the built-in tags nobody used
// or changed, and not while it waits for those notes (browser/seedTags.ts).
// SAFETY: node databases (a PGlite each, or a database of the test server on a real Postgres), closed after each test.
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { Hono } from "hono";
import { afterEach, describe, expect, it } from "vitest";
import { getWorkspaceId } from "../db.js";
import { registerFunctionId } from "../services/functionRefs.js";
import { seedQ } from "./helpers/seedQ.js";
import { apiOnError } from "../httpError.js";
import nodeRouter from "../routes/nodes.js";
import snapshotRouter from "../routes/stampedSnapshot.js";
import tagRouter from "../routes/tags.js";
import { deletedSeedTagsAmong, hideUnusedSeedTags } from "../browser/seedTags.js";
import { offerJoinHere } from "../services/joinOffers.js";
import { databaseJoinReadiness } from "../services/stampedJoin.js";
import { RealNode, onNode } from "./helpers/distSim/realNode.js";
import { persistActor } from "./helpers/persistActor.js";
import { openNode } from "./helpers/stampedWorld.js";
import type { ActorCtx } from "../types.js";

registerFunctionId("review"); // the running app registers it when it mounts its modules
const isTestDb = /_test\b/.test(process.env.DATABASE_URL ?? "");
const onPglite = process.env.ONDEN_DB_DRIVER === "pglite";
const open: RealNode[] = [];
let offered = false;
offerJoinHere(() => offered);
afterEach(async () => { offered = false; for (const n of open.splice(0).reverse()) await n.close().catch(() => undefined); });

const BUILT_IN = ["admin-only", "archive", "book", "meeting", "person", "project"];
type Tag = { id: string; name: string; hidden: boolean };
type World = { call: (method: string, path: string, body?: unknown) => Promise<unknown>; listed: () => Promise<Tag[]>; catchUp: () => Promise<number> };

/** The app's own routes on `node`, as its owner; `listed` is the built-in tags the tag list shows. */
async function world(node: RealNode, run: (w: World) => Promise<void>) {
  await onNode(node, async () => {
    const actor = await persistActor(await getWorkspaceId(), { id: "", name: "Owner", role: "admin", type: "human" });
    // the browser's one person signs in (without a login a join is refused before anything is judged)
    await seedQ(`UPDATE actors SET external_id = 'local-person' WHERE id = $1`, [actor.id]);
    const server = new Hono<{ Variables: { actor: ActorCtx | null } }>();
    server.onError(apiOnError);
    server.use("*", async (c, next) => { c.set("actor", actor); await next(); });
    server.route("/api/nodes", nodeRouter);
    server.route("/api/tags", tagRouter);
    server.route("/api/snapshot", snapshotRouter);
    const call: World["call"] = async (method, path, body) => {
      const res = await server.request(path, { method, headers: body === undefined ? {} : { "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      expect(res.ok, `${method} ${path} → ${res.status} ${res.ok ? "" : await res.clone().text()}`).toBe(true);
      return res.json();
    };
    const listed = async () => {
      const all = await call("GET", "/api/tags") as Tag[] | { tags: Tag[] };
      return (Array.isArray(all) ? all : all.tags).filter((t) => BUILT_IN.includes(t.name) && !t.hidden);
    };
    await run({ call, listed, catchUp: () => hideUnusedSeedTags(async (request) => server.fetch(request), "http://localhost") });
  });
}

const names = (tags: Tag[]) => tags.map((t) => t.name).sort();
const copyMadeBefore = async () => { const node = await openNode("seed-tags"); open.push(node); return node; };

describe.skipIf(!isTestDb)("the built-in tags of a browser app", () => {
  // the packaged database is a PGlite one: not registered on a real Postgres (as stampedSnapshotBrowserShell)
  if (onPglite) it("are not listed in the packaged database a first open starts from, which a join accepts", async () => {
    const dir = mkdtempSync(join(tmpdir(), "seed-tags-"));
    const tar = join(dir, "packaged.tar.gz");
    try {
      await promisify(execFile)("npx", ["tsx", "src/browser/prepareSnapshot.ts", tar], { cwd: resolve(import.meta.dirname, "../.."), timeout: 240_000, env: { ...process.env, NODE_DISABLE_COMPILE_CACHE: "1" } });
      const node = await RealNode.open("seed-tags-packaged", undefined, tar); open.push(node);
      offered = true;
      expect(await onNode(node, () => databaseJoinReadiness())).toMatchObject({ ready: true, waiting: true });
      await world(node, async (w) => expect(names(await w.listed())).toEqual([]));
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }, 300_000);

  it("are hidden in a copy made before, but not while it waits for another device's notes", async () => world(await copyMadeBefore(), async (w) => {
    offered = true;
    expect(await w.catchUp()).toBe(0);
    expect(names(await w.listed())).toEqual(BUILT_IN);
    expect(await databaseJoinReadiness()).toMatchObject({ ready: true });
    offered = false;
    expect(await w.catchUp()).toBe(BUILT_IN.length);
    expect(names(await w.listed())).toEqual([]);
    expect(await w.catchUp()).toBe(0);
  }));

  it("are left listed where the person used or changed one", async () => world(await copyMadeBefore(), async (w) => {
    const all = await w.listed();
    const id = (name: string) => all.find((t) => t.name === name)!.id;
    await w.call("POST", "/api/nodes", { id: randomUUID(), title: "用到的", markdown: "字", tag_ids: [id("book")] });
    const trashed = randomUUID();
    await w.call("POST", "/api/nodes", { id: trashed, title: "丟掉的", markdown: "字", tag_ids: [id("meeting")] });
    await w.call("DELETE", `/api/nodes/${trashed}`);
    await w.call("PATCH", `/api/nodes/${id("person")}`, { markdown: "這個標籤的說明" });
    // hidden and shown again by the person: their choice stands
    await w.call("PATCH", `/api/nodes/${id("project")}`, { hidden: true });
    await w.call("PATCH", `/api/nodes/${id("project")}`, { hidden: false });

    expect(await w.catchUp()).toBe(2);
    expect(names(await w.listed())).toEqual(["book", "meeting", "person", "project"]);
  }));

  it("leaves the person's own tags of these names listed: under another tag, and at the root once the built-in one is renamed", async () => world(await copyMadeBefore(), async (w) => {
    const builtIn = (await w.listed()).find((t) => t.name === "project")!.id;
    await w.call("PATCH", `/api/tags/${builtIn}`, { name: "專案" });
    const work = (await w.call("POST", "/api/tags", { name: "工作" })) as { id: string };
    const under = (await w.call("POST", "/api/tags", { name: "project", parent_id: work.id })) as { id: string };
    const atRoot = (await w.call("POST", "/api/tags", { name: "project" })) as { id: string };

    expect(await w.catchUp()).toBe(BUILT_IN.length - 1);
    expect((await w.listed()).map((t) => t.id).sort()).toEqual([under.id, atRoot.id].sort());
  }));

  it("leaves a built-in tag listed where the person only gave it a function or a view", async () => world(await copyMadeBefore(), async (w) => {
    const all = await w.listed();
    const id = (name: string) => all.find((t) => t.name === name)!.id;
    await w.call("PUT", `/api/tags/${id("person")}/functions/review`, { config: { every: 1 } });
    await w.call("POST", `/api/tags/${id("book")}/views`, { name: "我的書", layout: "list" });

    expect(await w.catchUp()).toBe(BUILT_IN.length - 2);
    expect(names(await w.listed())).toEqual(["book", "person"]);
  }));

  it("counts only the built-in tag, not the person's own of the same name, among the deleted ones to bring back", async () => world(await copyMadeBefore(), async (w) => {
    const builtIn = (await w.listed()).find((t) => t.name === "book")!.id;
    const work = (await w.call("POST", "/api/tags", { name: "工作" })) as { id: string };
    const own = (await w.call("POST", "/api/tags", { name: "book", parent_id: work.id })) as { id: string };
    await w.call("DELETE", `/api/nodes/${builtIn}`);
    await w.call("DELETE", `/api/nodes/${own.id}`);

    expect([...await deletedSeedTagsAmong([builtIn, own.id])]).toEqual([builtIn]);
  }));
});
