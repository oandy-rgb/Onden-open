// Storing a media file: the one path from received bytes to a served
// `/api/media/<id>` (the address grammar is @onden/markdown mediaRefs.ts).
// The upload route (routes/media.ts) and the vault image import
// (modules/importers/shared/images.ts) both store through `storeMedia`, so a file is
// validated, sanitised, written and recorded the same way whichever door it
// came in by. Reading a file back is services/mediaAccess.ts (canReadMedia);
// where files live and what may be stored is services/mediaStore.ts.

import { sha256Hex } from "../utils.js";
import type { Readable } from "node:stream";
import { mediaUrl } from "@onden/markdown";
import { sql } from "kysely";
import { q, withTransaction } from "../db.js";
import { db } from "../dbKysely.js";
import { log } from "../logger.js";
import { afterCommit } from "../spine/txHooks.js";
import { startAfterRequest } from "../backgroundJobs.js";
import { onBeforePoolEnd } from "../dbClose.js";
import { withEventTransaction } from "../spine/eventTransaction.js";
import type { ActorCtx } from "../types.js";
import { canReadMedia } from "./mediaAccess.js";
import { mediaOwnerSpace } from "./mediaOwners.js";
import { GENERATED_MEDIA_PREFIX, MIME, capFor, opaqueMediaName, storedCapFor } from "./mediaStore.js";
import { mediaFiles } from "./mediaFiles.js";
import {
  BEING_REMOVED, beingRemoved, hashing, markedRemovals, namedByARecord, recordMediaFile, storedBytesOf, type StoredBytes,
} from "./mediaCatalog.js";
import { imageCodec } from "./imageCodec.js";
import { deviceKind } from "./deviceKind.js";
import { sanitizeSvg, hasXmlDeclarations } from "./svgSanitize.js";

/** Why a file was not stored. unsupported: the extension is not on the
 *  allowlist (mediaStore.MIME); too_large: over capFor(ext); unreadable:
 *  empty, or the bytes are not the format the extension names. */
export type MediaRefusal = "unsupported" | "too_large" | "unreadable";

export type StoredMedia = {
  /** The media id, `<32 hex>.<ext>`. */
  filename: string;
  /** Where the file is served: `/api/media/<filename>`. */
  url: string;
  /** An import of bytes this actor already imported: the earlier file's
   *  address is handed back instead of a new one. */
  reused: boolean;
};

export type StoreMediaResult = ({ ok: true } & StoredMedia) | { ok: false; reason: MediaRefusal };

/**
 * Validate `bytes` as a file of type `ext` (".png", ".pdf", … any case),
 * store it under a new opaque id and record who stored it.
 *
 * Validation, the same for every origin: the extension must be on the
 * allowlist and the bytes within its cap, both as received and as they will be
 * stored (cleaning an SVG or re-encoding an image can make it longer); an SVG is sanitised; images, PDFs
 * and office documents must be what their extension says (decoded by sharp /
 * file signature) — except an upload to a re-encoded raster extension
 * (.jpg/.jpeg/.png/.webp/.avif), which may be any raster image sharp decodes;
 * an .ico must carry the icon header. Audio, video, .ico, .eml and .txt are
 * stored as given — they are
 * served with their allowlisted type and `nosniff`. A refused file returns
 * `{ ok: false, reason }`; disk and DB errors propagate. On a server a new file
 * that would leave the storage less than its margin throws MediaStorageFull
 * (nothing kept; writeNewMedia).
 *
 * The bytes go through services/mediaFiles.ts (all-or-nothing and durable
 * before it returns: on disk a temporary sibling is synced and renamed into
 * place, so a reader never sees a partial file). Then the store is recorded
 * in the media catalog (mediaCatalog.ts recordMediaFile: name, hash and size
 * of the bytes as stored, who, the target space):
 *  - origin "upload": raster images are re-encoded to WebP (max 2400px wide; the browser app's
 *    codec writes JPEG/PNG where its canvas cannot write WebP, and the id carries the extension written);
 *    the uploader alone may preview the file until a note claims it
 *    (canReadMedia, mediaOwners.ts). The catalog row is file bookkeeping, not
 *    domain state: no event, in a transaction of its own.
 *  - origin "import": bytes are kept and catalogued; imported_media indexes them by
 *    workspace, actor, sanitised content and extension. The same bytes again
 *    reuse the earlier file while `actor` can still read it and the note
 *    that owns it (mediaOwners.mediaOwnerSpace) is in `spaceId`, the space
 *    the import's notes land in, or no note owns it yet (a missing or
 *    damaged copy is rewritten from these bytes); otherwise a new id is
 *    minted. The owning note decides who reads a file, so a copy owned in
 *    another space would hide the image from the new note's readers (D107).
 *    Lookup and write run under the workspace event lock.
 *
 * Authorisation is the caller's: both callers require that `actor` may write
 * in some space (routes/media.ts per upload, prepareImportedImages per batch).
 * A DB failure after the write can leave an unreferenced file; it is not
 * deleted, since after an uncertain COMMIT it may belong to a retry.
 */
