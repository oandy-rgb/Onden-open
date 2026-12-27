// The media catalog (migration 344; docs/architecture/proposals/attachment-replication-2026-12-13.md §2.2): which stored files this
// workspace has, what their bytes are (sha-256, size) and who stored them. A file's NAME is its identity — every note, site and link
// says `/api/media/<name>` — and the hash only checks and de-duplicates bytes. The catalog is written once per file by the node that
// wrote the bytes, in the transaction that records them; a row is never changed (a file from before 344 gets its hash once, from the
// background pass in mediaHashBackfill.ts).
//
// Who writes a file (services/media.ts storeMedia and restoreMediaFile, the only callers of MediaFiles.write besides the generated
// pages; test/guards/mediaCatalog.guard.test.ts) records it here. Who owns it is mediaOwners.ts; whether anything still names
// it is contentReferences.ts.

import { sql } from "kysely";
import { sha256Hex, sha256HexStream } from "../utils.js";
import { db } from "../dbKysely.js";
import { isGeneratedMedia } from "./mediaStore.js";

/** The uploader of a record that marks a file being removed (media.ts removeMediaFiles): no actor's id. Such a record, in
 *  media_files (released) or generated_media (no note), gives the file to nobody, so no read or claim rule asks for it by
 *  name; it goes once the bytes are gone. */
export const BEING_REMOVED = "";

/** How a catalogued file came: an upload or a file a backup restore put back is owned by the first note that claims it
 *  (mediaOwners.ts); an import by its oldest referencing note (mediaAccess.ts). */
type MediaOrigin = "upload" | "import" | "restore";

/** The bytes as stored: what the catalog row says about them. */
export type StoredBytes = { sha256: string; sizeBytes: number };

type CatalogEntry = { origin: MediaOrigin; uploader: string; spaceId: string | null };

/** The hash and size of `bytes` (a buffer, or chunks as they stream past: `hashing()` below). */
export function storedBytesOf(bytes: Uint8Array): StoredBytes {
  return { sha256: sha256Hex(bytes), sizeBytes: bytes.length };
}

/** A running hash over a stream that is being written: feed every chunk, then `done()`. */
export function hashing(): { add(chunk: Uint8Array): void; done(): StoredBytes } {
  const hash = sha256HexStream();
  let size = 0;
  return {
    add(chunk) { hash.add(chunk); size += chunk.length; },
    done: () => ({ sha256: hash.done(), sizeBytes: size }),
  };
}

/** The hash and size of a whole stream. */
export async function hashStream(stream: AsyncIterable<Uint8Array>): Promise<StoredBytes> {
  const hash = hashing();
  for await (const chunk of stream) hash.add(chunk);
  return hash.done();
}

/**
 * Record a file whose bytes this node holds whole (MediaFiles.write resolved, or a restore brought the same bytes): its catalog row and
 * that this node holds it. Joins the caller's transaction. A name this workspace already catalogued keeps its row (names are random, so the same name is the same file:
 * an import that rewrote missing bytes, a restore of a file that is here).
 */
export async function recordMediaFile(file: {
  workspaceId: string; filename: string; bytes: StoredBytes; uploader: string; origin: MediaOrigin;
  /** The space it was uploaded into; null when not known. */
  spaceId?: string | null;
}): Promise<void> {
  // A restored backup names its files itself, and may carry a page the server drew: that one is never catalogued (the table refuses the
  // name). Its record has no note, so only the person who restored reads it until a publish draws it again.
  if (isGeneratedMedia(file.filename)) {
    await db.insertInto("generated_media").values({ filename: file.filename, workspace_id: file.workspaceId, node_id: null, uploader_actor_id: file.uploader })
      .onConflict((c) => c.doNothing()).execute();
    return;
  }
  const ext = (/\.[A-Za-z0-9]+$/.exec(file.filename)?.[0] ?? ".bin").toLowerCase();
  await db.insertInto("media_files").values({
    workspace_id: file.workspaceId, filename: file.filename, space_id: file.spaceId ?? null, sha256: file.bytes.sha256,
    size_bytes: String(file.bytes.sizeBytes), extension: ext, uploader_actor_id: file.uploader, origin: file.origin,
  }).onConflict((c) => c.doNothing()).execute();
  // held only when the row (new or already there) names these bytes
  await db.insertInto("media_held").columns(["workspace_id", "filename"])
    .expression(db.selectFrom("media_files").select(["workspace_id", "filename"])
      .where("workspace_id", "=", file.workspaceId).where("filename", "=", file.filename).where("sha256", "=", file.bytes.sha256))
    .onConflict((c) => c.doNothing()).execute();
}

