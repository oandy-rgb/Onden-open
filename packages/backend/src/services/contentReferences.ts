// What still names stored content: ONE definition for the three kinds a node keeps outside the note rows
// (docs/architecture/proposals/attachment-replication-2026-12-13.md §6.1) —
//   - blobs (a saved body, a large field value), by sha-256;
//   - a big drawing's earlier value (ink_manifests, and through them ink_chunks), by (note, sha-256);
//   - an uploaded, imported or generated media file, by its name.
// A permanent delete (purgedContent.ts), the operator's orphan sweep (maintenance/prune.ts) and the orphan report ask here; a new
// place that can name content is added here, or test/guards/mediaCatalog.guard.test.ts fails.
//
// The answer is a VIEW of this node now, not a licence to delete: a note that names a file may still be on its way from another
// device (proposal §6.3, §6.4). What deletes is the privacy delete (a purge, which erases what the deleted notes alone named) and the
// operator's blob sweep (with BLOB_GC_GRACE); an unreferenced media file is only reported (orphanMediaReport) until batch 5.

import { mediaUrl } from "@onden/markdown";
import { sql, type RawBuilder } from "kysely";
import { db, numberedSql } from "../dbKysely.js";
import { mediaFiles } from "./mediaFiles.js";
import { SHOWN_BODY_HASHES_SQL } from "./shownBodySql.js";
import { BODY_BASES_SQL } from "../spine/stampedMerge/index.js";
import { filesNamedInChunks } from "./inkChunks.js";
import { fieldContainsSql, noteTextContainsSql } from "./mediaOwners.js";

/* Every place that keeps a blob (test/guards/mediaCatalog.guard.test.ts finds a clause for each):
  event payload body_hash, event payload value_ref, event inverse prev_field_values value_ref,
  event payload incoming_value_ref, event payload overridden_value_ref, event payload submitted_value_ref,
  note_versions content_hash, body head base, shown body,
 */

/* Every place that keeps a media file:
  note body, shown body, note title, page design, field value,
  kept value or other head, saved version (blob content), piece of a large kept value (ink_chunks), publish snapshot, sticker library,
 */

/** The event paths that can name a stored value (a blob, or a big drawing's manifest), over events aliased `e`. Body hashes are
 *  blobs only; the other five also name a manifest. */
const EVENT_VALUE_REFS_SQL = `ARRAY[
  e.payload->>'body_hash',
  e.payload->>'value_ref',
  e.tx_meta->'prev_field_values'->>'value_ref',
  e.payload->>'incoming_value_ref',
  e.payload->>'overridden_value_ref',
  e.payload->>'submitted_value_ref']`;

/** Every blob hash an event about anything names, over events aliased `e`: `unnest(EVENT_BLOB_REFS_SQL)`. */
export const EVENT_BLOB_REFS_SQL = EVENT_VALUE_REFS_SQL;

/** Each place that can name a blob (listed above, in order): what to read, and which of its columns is the hash. */
const BLOB_NAMED_IN: readonly { from: string; hash: string }[] = [
  { from: `domain_events e, unnest(${EVENT_VALUE_REFS_SQL}) AS named(hash)`, hash: "named.hash" },
  // a version: received from another node, or a root's baseline, has no event here (migration 220)
  { from: "note_versions v", hash: "v.content_hash" },
  // a body's base: the winner (a lone writer too) and every other head of a note's text name the text they were made from, and another
  // node may still need it (spine/stampedMerge/dbUnits.ts BODY_BASES_SQL)
  { from: `${BODY_BASES_SQL} bb`, hash: "bb.hash" },
  // the text a note shows now: a person's next write over it names it as its base (services/shownBody.ts refreshShownBodies stores it)
  { from: `${SHOWN_BODY_HASHES_SQL} sb`, hash: "sb.hash" },
];

// Both questions below read each place ONCE, however many blobs are asked about. One condition "named here OR here OR …" per blob reads
// all events again for every blob: a sweep, or the delete of a note with many versions, then runs into the statement's time limit.

/** SQL true when nothing references the blob `b.hash`: for a sweep over the blobs themselves. */
export const BLOB_UNREFERENCED_SQL = `(${BLOB_NAMED_IN.map(({ from, hash }) => `NOT EXISTS (SELECT 1 FROM ${from} WHERE ${hash} = b.hash)`).join("\n  AND ")})`;