export async function storeMedia(
  bytes: Buffer,
  ext: string,
  options: {
    actor: ActorCtx; workspaceId: string; origin: "upload" | "import";
    /** The space the file is for: an upload's target space (checked by the
     *  caller), the space an import's notes land in. Recorded in the catalog.
     *  Import: null is unknown, so a copy some note already owns is never
     *  reused. */
    spaceId?: string | null;
    /** A restore putting a file back: it is not held to the room an upload leaves free (writeNewMedia). */
    restoring?: true;
  },
): Promise<StoreMediaResult> {
  const checked = await validateMedia(bytes, ext.toLowerCase(), options.origin, capFor(ext.toLowerCase()));
  if (!checked.ok) return checked;
  const { actor, workspaceId } = options;

  if (options.origin === "upload") {
    const optimized = OPTIMIZE_EXTS.has(checked.ext) ? await imageCodec().reencode(checked.bytes, UPLOAD_MAX_WIDTH) : null;
    if (optimized && optimized.bytes.length > capFor(optimized.ext)) return { ok: false, reason: "too_large" };
    const filename = opaqueMediaName(optimized?.ext ?? checked.ext);
    const stored = optimized?.bytes ?? checked.bytes;
    await writeNewMedia(filename, stored);
    await withTransaction(() => recordMediaFile({
      workspaceId, filename, bytes: storedBytesOf(stored), uploader: actor.id, origin: "upload", spaceId: options.spaceId,
    }));
    return { ok: true, filename, url: mediaUrl(filename), reused: false };
  }

  const hash = sha256Hex(checked.bytes);
  return withEventTransaction(workspaceId, async () => {
    const params = [workspaceId, actor.id, hash, checked.ext];
    const existing = (await q<{ filename: string }>(`SELECT filename FROM imported_media
      WHERE workspace_id=$1 AND actor_id=$2 AND content_hash=$3 AND extension=$4`, params)).rows[0];
    const ownerSpace = existing ? await mediaOwnerSpace(workspaceId, existing.filename) : undefined;
    const sameSpace = ownerSpace === undefined || (ownerSpace !== null && ownerSpace === options.spaceId);
    if (existing && sameSpace && await canReadMedia(actor, existing.filename, workspaceId)) {
      let previous: Buffer | null;
      previous = await mediaFiles().read(existing.filename);
      // Recover missing/damaged bytes from the exact same sanitized content.
      // No fallback to an arbitrary file with the same original basename.
      if (!previous?.equals(checked.bytes)) await mediaFiles().write(existing.filename, checked.bytes);
      await recordMediaFile({ workspaceId, filename: existing.filename, bytes: storedBytesOf(checked.bytes), uploader: actor.id, origin: "import", spaceId: options.spaceId });
      return { ok: true as const, filename: existing.filename, url: mediaUrl(existing.filename), reused: true };
    }
    const filename = opaqueMediaName(checked.ext);
      await writeNewMedia(filename, checked.bytes, options.restoring);
      await recordMediaFile({ workspaceId, filename, bytes: storedBytesOf(checked.bytes), uploader: actor.id, origin: "import", spaceId: options.spaceId });
    await q(`INSERT INTO imported_media(workspace_id,actor_id,content_hash,extension,filename)
      VALUES($1,$2,$3,$4,$5) ON CONFLICT(workspace_id,actor_id,content_hash,extension)
      DO UPDATE SET filename=EXCLUDED.filename`, [...params, filename]);
    return { ok: true as const, filename, url: mediaUrl(filename), reused: false };
  });
}

/** Write a new file of storeMedia's. On a server it leaves the storage its margin for the database and everything else
 *  (MediaFiles.assertRoom; checked before the write, so writes at the same moment can pass it together). Not on one's own
 *  computer, whose room is its person's, and not for a restore, which asked for its room before it wrote anything
 *  (backupRestore.ts) and would be taken back whole by a refusal near its end. */
