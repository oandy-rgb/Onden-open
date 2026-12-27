// The edit log of a note's text: for each version of a body (spine/noteVersions.ts), how it was made from the version it was based on
// (migration 307 note_body_edits; docs/architecture/proposals/eg-walker-step1-2026-12-13.md §2). Step 1 of the Eg-walker route: stored here,
// read by nobody yet, carried to other nodes inside its version (spine/historyLayer.ts THE EDITS), and the merge is what it was (services/eventLog/bodyMerge.ts).
//
// One row per version the transaction minted, except `created` and the first version of a note this node holds (the full text is the version: a replay
// starts there) and what was received (minted elsewhere):
//   ops          [[pos, del, ins], …]: at `pos` (UTF-16, in the PARENT's text) remove `del` code units and insert `ins`; front to back, not overlapping.
//   parent_keys  the version it was based on, and after it the versions its save ended (spine/bodyParents.ts). parent_by: `hash` (the version holding the text the writer started from, found by its hash),
//                `latest` (that text is no version: the note's latest version, and the ops from its text), `editor` (the writer named the version: the editor's PATCH `based_on_version`, a collaboration room).
//   source       `typed` (the editor's ChangeSet, verified), `derived` (worked out from the two texts), `system` (a system job's write, worked out).
//   lands        `exact` (the parent's text with the ops is this version's text) or `merged` (the writer's edit, which the server merged with newer text).
//   moves        the blocks the writer's edit moved (spine/bodyEditMoves.ts), only those the two texts bear out; null for none. The merge reads them (services/noteMerge/recorded.ts).
//   move_notes   what the merge this version stores did not do as one side had it (spine/bodyEditMoves.ts MoveNote); null for none. services/moveNotes.ts lists them.
//
// Recording the log never fails the save it is part of: what goes wrong in it (an edit that cannot be worked out, a row the database refuses) is
// rolled back to a savepoint and leaves the version without its row, which the commit check counts (sync_clock.body_edit_misses, countBodyEditMisses;
// 0 on every production path) instead of refusing the save. The one exception: a statement cancelled (its timeout) or a lost connection, which no
// savepoint survives; the save then fails with that error, as it would on its next statement.
//
//   await recordVersion({ …, unit: "body", kind: "updated" });                                    // the version, as today
//   await recordBodyEdits({ workspaceId, noteId, previous, stored, base, intended, bodyChange, system }); // its edit (applyBodyChange does this)
import { sql } from "kysely";
import { withSavepoint } from "../db.js";
import { db } from "../dbKysely.js";
import { log } from "../logger.js";
import { EDITOR_VERSION_SQL } from "./bodyVersionSql.js";
import { sha256Hex } from "../utils.js";
import { countSyncClockExceptions } from "../spine/stamps.js";
import { verifiedEditorChanges, type EditorBodyChange } from "./blockAnchors/index.js";
import { applyBodyEditOps, type BodyEditOp } from "../spine/bodyEditOps.js";
import { parentKeys, type Holds } from "../spine/bodyParents.js";
import { bodyEditOpsOf, deriveBodyEditOps } from "./bodyEditOps.js";
import { verifiedMoves } from "./blockMoves/index.js";
import { MAX_BLOCK_MOVES, type BlockMoveRecord } from "../spine/bodyEditMoves.js";
import type { MoveNote } from "@onden/contract";