/** Of the hashes in `$1` (text[]), those still referenced, as rows `hash`: for a list of hashes in hand. */
const BLOBS_REFERENCED_OF_SQL = BLOB_NAMED_IN.map(({ from, hash }) => `SELECT ${hash} AS hash FROM ${from} WHERE ${hash} = ANY($1::text[])`).join("\n  UNION ");

/** SQL true when nothing names the big drawing value `m.hash` of note `m.node_id` (ink_manifests aliased `m`): no event, and no
 *  version of that note. Each place a condition of its own, as in BLOB_UNREFERENCED_SQL. */
export const INK_MANIFEST_UNREFERENCED_SQL = `(
  NOT EXISTS (SELECT 1 FROM domain_events e, unnest(${EVENT_VALUE_REFS_SQL}) AS named(hash) WHERE named.hash = m.hash)
  AND NOT EXISTS (SELECT 1 FROM note_versions v WHERE v.note_id = m.node_id AND v.content_hash = m.hash))`;

/** SQL true when the media file named by `file` is referenced in `workspaceId` (the places listed above, in order), leaving out
 *  the notes and blobs in `except` — what a permanent delete is about to erase. */
function mediaReferencedSql(file: RawBuilder<string>, workspaceId: string, except: { notes: string[]; blobs: string[] }): RawBuilder<boolean> {
  // the reference as notes write it (/api/media/<file>), any case
  const url = sql<string>`lower(${mediaUrl("")} || ${file})`;
  return sql<boolean>`(
    ${noteTextContainsSql(workspaceId, url, except.notes)}
    OR ${fieldContainsSql(workspaceId, url, except.notes)}
    -- a value a stamp keeps: a write a permanent delete had not held (its rescue, or an emptied id, kept on its stamp where its row
    -- is gone: permanent-delete redesign §2.1, §2.8 — the local clean-up erases only what the delete ended), or the value of any
    -- other head (a rescue's, and a conflict's on a row that is here: a value someone wrote, so its file stays too)
    OR EXISTS (SELECT 1 FROM sync_stamps s WHERE s.workspace_id = ${workspaceId} AND s.kept_value ? 'text'
                AND strpos(lower(coalesce(s.kept_value ->> 'text', '')), ${url}) > 0)
    OR EXISTS (SELECT 1 FROM sync_stamp_heads h WHERE h.workspace_id = ${workspaceId} AND h.value IS NOT NULL AND strpos(lower(h.value), ${url}) > 0)
    -- a saved version that stays: the file name alone (random hex, so unambiguous) keeps this a plain scan over large drawing blobs
    OR EXISTS (SELECT 1 FROM blobs b WHERE b.hash <> ALL(${except.blobs}::text[]) AND strpos(b.content, ${file}) > 0)
    -- the sticker library (services/stickers.ts): a sticker names its pictures by hash alone, and the file is its person's import of those
    -- bytes (imported_media), which a note of theirs that imports the same picture shares. A sticker in "recently deleted" counts.
    OR EXISTS (SELECT 1 FROM imported_media im JOIN stickers st ON st.workspace_id = im.workspace_id AND st.actor_id::text = im.actor_id
                WHERE im.workspace_id = ${workspaceId} AND im.filename = ${file} AND strpos(st.content::text, im.content_hash) > 0)
    -- a stored publish snapshot of this workspace, unless only a leaving note's page names it (its copy is taken out of the
    -- snapshot in the same delete: purgedContent.ts forgetNodesInSnapshots)
    OR EXISTS (SELECT 1 FROM snapshot_media sm JOIN publish_snapshots ps ON ps.id = sm.snapshot_id
                WHERE ps.workspace_id = ${workspaceId} AND sm.filename = lower(${file}) AND sm.owner_id <> ALL(${except.notes}::text[])))`;
}

/** Of `hashes`, the blobs still referenced. */
export async function referencedBlobs(hashes: readonly string[]): Promise<Set<string>> {
  if (hashes.length === 0) return new Set();
  const r = await numberedSql<{ hash: string }>(BLOBS_REFERENCED_OF_SQL, [[...hashes]]).execute(db);
  return new Set(r.rows.map((row) => row.hash));
}

