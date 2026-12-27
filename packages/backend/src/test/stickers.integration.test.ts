// A person's stickers on one server (services/stickers.ts, routes/stickers.ts, migration 259):
//   - 「存成貼紙」 saves the content once; a retry with the same id answers the same sticker; rename, move, favourite, delete, put back, purge;
//   - each person reads and writes only their own: another member gets 404 and an empty list; a temporary session reads its person's stickers and
//     writes none (purge refused as irreversible); a delegated token neither reads nor writes them (403, as every person-only operation);
//   - a sticker's events (they carry its names) are seen by the person who caused them only, not by the workspace owner (eventVisibility.ts);
//   - a save over the picture limit answers `sticker_too_many_images` and stores no picture;
//   - undo through History (restoreEvent): a rename, a delete, a save; a later change is never overwritten; a session cannot undo;
//   - every refusal of a save leaves the table as it was;
//   - the three preconditions of the permanent-delete redesign (proposal stickers-2026-12-06 §2.5), each with a negative control: the shared stamp
//     trigger, an entry in UNIT_SOURCES, no ON DELETE SET NULL foreign key.
//
// SAFETY: only runs against a *_test database; skips otherwise. Each test makes its own workspace.
import { afterAll, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pool, q } from "../db.js";
import { isTestDatabase } from "./helpers/testDatabase.js";
import { openAs, standardWorld } from "./helpers/sessionWorld.js";
import { resolveTemporarySessionActor } from "../services/participantSessions.js";
import { createToken, resolveBearerActor } from "../services/agentTokens.js";
import { restoreEvent } from "../services/eventRestore/index.js";
import { storeMedia } from "../services/media.js";
import { diskMediaFiles, mediaFiles, useMediaFiles } from "../services/mediaFiles.js";
import { sha256Hex } from "../utils.js";
import { UNIT_SOURCES } from "../spine/stampedMerge/dbUnits.js";
import { apiOnError } from "../httpError.js";
import stickersRouter from "../routes/stickers.js";
import { importExtras, parseExtras } from "../services/backupExtras.js";
import { runCascade } from "../spine/mutate.js";
import { Readable } from "node:stream";
import { listEvents } from "../services/eventQuery.js";
import { eventAudience, eventVisible } from "../services/eventVisibility.js";
import { readableNodeIdSet } from "../services/readPolicy.js";
import type { ActorCtx } from "../types.js";

let ownWorkspace = "";
vi.mock("../db.js", async (original) => ({ ...await original<typeof import("../db.js")>(), getWorkspaceId: async () => ownWorkspace }));
afterAll(async () => { await pool.end(); });

let currentActor: ActorCtx | null = null;
const app = new Hono<{ Variables: { actor: ActorCtx | null } }>();
app.onError(apiOnError);
app.use("*", async (c, next) => { c.set("actor", currentActor); await next(); });
app.route("/api/stickers", stickersRouter);
const call = async (as: ActorCtx, method: string, path: string, body?: unknown) => {
  currentActor = as;
  const res = await app.request(`/api/stickers${path}`, { method, ...(body === undefined ? {} : { body: JSON.stringify(body), headers: { "content-type": "application/json" } }) });
  return { status: res.status, body: await res.json() as Record<string, unknown> };
};

const stroke = (id = "s1") => ({ id, points: [[0, 0], [20, 10]], color: "#15130d", size: 4, toolId: "pen" });
const content = (extra: Record<string, unknown> = {}) => ({ box: { w: 20, h: 10 }, ink: { strokes: [stroke()], shapes: [] }, texts: [], images: [], ...extra });
const save = (as: ActorCtx, id = randomUUID(), extra: Record<string, unknown> = {}) => call(as, "POST", "", { id, name: "貓", set_name: "動物", content: content(), ...extra });
const rows = async () => (await q<{ id: string; name: string; set_name: string; favourite: boolean; deleted: boolean }>(
  `SELECT id::text, name, set_name, favourite, deleted_at IS NOT NULL AS deleted FROM stickers WHERE workspace_id = $1 ORDER BY id`, [ownWorkspace])).rows;
const lastEvent = async (id: string) => (await q<{ id: string; event_type: string }>(
  // by the bigint column: `id` here would be the text the query selects, and "10" sorts before "9"
  `SELECT id::text, event_type FROM domain_events WHERE target_type = 'sticker' AND target_id = $1 ORDER BY domain_events.id DESC LIMIT 1`, [id])).rows[0]!;

async function world(label: string) {
  const w = await standardWorld(`stickers-${label}`);
  ownWorkspace = w.ws;
  return w;
}
async function sessionOf(w: Awaited<ReturnType<typeof world>>): Promise<ActorCtx> {
  const opened = await openAs(w.owner, w.ws, { spaces: [{ spaceId: w.spaceA, permission: "edit" }] });
  return (await resolveTemporarySessionActor(opened.credential, w.ws))!;
}