async function writeNewMedia(filename: string, bytes: Buffer, restoring?: true): Promise<void> {
  if (!restoring && deviceKind() === null) await mediaFiles().assertRoom(bytes.length);
  await mediaFiles().write(filename, bytes);
}

/**
 * Store a file the server made itself under a name it chose (a published
 * handwriting page, modules/website/publishing/handwritingPages.ts): recorded
 * as `ownerNodeId`'s generated file (generated_media: not catalogued, never
 * carried, attachment-replication proposal §2.2), so the media rule (mediaAccess.canReadMedia)
 * asks that note. The name is the content's, so a
 * file already there is the same file: `render` (which may be expensive) runs
 * only when it is absent, before the workspace event lock is taken (unless the
 * caller already holds it), and the write is atomic. The bytes are trusted — not
 * sniffed or sanitised like an upload's — so only server code may call this,
 * never with client bytes. Idempotent: the same name again changes nothing; a
 * file marked for removal is taken back. Joins the caller's transaction for the
 * row; the file is written at once.
 */
export async function storeGeneratedMedia(file: {
  workspaceId: string; filename: string; render: () => string; ownerNodeId: string; uploaderActorId: string;
}): Promise<void> {
  const draw = () => Buffer.from(file.render(), "utf8");
  const drawn = await mediaFiles().info(file.filename) ? null : draw();
  // The look at the file and its record are one step against a pending removal (removeMediaFiles).
  await withEventTransaction(file.workspaceId, async () => {
    // Drawn here only if the file was removed after the look above.
    if (!await mediaFiles().info(file.filename)) await mediaFiles().write(file.filename, drawn ?? draw());
    const record = { uploader_actor_id: file.uploaderActorId, node_id: file.ownerNodeId };
    await db.insertInto("generated_media").values({ filename: file.filename, workspace_id: file.workspaceId, ...record })
      .onConflict((oc) => oc.column("filename").doUpdateSet(record).where("generated_media.uploader_actor_id", "=", BEING_REMOVED))
      .execute();
  });
}

// ── Removal ──────────────────────────────────────────────────────────────
// A file is deleted after the transaction that decided it (a rollback must not
// lose a file its note still has), and the disk may refuse. So "being removed"
// is recorded (mediaCatalog.BEING_REMOVED), not inferred from a missing record,
// which means "a file from before uploads were recorded" and is readable
// (mediaAccess.canReadMedia).

/**
 * Delete stored files. In the caller's transaction their catalog, import and
 * generated records go and a removal mark takes their place; after the commit
 * the bytes go, then the mark. A file the disk refuses stays marked, so nobody
 * reads it, and finishPendingMediaRemovals asks again. Another workspace of
 * this node may hold the same file (a backup restored here): the bytes stay for
 * it. The caller has decided nothing references them (purgedContent.ts after a
 * purge; handwritingPages.ts for a page a newer publish replaced). The one
 * removal of media, so no path forgets the record but keeps the bytes. Calling
 * it again for a marked file is the retry.
 */
export async function removeMediaFiles(workspaceId: string, files: readonly string[]): Promise<void> {
  if (files.length === 0) return;
  // The names travel as one array: a note can hold more files than a statement has parameters.
  const named = sql<string>`ANY(${files}::text[])`;
  // the catalog row (its claims and holding go with it), the import index and a generated page's row
  await db.deleteFrom("media_files").where("workspace_id", "=", workspaceId).where("filename", "=", named).execute();
  await db.deleteFrom("imported_media").where("workspace_id", "=", workspaceId).where("filename", "=", named).execute();
  await db.deleteFrom("generated_media").where("workspace_id", "=", workspaceId).where("filename", "=", named).execute();
  await sql`INSERT INTO media_files (workspace_id, filename, extension, uploader_actor_id, origin, released_at)
    SELECT ${workspaceId}, name, coalesce(lower(substring(name from '(\\.[A-Za-z0-9]+)$')), '.bin'), ${BEING_REMOVED}, 'upload', now()
      FROM unnest(${files}::text[]) AS name WHERE NOT starts_with(name, ${GENERATED_MEDIA_PREFIX})`.execute(db);
  // A generated page is never catalogued: its mark is a generated row with no note. That table has one row per name for
  // all workspaces, and this one's went above, so a row still there is another workspace's (a note here only pasted its
  // address): it is left as it is.
  await sql`INSERT INTO generated_media (filename, workspace_id, uploader_actor_id, node_id)
    SELECT name, ${workspaceId}, ${BEING_REMOVED}, NULL FROM unnest(${files}::text[]) AS name WHERE starts_with(name, ${GENERATED_MEDIA_PREFIX})
    ON CONFLICT (filename) DO NOTHING`.execute(db);
  // Each file under the workspace event lock, which a write that makes a marked file again holds too
  // (storeGeneratedMedia): a file made again is no longer marked and stays.
  const unlink = (file: string) => withEventTransaction(workspaceId, async () => {
    if (!await beingRemoved(workspaceId, file)) return;
    // The store names a file once for all workspaces: bytes a record that is no mark names are kept.
    if (!await namedByARecord(file)) await mediaFiles().remove(file);
    await db.deleteFrom("media_files").where("workspace_id", "=", workspaceId).where("filename", "=", file).where("uploader_actor_id", "=", BEING_REMOVED).execute();
    await db.deleteFrom("generated_media").where("workspace_id", "=", workspaceId).where("filename", "=", file).where("uploader_actor_id", "=", BEING_REMOVED).execute();
  }).catch((error: Error) => log.warn("media", `could not remove media file ${file}: ${error.message}`));
  afterCommit(() => startAfterRequest(() => track((async () => { for (const file of files) await unlink(file); })())));
}