/** What a write that changed a note's title or text knows about how its text came to be. */
type BodyEditFacts = {
  workspaceId: string;
  noteId: string;
  /** The text stored now. */
  stored: string;
  /** The text the note held before this write (the body it replaced, or the merged view it was saved over), when the caller has it. */
  previous: string | null;
  /** The text the writer started from, when it said so (an editor save's `base_markdown`). */
  base?: string;
  /** The version the writer started from, when it knows it (a collaboration room on the server knows the version its last save made,
   *  docs/architecture/proposals/eg-walker-step1-2026-12-13.md §2.10): taken when it is a version of this note holding `base`, `parent_by = 'editor'`. */
  basedOn?: string;
  /** The text the writer sent, when the server merged it with newer text and stored the result (services/nodeUpdate.ts); default `stored`. */
  intended?: string;
  /** The write replaced another text than the one the writer started from: the server merged it, also when the writer's text won whole and is what is
   *  stored. The row names one of the two parents, so it says `merged` and nothing is replayed through it (services/bodyLineage.ts). */
  overNewer?: boolean;
  /** The editor's ChangeSet for this save, unverified: used only if it turns the text it was based on into the text it sent. */
  bodyChange?: EditorBodyChange;
  /** A system job's write (spine/systemJobs.ts): its worked-out edits are marked `system`. */
  system: boolean;
  /** The versions the write ended (services/bodyLineage.ts watchHeldVersions; spine/bodyParents.ts). Given and naming none: the write was over a view of
   *  several versions and what it ended is not known, so its parent is not to be believed. Absent: an ordinary write. */
  holds?: Holds;
  /** What the merge this write stores did not do as one of its sides had it: the server's merge of it, or of the view it was saved over. */
  moveNotes?: readonly MoveNote[];
};

type Pending = { version_key: string; kind: string; gen: number; content_hash: string; content: string | null };
type Row = { version_key: string; parent_keys: string[]; parent_by: "editor" | "hash" | "latest"; source: "typed" | "derived" | "system"; lands: "exact" | "merged"; ops: BodyEditOp[]; moves?: BlockMoveRecord[]; move_notes?: readonly MoveNote[] };


/**
 * Record the edits of this transaction's body versions of one note that have none yet. Call inside the root write, after recordVersion, with the
 * texts of the write that minted them (services/bodySideEffects.ts applyBodyChange does; a rename that does not run it calls this with the text
 * unchanged). A transaction that minted no such version (a received bundle, a system note) records nothing. Throws only what ends the transaction anyway (the header).
 */
export async function recordBodyEdits(facts: BodyEditFacts): Promise<void> {
  if (facts.holds || facts.moveNotes?.length) return writeInSavepoint(facts); // the usual save's one statement writes one parent and no notes
  let candidates: ReturnType<typeof usualCandidates>;
  try {
    candidates = usualCandidates(facts);
  } catch (error) {
    log.warn("body-edits", "the edit of a version was not worked out (counted in body_edit_misses)", { noteId: facts.noteId, err: error });
    return;
  }
  // The usual save (one version, its text the one stored, based on a text that is a version) in one statement: the edit worked out above, and the SQL
  // function finds the version holding the text it is based on and writes the row (migration 307 note_body_edits_record, 316 for the
  // version a writer names; its own EXCEPTION block is the savepoint, and its plans are kept on the connection). Not caught here: what that block cannot
  // catch (the statement cancelled by its timeout, the connection lost) has already ended the transaction, and the save fails with that error, not a later "aborted".
  // Resolve the editor reference only among this note's versions of the supplied base text.
  // The SQL function still checks generation, kind and pending versions. Keep the ordinary save at one round trip.
  const input = sql`${JSON.stringify(candidates)}::jsonb`;
  const named = candidates[0];
  const resolved = named?.version?.startsWith("v:") ? sql`COALESCE(jsonb_set(${input}, '{0,version}', to_jsonb((
    SELECT v.version_key FROM note_versions v WHERE v.note_id = ${facts.noteId}::uuid AND v.unit = 'body'
      AND v.content_hash = ${named.hash} AND ${sql.raw(EDITOR_VERSION_SQL)} = ${named.version}
  ))), ${input})` : input;
  const fast = await sql<{ r: string }>`SELECT note_body_edits_record(${facts.workspaceId}::uuid, ${facts.noteId}::uuid, ${sha256Hex(facts.stored)},
    ${resolved}) AS r`.execute(db);
  if (fast.rows[0]?.r !== "general") return;
  // Anything else: the general path.
  await writeInSavepoint(facts);
}

