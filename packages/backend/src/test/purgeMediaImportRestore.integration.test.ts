// A file a permanent delete released (media_uploads.released_at: services/purgedContent.ts) or the server drew itself (`ink-` names) is never claimed by a
// later save (services/mediaOwners.ts claimUploadedMedia). purgeMediaHandover.integration.test.ts shows it for the saves a person makes by hand; this file
// shows it for the two ways whole notes arrive carrying an address: a folder import (POST /api/import/obsidian) and a restored backup (GET
// /api/backup/full.zip, then /api/backup/restore/…). Neither writes the upload record's owner or its `released_at` itself, so each could have given the
// file back to the notes it brings; the tests go through the real routes and look at the record afterwards.
//
// SAFETY: only runs against a *_test database; skips otherwise.

import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { randomBytes, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Hono } from "hono";
import { apiOnError } from "../httpError.js";
import { pool, q } from "../db.js";
import backupRouter from "../routes/backup.js";
import mediaRouter from "../routes/media.js";
import nodesRouter from "../routes/nodes.js";
import importRouter from "../modules/importers/routes.js";
import { MEDIA_DIR } from "../services/mediaStore.js";
import { purgeDeleted, trashNode } from "../services/nodeTrash.js";
import type { ActorCtx } from "../types.js";
import { persistActor } from "./helpers/persistActor.js";
import { makeSpace } from "./helpers/spaceFixtures.js";
import { registerShippedModules } from "./helpers/registerShippedModules.js";
import { seedQ } from "./helpers/seedQ.js";
import { rawZip } from "./helpers/rawZip.js";
import { applyAndWait } from "./helpers/restoreJob.js";
import { isTestDatabase } from "./helpers/testDatabase.js";

registerShippedModules();

let ws = "";
vi.mock("../db.js", async (original) => ({ ...await original<typeof import("../db.js")>(), getWorkspaceId: async () => ws }));

