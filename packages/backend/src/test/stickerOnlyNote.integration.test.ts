// A note whose only content is a placed sticker (`page_stickers`): it is content wherever 「blank」 is decided, a full backup carries it with its
// picture's file, and the one write that saves a page's pictures and stickers together keeps both or neither.

import { beforeAll, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import { randomUUID } from "node:crypto";
import { inflateRawSync } from "node:zlib";
import sharp from "sharp";
import { encodePageImages, PAGE_STICKERS_ATTRIBUTE } from "@onden/markdown/page-images";
import { EDITOR_STORAGE_ATTR_KEYS, PAGE_LAYER_ATTRS } from "@onden/markdown/contract";
import { q } from "../db.js";

let ownWorkspace = "";
vi.mock("../db.js", async (original) => ({ ...await original<typeof import("../db.js")>(), getWorkspaceId: async () => ownWorkspace }));
import { apiOnError } from "../httpError.js";
import backupRouter from "../routes/backup.js";
import exportRouter from "../routes/export.js";
import importRouter from "../modules/importers/routes.js";
import { mediaFiles } from "../services/mediaFiles.js";
import nodesRouter from "../routes/nodes.js";
import { MERGED_KEYS } from "../services/attributeWrites.js";
import { createNote } from "../services/noteCreate.js";
import { trashNode } from "../services/nodeTrash.js";
import { storeMedia } from "../services/media.js";
import { recentlyDeleted } from "../services/history/activity.js";
import { publishedNodeIds } from "../modules/website/publishing/publishedSet.js";
import { expandChildNote } from "../services/blockChildNote.js";
import type { ActorCtx } from "../types.js";
import { persistActor } from "./helpers/persistActor.js";
import { makeSpace } from "./helpers/spaceFixtures.js";
import { applyAndWait } from "./helpers/restoreJob.js";
import { setWorkspaceOwner } from "./helpers/setOwner.js";
import { registerShippedModules } from "./helpers/registerShippedModules.js";
import { seedQ } from "./helpers/seedQ.js";
import { isTestDatabase } from "./helpers/testDatabase.js";

/** The files of a zip, by name (read from its central directory). */
function unzip(zip: Buffer): Map<string, Buffer> {
  const files = new Map<string, Buffer>();
  let at = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  const count = zip.readUInt16LE(at + 10);
  at = zip.readUInt32LE(at + 16);
  for (let i = 0; i < count; i++) {
    const method = zip.readUInt16LE(at + 10), size = zip.readUInt32LE(at + 20);
    const nameLength = zip.readUInt16LE(at + 28), extra = zip.readUInt16LE(at + 30), comment = zip.readUInt16LE(at + 32);
    const local = zip.readUInt32LE(at + 42);
    const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
    const data = zip.subarray(start, start + size);
    files.set(zip.subarray(at + 46, at + 46 + nameLength).toString("utf8"), method === 8 ? inflateRawSync(data) : data);
    at += 46 + nameLength + extra + comment;
  }
  return files;
}

registerShippedModules();

it("every page layer attribute is merged item by item and kept out of the person's properties", () => {
  for (const key of PAGE_LAYER_ATTRS) {
    expect(MERGED_KEYS.has(key), key).toBe(true);
    expect(EDITOR_STORAGE_ATTR_KEYS, key).toContain(key);
  }
});

describe.skipIf(!isTestDatabase())("a note with only a sticker", () => {
  let ws = "";
  let solo: ActorCtx;
  let space = "";
  const stamp = randomUUID().slice(0, 8);
  const app = new Hono<{ Variables: { actor: ActorCtx } }>();
  app.onError(apiOnError);
  app.use("*", async (c, next) => { c.set("actor", solo); await next(); });
  app.route("/api/backup", backupRouter);
  app.route("/api/nodes", nodesRouter);
  app.route("/api/export", exportRouter);
  app.route("/api/import", importRouter);

  const stickerOf = (src: string) => encodePageImages({ v: 1, pages: { page: { images: [{ id: "k", x: 1, y: 2, w: 30, h: 30, src: "", alt: "貓", updated_at: "2026-12-25T00:00:00Z",
    art: { v: 1, box: { w: 10, h: 10 }, ink: { strokes: [{ id: "c", points: [[0, 0], [10, 10]], color: "#15130d", size: 2, toolId: "pen" }], shapes: [] }, texts: [], images: [{ x: 0, y: 0, w: 10, h: 10, src, alt: "" }] } }] } } });
  const note = async (title: string, markdown = "", parentId: string | null = null) =>
    String((await createNote({ actor: solo, workspaceId: ws, title, markdown, spaceId: space, parentId, event: { uiContext: "test.sticker" } })).node.id);
  const stick = (id: string, value = stickerOf("/api/media/none.png")) =>
    seedQ(`INSERT INTO node_attributes (workspace_id, node_id, key, value, value_type) VALUES ($1,$2,$3,$4,'text')`, [ws, id, PAGE_STICKERS_ATTRIBUTE, value]);
  const stored = async (id: string) => Object.fromEntries((await q<{ key: string; value: string }>(`SELECT key, value FROM node_attributes WHERE node_id = $1`, [id])).rows.map((r) => [r.key, r.value]));

  beforeAll(async () => {
    ownWorkspace = ws = (await seedQ<{ id: string }>(`INSERT INTO workspaces (name, slug) VALUES ('sticker only', $1) RETURNING id::text`, [`k-${stamp}`])).rows[0]!.id;
    solo = await persistActor(ws, { id: "", name: `Solo ${stamp}`, type: "human", role: "editor" });
    await setWorkspaceOwner(ws, solo.id);
    space = await makeSpace(ws, `A ${stamp}`, [{ id: solo.id, permission: "edit" }], { publish: true, external_ai: true, backup: true });
  });

  it("is published like any note with something on it", async () => {
    const empty = await note(`empty ${stamp}`);
    const id = await note(`published ${stamp}`);
    await stick(id);
    expect((await publishedNodeIds(ws)).has(empty)).toBe(false); // the control: a blank note stays off
    expect((await publishedNodeIds(ws)).has(id)).toBe(true);
  });

  it("is not taken back into its parent as a line of text", async () => {
    const parent = await note(`parent ${stamp}`, "text\n");
    const child = await note(`child ${stamp}`, "", parent);
    await stick(child);
    await expect(expandChildNote({ workspaceId: ws, actor: solo, noteId: parent, childId: child })).rejects.toMatchObject({ code: "child_has_properties" });
    expect((await stored(child))[PAGE_STICKERS_ATTRIBUTE]).toBeDefined();
  });

  it("is not listed as blank once deleted", async () => {
    const id = await note("2026-12-25");
    await stick(id);
    await trashNode(solo, ws, id);
    expect((await recentlyDeleted(solo, ws, { days: 30 })).notes.find((n) => n.id === id)?.blank).toBe(false);
  });

  it("comes back from a full backup with the sticker and its picture's file", async () => {
    const media = await storeMedia(Buffer.from(`%PDF-1.4 sticker ${stamp}`), ".pdf", { actor: solo, workspaceId: ws, origin: "upload" });
    if (!media.ok) throw new Error(media.reason);
    const value = stickerOf(`/api/media/${media.filename}`);
    const id = await note(`backed up ${stamp}`);
    await stick(id, value);
    const res = await app.request("/api/backup/full.zip");
    expect(res.status).toBe(200);
    const zip = Buffer.from(await res.arrayBuffer());
    expect(zip.includes(media.filename)).toBe(true);
    const up = await app.request("/api/backup/restore/upload", { method: "POST", headers: { "content-type": "application/zip" }, body: new Uint8Array(zip) });
    const upload = ((await up.json()) as { upload_id: string }).upload_id;
    const target = await makeSpace(ws, `B ${stamp}`, [{ id: solo.id, permission: "edit" }]);
    expect((await applyAndWait(app, upload, target, "empty")).status).toBe(200);
    const copy = (await q<{ id: string }>(`SELECT id::text FROM content_nodes WHERE space_id = $1 AND title = $2`, [target, `backed up ${stamp}`])).rows[0]!.id;
    expect((await stored(copy))[PAGE_STICKERS_ATTRIBUTE]).toBe(value);
  });

  it("is drawn, picture included, in a Markdown export, and the drawing imports back", async () => {
    const picture = await sharp({ create: { width: 4, height: 4, channels: 3, background: { r: 9, g: 9, b: 9 } } }).png().toBuffer();
    const media = await storeMedia(picture, ".png", { actor: solo, workspaceId: ws, origin: "upload" });
    if (!media.ok) throw new Error(media.reason);
    const title = `exported ${stamp}`;
    const id = await note(title);
    await stick(id, stickerOf(`/api/media/${media.filename}`));
    // the handwriting the sticker lies on, with no stroke of its own
    await seedQ(`INSERT INTO node_attributes (workspace_id, node_id, key, value, value_type) VALUES ($1,$2,'ink_data',$3,'text')`, [ws, id, JSON.stringify({ version: 1, strokes: [], erased: {}, page: { width: 1000 } })]);
    const files = unzip(Buffer.from(await (await app.request("/api/export/markdown.zip")).arrayBuffer()));
    const name = [...files.keys()].find((k) => k.endsWith(`${title}.md`))!;
    const drawing = /attachments\/(ink-[^)]+\.svg)/.exec(files.get(name)!.toString())![1]!;
    const svgName = [...files.keys()].find((k) => k.endsWith(`attachments/${drawing}`))!;
    const res = await app.request("/api/import/obsidian", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({
      source: { id: "legacy", name: "Older imports" }, upsert: false,
      files: [{ path: `again-${stamp}/${title}.md`, content: files.get(name)!.toString().replace(/^---[\s\S]*?---\n/, `---\ntitle: again ${stamp}\n---\n`) },
        { path: `again-${stamp}/attachments/${drawing}`, base64: files.get(svgName)!.toString("base64") }] }) });
    expect(res.status).toBeLessThan(300);
    const markdown = (await q<{ markdown: string }>(`SELECT markdown FROM content_nodes WHERE workspace_id = $1 AND title = $2`, [ws, `again ${stamp}`])).rows[0]!.markdown;
    const stored = /\/api\/media\/([^)\s]+\.svg)/.exec(markdown)![1]!;
    const exported = files.get(svgName)!.toString();
    expect(exported).toContain(`;base64,${(await mediaFiles().read(media.filename))!.toString("base64")}`); // the file as stored
    // what an upload of any SVG keeps (services/svgSanitize.ts): the strokes, not a picture written into the file as `data:`
    const lines = (svg: string) => svg.match(/<path /g)?.length;
    expect(lines((await mediaFiles().read(stored))!.toString())).toBe(lines(exported));
  });

  it("is saved together with the page's pictures, or neither is", async () => {
    const id = await note(`together ${stamp}`);
    const layer = (value: string) => ({ value, value_type: "text", is_inheritable: false, base_value: "" });
    const put = (attributes: Record<string, unknown>) => app.request(`/api/nodes/${id}/attributes`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ attributes }) });
    const pictures = encodePageImages({ v: 1, pages: { page: { images: [{ id: "p", x: 0, y: 0, w: 20, h: 20, src: "/api/media/a.png", alt: "", updated_at: "2026-12-25T00:00:00Z" }] } } });
    // the database refuses the second row: the first must not stay
    await seedQ(`ALTER TABLE node_attributes ADD CONSTRAINT refuse_stickers CHECK (NOT (node_id = '${id}' AND key = 'page_stickers'))`);
    try {
      expect((await put({ page_images: layer(pictures), page_stickers: layer(stickerOf("/api/media/a.png")) })).status).toBeGreaterThanOrEqual(400);
      expect(await stored(id)).toEqual({});
    } finally {
      await seedQ(`ALTER TABLE node_attributes DROP CONSTRAINT refuse_stickers`);
    }
    expect((await put({ page_images: layer(pictures), page_stickers: layer(stickerOf("/api/media/a.png")) })).status).toBe(200);
    expect(Object.keys(await stored(id)).sort()).toEqual(["page_images", "page_stickers"]);
  });
});
