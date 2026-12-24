// Batch 1: every row of the edit log, checked once against the versions it names (proposal §3.3 `edit_unsound`). A row whose parent or version is not
// held here (a version received without its parent) waits, and is checked if it arrives.
import { sql } from "kysely";
import { db } from "../../dbKysely.js";
import { applyBodyEditOps, bodyEditOpsAreWellFormed, type BodyEditOp } from "../../spine/bodyEditOps.js";
import { sha256Hex } from "../../utils.js";

/** How many rows one pass takes: each reads one text. */
const PER_PASS = 500;

export async function checkEditLog(limit = PER_PASS): Promise<void> {
  const rows = (await sql<{ workspace_id: string; note_id: string; version_key: string; lands: string; ops: BodyEditOp[]; parent_text: string; hash: string }>`
    SELECT e.workspace_id, e.note_id, e.version_key, e.lands, e.ops, pb.content AS parent_text, v.content_hash AS hash
      FROM note_body_edits e
      JOIN note_versions v ON v.note_id = e.note_id AND v.unit = 'body' AND v.version_key = e.version_key
      JOIN note_versions p ON p.note_id = e.note_id AND p.unit = 'body' AND p.version_key = e.parent_keys[1]
      JOIN blobs pb ON pb.hash = p.content_hash
     WHERE NOT EXISTS (SELECT 1 FROM body_shadow_edit_checks c WHERE c.note_id = e.note_id AND c.version_key = e.version_key)
     LIMIT ${limit}`.execute(db)).rows;
  if (rows.length === 0) return;
  const found = rows.map((row) => {
    // the column takes any jsonb: a row that is no list of edits is unfit, not the end of the pass
    const text = bodyEditOpsAreWellFormed(row.ops) ? applyBodyEditOps(row.parent_text, row.ops) : null;
    const outcome = text === null ? "unfit" : row.lands !== "exact" ? "not_exact" : sha256Hex(text) === row.hash ? "ok" : "mismatch";
    return { workspace_id: row.workspace_id, note_id: row.note_id, version_key: row.version_key, outcome };
  });
  // joined to the edit again: one deleted since it was read takes no mark
  await sql`
    INSERT INTO body_shadow_edit_checks (workspace_id, note_id, version_key, outcome)
    SELECT r.workspace_id, r.note_id, r.version_key, r.outcome
      FROM jsonb_to_recordset(${JSON.stringify(found)}::jsonb) AS r(workspace_id uuid, note_id uuid, version_key text, outcome text)
      JOIN note_body_edits e ON e.note_id = r.note_id AND e.version_key = r.version_key
    ON CONFLICT DO NOTHING`.execute(db);
}