/** Ask again for every removal still marked, in any workspace (a refused unlink,
 *  or a process that stopped between the commit and the removal). Run at start
 *  and now and then. */
export async function finishPendingMediaRemovals(): Promise<void> {
  const marked = await markedRemovals();
  for (const { workspace_id: workspaceId, filename } of marked) {
    await withEventTransaction(workspaceId, async () => {
      if (await beingRemoved(workspaceId, filename)) await removeMediaFiles(workspaceId, [filename]);
    });
  }
}

const removals = new Set<Promise<void>>();
function track(run: Promise<void>): Promise<void> {
  removals.add(run);
  return run.finally(() => removals.delete(run));
}
/** Resolves once no removal started by a commit is running: what a test that
 *  looks at the disk after a response waits for, and closing the database. */
export async function awaitMediaRemovals(): Promise<void> {
  while (removals.size > 0) await Promise.allSettled([...removals]);
}
onBeforePoolEnd("media-removals", { pending: () => removals.size, drain: awaitMediaRemovals });

// Raster formats an upload re-encodes to WebP. GIF keeps its bytes (animation).
/** An upload is scaled down to this width (never enlarged). */
const UPLOAD_MAX_WIDTH = 2400;
const OPTIMIZE_EXTS = new Set([".jpg", ".jpeg", ".png", ".webp", ".avif"]);
// What sharp must decode an image extension as.
const IMAGE_FORMATS: Record<string, string> = {
  ".png": "png", ".jpg": "jpeg", ".jpeg": "jpeg", ".gif": "gif", ".webp": "webp", ".svg": "svg", ".avif": "heif",
};
// Signatures for the non-image formats we can recognise reliably.
const SIGNATURES: Record<string, string> = {
  ".pdf": "%PDF-",
  // Office Open XML is a ZIP container.
  ".docx": "PK\x03\x04", ".xlsx": "PK\x03\x04", ".pptx": "PK\x03\x04",
  // An icon directory (reserved 0, type 1). sharp cannot decode .ico, so the
  // header is all that is checked before it is stored as given.
  ".ico": "\x00\x00\x01\x00",
};

type Checked = { ok: true; bytes: Buffer; ext: string } | { ok: false; reason: MediaRefusal };

// Raster formats an upload to an OPTIMIZE_EXTS extension may really be: the
// bytes are re-encoded to WebP anyway, and a browser-saved PNG named foo.jpg
// is common. HEIF must be AV1 (AVIF) — the bundled decoder has no HEVC.
const RASTER_FORMATS = new Set(["jpeg", "png", "webp", "gif", "tiff", "heif"]);