describe.skipIf(!isTestDatabase())("a person's stickers (migration 259)", () => {
  it("saves, answers a retry with the same sticker, and renames, moves, marks, deletes, puts back and purges with one event each", async () => {
    const w = await world("ops");
    const id = randomUUID();
    const first = await save(w.owner.ctx, id);
    expect(first.status).toBe(200);
    expect(first.body.sticker).toMatchObject({ id, name: "貓", set_name: "動物", favourite: false, deleted_at: null, source: "drawn" });
    expect((await save(w.owner.ctx, id, { name: "another" })).body.sticker).toMatchObject({ id, name: "貓" });
    expect((await lastEvent(id)).event_type).toBe("STICKER_SAVED");

    expect((await call(w.owner.ctx, "PATCH", `/${id}`, { name: "小貓", set_name: "寵物", favourite: true })).body.sticker).toMatchObject({ name: "小貓", set_name: "寵物", favourite: true });
    const types = (await q<{ event_type: string }>(`SELECT event_type FROM domain_events WHERE target_type = 'sticker' AND target_id = $1 ORDER BY id`, [id])).rows.map((r) => r.event_type);
    expect(types).toEqual(["STICKER_SAVED", "STICKER_RENAMED", "STICKER_MOVED", "STICKER_FAVOURITE_CHANGED"]);
    // the event never carries the content
    const payloads = (await q<{ p: string }>(`SELECT payload::text AS p FROM domain_events WHERE target_id = $1`, [id])).rows.map((r) => r.p).join("");
    expect(payloads).not.toContain("strokes");

    expect((await call(w.owner.ctx, "DELETE", `/${id}`)).status).toBe(409); // only from "recently deleted"
    await call(w.owner.ctx, "POST", `/${id}/delete`);
    expect((await call(w.owner.ctx, "GET", "")).body.stickers).toEqual([]);
    expect((await call(w.owner.ctx, "GET", "?deleted=1")).body.stickers).toMatchObject([{ id, name: "小貓" }]);
    await call(w.owner.ctx, "POST", `/${id}/put-back`);
    expect((await call(w.owner.ctx, "GET", "")).body.stickers).toMatchObject([{ id }]);
    await call(w.owner.ctx, "POST", `/${id}/delete`);
    expect((await call(w.owner.ctx, "DELETE", `/${id}`)).status).toBe(200);
    expect(await rows()).toEqual([]);
    expect((await lastEvent(id)).event_type).toBe("STICKER_PURGED");
  });

  it("another member neither sees nor changes someone's stickers; a session reads its person's and writes none; a token neither reads nor writes", async () => {
    const w = await world("who");
    const id = randomUUID();
    await save(w.owner.ctx, id);
    const before = await rows();

    expect((await call(w.member.ctx, "GET", "")).body.stickers).toEqual([]);
    for (const [method, path, body] of [["PATCH", `/${id}`, { name: "x" }], ["POST", `/${id}/delete`], ["POST", `/${id}/put-back`], ["DELETE", `/${id}`]] as const) {
      expect((await call(w.member.ctx, method, path, body)).status, `${method} ${path} by another member`).toBe(404);
    }
    expect((await save(w.member.ctx, id)).status).toBe(409); // the id is someone else's sticker: refused, not overwritten

    const session = await sessionOf(w);
    expect((await call(session, "GET", "")).body.stickers).toMatchObject([{ id }]);
    await call(w.owner.ctx, "POST", `/${id}/delete`);
    for (const [method, path, body] of [["PATCH", `/${id}`, { name: "x" }], ["POST", `/${id}/put-back`], ["DELETE", `/${id}`]] as const) {
      expect((await call(session, method, path, body)).status, `${method} ${path} by a session`).toBe(403);
    }
    // the purge is refused BECAUSE it cannot be undone (its `irreversible` authority), not only because a session never writes personal data:
    // without `irreversible` this answers own_personal's refusal instead
    expect((await call(session, "DELETE", `/${id}`)).body.error).toBe("a temporary session cannot do what cannot be undone");
    expect((await call(session, "POST", `/${id}/put-back`)).body.error).toBe("a temporary session never writes its person's personal data");
    expect((await save(session)).status).toBe(403);
    expect((await call(session, "POST", "/import", importBody())).status).toBe(403);
    expect((await call(session, "GET", "/import?library=l")).status).toBe(403);

    const token = await createToken(w.owner.id, { access: "write", allowedTools: null, expiresAt: null, issuedBy: null, sessionId: null });
    const agent = (await resolveBearerActor(token.plaintext, w.ws))!;
    expect((await call(agent, "GET", "?deleted=1")).status).toBe(403);
    expect((await call(agent, "GET", "")).status).toBe(403);
    expect((await save(agent)).status).toBe(403);
    expect((await rows()).map((r) => r.name)).toEqual(before.map((r) => r.name));
    expect(await rows()).toHaveLength(1);
  });

  it("a sticker's events are seen by the person who caused them only: the workspace owner reads none of a member's, by the list or one by one", async () => {
    const w = await world("events");
    const mine = randomUUID();
    const theirs = randomUUID();
    await save(w.owner.ctx, mine);
    await save(w.member.ctx, theirs, { name: "成員的貓" });
    await call(w.member.ctx, "PATCH", `/${theirs}`, { name: "秘密的名字" });
    const stickerEvents = async (as: ActorCtx) => {
      const listed = await listEvents(as, w.ws, {});
      if ("error" in listed) throw new Error(listed.error);
      return listed.events.filter((e) => e.target_type === "sticker").map((e) => `${String(e.target_id)} ${String(e.event_type)}`).sort();
    };
    expect(await stickerEvents(w.owner.ctx)).toEqual([`${mine} STICKER_SAVED`]);
    expect(await stickerEvents(w.member.ctx)).toEqual([`${theirs} STICKER_RENAMED`, `${theirs} STICKER_SAVED`].sort());
    // the rule for one loaded row (inbox, agent sessions, cascade previews) says the same
    const rows = (await q<{ event_type: string; target_type: string; target_id: string; actor_id: string | null; payload: Record<string, unknown>; tx_meta: unknown }>(
      `SELECT event_type, target_type, target_id, actor_id::text, payload, tx_meta FROM domain_events WHERE workspace_id = $1 AND target_type = 'sticker'`, [w.ws])).rows;
    const audienceOf = async (as: ActorCtx) => eventAudience(as, w.ws, await readableNodeIdSet(as, w.ws));
    const ownerSees = await audienceOf(w.owner.ctx);
    expect(rows.filter((r) => eventVisible(r, ownerSees)).map((r) => r.target_id)).toEqual([mine]);
    const memberSees = await audienceOf(w.member.ctx);
    expect(rows.filter((r) => eventVisible(r, memberSees)).map((r) => r.target_id)).toEqual([theirs, theirs]);
    // a temporary session the owner opened, and a token, see none
    const session = await sessionOf(w);
    expect(await stickerEvents(session)).toEqual([]);
    const token = await createToken(w.owner.id, { access: "write", allowedTools: null, expiresAt: null, issuedBy: null, sessionId: null });
    expect(await stickerEvents((await resolveBearerActor(token.plaintext, w.ws))!)).toEqual([]);
  });

  it("undo: a rename, a delete and a save go back; a later change is never overwritten; a session cannot undo", async () => {
    const w = await world("undo");
    const id = randomUUID();
    await save(w.owner.ctx, id);
    const saved = await lastEvent(id);
    await call(w.owner.ctx, "PATCH", `/${id}`, { name: "小貓" });
    const renamed = await lastEvent(id);
    const session = await sessionOf(w);
    await expect(restoreEvent(renamed.id, { actor: session, workspaceId: w.ws, cascade: false })).rejects.toThrow();
    expect(await restoreEvent(renamed.id, { actor: w.member.ctx, workspaceId: w.ws, cascade: false })).toMatchObject({ code: "not_found" });
    expect(await restoreEvent(renamed.id, { actor: w.owner.ctx, workspaceId: w.ws, cascade: false })).toMatchObject({ restored: true, restore_event_type: "STICKER_RENAMED" });
    expect((await rows())[0]!.name).toBe("貓");

    await call(w.owner.ctx, "PATCH", `/${id}`, { name: "一" });
    const toOne = await lastEvent(id);
    await call(w.owner.ctx, "PATCH", `/${id}`, { name: "二" });
    expect(await restoreEvent(toOne.id, { actor: w.owner.ctx, workspaceId: w.ws, cascade: false })).toMatchObject({ code: "state_conflict" });
    expect((await rows())[0]!.name).toBe("二");

    await call(w.owner.ctx, "POST", `/${id}/delete`);
    expect(await restoreEvent((await lastEvent(id)).id, { actor: w.owner.ctx, workspaceId: w.ws, cascade: false })).toMatchObject({ restored: true, restore_event_type: "STICKER_RESTORED" });
    expect((await rows())[0]!.deleted).toBe(false);
    expect(await restoreEvent(saved.id, { actor: w.owner.ctx, workspaceId: w.ws, cascade: false })).toMatchObject({ restored: true, restore_event_type: "STICKER_DELETED" });
    expect((await rows())[0]!.deleted).toBe(true);
  });

  it("a picture is named by the sha-256 and type of the bytes stored for the person, one file however many stickers use it", async () => {
    const w = await world("picture");
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
    const uploaded = await storeMedia(png, ".png", { actor: w.owner.ctx, workspaceId: w.ws, origin: "upload" });
    if (!uploaded.ok) throw new Error(uploaded.reason);
    const picture = { x: 0, y: 0, w: 10, h: 10, src: uploaded.url, alt: "" };
    const one = await save(w.owner.ctx, randomUUID(), { content: content({ images: [picture] }) });
    const two = await save(w.owner.ctx, randomUUID(), { content: content({ images: [picture] }) });
    const [a, b] = [one, two].map((r) => (r.body.sticker as { content: { images: Array<{ hash: string; type: string }> } }).content.images[0]!);
    expect(a).toEqual(b);
    const files = (await q<{ filename: string; content_hash: string }>(`SELECT filename, content_hash FROM imported_media WHERE workspace_id = $1`, [w.ws])).rows;
    expect(files).toHaveLength(1);
    expect(a!.hash).toBe(files[0]!.content_hash);
    expect(a!.hash).toBe(sha256Hex((await mediaFiles().read(files[0]!.filename))!));
    expect(a!.type).toBe(uploaded.filename.endsWith(".webp") ? "image/webp" : "image/png");
    // the list names the file, which is what a placed sticker copies into its note; the stored content does not
    const listed = (await call(w.owner.ctx, "GET", "")).body.stickers as Array<{ content: { images: Array<{ src?: string }> } }>;
    expect(listed[0]!.content.images[0]!.src).toBe(`/api/media/${files[0]!.filename}`);
    expect(JSON.stringify((await q(`SELECT content FROM stickers WHERE workspace_id = $1`, [w.ws])).rows)).not.toContain("/api/media/");
    // another member cannot make a sticker of a picture they cannot read
    expect((await save(w.member.ctx, randomUUID(), { content: content({ images: [picture] }) })).status).toBe(404);
  });

  it("a save over the picture limit answers sticker_too_many_images, and stores no picture before it refuses", async () => {
    const w = await world("too-many-pictures");
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
    const uploaded = await storeMedia(png, ".png", { actor: w.owner.ctx, workspaceId: w.ws, origin: "upload" });
    if (!uploaded.ok) throw new Error(uploaded.reason);
    const pictures = Array.from({ length: 5 }, (_, i) => ({ x: i * 10, y: 0, w: 10, h: 10, src: uploaded.url, alt: "" }));
    const filesBefore = await mediaFiles().names();
    const res = await save(w.owner.ctx, randomUUID(), { content: content({ images: pictures }) });
    expect(res.status).toBe(413);
    expect(res.body.error).toBe("sticker_too_many_images");
    expect(await rows()).toEqual([]);
    // the transaction takes back an imported_media row, never a file written on disk: no new file is the proof
    expect(await mediaFiles().names()).toEqual(filesBefore);
    expect((await q(`SELECT 1 FROM imported_media WHERE workspace_id = $1`, [w.ws])).rows).toEqual([]);
    // four are fine, and that is when the picture is stored
    expect((await save(w.owner.ctx, randomUUID(), { content: content({ images: pictures.slice(0, 4) }) })).status).toBe(200);
    expect((await q(`SELECT 1 FROM imported_media WHERE workspace_id = $1`, [w.ws])).rows).toHaveLength(1);
  });

  it("a workspace move counts a sticker's picture that did not come across: no file in the backup, or a file that is not the one the sticker names", async () => {
    const png = (b64: string) => Buffer.from(b64, "base64");
    const black = png("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==");
    const red = png("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==");
    // the hash of what this server stores of `black`, from a workspace of its own (the import path keys a file by the bytes it kept)
    const scratch = await standardWorld("stickers-move-hash");
    const kept = await storeMedia(black, ".png", { actor: scratch.owner.ctx, workspaceId: scratch.ws, origin: "import", spaceId: null });
    if (!kept.ok) throw new Error(kept.reason);
    const blackHash = sha256Hex((await mediaFiles().read(kept.filename))!);
    const w = await world("move-pictures");
    const sticker = (name: string, hash: string, files: Array<{ hash: string; filename: string }>) => ({
      id: randomUUID(), name, set_name: "", content: { ...content(), images: [{ x: 0, y: 0, w: 5, h: 5, hash, type: "image/png", alt: "" }] },
      source: "drawn", origin: null, author: "", licence: "", favourite: false, deleted_at: null, created_at: new Date().toISOString(), files,
    });
    const extras = parseExtras({ version: 2, stickers: [
      sticker("comes across", blackHash, [{ hash: blackHash, filename: "attachments/black.png" }]),
      sticker("another file", "a".repeat(64), [{ hash: "a".repeat(64), filename: "attachments/red.png" }]),
      sticker("no file", "b".repeat(64), []),
    ] })!;
    const files: Record<string, Buffer> = { "attachments/black.png": black, "attachments/red.png": red };
    const attachment = async (filename: string) => (files[filename] ? { stream: Readable.from([files[filename]!]), size: files[filename]!.length } : null);
    // in a cascade, as a restore's batch runs it (services/backupRestore.ts `batch`)
    const done = await runCascade({ actor: w.owner.ctx, workspaceId: w.ws, authority: { kind: "own_personal" }, causeEventId: undefined }, () => importExtras(w.ws, w.owner.ctx, extras, new Map(), new Map(), true, new Map(), new Map(), attachment));
    expect(done).toMatchObject({ stickers: 3, stickerPicturesLeftOut: 2 });
    expect((await rows()).map((r) => r.name).sort()).toEqual(["another file", "comes across", "no file"].sort());
  });

  // The restore asked for room for the notes' files before it wrote anything (backupRestore.ts); a sticker's picture comes near its end, where a
  // refusal would take the whole restore back. So it is not held to the margin an upload leaves free (#2053).
  it("restoring a sticker's picture does not stop at the room uploads must leave free", async () => {
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
    const scratch = await standardWorld("stickers-room-hash");
    const kept = await storeMedia(png, ".png", { actor: scratch.owner.ctx, workspaceId: scratch.ws, origin: "import", spaceId: null });
    if (!kept.ok) throw new Error(kept.reason);
    const hash = sha256Hex((await mediaFiles().read(kept.filename))!);
    const w = await world("restore-room");
    const extras = parseExtras({ version: 2, stickers: [{
      id: randomUUID(), name: "kept", set_name: "", content: { ...content(), images: [{ x: 0, y: 0, w: 5, h: 5, hash, type: "image/png", alt: "" }] },
      source: "drawn", origin: null, author: "", licence: "", favourite: false, deleted_at: null, created_at: new Date().toISOString(),
      files: [{ hash, filename: "attachments/p.png" }],
    }] })!;
    const attachment = async () => ({ stream: Readable.from([png]), size: png.length });
    const dir = mkdtempSync(join(tmpdir(), "onden-sticker-room-"));
    try {
      useMediaFiles(diskMediaFiles(dir, async () => 0));
      const done = await runCascade({ actor: w.owner.ctx, workspaceId: w.ws, authority: { kind: "own_personal" }, causeEventId: undefined }, () => importExtras(w.ws, w.owner.ctx, extras, new Map(), new Map(), true, new Map(), new Map(), attachment));
      expect(done).toMatchObject({ stickers: 1, stickerPicturesLeftOut: 0 });
    } finally { useMediaFiles(diskMediaFiles()); rmSync(dir, { recursive: true, force: true }); }
  });

  it.each([
    ["empty", { content: { box: { w: 0, h: 0 }, ink: { strokes: [], shapes: [] }, texts: [], images: [] } }, 400, "sticker_empty"],
    ["needs a newer version", { content: content({ requires: ["layers-v9"] }) }, 400, "sticker_needs_newer_version"],
    ["too many strokes", { content: content({ ink: { strokes: Array.from({ length: 2001 }, (_, i) => stroke(`s${i}`)), shapes: [] } }) }, 413, "sticker_too_many_strokes"],
    ["too large", { content: content({ ink: { strokes: [{ ...stroke(), points: Array.from({ length: 30_000 }, (_, i) => [i, i]) }], shapes: [] } }) }, 413, "sticker_too_large"],
    ["a name past 80 characters", { name: "貓".repeat(81) }, 400, undefined],
    ["a picture nobody stored", { content: content({ images: [{ x: 0, y: 0, w: 5, h: 5, src: "/api/media/0123456789abcdef0123456789abcdef.png" }] }) }, 404, "sticker_image_not_found"],
  ])("a save that is %s is refused and writes nothing", async (_label, extra, status, code) => {
    const w = await world(`refuse-${status}`);
    const res = await save(w.owner.ctx, randomUUID(), extra);
    expect(res.status).toBe(status);
    if (code) expect(res.body.error).toBe(code);
    expect(await rows()).toEqual([]);
    expect((await q(`SELECT 1 FROM domain_events WHERE workspace_id = $1 AND target_type = 'sticker'`, [w.ws])).rows).toEqual([]);
  });
});

