// Orphan-blob garbage collection (ER5.6 phase 2) — an operator's manual run.
//
// Deleting notes for good is services/nodeTrash.ts purgeDeleted, one note at a
// time from History, and nothing else hard-deletes a note
// (test/nodeLifecycleOwner.test.ts). The retention sweep that lived here
// (pruneSoftDeleted, purgeTrashed: every deleted note older than N days, each
// with a NODE_PURGED event that kept its title) is gone with the trash: a
// deleted note stays until someone deletes it for good, and nothing purges in
// bulk. A purge deletes the blobs only its notes used itself; this sweep only
// tidies blobs nothing references, from writes that never committed.
//
// What counts as referenced — for blobs, a big drawing's earlier values and media files alike — is
// services/contentReferences.ts, the one definition a permanent delete asks too. An unreferenced blob
// younger than BLOB_GC_GRACE stays: putBlob runs before the event that references it commits
// (services/blobs.ts). Media files are only REPORTED here (orphanMediaReport), never deleted: a note
// that names one may still be on its way from another device (attachment-replication proposal §6.3).

import { BLOB_GC_GRACE } from "../blobs.js";
import { sql } from "kysely";
import { db } from "../../dbKysely.js";
import { hashesOf } from "../inkChunks.js";
import { pool } from "../../db.js";
import { BLOB_REFERENCED_SQL, INK_MANIFEST_REFERENCED_SQL, orphanMediaReport, type OrphanMediaReport } from "../contentReferences.js";

/** Delete every blob nothing references and nobody put within
 *  BLOB_GC_GRACE. Idempotent. Returns how many went and their bytes. A drawing stored as chunks (inkChunks.ts) is
 *  swept the same way: its manifest when nothing names it, then the chunks no manifest of the note uses. Media files
 *  nothing references are listed in `media`, not deleted. */
export async function collectOrphanBlobs(): Promise<{
  blobs: number; blobBytesFreed: number; inkManifests: number; inkChunks: number; inkChunkBytesFreed: number; media: OrphanMediaReport;
}> {
  const orphanResult = await pool.query<{ freed_bytes: string; count: string }>(
    `WITH orphans AS (
       DELETE FROM blobs b
       WHERE b.created_at < now() - interval '${BLOB_GC_GRACE}'
         AND NOT ${BLOB_REFERENCED_SQL}
       RETURNING size_bytes
     )
     SELECT COUNT(*)::text AS count, COALESCE(SUM(size_bytes), 0)::text AS freed_bytes
       FROM orphans`,
  );
  // A drawing stored as chunks (inkChunks.ts): its manifest goes when nothing names the value, then the chunks of those notes
  // that no remaining manifest of the note uses.
  const goneManifests = await sql<{ node_id: string }>`
    DELETE FROM ink_manifests m
     WHERE m.created_at < now() - ${BLOB_GC_GRACE}::interval
       AND NOT ${sql.raw(INK_MANIFEST_REFERENCED_SQL)}
    RETURNING m.node_id`.execute(db);
  let inkChunks = 0, inkChunkBytesFreed = 0;
  for (const nodeId of new Set(goneManifests.rows.map((r) => r.node_id))) {
    // a manifest of the note, or of a version of it that waits for the rest of its chunks (migration 313), keeps the chunks it lists
    const live = [...await db.selectFrom("ink_manifests").select("chunks").where("node_id", "=", nodeId).execute(),
      ...await db.selectFrom("note_versions_waiting").select("chunks").where("note_id", "=", nodeId).execute()];
    const keep = [...new Set(live.flatMap((r) => hashesOf(r.chunks)))];
    const removed = await sql<{ size_bytes: number }>`
      DELETE FROM ink_chunks c WHERE c.node_id = ${nodeId} AND c.created_at < now() - ${BLOB_GC_GRACE}::interval AND c.hash <> ALL(${keep}::text[])
      RETURNING c.size_bytes`.execute(db);
    inkChunks += removed.rows.length;
    inkChunkBytesFreed += removed.rows.reduce((sum, r) => sum + Number(r.size_bytes), 0);
  }
  // Chunks that no manifest of their note (nor a waiting version's) lists at all, older than the grace: a received drawing's chunks whose manifest never came (a snapshot's history part
  // cut between its chunks and its manifest, then given up), or a save that died between its chunks and its manifest. The test is
  // the chunk's 32 bytes inside one of the note's manifests: a chunk is listed at a multiple of 32, and 32 random bytes are not found elsewhere by chance.
  const strays = await sql<{ size_bytes: number }>`
    DELETE FROM ink_chunks c WHERE c.created_at < now() - ${BLOB_GC_GRACE}::interval
       AND NOT EXISTS (SELECT 1 FROM ink_manifests m WHERE m.node_id = c.node_id AND position(decode(c.hash, 'hex') IN m.chunks) > 0)
       -- a drawing version received in a change bundle that waits for the rest of its chunks lists these too (migration 313): half of them here is no stray
       AND NOT EXISTS (SELECT 1 FROM note_versions_waiting w WHERE w.note_id = c.node_id AND position(decode(c.hash, 'hex') IN w.chunks) > 0)
    RETURNING c.size_bytes`.execute(db);
  inkChunks += strays.rows.length;
  inkChunkBytesFreed += strays.rows.reduce((sum, r) => sum + Number(r.size_bytes), 0);
  return {
    blobs: parseInt(orphanResult.rows[0]?.count ?? "0", 10),
    blobBytesFreed: parseInt(orphanResult.rows[0]?.freed_bytes ?? "0", 10),
    inkManifests: goneManifests.rows.length, inkChunks, inkChunkBytesFreed,
    media: await orphanMediaReport(),
  };
}