let current: ActorCtx | null = null;
const app = new Hono<{ Variables: { actor: ActorCtx | null } }>();
app.onError(apiOnError);
app.use("*", async (c, next) => { c.set("actor", current); await next(); });
app.route("/api/media", mediaRouter);
app.route("/api/nodes", nodesRouter);
app.route("/api/backup", backupRouter);
app.route("/api/import", importRouter);
const api = (who: ActorCtx, method: string, path: string, body?: unknown) => {
  current = who;
  return app.request(path, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
};
/** The status `who` (null: a visitor) gets for the file. */
const reads = async (who: ActorCtx | null, file: string): Promise<number> => {
  current = who;
  return (await app.request(`/api/media/${file}`)).status;
};

afterAll(async () => { await pool.end(); });

describe.skipIf(!isTestDatabase())("a file a permanent delete released stays nobody's through an import and a restored backup", () => {
  let author: ActorCtx;   // owns the workspace; uploads the files; edits spaces A and C; restores the backups
  let third: ActorCtx;    // edits space C and the space a backup is restored into: has seen the address, may not read the file
  let spaceA = "";        // where the files' first notes are (deleted for good)
  let spaceC = "";        // another space whose note names the address: why the delete does not hand the file over
  let spaceD = "";        // where a backup is restored
  const files: string[] = [];
  const stamp = Date.now();

  const pdfName = (): string => `${randomBytes(16).toString("hex")}.pdf`;
  const put = (file: string, bytes: string): void => {
    mkdirSync(MEDIA_DIR, { recursive: true });
    writeFileSync(join(MEDIA_DIR, file), bytes);
    files.push(file);
  };
  const ownerOf = async (file: string) => (await q<{ node_id: string | null; released: boolean }>(
    `SELECT node_id::text, released_at IS NOT NULL AS released FROM media_uploads WHERE filename = $1`, [file])).rows;
  const idOf = async (title: string, space: string) =>
    (await q<{ id: string }>(`SELECT id::text FROM content_nodes WHERE workspace_id = $1 AND title = $2 AND space_id = $3 AND deleted_at IS NULL`, [ws, title, space])).rows[0]?.id;

  /** An uploaded PDF the author put in a note of space A, whose address a note of space C also names; that first note is then deleted for good.
   *  Nobody of A is left to take it over, so it is released: the author (who uploaded it) alone reads it. */
  const released = async (): Promise<{ file: string; url: string; title: string }> => {
    const file = pdfName();
    put(file, `%PDF-1.4 ${randomUUID()}`);
    const url = `/api/media/${file}`;
    await seedQ(`INSERT INTO media_uploads (filename, workspace_id, uploader_actor_id) VALUES ($1,$2,$3)`, [file, ws, author.id]);
    const first = await api(author, "POST", "/api/nodes", { title: `First ${randomUUID().slice(0, 6)} ${stamp}`, space_id: spaceA, markdown: `[doc](${url})` });
    expect(first.status).toBe(201);
    const firstId = ((await first.json()) as { id: string }).id;
    expect(await ownerOf(file)).toEqual([{ node_id: firstId, released: false }]);
    const title = `Names it ${randomUUID().slice(0, 6)} ${stamp}`;
    expect((await api(author, "POST", "/api/nodes", { title, space_id: spaceC, markdown: `[doc](${url})` })).status).toBe(201);
    await trashNode(author, ws, firstId);
    await purgeDeleted(author, ws, firstId);
    expect(await ownerOf(file)).toEqual([{ node_id: null, released: true }]);
    expect(await reads(author, file)).toBe(200);
    expect(await reads(third, file)).toBe(404);
    return { file, url, title };
  };
  const untouched = async (file: string, who: ActorCtx[], kept = true) => {
    expect(await ownerOf(file)).toEqual([{ node_id: null, released: kept }]);
    for (const w of who) expect(await reads(w, file), w.name).toBe(404);
    expect(await reads(null, file)).toBe(404);
    expect(await reads(author, file)).toBe(200);
  };

  beforeAll(async () => {
    ws = (await q<{ id: string }>(`INSERT INTO workspaces (name, slug) VALUES ('Import restore', $1) RETURNING id::text`, [randomUUID()])).rows[0]!.id;
    author = await persistActor(ws, { id: "", name: "Author", role: "admin", type: "human" });
    third = await persistActor(ws, { id: "", name: "Third", role: "editor", type: "human" });
    spaceA = await makeSpace(ws, `Gap A ${stamp}`, [{ id: author.id, permission: "edit" }]);
    spaceC = await makeSpace(ws, `Gap C ${stamp}`, [{ id: author.id, permission: "edit" }, { id: third.id, permission: "edit" }]);
    spaceD = await makeSpace(ws, `Gap D ${stamp}`, [{ id: author.id, permission: "edit" }, { id: third.id, permission: "edit" }]);
  });
  afterAll(async () => {
    for (const file of files) rmSync(join(MEDIA_DIR, file), { force: true });
    await q(`DELETE FROM outbox WHERE workspace_id = $1`, [ws]);
    await seedQ(`DELETE FROM content_nodes WHERE workspace_id = $1`, [ws]);
  });

  describe("a folder import", () => {
    const importNote = async (who: ActorCtx, path: string, content: string) => {
      const res = await api(who, "POST", "/api/import/obsidian", { source: { id: "legacy", name: "Older imports" }, files: [{ path, content }], upsert: true });
      expect(res.status, await res.clone().text()).toBe(200);
      return (await res.json()) as { imported: number; updated: number };
    };
    const importedId = async (path: string) =>
      (await q<{ id: string }>(`SELECT n.id::text FROM content_nodes n JOIN node_attributes a ON a.node_id = n.id AND a.key = '_import_path' WHERE n.workspace_id = $1 AND a.value = $2 AND n.deleted_at IS NULL`, [ws, path])).rows[0]!.id;

    it("an imported note that names a released attachment, and the same file imported again with changed text, claim nothing", async () => {
      const { file, url } = await released();
      const path = `${randomUUID()}/trip.md`;
      expect(await importNote(third, path, `a page that names it\n\n[doc](${url})`)).toMatchObject({ imported: 1 });
      const id = await importedId(path);
      expect((await q<{ markdown: string }>(`SELECT markdown FROM content_nodes WHERE id = $1`, [id])).rows[0]!.markdown).toContain(file);
      await untouched(file, [third]);

      expect(await importNote(third, path, `a page that names it, edited\n\n[doc](${url})`)).toMatchObject({ updated: 1 });
      await untouched(file, [third]);
    });

    it("an imported note that names a page the server drew (a handwriting page) claims nothing, with or without a release record", async () => {
      // A drawn page's name starts with `ink-`; its record here is the one a restore leaves (no owner, never released): only the name keeps it unclaimed.
      const file = `ink-${randomBytes(32).toString("hex")}.svg`;
      put(file, "<svg xmlns=\"http://www.w3.org/2000/svg\"/>");
      await seedQ(`INSERT INTO media_uploads (filename, workspace_id, uploader_actor_id) VALUES ($1,$2,$3)`, [file, ws, author.id]);
      const path = `${randomUUID()}/sketch-ref.md`;
      expect(await importNote(third, path, `![](/api/media/${file})`)).toMatchObject({ imported: 1 });
      expect(await importedId(path)).toBeTruthy();
      await untouched(file, [third], false);
    });
  });

  describe("a restored backup", () => {
    /** The author's full backup, uploaded; restored into an empty space D as the author (the owner restores into a shared space). */
    const backupAndRestore = async (afterBackup: () => void = () => undefined) => {
      current = author;
      const zip = Buffer.from(await (await app.request("/api/backup/full.zip")).arrayBuffer());
      afterBackup();
      const space = await makeSpace(ws, `Gap restore ${randomUUID().slice(0, 6)}`, [{ id: author.id, permission: "edit" }, { id: third.id, permission: "edit" }]);
      return { space, report: await restore(zip, space) };
    };
    const restore = async (zip: Buffer, space: string): Promise<Record<string, unknown>> => {
      current = author;
      const up = await app.request("/api/backup/restore/upload", { method: "POST", headers: { "content-type": "application/zip" }, body: new Uint8Array(zip) });
      expect(up.status, await up.clone().text()).toBe(200);
      const uploadId = ((await up.json()) as { upload_id: string }).upload_id;
      const res = await applyAndWait(app, uploadId, space, "empty");
      expect(res.status, await res.clone().text()).toBe(200);
      return (await res.json()) as Record<string, unknown>;
    };

    it("a backup holding a released file restored where the file is still on disk: the copies of the notes name it, the record keeps its release, nobody of the target space gets it", async () => {
      const { file, title } = await released();
      const { space } = await backupAndRestore();
      const copy = await idOf(title, space);
      expect(copy, "the note that names the file came back as a copy in the target space").toBeTruthy();
      expect((await q<{ markdown: string }>(`SELECT markdown FROM content_nodes WHERE id = $1`, [copy]
      )).rows[0]!.markdown).toContain(file);
      await untouched(file, [third]);
      // A member of the target space saves the restored copy again.
      expect((await api(third, "PATCH", `/api/nodes/${copy}`, { markdown: `[doc](/api/media/${file}) edited` })).status).toBe(200);
      await untouched(file, [third]);
    });

    it("a released file lost from the disk is refilled by its uploader's restore, and the record still says released", async () => {
      const { file, title } = await released();
      const { space, report } = await backupAndRestore(() => rmSync(join(MEDIA_DIR, file)));
      expect(existsSync(join(MEDIA_DIR, file)), "the restore wrote the file back").toBe(true);
      expect(report.attachments_written).toBe(1);
      const copy = await idOf(title, space);
      expect(copy).toBeTruthy();
      await untouched(file, [third]);
      expect((await api(third, "PATCH", `/api/nodes/${copy}`, { markdown: `[doc](/api/media/${file}) edited` })).status).toBe(200);
      await untouched(file, [third]);
    });

    it("a backup that carries a handwriting page the server drew: the restore writes the file and a record with no owner, and the notes it brings do not claim it", async () => {
      const file = `ink-${randomBytes(32).toString("hex")}.svg`; // not on this disk: the restore writes it
      const note = {
        id: randomUUID(), node_type: "content", title: `Sketch copy ${stamp}`, slug: null, parent_id: null, space_id: null, hidden: false, sort_order: 0,
        source_type: "manual", created_at: new Date().toISOString(), updated_at: new Date().toISOString(), deleted_at: null,
        markdown: `a page\n\n![](/api/media/${file})\n`, presentation: null, attributes: [], tags: [], file: null, media: [file],
      };
      const zip = rawZip([
        { name: `.onden/notes/${note.id}.json`, data: JSON.stringify(note), deflate: true },
        { name: `attachments/${file}`, data: "<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"10\" height=\"10\"/>" },
        { name: ".onden/manifest.json", data: JSON.stringify({ format: "onden-backup", version: 1, created_at: new Date().toISOString(), counts: {} }) },
      ]);
      files.push(file);
      const report = await restore(zip, spaceD);
      expect(report.attachments_written).toBe(1);
      const copy = await idOf(`Sketch copy ${stamp}`, spaceD);
      expect(copy).toBeTruthy();
      await untouched(file, [third], false);
      expect((await api(third, "PATCH", `/api/nodes/${copy}`, { markdown: `a page, edited\n\n![](/api/media/${file})\n` })).status).toBe(200);
      await untouched(file, [third], false);
    });
  });
});
