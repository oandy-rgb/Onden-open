// The live-editing channel over HTTP: join, the server-sent stream, typing, a caret, leaving; and what a refused request answers.
//
// SAFETY: only runs against a *_test database; skips otherwise.

import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { Hono } from "hono";
import { ChangeSet } from "@codemirror/state";
import type { CollabFrame, CollabJoin } from "@onden/contract";
import { apiOnError } from "../httpError.js";
import { pool, q } from "../db.js";
import type { ActorCtx } from "../types.js";
import collabRouter from "../modules/collab/routes.js";
import { collabRooms } from "../modules/collab/rooms.js";

const { closeAll: closeAllRooms, timing: collabTiming } = collabRooms;
import { persistActor } from "./helpers/persistActor.js";
import { deleteWorkspaceActors } from "./helpers/setOwner.js";
import { seedQ } from "./helpers/seedQ.js";

let WS = "";
vi.mock("../db.js", async (original) => ({ ...await original<typeof import("../db.js")>(), getWorkspaceId: async () => WS }));

const isTestDb = /_test\b/.test(process.env.DATABASE_URL ?? "");
afterAll(async () => { await pool.end(); });

describe.skipIf(!isTestDb)("live-editing routes (DB)", () => {
  const actors = new Map<string, ActorCtx>();
  let app: Hono<{ Variables: { actor: ActorCtx | null } }>;
  let note = "";

  const call = (who: string | null, method: string, path: string, body?: unknown, headers: Record<string, string> = {}) =>
    app.request(`/api/collab/notes/${note}${path}`, {
      method, headers: { "content-type": "application/json", ...(who ? { "x-test-actor": who } : {}), ...headers },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  const insert = (len: number, at: number, text: string) => ({ changes: ChangeSet.of({ from: at, insert: text }, len).toJSON() });

  /** Reads frames off a stream until `until` is satisfied. */
  async function readFrames(res: Response, until: (frames: CollabFrame[]) => boolean): Promise<CollabFrame[]> {
    const reader = res.body!.getReader();
    const decoder = new TextDecoder();
    const frames: CollabFrame[] = [];
    let buffer = "";
    const deadline = Date.now() + 4000;
    while (Date.now() < deadline && !until(frames)) {
      const { value, done } = await Promise.race([reader.read(), new Promise<{ value: undefined; done: true }>((r) => setTimeout(() => r({ value: undefined, done: true }), 1000))]);
      if (done) break;
      buffer += decoder.decode(value);
      for (const block of buffer.split("\n\n").slice(0, -1)) {
        const data = block.split("\n").find((l) => l.startsWith("data:"));
        if (data) frames.push(JSON.parse(data.slice(5)) as CollabFrame);
      }
      buffer = buffer.slice(buffer.lastIndexOf("\n\n") + 2);
    }
    void reader.cancel().catch(() => {});
    return frames;
  }

  beforeAll(async () => {
    WS = (await q<{ id: string }>(`INSERT INTO workspaces (name, slug) VALUES ('Collab routes', $1) RETURNING id::text`, [randomUUID()])).rows[0]!.id;
    for (const [name, role] of [["ann", "admin"], ["bo", "editor"], ["rd", "viewer"], ["out", "editor"]] as const) {
      actors.set(name, await persistActor(WS, { id: "", name, role, type: "human" }));
    }
    // `out` is a member of the workspace with no place in the space the notes are in.
    await q(`DELETE FROM space_members WHERE actor_id = $1 AND space_id IN (SELECT id FROM spaces WHERE workspace_id = $2 AND is_default)`, [actors.get("out")!.id, WS]);
    app = new Hono<{ Variables: { actor: ActorCtx | null } }>();
    app.onError(apiOnError);
    app.use("*", async (c, next) => { c.set("actor", actors.get(c.req.header("x-test-actor") ?? "") ?? null); await next(); });
    app.route("/api/collab", collabRouter);
    collabTiming.flush = { idleFlushMs: 600_000, maxFlushMs: 600_000 };
  });
  afterEach(() => { closeAllRooms(); });
  afterAll(async () => {
    if (WS) { await seedQ(`DELETE FROM content_nodes WHERE workspace_id = $1`, [WS]); await deleteWorkspaceActors(WS); }
  });
  const newNote = async (markdown: string) => {
    note = (await seedQ<{ id: string }>(`INSERT INTO content_nodes (workspace_id, source_type, node_type, title, slug, markdown) VALUES ($1,'manual','content','Routes note',$2,$3) RETURNING id::text`, [WS, randomUUID(), markdown])).rows[0]!.id;
  };

  it("needs a signed-in person, and a note id", async () => {
    await newNote("hi");
    expect((await call(null, "POST", "/join")).status).toBe(401);
    const bad = await app.request("/api/collab/notes/not-a-uuid/join", { method: "POST", headers: { "x-test-actor": "ann" } });
    expect(bad.status).toBe(400);
  });

  it("join, then the stream shows what the other person types", async () => {
    await newNote("hello");
    const a: CollabJoin = await (await call("ann", "POST", "/join")).json();
    const b: CollabJoin = await (await call("bo", "POST", "/join")).json();
    expect(a).toMatchObject({ version: 0, doc: "hello", can_edit: true });
    expect(b.participants.map((p) => p.name).sort()).toEqual(["ann", "bo"]);
    const stream = await call("bo", "GET", `/stream?client_id=${encodeURIComponent(b.client_id)}&since=${b.version}`);
    expect(stream.headers.get("content-type")).toContain("text/event-stream");
    const typed = await call("ann", "POST", "/updates", { client_id: a.client_id, version: a.version, updates: [insert(5, 5, "!")] }, { "Idempotency-Key": randomUUID() });
    expect(typed.status).toBe(200);
    expect(await typed.json()).toEqual({ version: 1 });
    const frames = await readFrames(stream, (f) => f.some((x) => x.kind === "updates"));
    const updates = frames.find((f) => f.kind === "updates");
    expect(updates).toMatchObject({ kind: "updates", from: 0 });
    expect(JSON.stringify(frames)).not.toContain("hello"); // the stream carries changes, never the whole note again
  });

  it("replays after the last event id with one UTF-8 data line, even for multiline edits", async () => {
    await newNote("a");
    const a: CollabJoin = await (await call("ann", "POST", "/join")).json();
    const b: CollabJoin = await (await call("bo", "POST", "/join")).json();
    for (const [version, text] of ["b", "你\n😀"].entries()) {
      const result = await call("ann", "POST", "/updates", { client_id: a.client_id, version, updates: [insert(version + 1, version + 1, text)] });
      expect(result.status).toBe(200);
    }
    const stream = await call("bo", "GET", `/stream?client_id=${b.client_id}&since=0`, undefined, { "Last-Event-ID": "1" });
    const reader = stream.body!.getReader();
    try {
      const packet = new TextDecoder().decode((await reader.read()).value);
      const [data, id, ...end] = packet.split("\n");
      expect(id).toBe("id: 2");
      expect(end).toEqual(["", ""]);
      expect(JSON.parse(data!.slice(6))).toEqual({ kind: "updates", from: 1, updates: [{ client_id: a.client_id, ...insert(2, 2, "你\n😀") }] });
    } finally { await reader.cancel(); }
  });

  it("a reader may join and watch but not type; a caret is a hint and never an edit", async () => {
    await newNote("read me");
    const r: CollabJoin = await (await call("rd", "POST", "/join")).json();
    expect(r.can_edit).toBe(false);
    const refused = await call("rd", "POST", "/updates", { client_id: r.client_id, version: 0, updates: [insert(7, 7, "!")] });
    expect(refused.status).toBe(403);
    const caret = await call("rd", "POST", "/cursor", { client_id: r.client_id, version: 0, anchor: 0, head: 4 });
    expect(await caret.json()).toEqual({ placed: true });
    const outside = await call("rd", "POST", "/cursor", { client_id: r.client_id, version: 0, anchor: 0, head: 999 });
    expect(await outside.json()).toEqual({ placed: false });
  });

  it("answers a stale or unknown editor with 409 so the browser goes back to ordinary saving", async () => {
    await newNote("abc");
    const a: CollabJoin = await (await call("ann", "POST", "/join")).json();
    const ahead = await call("ann", "POST", "/updates", { client_id: a.client_id, version: 5, updates: [insert(3, 3, "x")] });
    expect(ahead.status).toBe(409);
    expect((await ahead.json() as { error: string }).error).toBe("collab_behind");
    const nobody = await call("ann", "POST", "/updates", { client_id: "c9-zzzz", version: 0, updates: [insert(3, 3, "x")] });
    expect(nobody.status).toBe(409);
    const garbage = await call("ann", "POST", "/updates", { client_id: a.client_id, version: 0, updates: [{ changes: "nonsense" }] });
    expect(garbage.status).toBe(422);
    const wrongLength = await call("ann", "POST", "/updates", { client_id: a.client_id, version: 0, updates: [insert(99, 0, "x")] });
    expect(wrongLength.status).toBe(422);
  });

  it("someone else's client id is refused", async () => {
    await newNote("abc");
    const a: CollabJoin = await (await call("ann", "POST", "/join")).json();
    const stolen = await call("bo", "POST", "/updates", { client_id: a.client_id, version: 0, updates: [insert(3, 3, "x")] });
    expect(stolen.status).toBe(403);
  });

  it("someone who cannot read the note is told so (404) on every route, before learning whether it has a room or whose an editor is", async () => {
    await newNote("secret");
    const a: CollabJoin = await (await call("ann", "POST", "/join")).json(); // the room exists, with ann's editor in it
    const statuses = [
      (await call("out", "POST", "/join")).status,
      (await call("out", "GET", `/stream?client_id=${encodeURIComponent(a.client_id)}`)).status,
      (await call("out", "POST", "/updates", { client_id: a.client_id, version: 0, updates: [insert(6, 6, "!")] })).status,
      (await call("out", "POST", "/cursor", { client_id: a.client_id, version: 0, anchor: 0, head: 1 })).status,
      (await call("out", "POST", "/leave", { client_id: a.client_id })).status,
    ];
    expect(statuses).toEqual([404, 404, 404, 404, 404]);
    // ann is still in the room, and nothing was typed
    const typed = await call("ann", "POST", "/updates", { client_id: a.client_id, version: 0, updates: [insert(6, 6, "!")] });
    expect(await typed.json()).toEqual({ version: 1 });
  });

  it("an editor has one stream at a time: opening another ends the one before (held-open connections cannot pile up)", async () => {
    await newNote("streams");
    const a: CollabJoin = await (await call("ann", "POST", "/join")).json();
    const first = await call("ann", "GET", `/stream?client_id=${encodeURIComponent(a.client_id)}`);
    const reader = first.body!.getReader();
    await reader.read(); // connected
    const second = await call("ann", "GET", `/stream?client_id=${encodeURIComponent(a.client_id)}`);
    expect(second.status).toBe(200);
    const ended = async () => {
      for (;;) {
        const r = await Promise.race([reader.read(), new Promise<"open">((ok) => setTimeout(() => ok("open"), 2000))]);
        if (r === "open") return false;
        if (r.done) return true;
      }
    };
    expect(await ended()).toBe(true);
    void second.body?.cancel();
  });

  it("one person has at most 5 editors in a room; the sixth is told the room is full", async () => {
    await newNote("tabs");
    for (let i = 0; i < 5; i++) expect((await call("bo", "POST", "/join")).status).toBe(200);
    const sixth = await call("bo", "POST", "/join");
    expect([sixth.status, ((await sixth.json()) as { error: string }).error]).toEqual([409, "room_full"]);
    expect((await call("ann", "POST", "/join")).status).toBe(200); // someone else still gets in
  });

  it("leaving is idempotent, and a note you cannot see has no room for you", async () => {
    await newNote("abc");
    const a: CollabJoin = await (await call("ann", "POST", "/join")).json();
    expect((await (await call("ann", "POST", "/leave", { client_id: a.client_id })).json())).toEqual({ left: true });
    expect((await (await call("ann", "POST", "/leave", { client_id: a.client_id })).json())).toEqual({ left: true });
    const missing = await app.request(`/api/collab/notes/${randomUUID()}/join`, { method: "POST", headers: { "x-test-actor": "ann" } });
    expect(missing.status).toBe(404);
  });

  it("a member whose identity is gone is put out with a closed frame (the room answers for its own members, not the stream's watcher)", async () => {
    await newNote("who is gone");
    actors.set("leaver", await persistActor(WS, { id: "", name: "leaver", role: "editor", type: "human" }));
    const joined: CollabJoin = await (await call("leaver", "POST", "/join")).json();
    const stream = await call("leaver", "GET", `/stream?client_id=${encodeURIComponent(joined.client_id)}`);
    const reader = stream.body!.getReader();
    const decoder = new TextDecoder();
    await new Promise((r) => setTimeout(r, 300)); // the stream is held
    await seedQ(`DELETE FROM actors WHERE id = $1`, [actors.get("leaver")!.id]);
    let text = "";
    const deadline = Date.now() + 14_000;
    let read = reader.read(); // one read at a time: a read that lost a race would swallow its chunk
    while (Date.now() < deadline && !text.includes('"closed"')) {
      const r = await Promise.race([read, new Promise<"wait">((ok) => setTimeout(() => ok("wait"), 1000))]);
      if (r === "wait") continue;
      if (r.done) break;
      text += decoder.decode(r.value);
      read = reader.read();
    }
    void reader.cancel().catch(() => {});
    expect(text).toContain('"kind":"closed"');
    expect(text).toContain('"reason":"removed"');
  }, 20_000);

  it("engine B (ONDEN_COLLAB_ENGINE=eg-walker): a page that does not say it follows it is refused; one that does types edits that are saved into the note", async () => {
    vi.stubEnv("ONDEN_COLLAB_ENGINE", "eg-walker");
    try {
      await newNote("hello");
      const old = await call("ann", "POST", "/join", {});
      expect(old.status).toBe(409);
      expect(await old.json()).toMatchObject({ error: "collab_engine" });
      const joined: CollabJoin = await (await call("ann", "POST", "/join", { engines: ["eg-walker"] })).json();
      expect(joined).toMatchObject({ engine: "eg-walker", doc: "hello", history: { base: "hello", heads: [], edits: [] } });
      const typed = await call("ann", "POST", "/updates", { client_id: joined.client_id, version: 0, updates: [{ changes: { id: `${joined.client_id}:1`, parents: [], ops: [[5, 0, "!"]] } }] });
      expect(await typed.json()).toEqual({ version: 1 });
      // an engine A batch is nothing to this room
      expect((await call("ann", "POST", "/updates", { client_id: joined.client_id, version: 1, updates: [insert(6, 6, "?")] })).status).toBe(422);
      await collabRooms.flushAll();
      expect((await q<{ markdown: string }>(`SELECT markdown FROM content_nodes WHERE id = $1`, [note])).rows[0]!.markdown).toBe("hello!");
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
