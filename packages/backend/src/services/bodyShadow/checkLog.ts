// Batch 1: every row of the edit log, checked once against the versions it names (proposal §3.3 `edit_unsound`). A row whose parent or version is not
// held here (a version received without its parent) waits, and is checked if it arrives.
import { sql } from "kysely";
import { nextTurn } from "../../backgroundJobs.js";
import { db } from "../../dbKysely.js";
import { applyBodyEditOps, bodyEditOpsAreWellFormed, type BodyEditOp } from "../../spine/bodyEditOps.js";
import { sha256Hex } from "../../utils.js";
import { attempted } from "./attempt.js";

/** What one pass takes: at most this many rows, and no more than this much text, parents' and edits' (but always one row). One text is held at a time. */
const PASS = { rows: 500, bytes: 4_000_000 };

type Key = { workspace_id: string; note_id: string; version_key: string };

export async function checkEditLog(): Promise<void> {
  const waiting = (await sql<Key & { bytes: number }>`
    SELECT e.workspace_id, e.note_id, e.version_key, octet_length(pb.content) + octet_length(e.ops::text) AS bytes
      FROM note_body_edits e
      JOIN note_versions v ON v.note_id = e.note_id AND v.unit = 'body' AND v.version_key = e.version_key
      JOIN note_versions p ON p.note_id = e.note_id AND p.unit = 'body' AND p.version_key = e.parent_keys[1]
      JOIN blobs pb ON pb.hash = p.content_hash
     WHERE NOT EXISTS (SELECT 1 FROM body_shadow_edit_checks c WHERE c.note_id = e.note_id AND c.version_key = e.version_key AND c.outcome IS NOT NULL)
     LIMIT ${PASS.rows}`.execute(db)).rows;
  let bytes = 0;
  for (const [i, row] of waiting.entries()) {
    bytes += row.bytes;
    if (i > 0 && bytes > PASS.bytes) return;
    await checkRow(row);
    await nextTurn();
  }
}

async function checkRow({ workspace_id, note_id, version_key }: Key): Promise<void> {
  // from the edit itself: one deleted since it was listed takes no mark
  const taken = (await sql<{ attempts: number }>`
    INSERT INTO body_shadow_edit_checks AS c (workspace_id, note_id, version_key, attempts)
    SELECT ${workspace_id}::uuid, e.note_id, e.version_key, 1 FROM note_body_edits e WHERE e.note_id = ${note_id}::uuid AND e.version_key = ${version_key}
    ON CONFLICT (note_id, version_key) DO UPDATE SET attempts = c.attempts + 1 WHERE c.outcome IS NULL
    RETURNING attempts`.execute(db)).rows[0];
  if (!taken) return;
  const outcome = await attempted(taken.attempts, () => checkEdit(note_id, version_key), "error", { noteId: note_id });
  await sql`UPDATE body_shadow_edit_checks SET outcome = ${outcome} WHERE note_id = ${note_id}::uuid AND version_key = ${version_key}`.execute(db);
}

async function checkEdit(noteId: string, versionKey: string): Promise<"ok" | "not_exact" | "unfit" | "mismatch" | null> {
  const row = (await sql<{ lands: string; ops: BodyEditOp[]; parent_text: string; hash: string }>`
    SELECT e.lands, e.ops, pb.content AS parent_text, v.content_hash AS hash
      FROM note_body_edits e
      JOIN note_versions v ON v.note_id = e.note_id AND v.unit = 'body' AND v.version_key = e.version_key
      JOIN note_versions p ON p.note_id = e.note_id AND p.unit = 'body' AND p.version_key = e.parent_keys[1]
      JOIN blobs pb ON pb.hash = p.content_hash
     WHERE e.note_id = ${noteId}::uuid AND e.version_key = ${versionKey}`.execute(db)).rows[0];
  if (!row) return null; // a version it names went since it was listed: it waits
  // the column takes any jsonb: a row that is no list of edits is unfit
  const text = bodyEditOpsAreWellFormed(row.ops) ? applyBodyEditOps(row.parent_text, row.ops) : null;
  return text === null ? "unfit" : row.lands !== "exact" ? "not_exact" : sha256Hex(text) === row.hash ? "ok" : "mismatch";
}