/** `max`: the most bytes, received and as they are to be stored (capFor; storedCapFor for a file out of a backup). */
async function validateMedia(raw: Buffer, ext: string, origin: "upload" | "import", max: number): Promise<Checked> {
  if (!MIME[ext]) return { ok: false, reason: "unsupported" };
  if (raw.length > max) return { ok: false, reason: "too_large" };
  if (raw.length === 0) return { ok: false, reason: "unreadable" };
  // An SVG is served as image/svg+xml, an active document: inline <script>,
  // on* handlers, <foreignObject> HTML, SMIL retargeting or external refs
  // would be stored XSS. Sanitise (svgSanitize.ts) before anything else.
  // A DOCTYPE / ENTITY declaration lets markup hide in an entity that a regex
  // sanitiser never sees; no drawing needs one, so refuse the file outright.
  if (ext === ".svg" && hasXmlDeclarations(raw.toString("utf8"))) return { ok: false, reason: "unreadable" };
  const bytes = ext === ".svg" ? Buffer.from(sanitizeSvg(raw.toString("utf8")), "utf8") : raw;
  if (bytes.length > max) return { ok: false, reason: "too_large" };
  const format = IMAGE_FORMATS[ext];
  if (format) {
    try {
      const metadata = await imageCodec().inspect(bytes);
      // An upload that will be re-encoded may be any raster format; everything
      // stored as given (import, .gif, .svg) must be the format it is named.
      const lenient = origin === "upload" && OPTIMIZE_EXTS.has(ext);
      const formatOk = lenient ? RASTER_FORMATS.has(metadata.format ?? "") : metadata.format === format;
      const av1 = metadata.format !== "heif" || metadata.compression === "av1";
      if (!formatOk || !av1) {
        return { ok: false, reason: "unreadable" };
      }
    } catch {
      return { ok: false, reason: "unreadable" }; // decoder rejection of in-memory input only
    }
  }
  const signature = SIGNATURES[ext];
  if (signature && bytes.subarray(0, signature.length).toString("latin1") !== signature) {
    return { ok: false, reason: "unreadable" };
  }
  return { ok: true, bytes, ext };
}

/**
 * Put a file from a backup back under its own media id (services/
 * backupRestore.ts): the restored notes still reference `/api/media/<id>`.
 * A file already at that id is kept as it is ("exists"; ids are random, so
 * the same id is the same upload). Otherwise the bytes are checked as an
 * import's are (validateMedia: allowlist, cap, SVG sanitised, images decoded,
 * signatures; the cap is storedCapFor, so what this server stored comes back) and written atomically ("written"); a refusal names why.
 * Images (at most 50 MB) are checked in memory; other kinds — up to a 500 MB
 * video — are streamed to the temporary file and only their signature read,
 * so a large attachment never sits in memory; its hash is taken as it streams
 * past. No database row is written: the caller records a "written" file with
 * mediaCatalog.recordMediaFile (the returned `bytes`) in its own transaction,
 * and unlinks "written" files if that transaction fails.
 */
type RestoredMedia = { kind: "written"; bytes: StoredBytes } | { kind: "exists" } | { kind: "refused"; reason: MediaRefusal };
export async function restoreMediaFile(
  filename: string, source: { stream: Readable; size: number },
): Promise<RestoredMedia> {
  const ext = (/\.[^.]+$/.exec(filename)?.[0] ?? "").toLowerCase();
  if (!MIME[ext]) { source.stream.destroy(); return { kind: "refused", reason: "unsupported" }; }
  if (source.size > storedCapFor(ext)) { source.stream.destroy(); return { kind: "refused", reason: "too_large" }; }
  const files = mediaFiles();
  if (await files.info(filename)) {
    source.stream.destroy();
    return { kind: "exists" };
  }
  if (IMAGE_FORMATS[ext]) {
    const chunks: Buffer[] = [];
    for await (const chunk of source.stream) chunks.push(chunk as Buffer);
    const checked = await validateMedia(Buffer.concat(chunks), ext, "import", storedCapFor(ext));
    if (!checked.ok) return { kind: "refused", reason: checked.reason };
    return await files.writeIfAbsent(filename, checked.bytes) ? { kind: "written", bytes: storedBytesOf(checked.bytes) } : { kind: "exists" };
  }
  // Streamed through the check, never held whole: the storage keeps nothing if the stream is refused part-way
  // (too long) or at its end (empty, wrong signature).
  const signature = SIGNATURES[ext];
  const refused = new Error("refused");
  let reason: MediaRefusal = "unreadable";
  const hash = hashing();
  async function* checkedChunks(): AsyncGenerator<Uint8Array> {
    let head = Buffer.alloc(0);
    let written = 0;
    for await (const chunk of source.stream) {
      const bytes = chunk as Buffer;
      if (signature && head.length < signature.length) head = Buffer.concat([head, bytes.subarray(0, signature.length - head.length)]);
      written += bytes.length;
      if (written > capFor(ext)) { reason = "too_large"; throw refused; }
      hash.add(bytes);
      yield bytes;
    }
    if (written === 0 || (signature && head.toString("latin1") !== signature)) throw refused;
  }
  try {
    if (await files.writeIfAbsent(filename, checkedChunks())) return { kind: "written", bytes: hash.done() };
    source.stream.destroy();
    return { kind: "exists" };
  } catch (error) {
    if (error === refused) return { kind: "refused", reason };
    throw error;
  }
}
