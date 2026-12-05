// Which rows a committed statement touched, announced by the database itself (migration 257, channel `onden_rows`;
// services/rowsChanged.ts reads it into the realtime hub, routes/events.ts carries it to pages).
//
// What is pinned, on PGlite and on a real Postgres alike (a node is a PGlite there, or a database of the real server):
//   - every table whose rows travel (spine/syncClasses.json: stamped and wired) has the three triggers; dropping one is caught;
//   - saving a `{task}` line names the note in the changes of content_nodes (the task's parent), block_nodes and node_attributes;
//   - a rolled-back transaction announces nothing; a quiet write (withQuietStamps) is announced like any other;
//   - a statement with more ids than one notification holds says `all`;
//   - a change bundle taken from another device is announced on the receiving node like a local write (rowsChangedNotifyBundle.integration.test.ts);
//   - the SSE stream passes on only the ids the person may read: a note that exists in a space they are not in is dropped
//     from the same frame as one they can read, and a space they are removed from while the stream is open stops at once
//     (readPolicy.readableAmong reads the memberships at each frame, not the ones of when the stream opened).
// SAFETY: only runs against a *_test database; nodes are made from the migrated template and closed after.
// realPostgresAlso: NOTIFY delivery and transition tables are the server's own; PGlite's single session hides the second connection.
import { beforeAll, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { q, withTransaction } from "../db.js";
import { apiOnError } from "../httpError.js";
import nodesRouter from "../routes/nodes.js";
import eventsRouter from "../routes/events.js";
import type { ActorCtx } from "../types.js";
import { persistActor } from "./helpers/persistActor.js";
import { makeSpace, putInSpace } from "./helpers/spaceFixtures.js";
import { registerShippedModules } from "./helpers/registerShippedModules.js";
import { startRowChangeListener } from "../services/rowsChanged.js";
import { notifyRows, subscribeRealtime, type RealtimeTick } from "../services/realtime.js";
import { applyNodeColumns } from "../services/nodeUpdate.js";

const isTestDb = /_test\b/.test(process.env.DATABASE_URL ?? "");
let workspaceId = "";
let actor: ActorCtx = { id: "rows-changed-admin", name: "Rows", role: "admin", type: "human" };
vi.mock("../db.js", async (original) => {
  const real = await original<typeof import("../db.js")>();
  return { ...real, getWorkspaceId: async () => workspaceId || real.getWorkspaceId() };
});
const app = new Hono<{ Variables: { actor: ActorCtx | null } }>();
app.onError(apiOnError);
app.use("*", async (c, next) => { c.set("actor", actor); await next(); });
app.route("/nodes", nodesRouter);
app.route("/events", eventsRouter);
registerShippedModules();
const send = (url: string, method: string, body: unknown = {}) =>
  app.request(url, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

/** The tables whose rows travel between devices, from the one list (spine/syncClasses.json). */
const SYNCED_TABLES: string[] = Object.entries(JSON.parse(readFileSync(new URL("../spine/syncClasses.json", import.meta.url), "utf-8")) as Record<string, { class: string; wired?: boolean }>)
  .filter(([, entry]) => entry.class === "stamped" && entry.wired === true).map(([table]) => table).sort();

/** The synced tables that lack one of the three row-change triggers. */
async function tablesWithoutRowNotify(): Promise<string[]> {
  const { rows } = await q<{ table: string; names: string[] }>(
    `SELECT c.relname AS table, array_agg(t.tgname::text ORDER BY t.tgname) AS names
       FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
      WHERE NOT t.tgisinternal AND t.tgname LIKE '%\\_rows\\_changed\\_%' AND t.tgfoid = 'onden_rows_changed'::regproc
      GROUP BY c.relname`);
  const have = new Map(rows.map((row) => [row.table, row.names]));
  return SYNCED_TABLES.filter((table) => ["delete", "insert", "update"].some((op) => !have.get(table)?.includes(`${table}_rows_changed_${op}`)));
}

type RowTick = Extract<RealtimeTick, { kind: "rows" }>;

/** Row changes the hub heard from this process's database while `fn` runs, and for a moment after (notifications follow the commit). */
async function heardDuring(fn: () => Promise<unknown>): Promise<RowTick[]> {
  const heard: RowTick[] = [];
  const unsubscribe = subscribeRealtime((tick) => { if (tick.kind === "rows") heard.push(tick); });
  const stop = await startRowChangeListener();
  try {
    await fn();
    await settle(heard);
  } finally { await stop(); unsubscribe(); }
  return heard;
}

/** Wait until no new change has arrived for a short while (a commit's notifications come together). */
async function settle(heard: unknown[], quietMs = 150, maxMs = 3_000): Promise<void> {
  const until = Date.now() + maxMs;
  let seen = -1;
  while (Date.now() < until && seen !== heard.length) {
    seen = heard.length;
    await new Promise((resolve) => setTimeout(resolve, quietMs));
  }
}

const idsOf = (heard: RowTick[], table: string): Set<string> =>
  new Set(heard.filter((tick) => tick.table === table).flatMap((tick) => ("ids" in tick ? tick.ids : [])));

describe.skipIf(!isTestDb)("row changes announced by the database (migration 257)", () => {
  beforeAll(async () => {
    workspaceId = (await q<{ id: string }>("INSERT INTO workspaces(name,slug) VALUES('Rows changed',$1) RETURNING id", [randomUUID()])).rows[0]!.id;
    actor = await persistActor(workspaceId, actor);
  });

  it("every table whose rows travel has the insert, update and delete triggers", async () => {
    expect(SYNCED_TABLES.length).toBeGreaterThan(20);
    expect(SYNCED_TABLES).toContain("content_nodes");
    expect(SYNCED_TABLES).toContain("block_nodes");
    expect(await tablesWithoutRowNotify()).toEqual([]);
  });

  it("negative control: a table that lost one of its triggers is named", async () => {
    let missing: string[] = [];
    await withTransaction(async () => {
      await q("DROP TRIGGER node_attributes_rows_changed_update ON node_attributes");
      missing = await tablesWithoutRowNotify();
      throw new Error("roll back");
    }).catch((error: Error) => { if (error.message !== "roll back") throw error; });
    expect(missing).toEqual(["node_attributes"]);
    expect(await tablesWithoutRowNotify()).toEqual([]);
  });

  it("saving a `{task}` line names the note in the changes of its task's rows", async () => {
    let noteId = "";
    const heard = await heardDuring(async () => {
      const res = await send("/nodes", "POST", { title: `清單 ${randomUUID().slice(0, 6)}`, markdown: "- [ ] 讀完第九章 {task}\n" });
      expect(res.status).toBe(201);
      noteId = ((await res.json()) as { id: string }).id;
    });
    const task = (await q<{ id: string }>("SELECT id::text FROM content_nodes WHERE parent_id = $1 AND hidden", [noteId])).rows[0]!;
    expect(task).toBeDefined();
    expect(idsOf(heard, "content_nodes")).toContain(noteId); // the note, and the task's parent
    expect(idsOf(heard, "content_nodes")).toContain(task.id);
    expect(idsOf(heard, "block_nodes")).toContain(noteId);
    expect(idsOf(heard, "node_attributes")).toContain(task.id); // _task_status
    expect(heard.every((tick) => SYNCED_TABLES.includes(tick.table))).toBe(true);

    // ticking it: an update, naming the same note and task
    const ticked = await heardDuring(async () => {
      expect((await send(`/nodes/${noteId}`, "PATCH", { markdown: "- [x] 讀完第九章 {task}\n" })).status).toBe(200);
    });
    expect(ticked.some((tick) => tick.table === "node_attributes" && tick.op !== "delete" && "ids" in tick && tick.ids.includes(task.id))).toBe(true);
  });

  it("a rolled-back write announces nothing", async () => {
    const res = await send("/nodes", "POST", { title: "回滾前" });
    const noteId = ((await res.json()) as { id: string }).id;
    const heard = await heardDuring(async () => {
      await withTransaction(async () => {
        await applyNodeColumns(workspaceId, noteId, { title: "不會留下" }, { before: { isTag: false, parentId: null }, touchUpdatedAt: true, actor });
        throw new Error("roll back");
      }).catch((error: Error) => { if (error.message !== "roll back") throw error; });
    });
    expect(heard).toEqual([]);
  });

  it("a quiet write (withQuietStamps: a reorder, a housekeeping save) is announced like any other", async () => {
    const res = await send("/nodes", "POST", { title: "安靜寫入" });
    const noteId = ((await res.json()) as { id: string }).id;
    const heard = await heardDuring(() => withTransaction(() =>
      applyNodeColumns(workspaceId, noteId, { title: "安靜寫入（改）" }, { before: { isTag: false, parentId: null }, touchUpdatedAt: false, actor })));
    expect(heard).toContainEqual({ kind: "rows", table: "content_nodes", op: "update", ids: expect.arrayContaining([noteId]) });
  });

  it("a statement with more ids than one notification holds says `all`", async () => {
    const ids = Array.from({ length: 300 }, () => randomUUID());
    const heard = await heardDuring(() => withTransaction(async () => {
      // 300 ids of about 40 bytes each pass 8000: one UPDATE that names them all (none matches, so the statement touches no row)…
      await q("UPDATE content_nodes SET title = title WHERE id = ANY($1::uuid[])", [ids]);
    }));
    expect(heard).toEqual([]); // …and a statement that touched no row says nothing
    const notes: string[] = [];
    for (let i = 0; i < 210; i++) notes.push(((await (await send("/nodes", "POST", { title: `多 ${i}` })).json()) as { id: string }).id);
    const many = await heardDuring(() => withTransaction(() =>
      q("UPDATE content_nodes SET order_key = order_key WHERE id = ANY($1::uuid[])", [notes])));
    expect(many).toContainEqual({ kind: "rows", table: "content_nodes", op: "update", all: true });
  }, 120_000);

  it("the SSE stream passes on only the ids the person may read", async () => {
    const res = await send("/nodes", "POST", { title: "看得到的筆記" });
    const readable = ((await res.json()) as { id: string }).id;
    const stream = await app.request("/events/stream");
    const reader = stream.body!.getReader();
    try {
      const unseen = randomUUID(); // no such note: nobody may read it
      notifyRows({ kind: "content_nodes", op: "update", ids: [unseen] });
      await new Promise((resolve) => setTimeout(resolve, 60));
      notifyRows({ kind: "content_nodes", op: "update", ids: [unseen, readable] });
      const frames = await dataFrames(reader, 1);
      expect(frames).toEqual([{ kind: "rows", table: "content_nodes", op: "update", ids: [readable] }]);
    } finally { await reader.cancel().catch(() => null); }
  });
});

describe.skipIf(!isTestDb)("the SSE stream's row ids: existing notes the person may not read, and a membership taken away", () => {
  let admin: ActorCtx;
  let member: ActorCtx;
  beforeAll(async () => {
    workspaceId = (await q<{ id: string }>("INSERT INTO workspaces(name,slug) VALUES('Rows read policy',$1) RETURNING id", [randomUUID()])).rows[0]!.id;
    admin = await persistActor(workspaceId, { id: "rows-read-admin", name: "Owner", role: "admin", type: "human" });
    member = await persistActor(workspaceId, { id: "rows-read-member", name: "Member", role: "editor", type: "human" });
  });

  /** A note `who` writes; a new note lands in its writer's personal space, so `shared` moves it to the default space everyone is in. */
  const noteBy = async (who: ActorCtx, title: string, place: "personal" | "shared" = "personal"): Promise<string> => {
    actor = who;
    const res = await send("/nodes", "POST", { title });
    expect(res.status).toBe(201);
    const id = ((await res.json()) as { id: string }).id;
    if (place === "shared") {
      await putInSpace(id, (await q<{ id: string }>("SELECT id::text FROM spaces WHERE workspace_id = $1 AND is_default", [workspaceId])).rows[0]!.id);
    }
    return id;
  };

  it("a note that exists in another person's personal space is dropped from the frame that also names a readable one", async () => {
    const readable = await noteBy(admin, "大家的筆記", "shared");
    const theirs = await noteBy(admin, "主人自己的筆記");
    const personal = (await q<{ id: string }>("SELECT id::text FROM spaces WHERE kind = 'personal' AND owner_actor_id = $1 AND deleted_at IS NULL", [admin.id])).rows[0]!.id;
    await putInSpace(theirs, personal);
    expect((await q("SELECT 1 FROM content_nodes WHERE id = $1", [theirs])).rowCount).toBe(1); // it exists: only reading it is refused
    actor = member;
    const stream = await app.request("/events/stream");
    const reader = stream.body!.getReader();
    try {
      notifyRows({ kind: "content_nodes", op: "update", ids: [theirs, readable] });
      expect(await dataFrames(reader, 1)).toEqual([{ kind: "rows", table: "content_nodes", op: "update", ids: [readable] }]);
    } finally { await reader.cancel().catch(() => null); }
  });

  it("removed from a space while the stream is open: that space's notes are no longer sent", async () => {
    const readable = await noteBy(admin, "預設空間的筆記", "shared");
    const shared = await makeSpace(workspaceId, `一起讀 ${randomUUID().slice(0, 6)}`, [{ id: admin.id, permission: "edit" }, { id: member.id, permission: "edit" }]);
    const inShared = await noteBy(admin, "共享空間的筆記");
    await putInSpace(inShared, shared);
    actor = member;
    const stream = await app.request("/events/stream");
    const reader = stream.body!.getReader();
    try {
      notifyRows({ kind: "content_nodes", op: "update", ids: [inShared, readable] });
      expect(await dataFrames(reader, 1)).toEqual([{ kind: "rows", table: "content_nodes", op: "update", ids: [inShared, readable].sort() }]);
      await q("DELETE FROM space_members WHERE space_id = $1 AND actor_id = $2", [shared, member.id]);
      notifyRows({ kind: "content_nodes", op: "update", ids: [inShared, readable] });
      expect((await dataFrames(reader, 1)).at(-1)).toEqual({ kind: "rows", table: "content_nodes", op: "update", ids: [readable] });
    } finally { await reader.cancel().catch(() => null); }
  });
});

/** The first `count` "rows" frames of an open stream (the blind ticks of the writes before it are skipped). */
async function dataFrames(reader: ReadableStreamDefaultReader<Uint8Array>, count: number, timeoutMs = 4_000): Promise<unknown[]> {
  const decoder = new TextDecoder();
  let buf = "";
  const deadline = Date.now() + timeoutMs;
  const frames = () => [...buf.matchAll(/^data: (.*)$/gm)].map((m) => JSON.parse(m[1]!) as { kind: string }).filter((f) => f.kind === "rows");
  while (Date.now() < deadline && frames().length < count) {
    const chunk = await Promise.race([reader.read(), new Promise<null>((resolve) => setTimeout(() => resolve(null), Math.max(1, deadline - Date.now())))]);
    if (chunk === null || chunk.done) break;
    buf += decoder.decode(chunk.value, { stream: true });
  }
  return frames();
}