/** The general path, in a savepoint whose failure is rolled back and counted. */
async function writeInSavepoint(facts: BodyEditFacts): Promise<void> {
  try {
    await withSavepoint(() => writeBodyEdits(facts));
  } catch (error) {
    log.warn("body-edits", "the edit of a version was not recorded (counted in body_edit_misses)", { noteId: facts.noteId, err: error });
  }
}

type Edit = Pick<Row, "source" | "lands" | "ops" | "moves">;

/** The blocks the writer moved, when `to` is the text it sent: the records' places are in the text it started from and in that one. A text that is not the
 *  parent's (a view of several versions, no version itself) is named in each record. */
function movesOf(f: BodyEditFacts, parentText: string, to: string, writersOwn: boolean): BlockMoveRecord[] {
  if (f.base === undefined || f.bodyChange?.moves === undefined) return [];
  if (f.base === parentText) return writersOwn ? verifiedMoves(f.base, to, f.bodyChange.moves, Date.now()) : [];
  if (to !== f.stored || (f.intended ?? f.stored) !== f.stored || f.overNewer) return []; // the server merged it
  const on = sha256Hex(f.base);
  return verifiedMoves(f.base, to, f.bodyChange.moves, Date.now()).map((m) => ({ ...m, on }));
}

/** The edit of a version whose text is `target`, made on `parentText`. The writer's own edit (`writersOwn`: the version of the text it sent, made on the
 *  text it said it started from) runs to the text it sent, landed as sent or merged on the server with newer text, typed when its ChangeSet says exactly
 *  that; any other is worked out from the parent's text to the version's. Null when no edit turns the one into the other (it would not be stored). */
function editOf(f: BodyEditFacts, parentText: string, target: string, writersOwn: boolean): Edit | null {
  const to = writersOwn ? (f.intended ?? f.stored) : target;
  const worked = f.system ? "system" : "derived";
  const typed = writersOwn && f.bodyChange ? verifiedEditorChanges(f.bodyChange.changes, parentText, to) : null;
  let ops = typed ? bodyEditOpsOf(typed) : deriveBodyEditOps(parentText, to);
  let source: Row["source"] = typed ? "typed" : worked;
  if (applyBodyEditOps(parentText, ops) !== to) { ops = deriveBodyEditOps(parentText, to); source = worked; }
  if (applyBodyEditOps(parentText, ops) !== to) return null;
  const moves = movesOf(f, parentText, to, writersOwn);
  // only the stored text's version is the merge's: the writer's own text, when it is a version too, is just what was made on the base
  return { ops, source, lands: to === target && !(writersOwn && f.overNewer && target === f.stored) ? "exact" : "merged", ...(moves.length > 0 ? { moves } : {}) };
}

/** The text the version is based on: what the writer said it started from, else what the note held. */
const baseTextOf = (f: BodyEditFacts): string | null => f.base ?? f.previous;

/** The usual save's edit for the SQL function: the text it is based on (its hash, and the version the writer named) with the edit from it to the text
 *  stored. Empty when there is no such text or no edit: the function then answers `general`. */
function usualCandidates(f: BodyEditFacts): Array<{ hash: string; version?: string } & Edit> {
  const text = baseTextOf(f);
  const edit = text === null ? null : editOf(f, text, f.stored, true);
  return text !== null && edit ? [{ hash: sha256Hex(text), ...(f.basedOn !== undefined && f.base !== undefined ? { version: f.basedOn } : {}), ...edit }] : [];
}