// ── The permanent-delete redesign's three preconditions (proposal §2.5), as checks run on the catalog, each with its negative control ──

/** The table's stamp triggers all call the shared sync_stamp_trigger (insert, update, delete), and no trigger function is the table's own. */
async function sharedTriggerProblems(table: string): Promise<string[]> {
  const triggers = (await q<{ name: string; fn: string }>(
    `SELECT t.tgname AS name, p.proname AS fn FROM pg_trigger t JOIN pg_proc p ON p.oid = t.tgfoid WHERE t.tgrelid = $1::regclass AND NOT t.tgisinternal`, [table])).rows;
  const out: string[] = [];
  for (const op of ["insert", "update", "delete"]) {
    const t = triggers.find((x) => x.name === `${table}_sync_stamp_${op}`);
    if (!t) out.push(`no ${op} stamp trigger`);
    else if (t.fn !== "sync_stamp_trigger") out.push(`the ${op} stamp trigger calls ${t.fn}`);
  }
  for (const t of triggers) if (t.fn.startsWith(table)) out.push(`a trigger function of its own: ${t.fn}`);
  return out;
}
/** The foreign keys of the table that the database empties when the row they name goes. */
async function setNullForeignKeys(table: string): Promise<string[]> {
  return (await q<{ name: string }>(`SELECT conname AS name FROM pg_constraint WHERE conrelid = $1::regclass AND contype = 'f' AND confdeltype = 'n'`, [table])).rows.map((r) => r.name);
}
const inUnitSources = (table: string) => UNIT_SOURCES.some((s) => s.table === table && s.label === table && s.rows);

