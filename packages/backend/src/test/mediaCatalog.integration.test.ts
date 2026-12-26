// The media catalog, batch 1 of docs/architecture/proposals/attachment-replication-2026-12-13.md (§2.2, §2.3, §6.1, §11):
//   * migration 344 moves every media_uploads row into the catalog — an upload with its claim, a generated handwriting page into
//     generated_media — and catalogues each imported file; nothing it said is lost;
//   * an upload and an import are catalogued with the hash and size of the bytes as stored, the target space, and as held here;
//   * who owns an upload is computed: deleting the claiming note for good rewrites no claim;
//   * the background pass gives a file from before 344 its hash; stopped part-way and run again, the result is the same;
//   * "still referenced" keeps a file another note's published page shows, and lets a leaving note's page go;
//   * the orphan report lists what nothing names and deletes nothing.
// SAFETY: only runs against a *_test database; skips otherwise.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHash, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import { getWorkspaceId, pool, q, withTransaction } from "../db.js";
import { removeMediaFiles, storeMedia } from "../services/media.js";
import { recordMediaFile, storedBytesOf } from "../services/mediaCatalog.js";
import { mediaFiles, useMediaFiles } from "../services/mediaFiles.js";
import { claimUploadedMedia, mediaUpload } from "../services/mediaOwners.js";
import { forgetUnreferencedMedia } from "../services/purgedContent.js";
import { backfillMediaHashes } from "../services/mediaHashBackfill.js";
import { orphanMediaReport, mediaStillNamed } from "../services/contentReferences.js";
import { recordSnapshotMedia } from "../services/snapshotMedia.js";
import type { ActorCtx } from "../types.js";
import { persistActor } from "./helpers/persistActor.js";
import { isTestDatabase } from "./helpers/testDatabase.js";
import { seedQ } from "./helpers/seedQ.js";
import { registerShippedModules } from "./helpers/registerShippedModules.js";

registerShippedModules();

const sha = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const name = (ext: string) => `${randomBytes(16).toString("hex")}${ext}`;
const written: string[] = [];

