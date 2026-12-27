// Filling in the hash of media files catalogued before migration 344 (attachment-replication proposal §11 batch 1): the migration
// copies the upload and import records into the catalog but does not read the media directory, so those rows start with no sha256.
// This pass reads each such file once, in the background after boot, and writes its hash and size — and that this node holds it —
// once. It is safe to stop at any point: each file is its own statement, a row is only filled while its sha256 is still null, and the
// next boot carries on with the rows that are left. A catalogued file whose bytes are not here, or cannot be read (gone while it was
// being read, a disk error), stays without a hash and is counted; the pass goes on with the next file, so one bad file never keeps the
// files after it from being hashed.

import { sql } from "kysely";
import { withTransaction } from "../db.js";
import { db } from "../dbKysely.js";
import { BEING_REMOVED, hashing, type StoredBytes } from "./mediaCatalog.js";
import { mediaFiles } from "./mediaFiles.js";

type HashBackfillResult = {
  /** Rows given a hash in this run. */
  hashed: number;
  /** Catalogued files whose bytes this node does not have. */
  missing: number;
  /** Catalogued files whose bytes could not be read (tried again at the next boot). */
  unreadable: number;
  /** Bytes read. */
  bytesRead: number;
};

const BATCH = 50;

/** The hash and size of the stored file `filename`, read as a stream (a video may be 500 MB); null when it is not here. */
async function hashStoredFile(filename: string): Promise<StoredBytes | null> {
  const files = mediaFiles();
  const info = await files.info(filename);
  if (!info) return null;
  const hash = hashing();
  if (info.size > 0) {
    const reader = files.open(filename).getReader();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        hash.add(value);
      }
    } finally {
      reader.releaseLock();
    }
  }
  return hash.done();
}

/** Hash every catalogued file that has no hash yet. `stop()` is asked between files (the server's shutdown). */
export async function backfillMediaHashes(opts: { stop?: () => boolean } = {}): Promise<HashBackfillResult> {
  const result: HashBackfillResult = { hashed: 0, missing: 0, unreadable: 0, bytesRead: 0 };
  // Files found missing or unreadable in this run are not asked again, so a run ends.
  const skipped: string[] = [];
  for (;;) {
    // a removal mark is not a file to hash, and hashing would record this node as holding it
    let pending = db.selectFrom("media_files").select(["workspace_id", "filename"]).where("sha256", "is", null).where("uploader_actor_id", "!=", BEING_REMOVED);
    if (skipped.length > 0) pending = pending.where("filename", "not in", skipped);
    const rows = await pending.orderBy("created_at").orderBy("filename").limit(BATCH).execute();
    if (rows.length === 0) return result;
    for (const row of rows) {
      if (opts.stop?.()) return result;
      let bytes: StoredBytes | null;
      try {
        bytes = await hashStoredFile(row.filename);
      } catch {
        skipped.push(row.filename); result.unreadable++; continue;
      }
      if (!bytes) { skipped.push(row.filename); result.missing++; continue; }
      result.bytesRead += bytes.sizeBytes;
      // the hash and "held here" together: a stop between them would leave a hashed row this node never marks as held
      const filled = await withTransaction(async () => {
        const updated = await db.updateTable("media_files")
          .set({ sha256: bytes.sha256, size_bytes: String(bytes.sizeBytes) })
          .where("workspace_id", "=", row.workspace_id).where("filename", "=", row.filename).where("sha256", "is", null)
          .executeTakeFirst();
        if (Number(updated.numUpdatedRows) === 0) return false;
        await db.insertInto("media_held").values({ workspace_id: row.workspace_id, filename: row.filename, held_at: sql`now()` })
          .onConflict((c) => c.doNothing()).execute();
        return true;
      });
      if (filled) result.hashed++;
    }
  }
}