describe.skipIf(!isTestDatabase())("stickers keep the three preconditions of the permanent-delete redesign", () => {
  it("the shared stamp trigger, and no trigger function of its own (negative control: a table without stamp triggers fails)", async () => {
    expect(await sharedTriggerProblems("stickers")).toEqual([]);
    expect(await sharedTriggerProblems("rss_staging")).toEqual(["no insert stamp trigger", "no update stamp trigger", "no delete stamp trigger"]);
  });
  it("an entry in UNIT_SOURCES with its four units, written-wins (negative control: a table that is not carried is not found)", () => {
    expect(inUnitSources("stickers")).toBe(true);
    expect(UNIT_SOURCES.find((s) => s.table === "stickers")).toMatchObject({ fields: { name: "name", set: "set_name", fav: "favourite", deleted: "deleted_at" }, conflicts: "written-wins" });
    expect(inUnitSources("rss_staging")).toBe(false);
  });
  // The control is a key that stays on purpose: rss_staging is derived (each node fetches its own articles), it never travels, so the article's saved
  // note keeps its key. (A key of a table that travels is no lasting control: migrations 265 and 293 dropped those, focus_sessions' and the workspace's
  // home note's, when their columns became units.)
  it("no ON DELETE SET NULL foreign key (negative control: rss_staging has one, the note an article was saved as)", async () => {
    expect(await setNullForeignKeys("stickers")).toEqual([]);
    expect(await setNullForeignKeys("rss_staging")).toContain("rss_staging_saved_node_id_fkey");
  });
});

