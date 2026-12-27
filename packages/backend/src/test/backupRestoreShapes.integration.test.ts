// Restores of backups shaped in ways a round trip on today's server does not make (services/backupRestore.ts): whiteboard
// section frames, the integer order of an older archive, a parent chain that loops, a hidden note, and a file address
// written at the end of a sentence.
// SAFETY: only runs against a *_test database; skips otherwise.

import { beforeAll, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { q, getWorkspaceId } from "../db.js";

let ownWorkspace = "";
vi.mock("../db.js", async (original) => ({ ...await original<typeof import("../db.js")>(), getWorkspaceId: async () => ownWorkspace }));
import { apiOnError } from "../httpError.js";
import backupRouter from "../routes/backup.js";
import { createNote } from "../services/noteCreate.js";
import { canReadMedia } from "../services/mediaAccess.js";
import { MEDIA_DIR } from "../services/mediaStore.js";
import type { ActorCtx } from "../types.js";
import type { RestoreReport } from "@onden/contract";
import { persistActor } from "./helpers/persistActor.js";
import { makeSpace } from "./helpers/spaceFixtures.js";
import { isTestDatabase } from "./helpers/testDatabase.js";
import { rawZip } from "./helpers/rawZip.js";
import { applyAndWait } from "./helpers/restoreJob.js";
import { setWorkspaceOwner } from "./helpers/setOwner.js";
import { registerShippedModules } from "./helpers/registerShippedModules.js";

registerShippedModules();

type Sidecar = Record<string, unknown> & { id: string; title: string };

function sidecar(over: Record<string, unknown> = {}): Sidecar {
  const now = "2026-05-01T00:00:00.000Z";
  return {
    id: randomUUID(), node_type: "content", title: `Shape ${randomUUID().slice(0, 8)}`, slug: null, parent_id: null, space_id: null, hidden: false,
    sort_order: 0, source_type: "manual", created_at: now, updated_at: now, deleted_at: null, markdown: "text\n", presentation: null,
    attributes: [], tags: [], file: null, media: [], ...over,
  };
}
const attribute = (key: string, value: string) => ({ key, value, value_type: "text", source: "ui", is_inheritable: false });
const craft = (notes: Sidecar[]) => rawZip([
  ...notes.map((n) => ({ name: `.onden/notes/${n.id}.json`, data: JSON.stringify(n), deflate: true })),
  { name: ".onden/manifest.json", data: JSON.stringify({ format: "onden-backup", version: 1, created_at: new Date().toISOString(), counts: {} }) },
]);

describe.skipIf(!isTestDatabase())("restoring a backup shaped by an older or a damaged workspace", () => {
  let ws = "";
  let person: ActorCtx;

  beforeAll(async () => {
    ownWorkspace = (await q<{ id: string }>(`INSERT INTO workspaces (name, slug) VALUES ('Shapes', $1) RETURNING id::text`, [`shapes-${randomUUID()}`])).rows[0]!.id;
    ws = await getWorkspaceId();
    person = await persistActor(ws, { id: "", name: "Shapes", type: "human", role: "editor" });
    await setWorkspaceOwner(ws, person.id);
  });

  /** Restore `notes` into a new empty space; the space, the report, and its live notes in sibling order. */
  async function restored(notes: Sidecar[]) {
    const app = new Hono<{ Variables: { actor: ActorCtx } }>();
    app.onError(apiOnError);
    app.use("*", async (c, next) => { c.set("actor", person); await next(); });
    app.route("/api/backup", backupRouter);
    const space = await makeSpace(ws, `T ${randomUUID()}`, [{ id: person.id, permission: "edit" }]);
    const up = await app.request("/api/backup/restore/upload", { method: "POST", headers: { "content-type": "application/zip" }, body: new Uint8Array(craft(notes)) });
    expect(up.status, await up.clone().text()).toBe(200);
    const done = await applyAndWait(app, ((await up.json()) as { upload_id: string }).upload_id, space, "empty");
    expect(done.status, await done.clone().text()).toBe(200);
    const rows = (await q<{ id: string; title: string; hidden: boolean; parent_id: string | null }>(
      `SELECT id::text, title, hidden, parent_id::text FROM content_nodes WHERE space_id = $1 AND deleted_at IS NULL ORDER BY order_key COLLATE "C", id`, [space])).rows;
    return { report: (await done.json()) as RestoreReport, rows };
  }
  const attributesOf = async (nodeId: string) => new Map((await q<{ key: string; value: string }>(`SELECT key, value FROM node_attributes WHERE node_id = $1`, [nodeId])).rows.map((r) => [r.key, r.value]));

  it("a whiteboard's section frames come back; an entry that is no frame is left out", async () => {
    const frame = { id: "s1", title: "Ideas", x: 10, y: 20, width: 300, height: 200 };
    const bad = [null, { ...frame, id: 2 }, { ...frame, id: "s2", x: "10" }, { id: "s3", x: 1, y: 2, width: 3 }];
    const board = sidecar({ node_type: "canvas", title: "Board", attributes: [attribute("other", "kept"), { ...attribute("_canvas_sections", JSON.stringify([frame, ...bad])), source: "system" }] });
    const unreadable = sidecar({ node_type: "canvas", title: "Unreadable", attributes: [{ ...attribute("_canvas_sections", "[{"), source: "system" }] });
    const notAList = sidecar({ node_type: "canvas", title: "Not a list", attributes: [{ ...attribute("_canvas_sections", "{}"), source: "system" }] });
    const { rows } = await restored([board, unreadable, notAList]);
    const sections = async (title: string) => JSON.parse((await attributesOf(rows.find((r) => r.title === title)!.id)).get("_canvas_sections") ?? "[]") as unknown[];
    expect(await sections("Board")).toEqual([expect.objectContaining(frame)]);
    expect(await sections("Board")).toHaveLength(1);
    expect(await sections("Unreadable")).toEqual([]);
    expect(await sections("Not a list")).toEqual([]);
  });

  it("an archive with integer order keeps it: by number, then by when a note was made", async () => {
    const at = (minute: number) => `2026-05-01T00:0${minute}:00.000Z`;
    const parent = sidecar({ title: "Parent" });
    const child = (title: string, sort_order: number, made: number) => sidecar({ title, parent_id: parent.id, sort_order, created_at: at(made), updated_at: at(made) });
    // Listed in the archive in an order that is neither.
    const notes = [child("third", 2, 0), parent, child("second", 1, 5), child("fourth", 3, 1), child("first", 1, 2)];
    const { rows } = await restored(notes);
    expect(rows.filter((r) => r.title !== "Parent").map((r) => r.title)).toEqual(["first", "second", "third", "fourth"]);
  });

  it("two notes that name each other as parent both come back, once", async () => {
    const a = sidecar({ title: "Loop A" }), b = sidecar({ title: "Loop B", parent_id: a.id });
    a.parent_id = b.id;
    const { report, rows } = await restored([a, b]);
    expect(rows.map((r) => r.title).sort()).toEqual(["Loop A", "Loop B"]);
    expect(report.created).toBe(2);
    expect(rows.filter((r) => r.parent_id !== null)).toHaveLength(1);
  });

  it("a hidden note is a note, not a task, unless it carries a task's status", async () => {
    const hidden = sidecar({ title: "Put away", hidden: true, attributes: [attribute("color", "red")] });
    const { report, rows } = await restored([hidden]);
    expect([report.created, report.tasks]).toEqual([1, 0]);
    expect(rows).toEqual([expect.objectContaining({ title: "Put away", hidden: true })]);
    expect((await attributesOf(rows[0]!.id)).get("color")).toBe("red");
  });

  // A file with no upload record belongs to its oldest referencing note; a restored note is never dated before one already there.
  it("a file address that ends a sentence still counts, so a backdated note does not take the file", async () => {
    const other = await persistActor(ws, { id: "", name: "Other", type: "human", role: "editor" });
    const theirs = await makeSpace(ws, `Theirs ${randomUUID()}`, [{ id: other.id, permission: "edit" }]);
    const png = `${randomUUID().replaceAll("-", "")}.png`;
    mkdirSync(MEDIA_DIR, { recursive: true });
    writeFileSync(join(MEDIA_DIR, png), "imported");
    await q(`INSERT INTO imported_media (workspace_id, actor_id, content_hash, extension, filename) VALUES ($1, $2, $3, '.png', $4)`,
      [ws, other.id, createHash("sha256").update(png).digest("hex"), png]);
    await createNote({ actor: other, workspaceId: ws, title: "Holiday", markdown: `![](/api/media/${png})\n`, spaceId: theirs, event: { uiContext: "test" } });
    const { rows } = await restored([sidecar({ markdown: `The picture is at /api/media/${png}.\n`, created_at: "2001-01-01T00:00:00.000Z", updated_at: "2001-01-01T00:00:00.000Z" })]);
    const made = (await q<{ later: boolean }>(
      `SELECT r.created_at > h.created_at AS later FROM content_nodes r, content_nodes h WHERE r.id = $1 AND h.space_id = $2 AND h.title = 'Holiday'`, [rows[0]!.id, theirs])).rows[0]!;
    expect(made.later).toBe(true);
    expect(await canReadMedia(person, png, ws)).toBe(false);
  });

  // A note keeps done state and dates as inert values (it was a task by its tag once); only what the Tasks page writes.
  it("a note's old task values come back only as the Tasks page could have written them", async () => {
    const task = (values: Record<string, string>) => sidecar({ attributes: Object.entries(values).map(([k, v]) => ({ ...attribute(`_task_${k}`, v), source: "system" })) });
    const good = task({ status: "done", evening: "true", someday: "true", when: "2026-05-02" });
    const bad = task({ status: "later", evening: "yes", someday: "1", when: "soon" });
    const { rows } = await restored([good, bad]);
    const kept = async (title: string) => Object.fromEntries([...await attributesOf(rows.find((r) => r.title === title)!.id)].filter(([k]) => k.startsWith("_task_")));
    expect(await kept(good.title)).toEqual({ _task_status: "done", _task_evening: "true", _task_someday: "true", _task_when: "2026-05-02" });
    expect(await kept(bad.title)).toEqual({});
  });

  it("notes of one order number follow when they were made, then their ids", async () => {
    const at = (minute: number) => `2026-05-01T00:0${minute}:00.000Z`;
    const parent = sidecar({ title: "Ties" });
    const child = (title: string, id: string, made: number) => sidecar({ id, title, parent_id: parent.id, created_at: at(made), updated_at: at(made) });
    const ids = [randomUUID(), randomUUID(), randomUUID()].sort();
    const { rows } = await restored([child("last", ids[0]!, 3), child("second", ids[2]!, 1), parent, child("first", ids[1]!, 1)]);
    expect(rows.filter((r) => r.title !== "Ties").map((r) => r.title)).toEqual(["first", "second", "last"]);
  });

  it("a note naming a file the backup does not hold still restores", async () => {
    const { report } = await restored([sidecar({ markdown: "![](/api/media/gone.png)\n", media: ["gone.png"] })]);
    expect(report.created).toBe(1);
  });

  it("a file named only in an attribute still counts for a backdated note", async () => {
    const other = await persistActor(ws, { id: "", name: "Attr", type: "human", role: "editor" });
    const theirs = await makeSpace(ws, `Attr ${randomUUID()}`, [{ id: other.id, permission: "edit" }]);
    const png = `${randomUUID().replaceAll("-", "")}.png`;
    mkdirSync(MEDIA_DIR, { recursive: true });
    writeFileSync(join(MEDIA_DIR, png), "imported");
    await q(`INSERT INTO imported_media (workspace_id, actor_id, content_hash, extension, filename) VALUES ($1, $2, $3, '.png', $4)`,
      [ws, other.id, createHash("sha256").update(png).digest("hex"), png]);
    await createNote({ actor: other, workspaceId: ws, title: "Holiday", markdown: `![](/api/media/${png})\n`, spaceId: theirs, event: { uiContext: "test" } });
    const { rows } = await restored([sidecar({ attributes: [attribute("cover", `/api/media/${png}`)], created_at: "2001-01-01T00:00:00.000Z", updated_at: "2001-01-01T00:00:00.000Z" })]);
    const made = (await q<{ later: boolean }>(
      `SELECT r.created_at > h.created_at AS later FROM content_nodes r, content_nodes h WHERE r.id = $1 AND h.space_id = $2 AND h.title = 'Holiday'`, [rows[0]!.id, theirs])).rows[0]!;
    expect(made.later).toBe(true);
    expect(await canReadMedia(person, png, ws)).toBe(false);
  });
});