/** Of `files`, those still referenced in `workspaceId` once the notes `except.notes` and the blobs `except.blobs` are gone. The
 *  chunks of large kept values are asked last, only about the files nothing else names, and once for all of them (inkChunks.ts). */
export async function mediaStillNamed(
  workspaceId: string, files: readonly string[], except: { notes?: readonly string[]; blobs?: readonly string[] } = {},
): Promise<Set<string>> {
  if (files.length === 0) return new Set();
  const r = await sql<{ file: string }>`
    SELECT f.file FROM unnest(${[...files]}::text[]) AS f(file)
     WHERE ${mediaReferencedSql(sql.ref("f.file"), workspaceId, { notes: [...(except.notes ?? [])], blobs: [...(except.blobs ?? [])] })}`.execute(db);
  const named = new Set(r.rows.map((row) => row.file));
  for (const file of await filesNamedInChunks(workspaceId, files.filter((f) => !named.has(f)), except.notes ?? [])) named.add(file);
  return named;
}

export type OrphanMediaReport = {
  /** Catalogued or generated files nothing references here now: a fresh upload not saved into a note yet, a write whose note never
   *  committed, a file every note dropped. Reported, never deleted (proposal §6.3: deleting waits for batch 5). */
  unreferenced: Array<{ workspaceId: string; filename: string; sizeBytes: number | null }>;
  /** Files in the media store with no record in any workspace that nothing references either. */
  uncatalogued: string[];
  /** Catalogued files whose bytes are not in the media store. */
  missing: Array<{ workspaceId: string; filename: string }>;
};

const REPORT_BATCH = 200;

/** Which stored media files nothing references (operator report; reads only). Costs a scan of notes, fields and blobs per batch of
 *  files, so it is run by hand (maintenance/prune.ts), not on a timer. */
export async function orphanMediaReport(): Promise<OrphanMediaReport> {
  const onDisk = new Set(await mediaFiles().names());
  const records = await db.selectFrom("media_files").select(["workspace_id", "filename", "size_bytes"])
    .unionAll(db.selectFrom("generated_media").select(["workspace_id", "filename", sql<string | null>`NULL::bigint`.as("size_bytes")]))
    .unionAll(db.selectFrom("imported_media").select(["workspace_id", "filename", sql<string | null>`NULL::bigint`.as("size_bytes")]))
    .execute();
  const report: OrphanMediaReport = { unreferenced: [], uncatalogued: [], missing: [] };
  const byWorkspace = new Map<string, Map<string, number | null>>();
  for (const row of records) {
    const files = byWorkspace.get(row.workspace_id) ?? new Map<string, number | null>();
    if (!files.has(row.filename) || files.get(row.filename) === null) files.set(row.filename, row.size_bytes === null ? null : Number(row.size_bytes));
    byWorkspace.set(row.workspace_id, files);
  }
  const recorded = new Set(records.map((r) => r.filename));
  for (const [workspaceId, files] of byWorkspace) {
    const names = [...files.keys()];
    for (let at = 0; at < names.length; at += REPORT_BATCH) {
      const batch = names.slice(at, at + REPORT_BATCH);
      const kept = await mediaStillNamed(workspaceId, batch);
      for (const filename of batch) {
        if (!onDisk.has(filename)) report.missing.push({ workspaceId, filename });
        else if (!kept.has(filename)) report.unreferenced.push({ workspaceId, filename, sizeBytes: files.get(filename) ?? null });
      }
    }
  }
  const strays = [...onDisk].filter((name) => !recorded.has(name)).sort();
  const workspaces = (await db.selectFrom("workspaces").select("id").execute()).map((w) => w.id);
  for (let at = 0; at < strays.length; at += REPORT_BATCH) {
    const batch = strays.slice(at, at + REPORT_BATCH);
    const kept = new Set<string>();
    for (const workspaceId of workspaces) for (const file of await mediaStillNamed(workspaceId, batch)) kept.add(file);
    report.uncatalogued.push(...batch.filter((name) => !kept.has(name)));
  }
  return report;
}