describe.skipIf(!isTestDatabase())("the media catalog", () => {
  let ws: string;
  let space: string;
  let actor: ActorCtx = { id: "", name: "Cataloguer", type: "human", role: "editor" };
  const note = async (title: string, markdown = "", age = "0 seconds") => (await seedQ<{ id: string }>(
    `INSERT INTO content_nodes (workspace_id, source_type, node_type, title, slug, markdown, space_id, created_at)
     VALUES ($1, 'manual', 'content', $2, $2, $3, $4, now() - $5::interval) RETURNING id::text`,
    [ws, `${title} ${randomBytes(4).toString("hex")}`, markdown, space, age])).rows[0]!.id;

  beforeAll(async () => {
    ws = await getWorkspaceId();
    actor = await persistActor(ws, actor);
    space = (await q<{ id: string }>(`SELECT id::text FROM spaces WHERE workspace_id = $1 AND deleted_at IS NULL ORDER BY created_at LIMIT 1`, [ws])).rows[0]!.id;
  });
  afterAll(async () => { for (const file of written) await mediaFiles().remove(file); });

  it("migration 344 moves every upload record into the catalog and loses nothing", async () => {
    const migration = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../../db/migrations/344_media_catalog.sql"), "utf8");
    const claimer = await note("m304 claimer");
    const upload = name(".webp"), claimed = name(".pdf"), page = `ink-${randomBytes(32).toString("hex")}.svg`, orphanPage = `ink-${randomBytes(32).toString("hex")}.svg`;
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      // The tables as they were before 344, in a schema of their own that the migration's unqualified names reach first; workspaces,
      // content_nodes and imported_media are the real ones.
      await client.query("CREATE SCHEMA m344_check");
      await client.query("SET LOCAL search_path = m344_check, public");
      await client.query(`CREATE TABLE media_uploads (filename text PRIMARY KEY, workspace_id uuid NOT NULL, uploader_actor_id text NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now(), node_id uuid, released_at timestamptz)`);
      await client.query(`INSERT INTO media_uploads (filename, workspace_id, uploader_actor_id, node_id) VALUES
        ($1, $5, $6, NULL), ($2, $5, $6, $7), ($3, $5, $6, $7), ($4, $5, $6, NULL)`, [upload, claimed, page, orphanPage, ws, actor.id, claimer]);
      // the read-only preview written in the migration's header runs on a database that has not had it yet
      const [uploadsSql, importsSql] = migration.split("\n").filter((l) => l.startsWith("--   "))
        .map((l) => l.slice(5).replace(/\s+-- .*$/, "")).join("\n").split(";").map((q) => q.trim()).filter((q) => q.startsWith("SELECT"));
      const preview = (await client.query<{ uploads: string; generated_pages: string; unmovable_names: string }>(uploadsSql!)).rows[0]!;
      expect(preview).toMatchObject({ uploads: expect.anything(), unmovable_names: expect.anything() });
      expect([Number(preview.uploads), Number(preview.generated_pages), Number(preview.unmovable_names)]).toEqual([4, 2, 0]);
      expect((await client.query(importsSql!)).rows).toHaveLength(1);
      await client.query("SAVEPOINT movable");
      await client.query(migration);
      const files = (await client.query<{ filename: string; origin: string; extension: string; sha256: string | null; uploader_actor_id: string }>(
        `SELECT filename, origin, extension, sha256, uploader_actor_id FROM media_files WHERE filename = ANY($1::text[]) ORDER BY filename`,
        [[upload, claimed, page, orphanPage]])).rows;
      expect(files).toEqual([
        { filename: claimed, origin: "upload", extension: ".pdf", sha256: null, uploader_actor_id: actor.id },
        { filename: upload, origin: "upload", extension: ".webp", sha256: null, uploader_actor_id: actor.id },
      ].sort((a, b) => a.filename.localeCompare(b.filename)));
      expect((await client.query(`SELECT filename, node_id::text FROM media_claims WHERE filename = ANY($1::text[])`, [[upload, claimed]])).rows)
        .toEqual([{ filename: claimed, node_id: claimer }]);
      // a page whose note is gone for good (node_id NULL) keeps its record: still its publisher's alone, not "a file from before 090"
      expect((await client.query(`SELECT filename, node_id::text FROM generated_media WHERE filename = ANY($1::text[]) ORDER BY node_id NULLS LAST`, [[page, orphanPage]])).rows)
        .toEqual([{ filename: page, node_id: claimer }, { filename: orphanPage, node_id: null }]);
      expect((await client.query(`SELECT to_regclass('m344_check.media_uploads') AS t`)).rows[0]).toEqual({ t: null });
      // every imported file is catalogued as an import
      expect(Number((await client.query<{ n: string }>(
        `SELECT count(*)::text AS n FROM public.imported_media i WHERE NOT EXISTS (SELECT 1 FROM media_files f WHERE f.filename = i.filename)`)).rows[0]!.n)).toBe(0);

      // a name the catalog cannot hold: no row is deleted or rewritten, the whole table is kept under another name
      await client.query("ROLLBACK TO SAVEPOINT movable");
      await client.query(`INSERT INTO media_uploads (filename, workspace_id, uploader_actor_id) VALUES ('.odd name', $1, $2)`, [ws, actor.id]);
      const before = (await client.query(`SELECT * FROM media_uploads ORDER BY filename`)).rows;
      await client.query(migration);
      expect((await client.query(`SELECT * FROM media_uploads_unmoved ORDER BY filename`)).rows).toEqual(before);
      expect((await client.query(`SELECT to_regclass('m344_check.media_uploads') AS t`)).rows[0]).toEqual({ t: null });
      expect((await client.query(`SELECT 1 FROM media_files WHERE filename = '.odd name'`)).rows).toEqual([]);
    } finally {
      await client.query("ROLLBACK");
      client.release();
    }
  });

  it("an upload is catalogued with the hash of the bytes as stored, its space, and as held here", async () => {
    const png = await sharp({ create: { width: 6, height: 6, channels: 3, background: "#0a0" } }).png().toBuffer();
    const stored = await storeMedia(png, ".png", { actor, workspaceId: ws, origin: "upload", spaceId: space });
    expect(stored.ok).toBe(true);
    if (!stored.ok) return;
    written.push(stored.filename);
    const bytes = (await mediaFiles().read(stored.filename))!;
    const row = (await q<{ sha256: string; size_bytes: string; space_id: string; origin: string; held: boolean }>(
      `SELECT f.sha256, f.size_bytes::text, f.space_id::text, f.origin, EXISTS (SELECT 1 FROM media_held h WHERE h.filename = f.filename) AS held
         FROM media_files f WHERE f.filename = $1`, [stored.filename])).rows[0];
    // the re-encoded WebP, not the PNG that was sent
    expect(row).toEqual({ sha256: sha(bytes), size_bytes: String(bytes.length), space_id: space, origin: "upload", held: true });
    expect(sha(bytes)).not.toBe(sha(png));

    const imported = await storeMedia(Buffer.from("%PDF-1.4 catalogue me"), ".pdf", { actor, workspaceId: ws, origin: "import", spaceId: space });
    if (!imported.ok) throw new Error("import refused");
    written.push(imported.filename);
    expect((await q(`SELECT origin, sha256 FROM media_files WHERE filename = $1`, [imported.filename])).rows)
      .toEqual([{ origin: "import", sha256: sha(Buffer.from("%PDF-1.4 catalogue me")) }]);
  });

  it("a purge claims a kept upload for the oldest note referencing it then; a later reference in an older note takes nothing over", async () => {
    const file = name(".webp");
    await q(`INSERT INTO media_files (workspace_id, filename, extension, uploader_actor_id, origin) VALUES ($1, $2, '.webp', $3, 'upload')`, [ws, file, actor.id]);
    const first = await note("first", `![](/api/media/${file})`, "2 days");
    const older = await note("older", "", "3 days");
    const later = await note("later", `![](/api/media/${file})`, "1 day");
    await q(`INSERT INTO media_claims (workspace_id, filename, node_id) VALUES ($1, $2, $3)`, [ws, file, first]);
    expect((await mediaUpload(ws, file))?.nodeId).toBe(first);
    // the purge: the row goes, then the clean-up keeps the file (`later` names it) and claims it for `later`
    await seedQ(`DELETE FROM content_nodes WHERE id = $1`, [first]);
    expect(await mediaUpload(ws, file)).toEqual({ nodeId: null, uploader: actor.id });
    expect(await forgetUnreferencedMedia(ws, { mediaFiles: [file], ownedMedia: [{ file, spaceId: space }] }, [first], [])).toBe(0);
    expect((await q<{ node_id: string }>(`SELECT node_id::text FROM media_claims WHERE filename = $1 ORDER BY claim_order`, [file])).rows.map((r) => r.node_id))
      .toEqual([first, later]);
    expect((await mediaUpload(ws, file))?.nodeId).toBe(later);
    // refused: pasting the address into an older note afterwards does not hand it the file (nor that note's space)
    await seedQ(`UPDATE content_nodes SET markdown = $2 WHERE id = $1`, [older, `![](/api/media/${file})`]);
    await claimUploadedMedia(ws, older, `![](/api/media/${file})`);
    expect((await mediaUpload(ws, file))?.nodeId).toBe(later);
  });

  it("a purge that leaves no note referencing an upload releases it: its uploader's alone, and no later save claims it", async () => {
    const file = name(".webp");
    await q(`INSERT INTO media_files (workspace_id, filename, extension, uploader_actor_id, origin) VALUES ($1, $2, '.webp', $3, 'upload')`, [ws, file, actor.id]);
    const first = await note("only", `![](/api/media/${file})`);
    await q(`INSERT INTO media_claims (workspace_id, filename, node_id) VALUES ($1, $2, $3)`, [ws, file, first]);
    await seedQ(`DELETE FROM content_nodes WHERE id = $1`, [first]);
    // a rescue kept on a stamp could still name it; here a version blob does, so the file stays but no note owns it
    const version = `kept ![](/api/media/${file})`;
    await q(`INSERT INTO blobs (hash, content, size_bytes) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`, [sha(Buffer.from(version)), version, Buffer.byteLength(version)]);
    expect(await forgetUnreferencedMedia(ws, { mediaFiles: [file], ownedMedia: [{ file, spaceId: space }] }, [first], [])).toBe(0);
    expect(await mediaUpload(ws, file)).toEqual({ nodeId: null, uploader: actor.id });
    const next = await note("next", `![](/api/media/${file})`);
    await claimUploadedMedia(ws, next, `![](/api/media/${file})`);
    expect(await mediaUpload(ws, file)).toEqual({ nodeId: null, uploader: actor.id });
  });

  it("a file two workspaces of this node hold keeps its bytes until the last of them lets go", async () => {
    const other = (await q<{ id: string }>(`INSERT INTO workspaces (name, slug) VALUES ('Also holds it', $1) RETURNING id::text`, [`holds-${randomBytes(6).toString("hex")}`])).rows[0]!.id;
    try {
      const file = name(".pdf"), bytes = randomBytes(64);
      await mediaFiles().write(file, bytes);
      written.push(file);
      for (const workspaceId of [ws, other]) await recordMediaFile({ workspaceId, filename: file, bytes: storedBytesOf(bytes), uploader: actor.id, origin: "restore" });
      await withTransaction(() => removeMediaFiles(ws, [file]));
      await new Promise((done) => setTimeout(done, 50));
      expect(await mediaFiles().info(file)).not.toBeNull();
      await withTransaction(() => removeMediaFiles(other, [file]));
      await expect.poll(() => mediaFiles().info(file)).toBeNull();
    } finally {
      await q(`DELETE FROM workspaces WHERE id = $1`, [other]);
    }
  });

  it("the hash backfill reads each older file once; stopped part-way and run again it ends the same", async () => {
    const bodies = [randomBytes(300_000), randomBytes(1), Buffer.alloc(0), randomBytes(70_000)];
    const files = bodies.map((_, i) => name(i === 2 ? ".txt" : ".pdf"));
    const missing = name(".pdf");
    for (const [i, file] of files.entries()) { await mediaFiles().write(file, bodies[i]!); written.push(file); }
    // older than anything else in the test database, so these come first
    for (const [i, file] of [...files, missing].entries()) {
      await q(`INSERT INTO media_files (workspace_id, filename, extension, uploader_actor_id, origin, created_at)
               VALUES ($1, $2, $3, $4, 'upload', timestamptz '2000-01-01' + $5 * interval '1 second')`, [ws, file, file.slice(file.lastIndexOf(".")), actor.id, i]);
    }
    let asked = 0;
    const first = await backfillMediaHashes({ stop: () => asked++ >= 2 });
    expect(first.hashed).toBe(2);
    const second = await backfillMediaHashes();
    expect(second.hashed).toBeGreaterThanOrEqual(2);
    expect(second.missing).toBeGreaterThanOrEqual(1);
    const rows = (await q<{ filename: string; sha256: string | null; size_bytes: string | null; held: boolean }>(
      `SELECT f.filename, f.sha256, f.size_bytes::text, EXISTS (SELECT 1 FROM media_held h WHERE h.filename = f.filename) AS held
         FROM media_files f WHERE f.filename = ANY($1::text[])`, [[...files, missing]])).rows;
    const by = new Map(rows.map((r) => [r.filename, r]));
    for (const [i, file] of files.entries()) {
      expect(by.get(file)).toEqual({ filename: file, sha256: sha(bodies[i]!), size_bytes: String(bodies[i]!.length), held: true });
    }
    expect(by.get(missing)).toEqual({ filename: missing, sha256: null, size_bytes: null, held: false });
    // a third run has nothing of these left to do
    const before = rows.map((r) => r.sha256);
    await backfillMediaHashes();
    expect((await q<{ sha256: string | null }>(`SELECT sha256 FROM media_files WHERE filename = ANY($1::text[])`, [[...files, missing]])).rows.map((r) => r.sha256).sort())
      .toEqual(before.sort());
  });

  it("a file that cannot be read is counted and skipped: the files after it are still hashed", async () => {
    const bad = name(".pdf"), good = name(".pdf");
    for (const file of [bad, good]) { await mediaFiles().write(file, Buffer.from(`%PDF-1.4 ${file}`)); written.push(file); }
    // the bad one first, so a pass that stopped at it would never reach the good one
    for (const [i, file] of [bad, good].entries()) {
      await q(`INSERT INTO media_files (workspace_id, filename, extension, uploader_actor_id, origin, created_at)
               VALUES ($1, $2, '.pdf', $3, 'upload', timestamptz '1999-01-01' + $4 * interval '1 second')`, [ws, file, actor.id, i]);
    }
    const real = mediaFiles();
    useMediaFiles({ ...real, open: (file, range) => { if (file === bad) throw new Error("disk error"); return real.open(file, range); } });
    try {
      const result = await backfillMediaHashes();
      expect(result.unreadable).toBeGreaterThanOrEqual(1);
    } finally {
      useMediaFiles(real);
    }
    const rows = (await q<{ filename: string; sha256: string | null }>(`SELECT filename, sha256 FROM media_files WHERE filename = ANY($1::text[])`, [[bad, good]])).rows;
    expect(Object.fromEntries(rows.map((r) => [r.filename, r.sha256]))).toEqual({ [bad]: null, [good]: sha(Buffer.from(`%PDF-1.4 ${good}`)) });
    // readable again: the next pass hashes it
    await backfillMediaHashes();
    expect((await q<{ sha256: string | null }>(`SELECT sha256 FROM media_files WHERE filename = $1`, [bad])).rows[0]!.sha256).toBe(sha(Buffer.from(`%PDF-1.4 ${bad}`)));
  });

  it("the cost of the backfill: hashing a store of files, printed", async () => {
    const files: string[] = [];
    const sizes = [...Array.from({ length: 20 }, () => 1 << 20), 32 << 20];
    for (const size of sizes) {
      const file = name(".mp4");
      await mediaFiles().write(file, randomBytes(size));
      written.push(file); files.push(file);
      await q(`INSERT INTO media_files (workspace_id, filename, extension, uploader_actor_id, origin, created_at)
               VALUES ($1, $2, '.mp4', $3, 'upload', timestamptz '2000-01-02')`, [ws, file, actor.id]);
    }
    const started = performance.now();
    const result = await backfillMediaHashes();
    const ms = performance.now() - started;
    const mb = sizes.reduce((a, b) => a + b, 0) / (1 << 20);
    console.log(`[media-hash-backfill] ${result.hashed} file(s), ${mb} MiB read in ${ms.toFixed(0)} ms (${(mb / (ms / 1000)).toFixed(0)} MiB/s)`);
    expect(result.hashed).toBeGreaterThanOrEqual(sizes.length);
    expect(Number((await q<{ n: string }>(`SELECT count(*)::text AS n FROM media_files WHERE filename = ANY($1::text[]) AND sha256 IS NULL`, [files])).rows[0]!.n)).toBe(0);
  });

  it("a file another note's published page shows stays; one only a leaving note's page showed does not", async () => {
    const file = name(".webp");
    const leaving = await note("leaving", `![](/api/media/${file})`);
    const other = await note("other on the site");
    const snapshot = (await q<{ id: string }>(`INSERT INTO publish_snapshots (workspace_id, title, event_cursor, payload) VALUES ($1, 'site', 0, '{}'::jsonb) RETURNING id::text`, [ws])).rows[0]!.id;
    await recordSnapshotMedia(snapshot, { nodes: [{ id: leaving, markdown: `![](/api/media/${file})` }] });
    expect([...await mediaStillNamed(ws, [file], { notes: [leaving] })]).toEqual([]);
    await recordSnapshotMedia(snapshot, { nodes: [{ id: leaving, markdown: `![](/api/media/${file})` }, { id: other, markdown: `![](/api/media/${file})` }] });
    expect([...await mediaStillNamed(ws, [file], { notes: [leaving] })]).toEqual([file]);
    await q(`DELETE FROM publish_snapshots WHERE id = $1`, [snapshot]);
  });

  it("the orphan report lists what nothing names and deletes nothing", async () => {
    const lonely = name(".pdf"), used = name(".pdf"), stray = name(".pdf"), gone = name(".pdf");
    for (const file of [lonely, used, stray]) { await mediaFiles().write(file, Buffer.from(`%PDF-1.4 ${file}`)); written.push(file); }
    for (const file of [lonely, used, gone]) {
      await q(`INSERT INTO media_files (workspace_id, filename, extension, uploader_actor_id, origin) VALUES ($1, $2, '.pdf', $3, 'upload')`, [ws, file, actor.id]);
    }
    await note("uses it", `[pdf](/api/media/${used})`);
    const report = await orphanMediaReport();
    expect(report.unreferenced.map((r) => r.filename)).toContain(lonely);
    expect(report.unreferenced.map((r) => r.filename)).not.toContain(used);
    expect(report.uncatalogued).toContain(stray);
    expect(report.missing).toContainEqual({ workspaceId: ws, filename: gone });
    for (const file of [lonely, used, stray]) expect(await mediaFiles().info(file)).not.toBeNull();
    expect(Number((await q<{ n: string }>(`SELECT count(*)::text AS n FROM media_files WHERE filename = ANY($1::text[])`, [[lonely, used, gone]])).rows[0]!.n)).toBe(3);
  });
});