async function writeBodyEdits(f: BodyEditFacts): Promise<void> {
  const storedHash = sha256Hex(f.stored);
  const intended = f.intended ?? f.stored;
  const intendedHash = intended === f.stored ? storedHash : sha256Hex(intended);
  // this transaction's versions of the note's text without an edit, in the order they were minted; a version's text is read only when it is
  // none of the texts in hand (a text set aside by a conflict)
  const pending = (await sql<Pending>`
    WITH s AS (SELECT NULLIF(current_setting(sync_stamp_setting(${f.workspaceId}::uuid), true), '')::jsonb AS s)
    SELECT v.version_key, v.kind, v.gen, v.content_hash,
           CASE WHEN v.content_hash IN (${storedHash}, ${intendedHash}) THEN NULL ELSE (SELECT b.content FROM blobs b WHERE b.hash = v.content_hash) END AS content
      FROM s JOIN note_version_positions p ON p.note_id = ${f.noteId}::uuid AND p.unit = 'body' AND p.origin = s.s->>'origin' AND p.seq = (s.s->>'seq')::bigint
      JOIN note_versions v ON v.note_id = p.note_id AND v.unit = p.unit AND v.version_key = p.version_key
     WHERE p.workspace_id = ${f.workspaceId}::uuid AND v.version_key LIKE 's:%' AND v.kind IN ('updated', 'restored', 'set_aside')
       AND NOT EXISTS (SELECT 1 FROM note_body_edits e WHERE e.note_id = v.note_id AND e.version_key = v.version_key)
     ORDER BY v.ordinal`.execute(db)).rows;
  if (pending.length === 0) return;
  const pendingKeys = pending.map((p) => p.version_key);
  const textOf = (p: Pending): string | null => (p.content_hash === storedHash ? f.stored : p.content_hash === intendedHash ? intended : p.content);
  const base = baseTextOf(f);
  let parent: { key: string; text: string; by: Row["parent_by"] } | null = null;
  if (f.basedOn !== undefined && f.base !== undefined) {
    const named = (await sql<{ version_key: string }>`
      SELECT v.version_key FROM note_versions v WHERE v.note_id = ${f.noteId}::uuid AND v.unit = 'body' AND ${f.basedOn.startsWith("v:") ? sql.raw(EDITOR_VERSION_SQL) : sql`v.version_key`} = ${f.basedOn} AND v.gen = ${pending[0]!.gen}
         AND v.content_hash = ${sha256Hex(f.base)} AND v.kind <> 'set_aside' AND v.version_key <> ALL(${pendingKeys}::text[])`.execute(db)).rows[0];
    if (named) parent = { key: named.version_key, text: f.base, by: "editor" };
  }
  if (parent === null && base !== null) {
    const holding = (await sql<{ version_key: string }>`
      SELECT v.version_key FROM note_versions v
       WHERE v.note_id = ${f.noteId}::uuid AND v.unit = 'body' AND v.gen = ${pending[0]!.gen} AND v.content_hash = ${sha256Hex(base)}
         AND v.kind <> 'set_aside' AND v.version_key <> ALL(${pendingKeys}::text[])
       ORDER BY COALESCE(v.clock_wall, 0) DESC, v.clock_counter DESC NULLS LAST, v.at DESC, v.ordinal DESC LIMIT 1`.execute(db)).rows[0];
    if (holding) parent = { key: holding.version_key, text: base, by: "hash" };
  }
  // The text the writer started from is no version (a view merged from two heads, a text the server merged when it was saved, a caller that did not have it): the note's latest version.
  parent ??= await latestVersion(f.noteId, pending[0]!.gen, pendingKeys);
  // over a view and unable to say what it holds: the text the parent is found by is at best one of the versions in it
  if (parent !== null && f.holds?.versions.length === 0) parent = { ...parent, by: "latest" };
  let from = 0;
  if (parent === null) {
    // No earlier version of the note here (a note received without its history, a tag's first description): the first version holds the whole text
    // and is where a replay starts, as a `created` one is (the commit check stands aside for it too); the write's other versions follow on from it.
    const first = pending[0]!;
    const text = textOf(first);
    if (first.kind === "set_aside" || text === null) return;
    parent = { key: first.version_key, text, by: "hash" };
    from = 1;
  }
  const rows: Row[] = [];
  for (const p of pending.slice(from)) {
    const target = textOf(p);
    if (target === null) return;
    // The writer's own text, kept beside the merged one (services/nodeUpdate.ts): its edit is the writer's, and nothing is based on it, so the merged
    // version after it still says "the writer's edit on its base, merged".
    const sentAside = intendedHash !== storedHash && p.content_hash === intendedHash;
    const edit = editOf(f, parent.text, target, p.kind !== "set_aside" && (target === f.stored || sentAside) && parent.text === (f.base ?? parent.text));
    if (edit === null) return;
    const holds = p.kind !== "set_aside" && target === f.stored ? f.holds : undefined;
    const told = p.kind !== "set_aside" && target === f.stored && f.moveNotes?.length ? { move_notes: f.moveNotes.filter((_, i) => i < MAX_BLOCK_MOVES) } : {};
    rows.push({ version_key: p.version_key, parent_keys: parentKeys(parent.key, holds), parent_by: parent.by, ...edit, ...told });
    // the next version of the same write is based on this one (a text set aside is content the note never had: nothing is based on it)
    if (p.kind !== "set_aside" && !sentAside) parent = { key: p.version_key, text: target, by: "hash" };
  }
  if (rows.length === 0) return;
  await sql`
    INSERT INTO note_body_edits (workspace_id, note_id, version_key, parent_keys, parent_by, source, lands, ops, moves, move_notes)
    SELECT ${f.workspaceId}::uuid, ${f.noteId}::uuid, r.version_key, r.parent_keys, r.parent_by, r.source, r.lands, r.ops, r.moves, r.move_notes
      FROM jsonb_to_recordset(${JSON.stringify(rows)}::jsonb) AS r(version_key text, parent_keys text[], parent_by text, source text, lands text, ops jsonb, moves jsonb, move_notes jsonb)`.execute(db);
}