const libraryItem = (key: string, name = key) => ({ key, name, content: { box: { w: 20, h: 10 }, ink: { strokes: [stroke()], shapes: [] }, texts: [] } });
const importBody = (extra: Record<string, unknown> = {}) => ({
  id: randomUUID(), set_name: "圖示", library: "https://excalidraw.com", file: "icons.excalidrawlib", licence: "mit", author: "Ann",
  items: [libraryItem("a"), libraryItem("b")], ...extra,
});
const importRows = async () => (await q<{ id: string; name: string; set_name: string; source: string; author: string; licence: string; deleted: boolean }>(
  `SELECT id::text, name, set_name, source, author, licence, deleted_at IS NOT NULL AS deleted FROM stickers WHERE workspace_id = $1 ORDER BY name`, [ownWorkspace])).rows;

describe.skipIf(!isTestDatabase())("importing a sticker library", () => {
  it("saves one set in one event with its author and licence; the same file again adds nothing; History undoes the whole import", async () => {
    const w = await world("import");
    const first = await call(w.owner.ctx, "POST", "/import", importBody());
    expect(first.body).toMatchObject({ added: 2, already: 0, in_deleted: 0, put_back: 0 });
    expect(await importRows()).toMatchObject([
      { name: "a", set_name: "圖示", source: "excalidraw-lib", author: "Ann", licence: "MIT", deleted: false },
      { name: "b", set_name: "圖示", source: "excalidraw-lib", deleted: false },
    ]);
    // the file's order is the panel's (newest first)
    expect((await call(w.owner.ctx, "GET", "")).body.stickers).toMatchObject([{ name: "a" }, { name: "b" }]);

    const again = await call(w.owner.ctx, "POST", "/import", importBody({ set_name: "別的名字" }));
    expect(again.body).toMatchObject({ added: 0, already: 2, event_id: null });
    expect(await importRows()).toHaveLength(2);
    expect((await call(w.owner.ctx, "GET", `/import?library=${encodeURIComponent("https://excalidraw.com")}`)).body).toEqual({ live: expect.arrayContaining(["a", "b"]), deleted: [] });

    const events = async () => (await q<{ id: string; event_type: string }>(
      `SELECT id::text, event_type FROM domain_events WHERE workspace_id = $1 AND target_type = 'sticker' ORDER BY domain_events.id`, [ownWorkspace])).rows;
    expect((await events()).map((e) => e.event_type)).toEqual(["STICKER_SET_IMPORTED"]);

    const undone = await restoreEvent(String(first.body.event_id), { actor: w.owner.ctx, workspaceId: w.ws, cascade: false });
    expect(undone).not.toHaveProperty("code");
    expect((await importRows()).map((r) => r.deleted)).toEqual([true, true]);
    const gone = (await call(w.owner.ctx, "GET", `/import?library=${encodeURIComponent("https://excalidraw.com")}`)).body as { live: string[]; deleted: string[] };
    expect([gone.live, gone.deleted.sort()]).toEqual([[], ["a", "b"]]);
    expect((await events()).map((e) => e.event_type)).toEqual(["STICKER_SET_IMPORTED", "STICKER_SET_IMPORT_UNDONE"]);

    // the same file after the undo: told they are in recently deleted, put back only when asked
    expect((await call(w.owner.ctx, "POST", "/import", importBody())).body).toMatchObject({ added: 0, in_deleted: 2, put_back: 0 });
    const back = await call(w.owner.ctx, "POST", "/import", importBody({ put_back: true }));
    expect(back.body).toMatchObject({ added: 0, put_back: 2 });
    expect((await importRows()).map((r) => r.deleted)).toEqual([false, false]);

    // purged, then imported again: the same rows come back
    const ids = (await importRows()).map((r) => r.id);
    for (const id of ids) {
      await call(w.owner.ctx, "POST", `/${id}/delete`);
      await call(w.owner.ctx, "DELETE", `/${id}`);
    }
    expect((await call(w.owner.ctx, "POST", "/import", importBody({ licence: "unknown", author: "" }))).body).toMatchObject({ added: 2 });
    expect((await importRows()).map((r) => [r.id, r.licence, r.author])).toEqual(ids.map((id) => [id, "", ""]));
    // an undo from before the purge is about the rows that are gone, not these
    expect(await restoreEvent(String(back.body.event_id), { actor: w.owner.ctx, workspaceId: w.ws, cascade: false })).toMatchObject({ code: "already_in_state" });
    expect((await importRows()).map((r) => r.deleted)).toEqual([false, false]);
  });

  it("an imported sticker and one with a picture are one list: both renamed, deleted and gone for good the same way, the picture's file staying", async () => {
    const w = await world("import-with-picture");
    await call(w.owner.ctx, "POST", "/import", importBody({ items: [libraryItem("a")] }));
    const stored = await storeMedia(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64"), ".png",
      { actor: w.owner.ctx, workspaceId: w.ws, origin: "import", spaceId: null });
    if (!stored.ok) throw new Error("picture not stored");
    const made = await save(w.owner.ctx, randomUUID(), { name: "圖", content: content({ images: [{ x: 0, y: 0, w: 10, h: 10, src: `/api/media/${stored.filename}`, alt: "" }] }) });
    expect(made.status).toBe(200);

    const list = async () => (await call(w.owner.ctx, "GET", "")).body.stickers as Array<{ id: string; name: string; source: string; content: { images: Array<{ src?: string }> } }>;
    expect((await list()).map((s) => [s.name, s.source, s.content.images.length]).sort()).toEqual([["a", "excalidraw-lib", 0], ["圖", "drawn", 1]].sort());
    const pictureSrc = (await list()).find((s) => s.source === "drawn")!.content.images[0]!.src!;
    for (const s of await list()) expect((await call(w.owner.ctx, "PATCH", `/${s.id}`, { name: `${s.name}!` })).status).toBe(200);
    expect((await list()).map((s) => s.name).sort()).toEqual(["a!", "圖!"].sort());
    for (const s of await list()) {
      expect((await call(w.owner.ctx, "POST", `/${s.id}/delete`)).status).toBe(200);
      expect((await call(w.owner.ctx, "DELETE", `/${s.id}`)).status).toBe(200);
    }
    expect(await importRows()).toEqual([]);
    expect(await mediaFiles().read(pictureSrc.split("/").pop()!)).toBeTruthy();
  });

  it("is one's own: another member gets their own rows, a temporary session and a delegated token import nothing, and a bad item writes nothing", async () => {
    const w = await world("import-who");
    await call(w.owner.ctx, "POST", "/import", importBody());
    expect((await call(w.member.ctx, "POST", "/import", importBody())).body).toMatchObject({ added: 2 });
    expect((await call(w.member.ctx, "GET", "")).body.stickers).toHaveLength(2);
    expect((await call(await sessionOf(w), "POST", "/import", importBody({ library: "other" }))).status).toBe(403);
    const tooBig = { ...libraryItem("z"), content: { box: { w: 1, h: 1 }, ink: { strokes: Array.from({ length: 2001 }, (_, i) => stroke(`s${i}`)), shapes: [] }, texts: [] } };
    const refused = await call(w.owner.ctx, "POST", "/import", importBody({ library: "other", items: [libraryItem("a"), tooBig] }));
    expect(refused.status).toBe(413);
    expect(await importRows()).toHaveLength(4);
  });

  it("refuses what would paint outside itself, and does not let an imported id be taken in advance", async () => {
    const w = await world("import-bad");
    const withStroke = (extra: Record<string, unknown>) => ({ ...libraryItem("z"), content: { box: { w: 20, h: 10 }, ink: { strokes: [{ ...stroke(), ...extra }], shapes: [] }, texts: [] } });
    for (const extra of [{ size: 1e300 }, { points: [[0, 0], [1e308, 0]] }, { color: "url(http://example.invalid)" }]) {
      expect((await call(w.owner.ctx, "POST", "/import", importBody({ items: [withStroke(extra)] }))).status).toBe(413);
    }
    expect(await importRows()).toHaveLength(0);
    expect((await save(w.member.ctx, "4be22915-0cc9-559d-ab13-fea7086e235b")).status).toBe(400);
    // an import is named in History as a sticker is: it may not take another person's
    const theirs = randomUUID();
    await save(w.member.ctx, theirs);
    expect((await call(w.owner.ctx, "POST", "/import", importBody({ id: theirs }))).status).toBe(409);
    expect((await call(w.owner.ctx, "GET", "/import?library=https%3A%2F%2Fexcalidraw.com")).body).toEqual({ live: [], deleted: [] });
  });

  it("cleans text the database cannot keep (NUL, half an emoji) wherever a request carries it, instead of failing", async () => {
    const w = await world("import-text");
    const bad = "a\ud800b\u0000c\udc00";
    const good = "a\ufffdbc\ufffd";
    const texts = [{ x: 0, y: 0, w: 10, text: bad, size: 12, color: "#15130d", align: "left", [bad]: bad }];
    const item = { key: bad, name: bad, content: { box: { w: 20, h: 10 }, ink: { strokes: [{ ...stroke(bad), toolId: bad, later: [bad] }], shapes: [] }, texts, later: { [bad]: bad } } };
    expect((await call(w.owner.ctx, "POST", "/import", importBody({ set_name: bad, library: bad, file: bad, author: bad, items: [item] }))).status).toBe(200);
    expect((await call(w.owner.ctx, "GET", `/import?library=${encodeURIComponent(good)}`)).body).toEqual({ live: [good], deleted: [] });
    const stored = async () => (await q<{ id: string; name: string; set_name: string; author: string; content: unknown; origin: unknown }>(
      `SELECT id::text, name, set_name, author, content, origin FROM stickers WHERE workspace_id = $1 AND actor_id = $2 ORDER BY created_at DESC`, [w.ws, w.owner.ctx.id])).rows;
    const [row] = await stored();
    expect([row!.name, row!.set_name, row!.author]).toEqual([good, good, good]);
    expect(row!.origin).toMatchObject({ file: good, library: good, item: good });
    const kept = typeof row!.content === "string" ? JSON.parse(row!.content) : row!.content;
    expect(kept).toMatchObject({ texts: [{ text: good, [good]: good }], ink: { strokes: [{ id: good, toolId: good, later: [good] }] }, later: { [good]: good } });
    // 「存成貼紙」 and renaming take the same text
    const id = randomUUID();
    expect((await save(w.owner.ctx, id, { name: bad, set_name: bad, content: content({ texts, later: bad }) })).status).toBe(200);
    expect((await call(w.owner.ctx, "PATCH", `/${id}`, { name: `n${bad}`, set_name: `s${bad}` })).status).toBe(200);
    expect((await stored()).find((r) => r.id === id)).toMatchObject({ name: `n${good}`, set_name: `s${good}` });
  });

  it("a request nested absurdly deep is answered, not crashed on", async () => {
    const w = await world("import-deep");
    let deep: unknown = "x";
    for (let i = 0; i < 4000; i++) deep = [deep];
    expect((await save(w.owner.ctx, randomUUID(), { content: content({ later: deep }) })).status).toBeLessThan(500);
  });

  it("undoing an import leaves alone a sticker purged since and imported again", async () => {
    const w = await world("import-again");
    const first = await call(w.owner.ctx, "POST", "/import", importBody({ items: [libraryItem("a")] }));
    const id = (await importRows())[0]!.id;
    await call(w.owner.ctx, "POST", `/${id}/delete`);
    await call(w.owner.ctx, "DELETE", `/${id}`);
    await call(w.owner.ctx, "POST", "/import", importBody({ items: [libraryItem("a")] }));
    expect(await restoreEvent(String(first.body.event_id), { actor: w.owner.ctx, workspaceId: w.ws, cascade: false })).toMatchObject({ code: "already_in_state" });
    expect((await importRows()).map((r) => r.deleted)).toEqual([false]);
  });
});
