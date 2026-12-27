// A permanent delete removes a file's records in its transaction and the file itself after the commit
// (services/media.ts removeMediaFiles). In between, and for as long as the disk refuses, the file must be
// readable by nobody: "no record" otherwise means "a file from before uploads were recorded", which any
// signed-in member reads and a published note shows to a visitor.
//
// SAFETY: only runs against a *_test database; skips otherwise.

import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { randomBytes, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Hono } from "hono";
import { apiOnError } from "../httpError.js";
import { inTransaction, pool, q, withTransaction } from "../db.js";
import backupRouter from "../routes/backup.js";
import mediaRouter from "../routes/media.js";
import nodesRouter from "../routes/nodes.js";
import { MEDIA_DIR } from "../services/mediaStore.js";
import { mediaFiles } from "../services/mediaFiles.js";
import { backfillMediaHashes } from "../services/mediaHashBackfill.js";
import { awaitMediaRemovals, finishPendingMediaRemovals, removeMediaFiles, storeGeneratedMedia } from "../services/media.js";
import { anonymousMediaOwners } from "../services/mediaOwners.js";
import { referencedMedia } from "../services/workspaceMedia.js";
import { purgeDeleted, trashNode } from "../services/nodeTrash.js";
import type { ActorCtx } from "../types.js";
import { seedUpload } from "./helpers/mediaRecords.js";
import { applyAndWait } from "./helpers/restoreJob.js";
import { persistActor } from "./helpers/persistActor.js";
import { makeSpace } from "./helpers/spaceFixtures.js";
import { registerShippedModules } from "./helpers/registerShippedModules.js";
import { seedQ } from "./helpers/seedQ.js";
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
/** The status `who` (null: a visitor) gets for the file. */
const reads = async (who: ActorCtx | null, file: string): Promise<number> => {
  current = who;
  return (await app.request(`/api/media/${file}`)).status;
};

afterAll(async () => { await pool.end(); });