/** The note's latest version of its text in this generation, besides `exclude` (this write's own), with its text; null when none is stored. */
async function latestVersion(noteId: string, gen: number, exclude: string[]): Promise<{ key: string; text: string; by: "latest" } | null> {
  const row = (await sql<{ version_key: string; content: string }>`
    SELECT v.version_key, b.content FROM note_versions v JOIN blobs b ON b.hash = v.content_hash
     WHERE v.note_id = ${noteId}::uuid AND v.unit = 'body' AND v.gen = ${gen} AND v.kind <> 'set_aside' AND v.version_key <> ALL(${exclude}::text[])
     ORDER BY COALESCE(v.clock_wall, 0) DESC, v.clock_counter DESC NULLS LAST, v.at DESC, v.ordinal DESC LIMIT 1`.execute(db)).rows[0];
  return row ? { key: row.version_key, text: row.content, by: "latest" } : null;
}

/** The request's `based_on_version` (PATCH /api/nodes/:id), or undefined when absent or neither an editor reference nor a legacy version key (`s:`, `g:`, `b:`, `m:` and the rest of
 *  the key, as spine/noteVersions.ts resolveVersionKey reads one): a writer that sends something else is saved as one that sent nothing, never refused. */
export function readBasedOnVersion(raw: unknown): string | undefined {
  return typeof raw === "string" && raw.length <= 300 && (/^v:[a-f0-9]{64}$/.test(raw) || /^[sgbm]:\S+$/.test(raw)) ? raw : undefined;
}

/** Versions of a note's text that this node minted (not `created`) and recorded no edit for (migration 307's commit check counts them in
 *  sync_clock.body_edit_misses). Zero on every production path; a non-zero count names a writer to fix. */
export const countBodyEditMisses = (workspaceId?: string): Promise<number> => countSyncClockExceptions("body_edit_misses", workspaceId);
