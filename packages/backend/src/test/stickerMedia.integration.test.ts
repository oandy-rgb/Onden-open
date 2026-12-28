// The picture inside a sticker on a page is an attachment like any other: the media catalog's one rule says who still names it
// (services/contentReferences.ts), who owns it (mediaOwners.ts) and who may read it (mediaAccess.ts). A sticker value is stored whole in the
// note's attribute and, in history, by hash: as a blob, or in chunks from INK_CHUNK_THRESHOLD on. Every case here runs with both sizes.
//
// SAFETY: only runs against a *_test database; skips otherwise.

import { beforeAll, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import { randomBytes, randomUUID } from "node:crypto";
import sharp from "sharp";
import { encodeInk } from "@onden/markdown/ink";
import { encodePageImages, PAGE_STICKERS_ATTRIBUTE } from "@onden/markdown/page-images";
import { q } from "../db.js";

let ownWorkspace = "";
/** The statements sent while a test records them. */
let sent: Array<{ text: string; params?: unknown[] }> | null = null;
vi.mock("../db.js", async (original) => {
  const real = await original<typeof import("../db.js")>();
  return { ...real, getWorkspaceId: async () => ownWorkspace,
    q: ((text: string, params?: unknown[]) => { sent?.push({ text, params }); return real.q(text, params); }) as typeof real.q };
});
import { apiOnError } from "../httpError.js";
import backupRouter from "../routes/backup.js";
import importRouter from "../modules/importers/routes.js";
import mediaRouter from "../routes/media.js";
import nodesRouter from "../routes/nodes.js";
import { prepareHandwritingPages, storeHandwritingPages } from "../modules/website/publishing/handwritingPages.js";
import { mediaStillNamed } from "../services/contentReferences.js";
import { restoreEvent } from "../services/eventRestore/restore.js";
import { INK_CHUNK_THRESHOLD } from "../services/inkChunks.js";
import { mediaFiles } from "../services/mediaFiles.js";
import { chunkInk } from "../services/inkChunker.js";
import { collectOrphanBlobs } from "../services/maintenance/prune.js";
import { createNote } from "../services/noteCreate.js";
import { purgeDeleted, trashNode } from "../services/nodeTrash.js";
import { deleteSticker, listStickers, purgeSticker, putBackSticker, saveSticker } from "../services/stickers.js";
import type { ActorCtx } from "../types.js";
import { persistActor } from "./helpers/persistActor.js";
import { makeSpace } from "./helpers/spaceFixtures.js";
import { applyAndWait } from "./helpers/restoreJob.js";
import { setWorkspaceOwner } from "./helpers/setOwner.js";
import { registerShippedModules } from "./helpers/registerShippedModules.js";
import { seedQ } from "./helpers/seedQ.js";
import { isTestDatabase } from "./helpers/testDatabase.js";

registerShippedModules();

const SIZES = [["a small value (a blob in history)", 200], ["a value kept in chunks", 30000]] as const;

/** One sticker showing `file`, with `points` stroke points; none when `file` is null. */
const stickers = (file: string | null, points: number) => encodePageImages({ v: 1, pages: file === null ? {} : { page: { images: [{ id: "k", x: 1, y: 2, w: 100, h: 100, src: "", alt: "", updated_at: "2026-12-26T00:00:00Z",
  art: { v: 1, box: { w: 100, h: 100 }, ink: { strokes: [{ id: "s", points: Array.from({ length: points }, (_, i) => [i % 100, (i * 7) % 100]), color: "#15130d", size: 2, toolId: "pen" }], shapes: [] }, texts: [],
    images: [{ x: 0, y: 0, w: 50, h: 50, src: `/api/media/${file}`, alt: "" }] } }] } } });
const ink = encodeInk({ version: 1, erased: {}, page: { width: 1000 }, strokes: [{ id: "a", color: "#15130d", size: 4, toolId: "pen", points: [[100, 60], [300, 110]] }] });

describe.skipIf(!isTestDatabase())("a sticker's picture is an attachment like any other", { timeout: 180_000 }, () => {
  let ws = "";
  let solo: ActorCtx;
  let outsider: ActorCtx;
  let colleague: ActorCtx;
  let current: ActorCtx;
  let spaceA = "";
  let spaceB = "";
  const stamp = randomUUID().slice(0, 8);
  const app = new Hono<{ Variables: { actor: ActorCtx } }>();
  app.onError(apiOnError);
  app.use("*", async (c, next) => { c.set("actor", current); await next(); });
  app.route("/api/nodes", nodesRouter);
  app.route("/api/media", mediaRouter);
  app.route("/api/backup", backupRouter);
  app.route("/api/import", importRouter);
  const as = (who: ActorCtx) => { current = who; return app; };

  /** A picture unlike every other: noise. Two near colours can re-encode to the same bytes, and the same bytes are one file. */
  const picture = async () => {
    const bytes = await sharp(randomBytes(8 * 8 * 3), { raw: { width: 8, height: 8, channels: 3 } }).png().toBuffer();
    const form = new FormData();
    form.set("file", new File([new Uint8Array(bytes)], "p.png", { type: "image/png" }));
    const res = await as(solo).request("/api/media", { method: "POST", body: form });
    expect(res.status).toBe(200);
    return ((await res.json()) as { url: string }).url.split("/").pop()!;
  };
  const note = async (title: string, markdown = "", spaceId = spaceA) => String((await createNote({ actor: solo, workspaceId: ws, title: `${title} ${randomUUID().slice(0, 6)}`, markdown, spaceId, event: { uiContext: "test.sticker" } })).node.id);
  const save = async (id: string, key: string, value: string) => {
    const res = await as(solo).request(`/api/nodes/${id}/attributes/${key}`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ value, value_type: "text", is_inheritable: false }) });
    expect(res.status).toBe(200);
  };
  const stored = async (id: string) => (await q<{ value: string }>(`SELECT value FROM node_attributes WHERE node_id = $1 AND key = $2`, [id, PAGE_STICKERS_ATTRIBUTE])).rows[0]?.value;
  const gone = async (id: string) => { await trashNode(solo, ws, id); await purgeDeleted(solo, ws, id, { expected: null }); };
  // the bytes go after the commit (services/media.ts removeMediaFiles)
  const forgotten = (file: string) => vi.waitFor(async () => expect(await here(file)).toEqual({ bytes: false, record: false }), { timeout: 5000 });
  const here = async (file: string) => ({
    bytes: (await mediaFiles().read(file)) !== null,
    record: (await q(`SELECT 1 FROM media_files WHERE workspace_id = $1 AND filename = $2`, [ws, file])).rows.length === 1,
  });
  // what orphanMediaReport asks of each file, for one file: a report over every file of a shared test database takes minutes
  const orphaned = async (file: string) => !(await mediaStillNamed(ws, [file])).has(file);
  const KEPT = { bytes: true, record: true };

  beforeAll(async () => {
    ownWorkspace = ws = (await seedQ<{ id: string }>(`INSERT INTO workspaces (name, slug) VALUES ('sticker media', $1) RETURNING id::text`, [`sm-${stamp}`])).rows[0]!.id;
    solo = await persistActor(ws, { id: "", name: `Solo ${stamp}`, type: "human", role: "editor" });
    outsider = await persistActor(ws, { id: "", name: `Outsider ${stamp}`, type: "human", role: "editor" });
    colleague = await persistActor(ws, { id: "", name: `Colleague ${stamp}`, type: "human", role: "editor" });
    await setWorkspaceOwner(ws, solo.id);
    spaceA = await makeSpace(ws, `SA ${stamp}`, [{ id: solo.id, permission: "edit" }], { publish: true, external_ai: true, backup: true });
    spaceB = await makeSpace(ws, `SB ${stamp}`, [{ id: solo.id, permission: "edit" }, { id: colleague.id, permission: "view" }], { publish: true, external_ai: true, backup: true });
  });

  for (const [size, points] of SIZES) {
    it(`is the right size for the case: ${size}`, () => expect(stickers("x.png", points).length >= INK_CHUNK_THRESHOLD).toBe(points > 1000));

    it(`stays through the clean-up and the permanent delete of another note that names it: ${size}`, async () => {
      const file = await picture();
      const owner = await note("owner");
      await save(owner, PAGE_STICKERS_ATTRIBUTE, stickers(file, points));
      const other = await note("other", `![](/api/media/${file})\n`);
      await collectOrphanBlobs();
      expect(await orphaned(file)).toBe(false);
      await gone(other);
      expect(await here(file)).toEqual(KEPT);
    });

    it(`stays while undo can bring the sticker back, and goes with its note: ${size}`, async () => {
      const file = await picture();
      const owner = await note("undo");
      await save(owner, PAGE_STICKERS_ATTRIBUTE, stickers(file, points));
      await save(owner, PAGE_STICKERS_ATTRIBUTE, stickers(null, points));
      const removal = (await q<{ id: string }>(`SELECT id::text FROM domain_events WHERE target_id = $1 AND event_type = 'ATTRIBUTE_SET' ORDER BY domain_events.id DESC LIMIT 1`, [owner])).rows[0]!.id;
      // only the history of `owner` names it now
      expect(await orphaned(file)).toBe(false);
      const other = await note("passer-by", `![](/api/media/${file})\n`);
      await gone(other);
      expect(await here(file)).toEqual(KEPT);
      expect(await restoreEvent(removal, { actor: solo, workspaceId: ws, cascade: false })).not.toHaveProperty("code");
      expect(await stored(owner)).toBe(stickers(file, points));
      await save(owner, PAGE_STICKERS_ATTRIBUTE, stickers(null, points));
      await gone(owner);
      await forgotten(file);
    });

    it(`stays on the page after the sticker is deleted from the library: ${size}`, async () => {
      const file = await picture();
      const owner = await note("library");
      await save(owner, PAGE_STICKERS_ATTRIBUTE, stickers(file, points));
      const sticker = await saveSticker(solo, { id: randomUUID(), name: "n", set_name: "", content: { box: { w: 10, h: 10 }, images: [{ x: 0, y: 0, w: 10, h: 10, src: `/api/media/${file}`, alt: "" }] } } as never);
      await deleteSticker(solo, sticker.id);
      await purgeSticker(solo, sticker.id);
      expect(await here(file)).toEqual(KEPT);
      expect(await stored(owner)).toBe(stickers(file, points));
    });

    it(`is not handed to someone who may not read it, also not through the handwriting page file: ${size}`, async () => {
      const file = await picture();
      const secret = await note("secret", `![](/api/media/${file})\n`); // claims it: space A
      const shared = await note("shared", "", spaceB); // the colleague reads this note, not the picture
      await save(shared, "ink_data", ink);
      await save(shared, PAGE_STICKERS_ATTRIBUTE, stickers(file, points));
      const files = await prepareHandwritingPages(ws, [{ id: shared }]);
      await storeHandwritingPages(ws, files, solo.id);
      const page = [...files.keys()][0]!;
      expect(secret).toBeTruthy();
      expect((await as(outsider).request(`/api/media/${file}`)).status).toBe(404);
      expect((await as(outsider).request(`/api/media/${page}`)).status).toBe(404);
      const without = await as(colleague).request(`/api/media/${page}`);
      const svg = await without.text();
      expect(without.status).toBe(200);
      expect(svg).not.toContain("data:image/");
      const mine = await as(solo).request(`/api/media/${page}`);
      expect(await mine.text()).toContain("data:image/");
      expect(mine.headers.get("etag")).not.toBe(without.headers.get("etag"));
    });

    it(`is each workspace's own when two on this node hold it under one name: ${size}`, async () => {
      const file = await picture();
      const title = `two homes ${randomUUID().slice(0, 8)}`;
      const owner = String((await createNote({ actor: solo, workspaceId: ws, title, markdown: "", spaceId: spaceA, event: { uiContext: "test.sticker" } })).node.id);
      await save(owner, PAGE_STICKERS_ATTRIBUTE, stickers(file, points));
      const bytes = (await mediaFiles().read(file))!;
      const zip = Buffer.from(await (await as(solo).request("/api/backup/full.zip")).arrayBuffer());

      // the same backup restored into a second workspace of this node: the same file name, held by both
      const first = ws;
      const second = (await seedQ<{ id: string }>(`INSERT INTO workspaces (name, slug) VALUES ('second', $1) RETURNING id::text`, [`sm2-${randomUUID()}`])).rows[0]!.id;
      const [there, stranger] = [await persistActor(second, { id: "", name: `There ${randomUUID().slice(0, 6)}`, type: "human", role: "editor" }),
        await persistActor(second, { id: "", name: `Stranger ${randomUUID().slice(0, 6)}`, type: "human", role: "editor" })];
      await setWorkspaceOwner(second, there.id);
      const space = await makeSpace(second, `Two ${randomUUID().slice(0, 8)}`, [{ id: there.id, permission: "edit" }]);
      const inSecond = async <T>(work: () => Promise<T>): Promise<T> => {
        ownWorkspace = second;
        try { return await work(); } finally { ownWorkspace = first; }
      };
      const copy = await inSecond(async () => {
        const up = await as(there).request("/api/backup/restore/upload", { method: "POST", headers: { "content-type": "application/zip" }, body: new Uint8Array(zip) });
        const uploadId = ((await up.json()) as { upload_id: string }).upload_id;
        expect((await applyAndWait(as(there), uploadId, space, "empty")).status).toBe(200);
        return (await q<{ id: string }>(`SELECT id::text FROM content_nodes WHERE space_id = $1 AND title = $2`, [space, title])).rows[0]!.id;
      });
      const recordedIn = async (workspaceId: string) => (await q(`SELECT 1 FROM media_files WHERE workspace_id = $1 AND filename = $2`, [workspaceId, file])).rows.length === 1;
      const status = async (who: ActorCtx) => (await as(who).request(`/api/media/${file}`)).status;
      expect([await recordedIn(first), await recordedIn(second)]).toEqual([true, true]);
      await inSecond(async () => expect([await status(there), await status(stranger)]).toEqual([200, 404]));

      await collectOrphanBlobs();
      await gone(owner);
      // The first workspace lets go of its record when the history in chunks was all that named the file there. A value kept as a blob
      // in either workspace's history holds it: a blob has no workspace, so that search covers the whole install and keeps.
      if (points > 1000) await vi.waitFor(async () => expect(await recordedIn(first)).toBe(false), { timeout: 5000 });
      await collectOrphanBlobs();
      expect(await recordedIn(second)).toBe(true);
      expect((await mediaFiles().read(file))!.equals(bytes)).toBe(true);
      await inSecond(async () => {
        expect([await status(there), await status(stranger)]).toEqual([200, 404]);
        expect(await stored(copy)).toBe(stickers(file, points));
      });
    });

    it(`comes back from a full backup with its file and its catalog record: ${size}`, async () => {
      const file = await picture();
      const title = `backup ${randomUUID().slice(0, 8)}`;
      const owner = String((await createNote({ actor: solo, workspaceId: ws, title, markdown: "", spaceId: spaceA, event: { uiContext: "test.sticker" } })).node.id);
      await save(owner, PAGE_STICKERS_ATTRIBUTE, stickers(file, points));
      const bytes = (await mediaFiles().read(file))!;
      const zip = Buffer.from(await (await as(solo).request("/api/backup/full.zip")).arrayBuffer());
      await gone(owner);
      await forgotten(file);
      const up = await as(solo).request("/api/backup/restore/upload", { method: "POST", headers: { "content-type": "application/zip" }, body: new Uint8Array(zip) });
      const uploadId = ((await up.json()) as { upload_id: string }).upload_id;
      const target = await makeSpace(ws, `R ${randomUUID().slice(0, 8)}`, [{ id: solo.id, permission: "edit" }]);
      expect((await applyAndWait(as(solo), uploadId, target, "empty")).status).toBe(200);
      expect(await here(file)).toEqual(KEPT);
      expect((await mediaFiles().read(file))!.equals(bytes)).toBe(true);
      const copy = (await q<{ id: string }>(`SELECT id::text FROM content_nodes WHERE space_id = $1 AND title = $2`, [target, title])).rows[0]!.id;
      expect(await stored(copy)).toBe(stickers(file, points));
    });
  }

  it("is found when its name lies across the cut between two chunks", async () => {
    const file = await picture();
    // Short pieces first (each ends in "},"), then one run with none, longer than the chunk limit: the chunker cuts that run at the
    // limit, here in the middle of the name. It is the only chunk of full length, and three emoji in it make it shorter in characters
    // than in UTF-16 units.
    const short = Array.from({ length: 80 }, (_, i) => `{"id":"f${i}","note":"${"b".repeat(3000)}"},`).join("");
    const before = `{"v":1,"pages":{"page":{"images":[${short}`;
    const head = `{"id":"k","x":1,"y":2,"w":100,"h":100,"src":"","alt":"","updated_at":"2026-12-26T00:00:00Z","note":"🙂🙂🙂`;
    const tail = `","art":{"v":1,"images":[{"x":0,"y":0,"w":5,"h":5,"src":"/api/media/`;
    const filler = "a".repeat(64 * 1024 - head.length - tail.length - Math.floor(file.length / 2));
    const value = `${before}${head}${filler}${tail}${file}","alt":""}],"box":{"w":10,"h":10}}}]}}}`;
    expect(chunkInk(value).filter((piece) => piece.length >= 64 * 1024 - 1)).toHaveLength(1);
    expect(chunkInk(value).some((piece) => piece.includes(file))).toBe(false);
    const owner = await note("across");
    await save(owner, PAGE_STICKERS_ATTRIBUTE, value);
    await save(owner, PAGE_STICKERS_ATTRIBUTE, stickers(null, 1));
    expect(await orphaned(file)).toBe(false);
    const other = await note("passer-by", `![](/api/media/${file})\n`);
    await gone(other);
    expect(await here(file)).toEqual(KEPT);
  });

  // The sticker library keeps a picture by its hash only (`stickers.content`); the file is the person's import of those bytes (`imported_media`),
  // which a note importing the same picture shares.
  describe("a picture in the sticker library", () => {
    const STAYS = 200;
    /** A sticker in `who`'s library holding a new picture, and the library's own file of it. */
    const kept = async (who: ActorCtx = solo) => {
      const page = await picture();
      const bytes = (await mediaFiles().read(page))!;
      const save = async (actor: ActorCtx) => (await saveSticker(actor, { id: randomUUID(), name: "n", set_name: "", content: { box: { w: 10, h: 10 }, images: [{ x: 0, y: 0, w: 10, h: 10, src: `/api/media/${page}`, alt: "" }] } } as never));
      const sticker = await save(who);
      return { sticker, bytes, file: await fileOf(who, sticker.id) };
    };
    const fileOf = async (who: ActorCtx, id: string) => {
      const src = (await listStickers(who)).find((x) => x.id === id)?.content.images[0] as { src?: string } | undefined;
      return src?.src?.split("/").pop() ?? null;
    };
    /** `solo` imports a note with those bytes as its picture: the note and the file it was given. */
    const imported = async (bytes: Buffer) => {
      const tag = randomUUID().slice(0, 8);
      const res = await as(solo).request("/api/import/obsidian", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({
        source: { id: "legacy", name: "Older imports" }, upsert: false,
        files: [{ path: `${tag}/imported ${tag}.md`, content: "![](pic.webp)\n" }, { path: `${tag}/pic.webp`, base64: bytes.toString("base64") }] }) });
      expect(res.status).toBeLessThan(300);
      const row = (await q<{ id: string; markdown: string }>(`SELECT id::text, markdown FROM content_nodes WHERE workspace_id = $1 AND title = $2`, [ws, `imported ${tag}`])).rows[0]!;
      return { id: row.id, file: /\/api\/media\/([^)\s]+)/.exec(row.markdown)![1]! };
    };
    const served = async (file: string) => (await as(solo).request(`/api/media/${file}`)).status;

    it("stays when a note that shares its file is deleted for good", async () => {
      const { sticker, bytes, file } = await kept();
      const note = await imported(bytes);
      expect(note.file).toBe(file); // the same file, not a copy
      await gone(note.id);
      expect(await served(file!)).toBe(STAYS);
      expect(await fileOf(solo, sticker.id)).toBe(file);
      expect(await orphaned(file!)).toBe(false);
    });

    it("stays while the sticker can be put back, and is let go once the sticker is gone for good", async () => {
      const { sticker, bytes, file } = await kept();
      const first = await imported(bytes);
      await deleteSticker(solo, sticker.id);
      await gone(first.id);
      expect(await served(file!)).toBe(STAYS);
      await putBackSticker(solo, sticker.id);
      expect(await fileOf(solo, sticker.id)).toBe(file);
      await deleteSticker(solo, sticker.id);
      await purgeSticker(solo, sticker.id);
      // nothing deletes it on its own; the report names it, and the next delete of a note that names it takes it
      expect(await orphaned(file!)).toBe(true);
      const second = await imported(bytes);
      expect(second.file).toBe(file);
      await gone(second.id);
      await forgotten(file!);
    });

    it("of another person or another workspace does not hold this one's file", async () => {
      const mine = await kept();
      // a person of their own: the other tests rely on the colleague not reading space A
      const neighbour = await persistActor(ws, { id: "", name: `Neighbour ${randomUUID().slice(0, 6)}`, type: "human", role: "editor" });
      await seedQ(`INSERT INTO space_members (space_id, actor_id, permission) VALUES ($1, $2, 'edit')`, [spaceA, neighbour.id]);
      // their own upload of the same bytes: nobody reads another person's upload that no note has claimed
      const form = new FormData();
      form.set("file", new File([new Uint8Array(mine.bytes)], "p.webp", { type: "image/webp" }));
      const theirUpload = ((await (await as(neighbour).request("/api/media", { method: "POST", body: form })).json()) as { url: string }).url;
      const theirs = await saveSticker(neighbour, { id: randomUUID(), name: "n", set_name: "", content: { box: { w: 10, h: 10 }, images: [{ x: 0, y: 0, w: 10, h: 10, src: theirUpload, alt: "" }] } } as never);
      const theirFile = (await fileOf(neighbour, theirs.id))!;
      expect(theirFile).not.toBe(mine.file);
      const theirBytes = (await mediaFiles().read(theirFile))!;
      const second = (await seedQ<{ id: string }>(`INSERT INTO workspaces (name, slug) VALUES ('elsewhere', $1) RETURNING id::text`, [`sm3-${randomUUID()}`])).rows[0]!.id;
      await seedQ(`INSERT INTO stickers (id, workspace_id, actor_id, content) SELECT gen_random_uuid(), $2, actor_id, content FROM stickers WHERE id = $1`, [mine.sticker.id, second]);
      await deleteSticker(solo, mine.sticker.id);
      await purgeSticker(solo, mine.sticker.id);
      const note = await imported(mine.bytes);
      expect(note.file).toBe(mine.file);
      await gone(note.id);
      await forgotten(mine.file!);
      expect((await mediaFiles().read(theirFile))!.equals(theirBytes)).toBe(true);
    });
  });

  it("reads the chunks once however many files are asked about, and not at all when none is left to ask", async () => {
    const owner = await note("cost");
    await save(owner, PAGE_STICKERS_ATTRIBUTE, stickers(await picture(), 30000));
    /** How often the chunk table was scanned while `files` were judged: the loops of every plan node that reads it. */
    const scans = async (files: string[]) => {
      sent = [];
      try { await mediaStillNamed(ws, files); } finally { /* the plans are read unrecorded */ }
      const statements = sent.filter((x) => x.text.includes("ink_chunks"));
      sent = null;
      let loops = 0;
      const walk = (node: Record<string, unknown>) => {
        if (node["Relation Name"] === "ink_chunks") loops += Number(node["Actual Loops"]);
        for (const child of (node.Plans as Array<Record<string, unknown>> | undefined) ?? []) walk(child);
      };
      for (const { text, params } of statements) walk((await q<{ "QUERY PLAN": Array<{ Plan: Record<string, unknown> }> }>(`EXPLAIN (ANALYZE, FORMAT JSON) ${text}`, params)).rows[0]!["QUERY PLAN"][0]!.Plan);
      return loops;
    };
    // The count is of one plan: without this the server's own ANALYZE may land between two of the measurements and change the plan (39 loops, then 3).
    await seedQ("ANALYZE ink_chunks, ink_manifests");
    const unnamed = (n: number) => Array.from({ length: n }, () => `${randomBytes(16).toString("hex")}.png`);
    const ten = await scans(unnamed(10));
    expect(ten).toBeGreaterThan(0);
    expect(await scans(unnamed(50))).toBe(ten);
    const shown = await picture();
    await note("shows it", `![](/api/media/${shown})\n`);
    expect(await scans([shown])).toBe(0);
  });
});
