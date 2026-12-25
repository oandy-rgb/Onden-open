// Removing the sample notes (browser/sampleNotes.ts clearSampleNotes) never takes a note the person put under one, live or in the
// trash, and never takes a tag of theirs filed under a sample tag. Run through the app's own routes on a real node database.
// SAFETY: node databases (a PGlite each, or a database of the test server on a real Postgres), closed after each test.
import { randomUUID } from "node:crypto";
import { Hono } from "hono";
import { afterEach, describe, expect, it, vi } from "vitest";
import { getWorkspaceId, q } from "../db.js";
import { apiOnError } from "../httpError.js";
import nodeRouter from "../routes/nodes.js";
import tagRouter from "../routes/tags.js";
import { RealNode, onNode } from "./helpers/distSim/realNode.js";
import { persistActor } from "./helpers/persistActor.js";
import { openNode } from "./helpers/stampedWorld.js";
import type { ActorCtx } from "../types.js";

const kept = vi.hoisted(() => new Map<string, unknown>());
vi.mock("../browser/appState.js", () => ({
  readAppState: async (key: string) => kept.get(key),
  writeAppState: async (key: string, value: unknown) => { kept.set(key, value); },
}));

const { clearSampleNotes, sampleNoteCount, seedSampleNotes } = await import("../browser/sampleNotes.js");

const isTestDb = /_test\b/.test(process.env.DATABASE_URL ?? "");
const open: RealNode[] = [];
afterEach(async () => { kept.clear(); for (const n of open.splice(0).reverse()) await n.close().catch(() => undefined); });

const ORIGIN = "http://localhost";

async function world(run: (w: {
  samples: { notes: string[]; tags: string[] };
  call: (method: string, path: string, body?: unknown) => Promise<void>;
  clear: () => Promise<number>;
  state: (id: string) => Promise<"live" | "trashed" | "gone">;
}) => Promise<void>) {
  const node = await openNode("samples"); open.push(node);
  await onNode(node, async () => {
    const ws = await getWorkspaceId();
    const actor = await persistActor(ws, { id: "", name: "Owner", role: "admin", type: "human" });
    const server = new Hono<{ Variables: { actor: ActorCtx | null } }>();
    server.onError(apiOnError);
    server.use("*", async (c, next) => { c.set("actor", actor); await next(); });
    server.route("/api/nodes", nodeRouter);
    server.route("/api/tags", tagRouter);
    const fetchLocal = async (request: Request) => server.fetch(request);
    await seedSampleNotes(fetchLocal, ORIGIN);
    await run({
      samples: kept.get("sample-notes") as { notes: string[]; tags: string[] },
      call: async (method, path, body) => {
        const res = await server.request(path, { method, headers: body === undefined ? {} : { "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
        expect(res.ok, `${method} ${path} → ${res.status}`).toBe(true);
      },
      clear: () => clearSampleNotes(fetchLocal, ORIGIN),
      state: async (id) => {
        const row = (await q<{ deleted: boolean }>(`SELECT deleted_at IS NOT NULL AS deleted FROM content_nodes WHERE id = $1`, [id])).rows[0];
        return !row ? "gone" : row.deleted ? "trashed" : "live";
      },
    });
  });
}

describe.skipIf(!isTestDb)("removing the sample notes", () => {
  it("removes all of them when nothing of the person's is under one", () => world(async (w) => {
    expect(await w.clear()).toBe(7);
    for (const id of w.samples.notes) expect(await w.state(id)).toBe("gone");
    for (const id of w.samples.tags) expect(await w.state(id)).toBe("trashed");
  }));

  it("keeps a sample that has the person's note under it, and both stay live; a later press removes it once the note has moved", () => world(async (w) => {
    const [welcome, howTo] = w.samples.notes as [string, string];
    const child = randomUUID(), grandchild = randomUUID();
    await w.call("POST", "/api/nodes", { id: child, title: "我的筆記", markdown: "自己的字", parent_id: howTo });
    await w.call("POST", "/api/nodes", { id: grandchild, title: "再下一層", markdown: "字", parent_id: child });
    await w.clear();
    expect([await w.state(howTo), await w.state(child), await w.state(grandchild)]).toEqual(["live", "live", "live"]);
    expect(await w.state(welcome)).toBe("gone");
    expect(await sampleNoteCount()).toBe(1);
    await w.call("PATCH", `/api/nodes/${child}`, { parent_id: null });
    expect(await w.clear()).toBe(1);
    expect([await w.state(howTo), await w.state(child)]).toEqual(["gone", "live"]);
    expect(await sampleNoteCount()).toBe(0);
  }));

  it("keeps the to-do sample once the person has added a task line of their own to it", () => world(async (w) => {
    const todo = w.samples.notes[2]!;
    const { markdown } = (await q<{ markdown: string }>(`SELECT markdown FROM content_nodes WHERE id = $1`, [todo])).rows[0]!;
    await w.call("PATCH", `/api/nodes/${todo}`, { markdown: `${markdown}\n- [ ] 交作業系統作業 {task}` });
    const mine = (await q<{ id: string }>(`SELECT id::text FROM content_nodes WHERE parent_id = $1 AND title = $2`, [todo, "交作業系統作業"])).rows[0]!.id;
    await w.clear();
    expect([await w.state(todo), await w.state(mine)]).toEqual(["live", "live"]);
  }));

  it("does not purge the person's note that is in the trash under a sample", () => world(async (w) => {
    const howTo = w.samples.notes[1]!;
    const child = randomUUID();
    await w.call("POST", "/api/nodes", { id: child, title: "刪掉的筆記", markdown: "還想救回來", parent_id: howTo });
    await w.call("DELETE", `/api/nodes/${child}`);
    await w.clear();
    expect([await w.state(howTo), await w.state(child)]).toEqual(["live", "trashed"]);
  }));

  it("leaves a sample the person already deleted, with their note under it, in the trash and does not list it as kept", () => world(async (w) => {
    const howTo = w.samples.notes[1]!;
    const child = randomUUID();
    await w.call("POST", "/api/nodes", { id: child, title: "一起刪的筆記", markdown: "字", parent_id: howTo });
    await w.call("DELETE", `/api/nodes/${howTo}`);
    await w.clear();
    expect([await w.state(howTo), await w.state(child)]).toEqual(["trashed", "trashed"]);
    expect(await sampleNoteCount()).toBe(0);
  }));

  it("does not put a tag of the person's in the trash along with a sample tag", () => world(async (w) => {
    const sampleTag = w.samples.tags[0]!;
    const mine = randomUUID();
    await w.call("POST", "/api/tags", { id: mine, name: "我的標籤", parent_id: sampleTag });
    await w.clear();
    expect([await w.state(sampleTag), await w.state(mine)]).toEqual(["live", "live"]);
    expect(await sampleNoteCount()).toBe(0);
  }));
});