/** The catalog row of `filename`, or null (a generated page, a file from before 090, another workspace's, or none). */
export async function catalogEntry(workspaceId: string, filename: string): Promise<CatalogEntry | null> {
  const row = await db.selectFrom("media_files").select(["origin", "uploader_actor_id", sql<string | null>`space_id::text`.as("space_id")])
    .where("workspace_id", "=", workspaceId).where("filename", "=", filename).executeTakeFirst();
  return row ? { origin: row.origin as MediaOrigin, uploader: row.uploader_actor_id, spaceId: row.space_id } : null;
}

/** The generated page `filename`: the note it belongs to (null: that note was deleted for good) and who published it; null when it is not one. */
export async function generatedMedia(workspaceId: string, filename: string): Promise<{ nodeId: string | null; uploader: string } | null> {
  const row = await db.selectFrom("generated_media").select(["node_id", "uploader_actor_id"])
    .where("workspace_id", "=", workspaceId).where("filename", "=", filename).executeTakeFirst();
  return row ? { nodeId: row.node_id, uploader: row.uploader_actor_id } : null;
}

/** The workspace's generated page files (handwritingPages.ts forgets those no stored snapshot names). */
export async function generatedMediaNames(workspaceId: string): Promise<string[]> {
  return (await db.selectFrom("generated_media").select("filename").where("workspace_id", "=", workspaceId).execute()).map((r) => r.filename);
}

/** Whether a record of another workspace (catalog, import index or generated page) names `filename`: the file store is shared by
 *  every workspace on a node, so such a file is that workspace's. */
export async function heldByAnotherWorkspace(workspaceId: string, filename: string): Promise<boolean> {
  return heldBy(filename, "!=", workspaceId);
}

/** Whether `filename` is another workspace's and not this one's: a record of another workspace names it and none of
 *  `workspaceId` does. Asked before any reference (mediaAccess.canReadMedia, mediaOwners.anonymousMediaOwners): a note
 *  here that names such a file's address gives its readers nothing, as a pasted address never does. */
export async function anotherWorkspacesFile(workspaceId: string, filename: string): Promise<boolean> {
  return (await heldBy(filename, "!=", workspaceId)) && !(await heldBy(filename, "=", workspaceId));
}

async function heldBy(filename: string, op: "=" | "!=", workspaceId: string): Promise<boolean> {
  const held = (table: "media_files" | "imported_media" | "generated_media") => db.selectFrom(table).select("filename")
    .where("filename", "=", filename).where("workspace_id", op, workspaceId).limit(1).executeTakeFirst();
  for (const table of ["media_files", "imported_media", "generated_media"] as const) if (await held(table)) return true;
  return false;
}

/** Whether `filename` is marked for removal here: deleted, its bytes maybe still there. */
export async function beingRemoved(workspaceId: string, filename: string): Promise<boolean> {
  for (const table of ["media_files", "generated_media"] as const) {
    if (await db.selectFrom(table).select("filename").where("workspace_id", "=", workspaceId).where("filename", "=", filename)
      .where("uploader_actor_id", "=", BEING_REMOVED).executeTakeFirst()) return true;
  }
  return false;
}

/** Every removal still marked, in any workspace. */
export async function markedRemovals(): Promise<Array<{ workspace_id: string; filename: string }>> {
  return db.selectFrom("media_files").select(["workspace_id", "filename"]).where("uploader_actor_id", "=", BEING_REMOVED)
    .unionAll(db.selectFrom("generated_media").select(["workspace_id", "filename"]).where("uploader_actor_id", "=", BEING_REMOVED))
    .execute();
}

/** Whether a record that is not a removal mark, of any workspace, names `filename`: its bytes are still someone's. */
export async function namedByARecord(filename: string): Promise<boolean> {
  if (await db.selectFrom("imported_media").select("filename").where("filename", "=", filename).limit(1).executeTakeFirst()) return true;
  for (const table of ["media_files", "generated_media"] as const) {
    if (await db.selectFrom(table).select("filename").where("filename", "=", filename)
      .where("uploader_actor_id", "!=", BEING_REMOVED).limit(1).executeTakeFirst()) return true;
  }
  return false;
}