describe.skipIf(!isTestDatabase())("a file a permanent delete is removing is nobody's until it is gone", () => {
  let author: ActorCtx;
  let teammate: ActorCtx;
  let space = "";
  const files: string[] = [];
  const stamp = Date.now();

  const note = async (title: string, markdown: string): Promise<string> => (await seedQ<{ id: string }>(
    `INSERT INTO content_nodes (workspace_id, source_type, node_type, title, slug, markdown, space_id)
     VALUES ($1,'manual','content',$2,$3,$4,$5) RETURNING id`,
    [ws, `${title} ${stamp}`, `n-${randomUUID().slice(0, 8)}`, markdown, space])).rows[0]!.id;
  const put = (file: string): void => {
    mkdirSync(MEDIA_DIR, { recursive: true });
    writeFileSync(join(MEDIA_DIR, file), `%PDF-1.4 ${file}`);
    files.push(file);
  };
  /** One pass of the periodic retry, to its end. */
  const retry = async (): Promise<void> => { await finishPendingMediaRemovals(); await awaitMediaRemovals(); };
  const newName = (): string => `${randomBytes(16).toString("hex")}.pdf`;
  const records = async (file: string): Promise<number> => (await q<{ n: string }>(
    `SELECT ((SELECT count(*) FROM media_files WHERE filename = $1)
           + (SELECT count(*) FROM imported_media WHERE filename = $1))::text AS n`, [file])).rows.map((r) => Number(r.n))[0]!;

  /** A note with the file, deleted for good while the disk refuses to remove it. */
  const purgedButStuck = async (kind: "uploaded" | "imported"): Promise<{ file: string; restoreDisk: () => void }> => {
    const file = newName();
    put(file);
    const id = await note("Holds", `[doc](/api/media/${file})`);
    if (kind === "uploaded") {
      await seedUpload(file, ws, author.id, id);
    } else {
      await seedQ(`INSERT INTO imported_media (workspace_id, actor_id, content_hash, extension, filename) VALUES ($1,$2,$3,'.pdf',$4)`,
        [ws, author.id, randomBytes(32).toString("hex"), file]);
    }
    const spy = vi.spyOn(mediaFiles(), "remove").mockRejectedValue(new Error("disk says no"));
    await trashNode(author, ws, id);
    await purgeDeleted(author, ws, id, { expected: null });
    await awaitMediaRemovals();
    expect(spy).toHaveBeenCalledWith(file);
    expect(existsSync(join(MEDIA_DIR, file))).toBe(true);
    return { file, restoreDisk: () => spy.mockRestore() };
  };
  const nobodyReads = async (file: string) => {
    for (const who of [teammate, author, null]) expect(await reads(who, file), who?.name ?? "visitor").toBe(404);
    expect(await anonymousMediaOwners(ws, file)).toEqual([]);
    expect(await referencedMedia(ws)).not.toContain(file);
  };

  beforeAll(async () => {
    ws = (await q<{ id: string }>(`INSERT INTO workspaces (name, slug) VALUES ('Pending removal', $1) RETURNING id::text`, [randomUUID()])).rows[0]!.id;
    author = await persistActor(ws, { id: "", name: "Author", role: "admin", type: "human" });
    teammate = await persistActor(ws, { id: "", name: "Teammate", role: "editor", type: "human" });
    space = await makeSpace(ws, `Pending ${stamp}`, [{ id: author.id, permission: "edit" }, { id: teammate.id, permission: "edit" }],
      { publish: true, external_ai: true, backup: true });
  });
  afterAll(async () => {
    for (const file of files) rmSync(join(MEDIA_DIR, file), { force: true });
    await q(`DELETE FROM outbox WHERE workspace_id = $1`, [ws]);
    await seedQ(`DELETE FROM content_nodes WHERE workspace_id = $1`, [ws]);
  });

  for (const kind of ["uploaded", "imported"] as const) {
    it(`an ${kind} file the disk refused to remove is 404 for everyone, even named again in a published note; the retry removes it and only then its record`, async () => {
      const { file, restoreDisk } = await purgedButStuck(kind);
      await nobodyReads(file);
      await backfillMediaHashes(); // a mark is not a file this node holds
      expect((await q(`SELECT 1 FROM media_held WHERE filename = $1`, [file])).rows).toEqual([]);
      const again = await note("Pasted", `[doc](/api/media/${file})`);
      await seedQ(`INSERT INTO node_attributes (workspace_id, node_id, key, value, value_type) VALUES ($1,$2,'_published','true','bool')`, [ws, again]);
      for (const who of [teammate, author, null]) expect(await reads(who, file), who?.name ?? "visitor").toBe(404);

      await retry(); // the disk still refuses
      expect(await records(file)).toBe(1);
      restoreDisk();
      await retry();
      expect(existsSync(join(MEDIA_DIR, file))).toBe(false);
      expect(await records(file)).toBe(0);
    });
  }

  it("bytes another workspace also holds are kept, and this workspace no longer reads the file", async () => {
    const other = (await q<{ id: string }>(`INSERT INTO workspaces (name, slug) VALUES ('Also holds', $1) RETURNING id::text`, [randomUUID()])).rows[0]!.id;
    const file = newName();
    put(file);
    const id = await note("Shared bytes", `[doc](/api/media/${file})`);
    await seedUpload(file, ws, author.id, id);
    await seedUpload(file, other, author.id);
    await trashNode(author, ws, id);
    await purgeDeleted(author, ws, id, { expected: null });
    await awaitMediaRemovals();
    expect(existsSync(join(MEDIA_DIR, file))).toBe(true);
    for (const who of [teammate, author, null]) expect(await reads(who, file), who?.name ?? "visitor").toBe(404);
    expect((await q<{ workspace_id: string }>(`SELECT workspace_id::text FROM media_files WHERE filename = $1`, [file])).rows)
      .toEqual([{ workspace_id: other }]);
  });

  it("a note that names another workspace's drawn page can still be deleted for good, and that page stays", async () => {
    const other = (await q<{ id: string }>(`INSERT INTO workspaces (name, slug) VALUES ('Drew it', $1) RETURNING id::text`, [randomUUID()])).rows[0]!.id;
    const file = `ink-${randomBytes(32).toString("hex")}.svg`;
    put(file);
    await seedUpload(file, other, author.id);
    const id = await note("Pastes their page", `![](/api/media/${file})`);
    await trashNode(author, ws, id);
    await purgeDeleted(author, ws, id, { expected: null });
    await awaitMediaRemovals();
    await retry();
    expect((await q(`SELECT 1 FROM content_nodes WHERE id = $1`, [id])).rows).toEqual([]);
    expect(existsSync(join(MEDIA_DIR, file))).toBe(true);
    for (const who of [teammate, author, null]) expect(await reads(who, file), who?.name ?? "visitor").toBe(404);
    expect((await q(`SELECT workspace_id::text, uploader_actor_id FROM generated_media WHERE filename = $1`, [file])).rows)
      .toEqual([{ workspace_id: other, uploader_actor_id: author.id }]);
  });

  it("a file that was made again before the retry is kept", async () => {
    const id = await note("Draws", "page");
    const file = `ink-${randomBytes(32).toString("hex")}.svg`;
    const draw = () => storeGeneratedMedia({ workspaceId: ws, filename: file, render: () => "<svg/>", ownerNodeId: id, uploaderActorId: author.id });
    files.push(file);
    await draw();
    const gone = await note("Owner gone", "x");
    await seedQ(`UPDATE generated_media SET node_id = $1 WHERE filename = $2`, [gone, file]);
    const spy = vi.spyOn(mediaFiles(), "remove").mockRejectedValue(new Error("disk says no"));
    await trashNode(author, ws, gone);
    await seedQ(`UPDATE content_nodes SET markdown = $1 WHERE id = $2`, [`![](/api/media/${file})`, gone]);
    await purgeDeleted(author, ws, gone, { expected: null });
    await awaitMediaRemovals();
    spy.mockRestore();

    await draw();
    await retry();
    expect(existsSync(join(MEDIA_DIR, file))).toBe(true);
    expect(await reads(author, file)).toBe(200);
  });

  it("a page is drawn before the workspace event lock is taken, so other saves do not wait for it", async () => {
    const id = await note("Draws outside", "page");
    const file = `ink-${randomBytes(32).toString("hex")}.svg`;
    files.push(file);
    const drawnInTransaction: boolean[] = [];
    await storeGeneratedMedia({ workspaceId: ws, filename: file, ownerNodeId: id, uploaderActorId: author.id,
      render: () => { drawnInTransaction.push(inTransaction()); return "<svg/>"; } });
    expect(drawnInTransaction).toEqual([false]);
    expect(existsSync(join(MEDIA_DIR, file))).toBe(true);
  });

  it("more attachments than one statement has parameters for are all marked", async () => {
    const many = Array.from({ length: 17_000 }, newName);
    const rollback = new Error("only the statements are under test");
    let marked = 0;
    await expect(withTransaction(async () => {
      await removeMediaFiles(ws, many);
      marked = Number((await q<{ n: string }>(`SELECT count(*)::text AS n FROM media_files WHERE workspace_id = $1 AND uploader_actor_id = ''`, [ws])).rows[0]!.n);
      throw rollback; // nothing commits, so no removal of 17 000 missing files starts
    })).rejects.toBe(rollback);
    expect(marked).toBeGreaterThanOrEqual(many.length);
  });

  it("restoring a backup while a removal is still pending says the attachment was left out, and gives the deleted file to nobody", async () => {
    const file = newName();
    put(file);
    const id = await note("Backed up", `[doc](/api/media/${file})`);
    await seedUpload(file, ws, author.id, id);
    current = author;
    const zip = Buffer.from(await (await app.request("/api/backup/full.zip")).arrayBuffer());
    const spy = vi.spyOn(mediaFiles(), "remove").mockRejectedValue(new Error("disk says no"));
    await trashNode(author, ws, id);
    await purgeDeleted(author, ws, id, { expected: null });
    await awaitMediaRemovals();

    const into = await makeSpace(ws, `Restore ${randomUUID().slice(0, 6)}`, [{ id: author.id, permission: "edit" }]);
    current = author;
    const up = await app.request("/api/backup/restore/upload", { method: "POST", headers: { "content-type": "application/zip" }, body: new Uint8Array(zip) });
    expect(up.status, await up.clone().text()).toBe(200);
    const res = await applyAndWait(app, ((await up.json()) as { upload_id: string }).upload_id, into, "empty");
    expect(res.status, await res.clone().text()).toBe(200);

    expect(((await res.json()) as { skipped: { attachments_not_yours: number } }).skipped.attachments_not_yours).toBe(1);
    for (const who of [teammate, author, null]) expect(await reads(who, file), who?.name ?? "visitor").toBe(404);
    spy.mockRestore();
  });
});
