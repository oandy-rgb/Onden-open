// Test seeds and reads of the media catalog (migration 344), in place of the media_uploads rows tests used to write by hand.
import { q } from "../../db.js";
import { mediaUpload } from "../../services/mediaOwners.js";

/** Catalog `filename` as an upload by `uploader` (no bytes, no hash: like a file from before 344), claimed by `nodeId` when given. */
export async function seedUpload(filename: string, workspaceId: string, uploader: string, nodeId?: string | null): Promise<void> {
  const ext = (/\.[A-Za-z0-9]+$/.exec(filename)?.[0] ?? ".bin").toLowerCase();
  if (filename.startsWith("ink-")) {
    await q(`INSERT INTO generated_media (filename, workspace_id, uploader_actor_id, node_id) VALUES ($1, $2, $3, $4)`, [filename, workspaceId, uploader, nodeId]);
    return;
  }
  await q(`INSERT INTO media_files (filename, workspace_id, uploader_actor_id, extension, origin) VALUES ($1, $2, $3, $4, 'upload')`,
    [filename, workspaceId, uploader, ext]);
  if (nodeId) await q(`INSERT INTO media_claims (workspace_id, filename, node_id) VALUES ($1, $2, $3)`, [workspaceId, filename, nodeId]);
}

/** Whether an upload (or generated page) record names `filename`, in any workspace. */
export async function uploadRecorded(filename: string): Promise<boolean> {
  const r = await q(`SELECT 1 FROM media_files WHERE filename = $1 AND origin IN ('upload', 'restore')
                     UNION ALL SELECT 1 FROM generated_media WHERE filename = $1`, [filename]);
  return r.rows.length > 0;
}

/** The note that owns the upload `filename` now (services/mediaOwners.ts mediaUpload); null when none does, undefined when it is
 *  not an upload. */
export async function uploadOwner(filename: string): Promise<string | null | undefined> {
  const ws = (await q<{ workspace_id: string }>(
    `SELECT workspace_id::text FROM media_files WHERE filename = $1 UNION ALL SELECT workspace_id::text FROM generated_media WHERE filename = $1`,
    [filename])).rows[0]?.workspace_id;
  if (!ws) return undefined;
  return (await mediaUpload(ws, filename))?.nodeId;
}

/** How many upload records there are (all workspaces, or the uploads of `uploader`). */
export async function uploadCount(uploader?: string): Promise<number> {
  const r = await q<{ n: string }>(
    `SELECT count(*)::text AS n FROM media_files WHERE origin IN ('upload', 'restore') AND ($1::text IS NULL OR uploader_actor_id = $1)`,
    [uploader ?? null]);
  return Number(r.rows[0]!.n);
}

/** The record of the upload `filename`: its owner now and whether a permanent delete released it; [] when it is not recorded. */
export async function uploadRows(filename: string): Promise<Array<{ node_id: string | null; released: boolean }>> {
  const r = await q<{ released: boolean }>(`SELECT released_at IS NOT NULL AS released FROM media_files WHERE filename = $1
                                            UNION ALL SELECT false AS released FROM generated_media WHERE filename = $1`, [filename]);
  return Promise.all(r.rows.map(async (row) => ({ node_id: (await uploadOwner(filename)) ?? null, released: row.released })));
}
