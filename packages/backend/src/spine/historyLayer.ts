// The HISTORY PART of a stamped snapshot (docs/architecture/proposals/history-replication-2026-11-22.md §3.1, §3.4, §4.3; batch 3): a note's versions
// (note_versions with their positions, migration 220) and the content they name, after the rows. One file for the three halves, so the form of an item, its
// check and its write are named once: the export reads here (services/stampedSnapshot.ts readHistoryPages, inside its read snapshot), the import entry checks
// and writes here (spine/stampedImport.ts applyStampedPage, the one entry), and both sides compute the same digest here. Batch 4 (versions in a change bundle)
// takes the same items and the same checks.
//
//   source:   planHistory (one pass) → readHistoryItems: blobs layer (content by hash: a body or a small drawing as a blob, a big drawing's chunks then its
//             manifest) → history layer (the versions) → sentHistoryDigests
//   receiver: each page in order, checked whole before anything is written; then markHistoryDone compares the digests.
//
// WHICH VERSIONS (the "history as of the cut"): those of a note the rows carry (the notes rule of the reader's scope, services/readPolicy.ts snapshotScope), whose
// content this node holds, with at least one position (origin, seq) that is not this node's own past the cut. A version is minted in the transaction of its
// write, with that transaction's sequence number (spine/noteVersions.ts recordVersion), and numbers commit in order (spine/stampedBundle.ts, THE CUT): so this
// set is the same in any later read snapshot, except a note deleted for good in between (its versions went with it). That is why the history part can be read
// in a read snapshot of its own after the rows, and read again to resume. A position of another origin (a version this node received) is never past a cut of
// this node's; batch 4, which makes other origins' versions arrive in bundles, bounds them by the history label's numbers.
//
// COST: the set is worked out ONCE (planHistory: one statement over the workspace's versions); every later read fetches
// by key, a chunk at a time, so the reads grow with the number of versions and the size of their content, not faster (snapshotHistoryCost.integration.test.ts
// counts the rows read). The plan holds one small record per version in memory (a few hundred bytes).
//
// CONTENT FIRST: every content item of the history part comes before the first version, so a version arrives when its content is already stored, and the commit
// check of migration 220 (note_versions_content_stored) holds without standing aside. A version whose content the source does not hold is not sent: it is
// COUNTED (`leftOut` of the digest, kept in sync_join.history_left_out) so both sides can see it (review point 6); "the history part is complete" means
// "everything the source could send arrived". On a source of this batch every version holds its content (migration 220's check made sure when it was minted).
//
// THE BASES (2026-12-15): a note whose body holds two heads shows them merged from the text each was written over (services/shownBody.ts: each head's
// `meta.base` names it by hash, and a node merges only when it holds that text). A node that joins after the heads diverged never held it, so the history part
// carries it too: every text named as a base by a live body head of a note the reader may read (liveBodyBases, read with the rows, so the set is the cut's), held
// here as a blob AND tied to that note here (TIED TO ITS NOTE below: one of its versions, a view this node worked out for it, or a base received for it; the
// head's `meta.base` alone is the writer's word and could name any text this node holds), goes as a `blob` item marked `base`, whether or not a version names
// it (a merged view a person wrote over is held as a blob and named by no version). The receiver stores it as any blob, ties it to the notes whose heads name
// it, keeps the list (sync_join.history_bases) and works out again what those notes show (services/stampedJoin.ts); the
// digest counts the bases among the contents, so a page that lost one does not complete. A change bundle does the same for the notes whose row it sends (batch 4:
// readBundleHistory, bodyBasesOf, with the same tie), and its receiver stores them before the rows (storeBases) and ties them once the rows are in
// (spine/stampedImport.ts takeBundleHistory), so the shown bodies worked out from the rows find them. The same rule keeps them on this node: a blob a live head names as its
// base is never cleaned up (services/maintenance/prune.ts), and compaction keeps it (formal/lean/README.md).
//
// THE VERSIONS THAT GO WITH THE HEADS (the same reason as THE BASES, where the two heads name no common text): the merge and the comparison of two heads walk
// back through the versions' records (services/bodyLineage.ts), so a device without the earlier versions (history_state `missing` / `given_up`: it takes no
// history, spine/stampedBundle.ts historyTaken `heads`) would show something else than the others. It takes from a bundle, of the TEXT versions with their edits
// and the texts they name only (versionsForHeads): every one of a note whose body holds two heads here, and of any other note the one its head's write made, so that its own saves name what
// they were made on. Its history numbers do not move, so a full sender offers them all in every bundle, and a bundle that came before a note split is made good
// by the next one. It does not hand them on (its numbers claim none of another origin). Its refill from a file drops them first (spine/stampedImport.ts
// beginHistoryRefill): the file's digest is over exactly what the file brought.
//
// THE EDITS (docs/architecture/proposals/eg-walker-step1-2026-12-13.md §2.6, its batch 3): a text version may carry how it was made, the row of
// note_body_edits its minting node recorded for it (services/bodyEdits.ts): the version it was made on and the edits from that version's text. It rides INSIDE
// its version (`edit`), so it goes wherever the version goes, by the same numbers, pages, segments and resends, with no label and no number of its own; a version
// with none (made before the log, a note's first, a write whose edit could not be worked out) carries none. An edit is minted once, with its version, and never
// changed. Check its shape on receipt and replay it when both versions are present, whichever came first. A bad replay discards just the edit:
// the whole version remains authoritative and a relay that lacks the parent must not stall every subsequent bundle. Two different surviving
// edits of the same version still refuse the transfer (*_history_clash). Edits are not in the version digest.
//
// NEVER DUPLICATED: a blob is sent once per hash (blobs is keyed by hash), a chunk once per (note, hash), a manifest once per (note, hash); the receiver writes each
// only when it is not there. A page is checked whole before anything is written, and written in the caller's one transaction: a refusal leaves nothing.
//
// THE DIGEST is order-free: the sorted list of each version's own digest (SQL note_version_digest, migration 312: every identity field, §2.5, and its positions;
// a baseline's time and recorded_by are this node's record and left out) and the sorted list of the content held for them, with how many versions the source left
// out and how many name a `restored_from` that is not in the set. A receiver that deleted a note for good while the history part was arriving keeps the digests of
// the versions it skipped (sync_join.history_skipped) and adds them, so its own delete does not keep the history part from completing (review point 4b).

import { UUID_SOURCE, isUuid } from "@onden/markdown";
import { sql } from "kysely";
import { db } from "../dbKysely.js";
import { log } from "../logger.js";
import { CodedStatusError } from "../statusError.js";
import { sha256Hex } from "../utils.js";
import { assertUndoableBy } from "./authority.js";
import { textWriter } from "./deletedTexts.js";
import { currentCascadeActor } from "./mutate.js";
import { applyBodyEditOps, bodyEditOpsAreWellFormed, type BodyEditOp } from "./bodyEditOps.js";
import { asBlockMoveRecord, asMoveNote, BLOCK_MOVE_FIELDS, MAX_BLOCK_MOVES, MOVE_NOTE_FIELDS, type BlockMoveRecord } from "./bodyEditMoves.js";
import type { MoveNote } from "@onden/contract";
import { baselineVersionKey, contentMatchesHash, isImportedAt, legacyVersionKey } from "./versionIdentity.js";
import { BODY_BASES_SQL, readBodyWrites } from "./stampedMerge/index.js";
import { MAX_SEEN_PER_PAGE, seenParentsAreWellFormed, type SeenParents } from "./bodyParents.js";
import { snapshotRows, type ScopeFactory } from "./snapshotSql.js";
import { sealedVersionProblem, type OuterSealing } from "./spaceSealing.js";
import { assertForeignClockWithinBound, isNodeId } from "./stamps.js";
import { typingMarksByNote, typingMarksFit, typingMarksTogether, type TypingMarks } from "./typingMarks.js";

class HistoryRefused extends CodedStatusError {}
/** Which entry a refusal is of: a snapshot's history part (`join_history_*`) or a change bundle's versions and their content (`bundle_history_*`). One check, two code families,
 *  so a caller branches on the entry it called. */
type HistorySide = "join" | "bundle";
/** `codes` names the code of each side in full, so a reader (and the scan in frontend serverErrors.test.ts that every code sent has a sentence) sees each code as sent. */
const refuse = (side: HistorySide, codes: Readonly<Record<HistorySide, string>>, message: string, status: 409 | 422 = 422) => new HistoryRefused(status, codes[side], message);

/** How a text version was made, as it travels with it (THE EDITS; a row of note_body_edits): `parents` the version it was made on (one, at this data shape),
 *  `by` how the minting node knew it, `ops` the edits in UTF-16 code units of that version's text (spine/bodyEditOps.ts), `moves` the blocks the edit moved
 *  (spine/bodyEditMoves.ts; absent when none), `moveNotes` what the merge it stores did not do as one side had it (the same file; absent when none). */
type WireEdit = { parents: string[]; by: string; source: string; lands: string; ops: BodyEditOp[]; moves?: BlockMoveRecord[]; moveNotes?: MoveNote[] };

/** A version as it travels: every field of note_versions a copy keeps (§2.3), with its positions. `recordedBy` is the minting node (this node's record, §2.5:
 *  kept as the first copy said it, never compared); the others are its identity and are compared with a copy already held (`join_history_clash`). */
type WireVersion = {
  noteId: string; unit: string; key: string; kind: string; title: string | null; contentHash: string | null; at: string;
  wall: number | null; counter: number | null; ordinal: number; recordedBy: string; authorKind: string; authorId: string | null;
  restoredFrom: string | null; sourceName: string | null;
  /** Where it travels from (note_version_positions): a set of [origin, seq]. */
  positions: [string, number][];
  /** The generation of its note it was made in (permanent-delete redesign §2.9; `note_versions.gen`, migration 266). Not part of its identity: a receiver stores it
   *  only when its note is in that generation here, else skips it as a version of a note deleted for good; the version is written with it, so the trigger of
   *  migration 266 refuses any other generation whatever path writes it. Required: a version that does not say it is refused (`*_history_shape`), since taken as
   *  the generation its note is in here an earlier generation's version would land in the note made again. */
  gen: number;
  /** How it was made, when its minting node recorded it (THE EDITS). Absent otherwise; never null. Not part of the version's identity or its digest. */
  edit?: WireEdit;
  /** Whose typing its text took in (spine/typingMarks.ts), of a text version only. Absent otherwise; never null. Not part of its identity or digest. */
  typingMarks?: TypingMarks;
};

export type HistoryItem =
  /** `inkOnly`: no text version of the history part names this content (only drawings do): a receiver that keeps the text history only leaves it out. */
  /** `base`: a live body head names it as the text it was written over (THE BASES): a text, kept in either scope, and listed by the receiver. */
  | { kind: "blob"; hash: string; content: string; inkOnly?: true; base?: true }
  | { kind: "ink_chunk"; noteId: string; hash: string; content: string }
  /** `chunks`: the chunk hashes in order, as one hex text (64 characters each). */
  | { kind: "ink_manifest"; noteId: string; hash: string; chunks: string }
  | { kind: "version"; version: WireVersion };

/** A page of the history part. The header is a rows page's (spine/snapshotSql.ts StampedPage), with the same source, cut, former and brought; the page numbers
 *  count the history part on its own, from 1: its `blobs` pages, then its `history` pages. `inkBytes`: what the drawings' earlier versions take (their chunks,
 *  manifests and the blobs only they name: the measure of the proposal's §10 question 4), the same on every page: the receiver decides from it what it keeps.
 *  `textOnly`: the source itself holds the text history only (a browser copy over the drawings' threshold, or a device that took its notes from one): its
 *  drawings' earlier versions are not in the file, so the receiver keeps the text history only too and says so, never "all of them". */
export type HistoryPage = {
  layer: "blobs" | "history"; dataShape: number; page: number; cut: number; source: string;
  former: Record<string, number>; brought: Record<string, Record<string, number>>; sealing: OuterSealing; workspaceId: string; inkBytes: number; textOnly: boolean;
  items: HistoryItem[];
  /** What the edits of this page's versions say they also hold (spine/bodyParents.ts THE WIRE). Absent: none. */
  seenParents?: SeenParents[];
};

/** What the versions and their content add up to, counts and hashes only (no title, text or id). `leftOut`: versions the source holds without their content
 *  (not sent); `dangling`: versions whose `restored_from` names a version not in the set. */
type HistoryDigest = { versions: number; versionsHash: string; contents: number; contentsHash: string; leftOut: number; dangling: number };
/** The digest of the whole history part, and of its text history only (what a receiver that leaves the drawings' history out must hold). */
export type HistoryDigests = { all: HistoryDigest; body: HistoryDigest };
/** What a receiver keeps of the history part: all of it, or the text history only (the browser version over the drawings' threshold: §10 question 4). */
export type HistoryScope = "all" | "body";

/** One version as the digest sees it: `k` its address (note/unit/key), `nu` its note and unit, `h` its own digest, `c` its content's key when held. */
type DigestRow = { k: string; nu: string; h: string; c: string | null; unit: string; restoredFrom: string | null };
/** A version a receiver did not store because it deleted the note for good while the history part was arriving: what the digest needs of it. */
export type SkippedVersion = DigestRow;

const UNITS = ["body", "ink_data", "board_ink", "note_ink"];
const KINDS = ["created", "updated", "restored", "baseline", "set_aside", "removed"]; // `merged` comes with batch 6 (`m:` keys); refused until then
const AUTHOR_KINDS = ["person", "ai", "automatic", "session", "merge"];
const HASH = /^[0-9a-f]{64}$/;
const S_KEY = new RegExp(`^s:(${UUID_SOURCE}):(\\d{1,15}):(\\d{1,9})$`);
const DIGEST_KEY = /^[gb]:[0-9a-f]{64}$/;
/** The longest chunk a drawing is cut into: services/inkChunker.ts cuts by it, and a received chunk is refused beyond it (one number; spine does not import services). */
export const MAX_INK_CHUNK_CHARS = 64 * 1024;
/** The largest value a history item may carry or a manifest may make: a drawing's value travels whole in one line of the rows (services/stampedSnapshotStream.ts
 *  MAX_SNAPSHOT_LINE_BYTES), so none of its earlier values is larger. A text's earlier value is bounded the same way, not by a note's length (a merged view can be longer). */
const MAX_HISTORY_VALUE_CHARS = 64 * 1024 * 1024;

/** The most edits one version's edit may list: far above what a save makes (a rewrite of a whole long note worked out character by character is some
 *  thousands), and a bound on what a page can make this node walk. */
const MAX_EDIT_OPS = 1_000_000;

const ITEM_FIELDS: Record<string, readonly string[]> = {
  blob: ["kind", "hash", "content", "inkOnly", "base"], ink_chunk: ["kind", "noteId", "hash", "content"], ink_manifest: ["kind", "noteId", "hash", "chunks"], version: ["kind", "version"],
};
const VERSION_FIELDS = ["noteId", "unit", "key", "kind", "title", "contentHash", "at", "wall", "counter", "ordinal", "recordedBy", "authorKind", "authorId", "restoredFrom", "sourceName", "positions", "gen", "edit", "typingMarks"];
const EDIT_FIELDS = ["parents", "by", "source", "lands", "ops", "moves", "moveNotes"];
/** The kinds of version a node records an edit for (services/bodyEdits.ts; migration 307's commit check names the same three). */
const KINDS_WITH_EDIT = ["updated", "restored", "set_aside"];
const EDIT_BY = ["editor", "hash", "latest"], EDIT_SOURCES = ["typed", "derived", "system"], EDIT_LANDS = ["exact", "merged"];

/** SQL: the edit of version `v` as it travels (THE EDITS), null when it has none. */
const wireEditSql = `(SELECT jsonb_build_object('parents', to_jsonb(e.parent_keys[1:1]), 'by', e.parent_by, 'source', e.source, 'lands', e.lands, 'ops', e.ops)
     || CASE WHEN e.moves IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('moves', e.moves) END
     || CASE WHEN e.move_notes IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('moveNotes', e.move_notes) END
   FROM note_body_edits e WHERE v.unit = 'body' AND e.note_id = v.note_id AND e.version_key = v.version_key)`;
/** A version read with wireEditSql as `edit`, as it travels: one with no edit has no such field. */
const asWire = (row: WireVersion & { edit?: WireEdit | null; typingMarks?: TypingMarks | null }): WireVersion => {
  const { edit, typingMarks, ...version } = row;
  return { ...version, ...(edit ? { edit } : {}), ...(typingMarks ? { typingMarks } : {}) };
};

// ── Which versions ──────────────────────────────────────────────────────────────────────────────────────────────────────

/** A position that is in the history as of `cut` of `source`: one of another origin, or the source's own up to the cut. Over alias `p`. */
const positionAsOf = (src: string, cut: string) => `(p.origin <> ${src} OR p.seq <= ${cut})`;

/** The content of version `v` is held here: its blob, or (a drawing) this note's manifest with every chunk it lists. */
/** One row of `table` per key of the caller's list, looked up by its index: a join the planner may not turn into a scan of the whole table per chunk of keys
 *  (it does when the table is small next to the chunk, which makes reading the history part grow faster than the versions; snapshotHistoryCost.integration.test.ts). */
const byKey = (table: string, alias: string, on: string) => `CROSS JOIN LATERAL (SELECT * FROM ${table} ${alias} WHERE ${on} LIMIT 1) ${alias}`;
const receivedByKey = byKey("note_versions", "v", 'v.note_id = w."noteId" AND v.unit = w.unit AND v.version_key = w.key AND v.workspace_id = $1');
const versionByKey = byKey("note_versions", "v", "v.note_id = w.note AND v.unit = w.unit AND v.version_key = w.key");

const contentHeldSql = `(EXISTS (SELECT 1 FROM blobs b WHERE b.hash = v.content_hash)
  OR (v.unit <> 'body' AND EXISTS (SELECT 1 FROM ink_manifests m WHERE m.node_id = v.note_id AND m.hash = v.content_hash
        AND NOT EXISTS (SELECT 1 FROM generate_series(0, length(m.chunks) / 32 - 1) i
                         WHERE NOT EXISTS (SELECT 1 FROM ink_chunks c WHERE c.node_id = m.node_id AND c.hash = encode(substring(m.chunks FROM i * 32 + 1 FOR 32), 'hex'))))))`;


/** One sent version, as the plan keeps it. */
type Planned = { noteId: string; unit: string; key: string; contentHash: string | null };
/** The history part of a snapshot, worked out once (planHistory): what is sent, what was left out, what the drawings take, and the bases sent (THE BASES). */
type HistoryPlan = { workspaceId: string; source: string; cut: number; sent: Planned[]; leftOut: { all: number; body: number }; inkBytes: number; bases: string[] };

const CHUNK = 200;
const chunksOf = <T>(list: readonly T[], size = CHUNK): T[][] => Array.from({ length: Math.ceil(list.length / size) }, (_, i) => list.slice(i * size, (i + 1) * size));

/** The texts the live body heads of the notes the reader may read name as their base (`meta.base`, THE BASES) that this node holds as blobs and ties to that
 *  note (TIED TO ITS NOTE: a head's `meta.base` is the writer's word, so a hash of an unrelated text sends nothing), sorted: read with the rows, in their
 *  read snapshot (services/stampedSnapshot.ts readStampedPages), so the set is the one of the cut the history part goes with. Hashes only. */
export async function liveBodyBases(workspaceId: string, scopeOf: ScopeFactory): Promise<string[]> {
  const params: unknown[] = [workspaceId];
  const scope = scopeOf(params);
  return (await snapshotRows<{ hash: string }>(
    `SELECT DISTINCT h.hash FROM ${BODY_BASES_SQL} h
      WHERE h.workspace_id = $1
        AND ${scope.node("sync_uuid_or_null(h.row_key)")} AND EXISTS (SELECT 1 FROM blobs b WHERE b.hash = h.hash)
        AND ${baseTiedSql("sync_uuid_or_null(h.row_key)", "h.hash")}
      ORDER BY 1`, params)).rows.map((r) => r.hash);
}

/** The texts the live body heads of `notes` name as their base (THE BASES) that this node holds as blobs and ties to that note (TIED TO ITS NOTE: the head's
 *  word alone sends nothing), sorted: what a change bundle that sends those notes sends beside them (readBundleHistory). The notes are the ones the bundle
 *  carries, so already of the reader's scope. Hashes only. */
async function bodyBasesOf(workspaceId: string, notes: readonly string[]): Promise<string[]> {
  if (notes.length === 0) return [];
  return (await snapshotRows<{ hash: string }>(
    `SELECT DISTINCT h.hash FROM ${BODY_BASES_SQL} h
      WHERE h.workspace_id = $1 AND h.row_key = ANY($2::text[])
        AND EXISTS (SELECT 1 FROM blobs b WHERE b.hash = h.hash)
        AND ${baseTiedSql("sync_uuid_or_null(h.row_key)", "h.hash")}
      ORDER BY 1`, [workspaceId, [...new Set(notes)]])).rows.map((r) => r.hash);
}

/** Store the bases a checked change bundle carries (THE BASES; blobs, content-addressed: only those not here), before its rows, so what follows from the rows
 *  (the shown bodies: services/shownBody.ts) finds them. Whether or not this node takes the bundle's versions (a node whose snapshot history is not in takes
 *  none, spine/stampedImport.ts historyTaken): a base is what the note shows, not its history. A text already here is put again as services/blobs.ts putBlob
 *  does (its `created_at` is the last put): an orphan the cleanup would take is kept through the grace period, so a bundle taken in segments still finds it when its
 *  rows come in. As for putBlob, a refused bundle can leave unreferenced content until that cleanup. */
export async function storeBases(items: readonly HistoryItem[]): Promise<void> {
  await putTexts(items.filter((i): i is BlobItem => i.kind === "blob" && i.base === true));
}

type BlobItem = Extract<HistoryItem, { kind: "blob" }>;

/** Put the texts a file or a bundle carries: committed at once, on a connection of their own, as services/blobs.ts putBlob does (missing ones are stored, one
 *  already here counts as put again). The only way received texts enter `blobs`. Written in the receiving transaction instead, a text would be locked until that
 *  transaction ends, and the same transaction's derivation puts texts through putBlob (the text a note shows after a merge is often one the bundle carries): it
 *  would wait for itself until the statement timeout, and the bundle would be refused each time it is offered. A text that transaction deleted is put in it, for the
 *  same reason (spine/deletedTexts.ts). */
async function putTexts(blobs: readonly BlobItem[]): Promise<void> {
  for (const write of new Set(blobs.map((b) => textWriter(b.hash)))) await write(
    `INSERT INTO blobs (hash, content, size_bytes)
     SELECT DISTINCT ON (b.hash) b.hash, b.content, octet_length(b.content)
       FROM jsonb_to_recordset($1::jsonb) AS b(hash text, content text) ORDER BY b.hash
     ON CONFLICT (hash) DO UPDATE SET created_at = now()
       WHERE blobs.created_at < now() - interval '1 hour'`,
    [JSON.stringify(blobs.filter((b) => textWriter(b.hash) === write).map(({ hash, content }) => ({ hash, content })))]);
}

/** The history part of `workspaceId` as `source` holds it at `cut`, worked out in one statement over the workspace's versions (in the caller's read snapshot),
 *  and what the drawings' part of it takes. `bases`: what liveBodyBases gave with the rows; those still held go with it (as of the cut: a head ended since does
 *  not take its base out of the file). */
export async function planHistory(workspaceId: string, scopeOf: ScopeFactory, at: { source: string; cut: number; bases: readonly string[] }): Promise<HistoryPlan> {
  const params: unknown[] = [workspaceId];
  const scope = scopeOf(params);
  const src = `$${params.push(at.source)}`, upTo = `$${params.push(at.cut)}::bigint`;
  const rows = (await snapshotRows<{ note: string; unit: string; key: string; hash: string | null; held: boolean }>(
    `SELECT v.note_id::text AS note, v.unit, v.version_key AS key, v.content_hash AS hash, (v.content_hash IS NULL OR ${contentHeldSql}) AS held
       FROM note_versions v
      WHERE v.workspace_id = $1 AND ${scope.node("v.note_id")}
        AND EXISTS (SELECT 1 FROM note_version_positions p WHERE p.note_id = v.note_id AND p.unit = v.unit AND p.version_key = v.version_key AND ${positionAsOf(src, upTo)})
      ORDER BY v.note_id, v.unit COLLATE "C", v.version_key COLLATE "C"`, params)).rows;
  const sent = rows.filter((r) => r.held).map((r) => ({ noteId: r.note, unit: r.unit, key: r.key, contentHash: r.hash }));
  const missing = rows.filter((r) => !r.held);
  const bodyHashes = [...new Set(sent.filter((v) => v.unit === "body").map((v) => v.contentHash!))];
  const inkPairs = [...new Map(sent.filter((v) => v.unit !== "body" && v.contentHash).map((v) => [`${v.noteId}/${v.contentHash}`, v] as const)).values()];
  let inkBytes = 0;
  const seenNotes = new Set<string>();
  for (const part of chunksOf(inkPairs, 1000)) {
    const r = (await snapshotRows<{ manifests: string; blobs: string; notes: string[] | null }>(
      `WITH w AS (SELECT * FROM unnest($1::uuid[], $2::text[]) AS w(note, hash)),
            m AS (SELECT m.node_id, m.chunks FROM w ${byKey("ink_manifests", "m", "m.node_id = w.note AND m.hash = w.hash")})
       SELECT COALESCE((SELECT sum(length(m.chunks)) FROM m), 0)::text AS manifests,
              COALESCE((SELECT sum(b.size_bytes) FROM (SELECT DISTINCT hash FROM w) d ${byKey("blobs", "b", "b.hash = d.hash")} WHERE NOT (b.hash = ANY($3::text[]))), 0)::text AS blobs,
              (SELECT array_agg(DISTINCT node_id::text) FROM m) AS notes`,
      [part.map((v) => v.noteId), part.map((v) => v.contentHash), bodyHashes])).rows[0]!;
    inkBytes += Number(r.manifests) + Number(r.blobs);
    for (const n of r.notes ?? []) seenNotes.add(n);
  }
  // the chunks of the drawings that have a manifest in the part: what a receiver stores of them (each once per note)
  for (const part of chunksOf([...seenNotes], 1000)) {
    inkBytes += Number((await snapshotRows<{ n: string }>(`SELECT COALESCE(sum(size_bytes), 0)::text AS n FROM ink_chunks WHERE node_id = ANY($1::uuid[])`, [part])).rows[0]!.n);
  }
  const bases = at.bases.length === 0 ? [] : (await snapshotRows<{ hash: string }>(
    `SELECT b.hash FROM unnest($1::text[]) AS w(hash) ${byKey("blobs", "b", "b.hash = w.hash")} ORDER BY b.hash COLLATE "C"`, [[...new Set(at.bases)]])).rows.map((r) => r.hash);
  return { workspaceId, source: at.source, cut: at.cut, sent, leftOut: { all: missing.length, body: missing.filter((r) => r.unit === "body").length }, inkBytes, bases };
}

// ── Tied to its note ────────────────────────────────────────────────────────────────────────────────────────────────────
//
// TIED TO ITS NOTE (migration 312 note_base_links): which texts may go as a note's base, the one answer for the snapshot's history part and a change bundle.
// A body head's `meta.base` is written by the device that wrote the head, and blobs is one table for the whole server (no workspace, no note). So "a live head
// of a note the reader may read names H" says nothing about whose text H is: a device that knows the hash of a text it cannot read could name it and have it
// sent. A text goes as note N's base only when this node has its own tie between them:
//   - the content of one of N's body versions (note_versions);
//   - a text this node worked out as what N shows (services/shownBody.ts refreshShownBodies: a person's next write over that view names it);
//   - a text this node received as a base of N (a snapshot's history part, a change bundle), from a source that held the same tie.
// The last two are rows of note_base_links. They are this node's own record: never sent (a receiver records its own from what it receives), not in a digest
// (the digest counts the bases sent, not why), not in a backup (a backup writes what a note shows as its body: one head, no base), no node id in them; a note
// deleted for good takes its rows (the foreign key). A link whose text is gone (the cleanup took it) sends nothing: the sender reads the blob as well.

/** SQL: the text whose sha256 hex is `hash` is tied to note `note` on this node (both are SQL expressions of the caller's statement). */
const baseTiedSql = (note: string, hash: string): string => `(EXISTS (SELECT 1 FROM note_versions tv WHERE tv.note_id = ${note} AND tv.unit = 'body' AND tv.content_hash = ${hash})
  OR EXISTS (SELECT 1 FROM note_base_links tl WHERE tl.note_id = ${note} AND tl.hash = ${hash}))`;

/** Which of `hashes` are texts tied to note `noteId` on this node: a version of it, or one it showed or was sent as a base here. */
export async function tiedTextHashes(noteId: string, hashes: readonly string[]): Promise<Set<string>> {
  const rows = (await sql<{ hash: string }>`
    SELECT w.hash FROM (SELECT ${noteId}::uuid AS note, unnest(${[...new Set(hashes)]}::text[]) AS hash) w
     WHERE ${sql.raw(baseTiedSql("w.note", "w.hash"))}`.execute(db)).rows;
  return new Set(rows.map((r) => r.hash));
}

/** This node worked out `hash` as what `noteId` shows (services/shownBody.ts refreshShownBodies). In the caller's transaction. */
export const linkShownText = (workspaceId: string, noteId: string, hash: string): Promise<void> => tieBases(workspaceId, [{ note: noteId, hash }]);

/** The notes of `workspaceId` whose live body heads name one of `hashes` as their base, with the hash each names: what a received base is tied to (the source
 *  sent it only for such a note; spine/stampedImport.ts tieReceivedBases keeps those this database holds). Reads the heads only. */
export async function headsNamingBases(workspaceId: string, hashes: readonly string[]): Promise<{ note: string; hash: string }[]> {
  const wanted = [...new Set(hashes)].filter((h) => HASH.test(h));
  if (wanted.length === 0) return [];
  return (await sql<{ note: string; hash: string }>`
    SELECT DISTINCT h.row_key AS note, h.hash FROM ${sql.raw(BODY_BASES_SQL)} h
     WHERE h.workspace_id = ${workspaceId}::uuid AND h.hash = ANY(${wanted}::text[])`.execute(db)).rows
    .filter((r) => isLowerUuid(r.note));
}

/** Tie each (note, hash) here: this node may send the text as that note's base. In the caller's transaction; each note is one this database holds. */
export async function tieBases(workspaceId: string, ties: readonly { note: string; hash: string }[]): Promise<void> {
  if (ties.length === 0) return;
  await db.insertInto("note_base_links").values(ties.map((t) => ({ workspace_id: workspaceId, note_id: t.note, hash: t.hash }))).onConflict((oc) => oc.doNothing()).execute();
}

// ── Split notes ─────────────────────────────────────────────────────────────────────────────────────────────────────────

/** The notes of `workspaceId` (of `among`, when given) whose body holds two heads here. Ids only, whoever may read them. */
export async function splitBodyNotes(workspaceId: string, among: readonly string[] | null = null): Promise<string[]> {
  return (await snapshotRows<{ row_key: string }>(
    `SELECT DISTINCT row_key FROM sync_stamp_heads WHERE workspace_id = $1 AND table_name = 'content_nodes' AND field = 'body' AND ($2::text[] IS NULL OR row_key = ANY($2::text[]))`,
    [workspaceId, among])).rows.map((r) => r.row_key);
}

/** A version as it travels, carrying `marks` of typing or none (spine/typingMarks.ts). */
const carrying = (v: WireVersion, marks: TypingMarks | undefined): WireVersion => {
  const { typingMarks: _own, ...rest } = v;
  return marks ? { ...rest, typingMarks: marks } : rest;
};

/** What a device without the earlier versions takes of a checked bundle's history (THE VERSIONS THAT GO WITH THE HEADS), after the bundle's rows: those text
 *  versions, and of the content items only the texts they name. A full sender offers its whole history every time, so any other text would be stored again by
 *  every bundle, which keeps the cleanup from ever taking it. Empty when no version is wanted, so nothing at all is written. The last version taken of a note
 *  carries what all of them said of typing, put together; the others carry none (one copy a note, not one a version). */
export async function versionsForHeads(workspaceId: string, items: readonly HistoryItem[]): Promise<HistoryItem[]> {
  const texts = items.flatMap((i) => (i.kind === "version" && i.version.unit === "body" ? [i.version] : []));
  const named = [...new Set(texts.map((v) => v.noteId))];
  if (named.length === 0) return [];
  const split = new Set(await splitBodyNotes(workspaceId, named));
  // a head's version is the one its write made, known by the write's number or its time (services/bodyLineage.ts versionOfWrite)
  const heads = await readBodyWrites(workspaceId, named);
  const bySeq = new Set(heads.map((h) => `${h.note}/s:${h.origin}:${h.seq}`)), byTime = new Set(heads.map((h) => `${h.note}/${h.wall}/${h.counter}`));
  const wanted = (v: WireVersion) => split.has(v.noteId) || byTime.has(`${v.noteId}/${v.wall}/${v.counter}`) || bySeq.has(`${v.noteId}/${v.key.slice(0, v.key.lastIndexOf(":"))}`);
  const versions = texts.filter(wanted);
  if (versions.length === 0) return [];
  const marks = typingMarksByNote(texts), carrier = new Map(versions.map((v) => [v.noteId, v] as const));
  const taken = new Map(versions.map((v) => [v, carrying(v, carrier.get(v.noteId) === v ? marks.get(v.noteId) : undefined)] as const));
  const hashes = new Set(versions.map((v) => v.contentHash));
  return items.flatMap((i): HistoryItem[] => {
    if (i.kind === "blob") return hashes.has(i.hash) ? [i] : [];
    const version = i.kind === "version" ? taken.get(i.version) : undefined;
    return version ? [{ kind: "version", version }] : [];
  });
}

/** The history of a bundle taken page by page, as versionsForHeads needs it: a text and the version naming it may come on different pages, so the text versions
 *  are regrouped into rows that each hold them with the texts they name (at most `maxChars` of text, or one version), and what is kept of a row is decided from
 *  that row alone. A note's first version in a row carries what all of its versions in the bundle said of typing, put together (versionsForHeads then puts it on
 *  the one it keeps), counted in the row's size; the others carry none. The bases go in the first row, where the receiver ties them to their notes. Nothing else is left out: every other item (a drawing's version,
 *  its chunks and manifest, a text only drawings name) follows in its own page, in the page's order, since whether this node keeps them is decided when the row
 *  is taken (spine/stampedImport.ts takeBundleHistory), and by then it may keep every version. */
export function versionsWithTheirTexts(pages: readonly (readonly HistoryItem[])[], maxChars = 4 * 1024 * 1024): HistoryItem[][] {
  const history = pages.flat();
  const texts = new Map(history.flatMap((i) => (i.kind === "blob" ? [[i.hash, i] as const] : [])));
  const isTextVersion = (i: HistoryItem) => i.kind === "version" && i.version.unit === "body";
  const marks = typingMarksByNote(history.flatMap((i) => (i.kind === "version" ? [i.version] : [])));
  const marksSize = new Map([...marks].map(([note, m]) => [note, JSON.stringify(m).length] as const));
  const regrouped = new Set<HistoryItem>(history.filter((i) => i.kind === "blob" && i.base === true));
  const rows: HistoryItem[][] = [];
  let row: HistoryItem[] = [...regrouped], chars = 0, inRow = new Set<string>(), marked = new Set<string>();
  for (const item of history) {
    if (item.kind !== "version" || !isTextVersion(item)) continue;
    const { noteId } = item.version;
    const text = item.version.contentHash ? texts.get(item.version.contentHash) : undefined;
    const size = (text && !inRow.has(text.hash) ? text.content.length : 0) + (marked.has(noteId) ? 0 : marksSize.get(noteId) ?? 0);
    if (chars > 0 && chars + size > maxChars) { rows.push(row); row = []; chars = 0; inRow = new Set(); marked = new Set(); }
    if (text && !inRow.has(text.hash)) { row.push(text); inRow.add(text.hash); chars += text.content.length; regrouped.add(text); }
    const carries = !marked.has(noteId) && marks.has(noteId);
    if (carries) { marked.add(noteId); chars += marksSize.get(noteId)!; }
    row.push({ kind: "version", version: carrying(item.version, carries ? marks.get(noteId) : undefined) });
  }
  if (row.length) rows.push(row);
  for (const page of pages) {
    const rest = page.filter((i) => !isTextVersion(i) && !regrouped.has(i));
    if (rest.length) rows.push(rest);
  }
  return rows;
}

// ── Export ──────────────────────────────────────────────────────────────────────────────────────────────────────────────

/** The items of the history part, in the order a receiver takes them (content, then versions), each with its layer. Fetched by key from the plan, a chunk at a time,
 *  in the caller's read snapshot. */
export async function readHistoryItems(plan: HistoryPlan, add: (layer: "blobs" | "history", item: HistoryItem) => Promise<void>): Promise<void> {
  const bodyHashes = new Set(plan.sent.filter((v) => v.unit === "body").map((v) => v.contentHash!));
  const bases = new Set(plan.bases);
  // blobs: every content hash of a sent version that is stored whole, and every base (THE BASES), once, in hash order
  const hashes = [...new Set([...plan.sent.flatMap((v) => (v.contentHash ? [v.contentHash] : [])), ...plan.bases])].sort();
  for (const part of chunksOf(hashes)) {
    const rows = (await snapshotRows<{ hash: string; content: string }>(`SELECT b.hash, b.content FROM unnest($1::text[]) AS w(hash) ${byKey("blobs", "b", "b.hash = w.hash")} ORDER BY b.hash COLLATE "C"`, [part])).rows;
    for (const r of rows) {
      const blob: HistoryItem = { kind: "blob", hash: r.hash, content: r.content };
      await add("blobs", bases.has(r.hash) ? { ...blob, base: true } : bodyHashes.has(r.hash) ? blob : { ...blob, inkOnly: true });
    }
  }
  // a big drawing's versions: per note, the chunks its manifests list (each once), then the manifests
  const pairs = [...new Set(plan.sent.flatMap((v) => (v.unit !== "body" && v.contentHash ? [`${v.noteId}/${v.contentHash}`] : [])))].sort();
  let note: string | null = null;
  let chunksSent = new Set<string>();
  for (const part of chunksOf(pairs, 50)) {
    const manifests = (await snapshotRows<{ note: string; hash: string; chunks: string }>(
      `SELECT m.node_id::text AS note, m.hash, encode(m.chunks, 'hex') AS chunks
         FROM unnest($1::uuid[], $2::text[]) AS w(note, hash) ${byKey("ink_manifests", "m", "m.node_id = w.note AND m.hash = w.hash AND m.workspace_id = $3")}
        ORDER BY m.node_id, m.hash COLLATE "C"`,
      [part.map((p) => p.split("/")[0]!), part.map((p) => p.split("/")[1]!), plan.workspaceId])).rows;
    for (const m of manifests) {
      if (m.note !== note) { note = m.note; chunksSent = new Set(); }
      const wanted = [...new Set(chunkHashesOf(m.chunks))].filter((h) => !chunksSent.has(h));
      for (const chunk of chunksOf(wanted)) {
        const stored = (await snapshotRows<{ hash: string; content: string }>(
          `SELECT c.hash, c.content FROM unnest($2::text[]) WITH ORDINALITY AS w(hash, n) ${byKey("ink_chunks", "c", "c.node_id = $1::uuid AND c.hash = w.hash")} ORDER BY w.n`,
          [m.note, chunk])).rows;
        for (const c of stored) { chunksSent.add(c.hash); await add("blobs", { kind: "ink_chunk", noteId: m.note, hash: c.hash, content: c.content }); }
      }
      await add("blobs", { kind: "ink_manifest", noteId: m.note, hash: m.hash, chunks: m.chunks });
    }
  }
  // the versions, with their positions as of the cut
  for (const part of chunksOf(plan.sent)) {
    const rows = (await snapshotRows<WireVersion>(
      `SELECT v.note_id::text AS "noteId", v.unit, v.version_key AS key, v.kind, v.title, v.content_hash AS "contentHash", v.at, v.clock_wall::float8 AS wall,
              v.clock_counter AS counter, v.ordinal, v.recorded_by AS "recordedBy", v.author_kind AS "authorKind", v.author_id::text AS "authorId",
              v.restored_from AS "restoredFrom", v.source_name AS "sourceName", v.gen, v.typing_marks AS "typingMarks", ${wireEditSql} AS edit,
              (SELECT jsonb_agg(jsonb_build_array(p.origin, p.seq) ORDER BY p.origin COLLATE "C", p.seq) FROM note_version_positions p
                WHERE p.note_id = v.note_id AND p.unit = v.unit AND p.version_key = v.version_key AND ${positionAsOf("$4", "$5::bigint")}) AS positions
         FROM unnest($1::uuid[], $2::text[], $3::text[]) AS w(note, unit, key) ${versionByKey}
        ORDER BY v.note_id, v.unit COLLATE "C", v.version_key COLLATE "C"`,
      [part.map((v) => v.noteId), part.map((v) => v.unit), part.map((v) => v.key), plan.source, plan.cut])).rows;
    for (const version of rows) await add("history", { kind: "version", version: asWire(version) });
  }
}

const chunkHashesOf = (hex: string): string[] => {
  const out: string[] = [];
  for (let at = 0; at < hex.length; at += 64) out.push(hex.slice(at, at + 64));
  return out;
};

// ── Digest ──────────────────────────────────────────────────────────────────────────────────────────────────────────────

const contentKey = (unit: string, noteId: string, hash: string) => (unit === "body" ? `body:${hash}` : `ink:${noteId}:${hash}`);
/** The digest columns of each version of `v`, with its positions under `positions` (a condition over `p`), in the caller's statement. */
const digestRowSql = (positions: string) => `v.note_id::text || '/' || v.unit || '/' || v.version_key AS k, v.note_id::text || '/' || v.unit AS nu,
  note_version_digest(v.note_id, v.unit, v.version_key, v.kind, v.title, v.content_hash, v.at, v.clock_wall, v.clock_counter, v.ordinal, v.author_kind, v.author_id, v.restored_from, v.source_name,
    (SELECT jsonb_agg(jsonb_build_array(p.origin, p.seq) ORDER BY p.origin COLLATE "C", p.seq) FROM note_version_positions p
      WHERE p.note_id = v.note_id AND p.unit = v.unit AND p.version_key = v.version_key AND ${positions})) AS h,
  v.unit, v.restored_from AS "restoredFrom"`;

/** The two digests (all, text only) of a set of digest rows, `leftOut` as the source counted it. `bases`: the bases of the part (THE BASES), contents of both. */
function digestsOf(rows: readonly DigestRow[], leftOut: { all: number; body: number }, bases: readonly string[]): HistoryDigests {
  const of = (set: readonly DigestRow[], left: number): HistoryDigest => {
    const keys = new Set(set.map((r) => r.k));
    const dangling = set.filter((r) => r.restoredFrom !== null && !keys.has(`${r.nu}/${r.restoredFrom}`)).length;
    const contents = [...new Set([...set.flatMap((r) => (r.c ? [r.c] : [])), ...bases.map((h) => `base:${h}`)])].sort();
    const hashes = set.map((r) => r.h).sort();
    return { versions: set.length, versionsHash: sha256Hex(hashes.join(",")), contents: contents.length, contentsHash: sha256Hex(contents.join(",")), leftOut: left, dangling };
  };
  return { all: of(rows, leftOut.all), body: of(rows.filter((r) => r.unit === "body"), leftOut.body) };
}

/** What a source sends (the plan's versions), in the same read snapshot. */
export async function sentHistoryDigests(plan: HistoryPlan): Promise<HistoryDigests> {
  const rows: DigestRow[] = [];
  for (const part of chunksOf(plan.sent, 1000)) {
    const got = (await snapshotRows<Omit<DigestRow, "c">>(
      `SELECT ${digestRowSql(positionAsOf("$4", "$5::bigint"))}
         FROM unnest($1::uuid[], $2::text[], $3::text[]) AS w(note, unit, key) ${versionByKey}`,
      [part.map((v) => v.noteId), part.map((v) => v.unit), part.map((v) => v.key), plan.source, plan.cut])).rows;
    const planned = new Map<string, Planned>(part.map((v) => [`${v.noteId}/${v.unit}/${v.key}`, v]));
    for (const r of got) { const v = planned.get(r.k)!; rows.push({ ...r, c: v.contentHash ? contentKey(v.unit, v.noteId, v.contentHash) : null }); }
  }
  return digestsOf(rows, plan.leftOut, plan.bases);
}

/** A position `p` (of note_versions `v`) this node wrote itself: by its id now (`local`), or by an id it had before a restore gave it a new one (sync_origins
 *  vouched 'self-restore', migration 213) past what a file's source holds of that id (`heldBySource`, jsonb origin → number; the source sends the versions
 *  up to there, so those come again with its file). The one rule of what this node received and what is its own: removeReceivedVersions
 *  (spine/stampedImport.ts) keeps a version with any own position (no file: `'{}'`, so every version of a former id is kept), and receivedHistoryDigests
 *  counts one with any position that is not (the file's header: what the file brings back of a former id is counted, what it never had is not). */
export const ownPositionSql = (local: string, heldBySource: string): string => `(p.origin = ${local} OR (p.seq > COALESCE((${heldBySource} ->> p.origin)::bigint, 0)
  AND EXISTS (SELECT 1 FROM sync_origins o WHERE o.workspace_id = v.workspace_id AND o.origin = p.origin AND o.vouched_by = 'self-restore')))`;

/** How far a file's source holds each origin, by its header's `brought` (label → origin → number; it names the rows' labels, not the versions'): the most
 *  under any label, as boundOf vouches a page's positions. A source that holds an origin's rows further than its versions sends fewer than this counts, and
 *  the refill is refused (join_history_digest_mismatch), with nothing removed. */
export function heldHistoryOf(brought: Record<string, Record<string, number>>): Record<string, number> {
  const held: Record<string, number> = {};
  for (const of of Object.values(brought)) for (const [origin, n] of Object.entries(of)) held[origin] = Math.max(held[origin] ?? 0, n);
  return held;
}

/** What this node received: every version with a position that is not this node's own (ownPositionSql, `heldBySource` from the file's header), with those
 *  positions, and the versions it skipped (`skipped`, kept by the import). Its own versions (written here since the notes arrived: the workspace is in use while
 *  the history part comes; or before a restore renewed its id, and never sent to the source) are not in it. `leftOut`: what the source said it left out (a
 *  receiver cannot count it). `bases`: the bases its pages brought (sync_join.history_bases: each checked against its hash when it came, so counted whether or
 *  not a cleanup took it since). */
export async function receivedHistoryDigests(workspaceId: string, local: string, skipped: readonly SkippedVersion[], leftOut: { all: number; body: number }, bases: readonly string[], heldBySource: Record<string, number> = {}): Promise<HistoryDigests> {
  return digestsOf([...skipped, ...await receivedHistoryRows(workspaceId, local, heldBySource)], leftOut, bases);
}

/** Each version this node received (a position that is not its own), as the digest sees it: what receivedHistoryDigests adds up, and what the join dry run
 *  compares one by one (scripts/joinDryRun.ts: `k` its address, `h` its own digest). */
export const receivedHistoryEntries = async (workspaceId: string, local: string, heldBySource: Record<string, number> = {}): Promise<{ k: string; h: string }[]> =>
  (await receivedHistoryRows(workspaceId, local, heldBySource)).map((r) => ({ k: r.k, h: r.h }));

async function receivedHistoryRows(workspaceId: string, local: string, heldBySource: Record<string, number>): Promise<DigestRow[]> {
  const rows: DigestRow[] = [];
  for (let after: string[] | null = null; ;) {
    const params: unknown[] = [workspaceId, local, JSON.stringify(heldBySource)];
    const cursor: string = after ? ` AND (v.note_id, v.unit COLLATE "C", v.version_key COLLATE "C") > ($${params.push(after[0])}::uuid, $${params.push(after[1])}::text, $${params.push(after[2])}::text)` : "";
    const got: (Omit<DigestRow, "c"> & { note: string; key: string; hash: string | null; held: boolean })[] = (await snapshotRows<Omit<DigestRow, "c"> & { note: string; key: string; hash: string | null; held: boolean }>(
      `SELECT ${digestRowSql("p.origin <> $2")}, v.note_id::text AS note, v.version_key AS key, v.content_hash AS hash, (v.content_hash IS NOT NULL AND ${contentHeldSql}) AS held
         FROM note_versions v
        WHERE v.workspace_id = $1 AND EXISTS (SELECT 1 FROM note_version_positions p WHERE p.note_id = v.note_id AND p.unit = v.unit AND p.version_key = v.version_key AND NOT ${ownPositionSql("$2", "$3::jsonb")})${cursor}
        ORDER BY v.note_id, v.unit COLLATE "C", v.version_key COLLATE "C" LIMIT 1000`, params)).rows;
    for (const r of got) rows.push({ k: r.k, nu: r.nu, h: r.h, unit: r.unit, restoredFrom: r.restoredFrom, c: r.held ? contentKey(r.unit, r.note, r.hash!) : null });
    if (got.length < 1000) break;
    const last: { note: string; unit: string; key: string } = got[got.length - 1]!;
    after = [last.note, last.unit, last.key];
  }
  return rows;
}

// ── Import ──────────────────────────────────────────────────────────────────────────────────────────────────────────────

const isObject = (o: unknown): o is Record<string, unknown> => typeof o === "object" && o !== null && !Array.isArray(o);
const isText = (v: unknown, max = 1_000_000): v is string | null => v === null || (typeof v === "string" && v.length <= max);
const isWhole = (n: unknown): n is number => Number.isSafeInteger(n) && (n as number) >= 0;
const isLowerUuid = (v: unknown): v is string => typeof v === "string" && isUuid(v) && v === v.toLowerCase();
const onlyFields = (o: Record<string, unknown>, allowed: readonly string[]) => Object.keys(o).every((k) => allowed.includes(k));

/** What a page of the history part may name: the origins the snapshot vouches for (its source, the source's former ids, the other origins it holds) and how far
 *  each goes (the source: its cut; a former id: what the source holds of it; another origin: the most the source holds of it under any label). */
/** `localBound`: a change bundle may carry a version that also travels from THIS node (a copy it sent, relayed back with another position): up to this node's own
 *  last number. A snapshot never may (absent: this node's origin is refused). */
type HistoryVouch = { source: string; cut: number; former: Record<string, number>; brought: Record<string, Record<string, number>>; local: string; localBound?: number };

/** How far `vouch` lets an origin's versions go, or null when it does not vouch for the origin. */
function boundOf(vouch: HistoryVouch, origin: string): number | null {
  if (origin === vouch.local) return vouch.localBound ?? null;
  if (origin === vouch.source) return vouch.cut;
  if (Object.hasOwn(vouch.former, origin)) return vouch.former[origin]!;
  const held = Object.values(vouch.brought).flatMap((of) => (Object.hasOwn(of, origin) ? [of[origin]!] : []));
  return held.length ? Math.max(...held) : null;
}

/** Whether version `v` (already of the right form) is what its key says it is (§2.2): an `s:` key names a position the version travels from and its ordinal;
 *  a `g:` or `b:` key is worked out from what the version is, so a copy can be checked; `b:` is a baseline; `m:` comes with batch 6. */
function keyFits(v: WireVersion): boolean {
  if (v.key.startsWith("s:")) {
    const m = S_KEY.exec(v.key);
    return m !== null && v.kind !== "baseline" && Number(m[3]) === v.ordinal && v.positions.some(([o, n]) => o === m[1] && n === Number(m[2]));
  }
  if (!DIGEST_KEY.test(v.key)) return false;
  if (v.key.startsWith("b:")) return v.kind === "baseline" && v.key === baselineVersionKey(v.noteId, v.unit, v.contentHash);
  // a backup's carried baseline is stored as a baseline under the key of the save it was sent as (`created`: spine/importedHistory.ts)
  return v.key === legacyVersionKey(v.noteId, v.unit, v.kind === "baseline" ? "created" : v.kind, v.contentHash, v.title, v.at);
}

const movesFit = (moves: unknown): boolean => Array.isArray(moves) && moves.length > 0 && moves.length <= MAX_BLOCK_MOVES
  && moves.every((m) => isObject(m) && onlyFields(m, BLOCK_MOVE_FIELDS) && asBlockMoveRecord(m) !== null);

const moveNotesFit = (notes: unknown): boolean => Array.isArray(notes) && notes.length > 0 && notes.length <= MAX_BLOCK_MOVES
  && notes.every((n) => isObject(n) && onlyFields(n, MOVE_NOTE_FIELDS) && asMoveNote(n) !== null);

/** Whether the `edit` of version `v` (already of the right form itself) is an edit of the format (THE EDITS): only a written text version (an `s:` key, a kind a
 *  node records an edit for) has one; it names one other version by a key, says how it was found, worked out and landed in the format's words, and its ops are
 *  well formed and insert no more than a value can hold, and its moves and notes, if any, are records. Whether they fit the text they are made on is asked with that
 *  text (storeEdits); the records are what the minting node checked, and are kept as sent. */
function editFits(v: WireVersion & { edit: unknown }): boolean {
  const e = v.edit;
  if (!isObject(e) || !onlyFields(e, EDIT_FIELDS)) return false;
  if (v.unit !== "body" || !S_KEY.test(v.key) || !KINDS_WITH_EDIT.includes(v.kind)) return false;
  if (!Array.isArray(e.parents) || e.parents.length !== 1) return false;
  const parent: unknown = e.parents[0];
  if (typeof parent !== "string" || !(S_KEY.test(parent) || DIGEST_KEY.test(parent)) || parent === v.key) return false;
  if (typeof e.by !== "string" || !EDIT_BY.includes(e.by) || typeof e.source !== "string" || !EDIT_SOURCES.includes(e.source) || typeof e.lands !== "string" || !EDIT_LANDS.includes(e.lands)) return false;
  if (!Array.isArray(e.ops) || e.ops.length > MAX_EDIT_OPS || !bodyEditOpsAreWellFormed(e.ops)) return false;
  if (e.moves !== undefined && !movesFit(e.moves)) return false;
  if (e.moveNotes !== undefined && !moveNotesFit(e.moveNotes)) return false;
  let inserted = 0;
  for (const op of e.ops) { inserted += op[2].length; if (inserted > MAX_HISTORY_VALUE_CHARS) return false; }
  return true;
}

/** The form of every item of a page and what each can be checked against without the database (docs/decisions/sync-trust-line.md, the first layer): no field
 *  but the format's; a content item's text hashes to the hash it names and is not larger than a value can be; a version's fields are of their kinds, its key is
 *  the key of what it is, its positions are of origins the snapshot vouches for and no further than it holds them. Refused whole otherwise. */
export function checkHistoryItems(page: Pick<HistoryPage, "layer" | "items">, vouch: HistoryVouch, side: HistorySide = "join"): void {
  if (!Array.isArray(page.items)) throw refuse(side, { join: "join_history_shape", bundle: "bundle_history_shape" }, "a page's items are a list");
  let highestWall = 0;
  for (const item of page.items as unknown[]) {
    if (!isObject(item) || typeof item.kind !== "string" || !Object.hasOwn(ITEM_FIELDS, item.kind) || !onlyFields(item, ITEM_FIELDS[item.kind]!)) {
      throw refuse(side, { join: "join_history_shape", bundle: "bundle_history_shape" }, "an item of the history part is one of its kinds, with its fields and no other");
    }
    const content = item.kind !== "version";
    if (content !== (page.layer === "blobs")) throw refuse(side, { join: "join_history_shape", bundle: "bundle_history_shape" }, "an item of a kind its layer does not hold");
    if (content) {
      if (typeof item.hash !== "string" || !HASH.test(item.hash)) throw refuse(side, { join: "join_history_shape", bundle: "bundle_history_shape" }, "content is named by its sha256");
      if (item.kind !== "blob" && !isLowerUuid(item.noteId)) throw refuse(side, { join: "join_history_shape", bundle: "bundle_history_shape" }, "a drawing's content names its note");
      if (item.kind === "blob" && item.inkOnly !== undefined && item.inkOnly !== true) throw refuse(side, { join: "join_history_shape", bundle: "bundle_history_shape" }, "a blob says it is a drawing's only, or nothing");
      if (item.kind === "blob" && item.base !== undefined && (item.base !== true || item.inkOnly !== undefined)) throw refuse(side, { join: "join_history_shape", bundle: "bundle_history_shape" }, "a blob says it is a base (a text), or nothing");
      // a base is not held to a note's length: a merged view (two heads' lines) has no such bound, nor has an editor's base_markdown or a note older than
      // the bound, and the database holds them (docs/decisions/sync-trust-line.md, the first layer); MAX_HISTORY_VALUE_CHARS below bounds it as any value
      if (item.kind === "ink_manifest") {
        if (typeof item.chunks !== "string" || item.chunks.length === 0 || item.chunks.length % 64 !== 0 || !/^[0-9a-f]+$/.test(item.chunks)) throw refuse(side, { join: "join_history_shape", bundle: "bundle_history_shape" }, "a manifest lists chunk hashes of 32 bytes each");
        continue; // its hash is the whole value's: checked once its chunks are in (writeHistoryItems)
      }
      if (typeof item.content !== "string") throw refuse(side, { join: "join_history_shape", bundle: "bundle_history_shape" }, "content is a text");
      if (item.content.length > (item.kind === "ink_chunk" ? MAX_INK_CHUNK_CHARS : MAX_HISTORY_VALUE_CHARS)) throw refuse(side, { join: "join_history_shape", bundle: "bundle_history_shape" }, "content longer than it can be");
      if (!contentMatchesHash(item.content, item.hash)) throw refuse(side, { join: "join_history_hash", bundle: "bundle_history_hash" }, "content does not match the hash it is sent under");
      continue;
    }
    const v = item.version as Record<string, unknown>;
    // before its form is read: a title written as a sealed envelope (spine/spaceSealing.ts ENVELOPE_PLACES) is a sealed value, not a malformed version
    const sealed = isObject(v) ? sealedVersionProblem(v) : null;
    if (sealed) throw new HistoryRefused(422, `${side}_sealed_value`, `${sealed}: this node cannot take sealed values yet`);
    if (!isObject(v) || !onlyFields(v, VERSION_FIELDS)) throw refuse(side, { join: "join_history_shape", bundle: "bundle_history_shape" }, "a version is an object with the fields of the format and no other");
    const fine = isLowerUuid(v.noteId) && typeof v.unit === "string" && UNITS.includes(v.unit) && typeof v.key === "string"
      && typeof v.kind === "string" && KINDS.includes(v.kind) && !(v.unit === "body" && v.kind === "removed")
      && (v.contentHash === null ? v.kind === "removed" : typeof v.contentHash === "string" && HASH.test(v.contentHash))
      && typeof v.at === "string" && isImportedAt(v.at) && (v.wall === null || isWhole(v.wall)) && (v.counter === null || isWhole(v.counter))
      && isWhole(v.ordinal) && isText(v.title) && (v.unit === "body" || v.title === null)
      && isNodeId(v.recordedBy)
      && typeof v.authorKind === "string" && AUTHOR_KINDS.includes(v.authorKind)
      && (v.authorId === null || (v.authorKind === "person" && isLowerUuid(v.authorId)))
      && (v.restoredFrom === null || (typeof v.restoredFrom === "string" && (S_KEY.test(v.restoredFrom) || DIGEST_KEY.test(v.restoredFrom)) && v.restoredFrom !== v.key))
      && isText(v.sourceName, 10_000)
      && isWhole(v.gen) && v.gen >= 1
      && Array.isArray(v.positions) && v.positions.length > 0 && v.positions.length <= 64
      && v.positions.every((p) => Array.isArray(p) && p.length === 2 && typeof p[0] === "string" && isWhole(p[1]));
    if (!fine) throw refuse(side, { join: "join_history_shape", bundle: "bundle_history_shape" }, "a version that does not say what it is in the format");
    for (const [origin, seq] of v.positions as [string, number][]) {
      const bound = boundOf(vouch, origin);
      if (bound === null) throw refuse(side, { join: "join_history_shape", bundle: "bundle_history_shape" }, "a version that travels from an origin the snapshot does not vouch for");
      if (seq > bound) throw refuse(side, { join: "join_history_shape", bundle: "bundle_history_shape" }, "a version of an origin beyond what the snapshot holds of it");
    }
    if (!keyFits(v as unknown as WireVersion)) throw refuse(side, { join: "join_history_shape", bundle: "bundle_history_shape" }, "a version whose key is not the key of what it is");
    if (v.edit !== undefined && !editFits(v as unknown as WireVersion & { edit: unknown })) throw refuse(side, { join: "join_history_shape", bundle: "bundle_history_shape" }, "a version whose edit is not an edit of the format");
    if (v.typingMarks !== undefined && !(v.unit === "body" && typingMarksFit(v.typingMarks))) throw refuse(side, { join: "join_history_shape", bundle: "bundle_history_shape" }, "a version whose typing marks are not marks of the format");
    if (typeof v.wall === "number") highestWall = Math.max(highestWall, v.wall);
  }
  assertForeignClockWithinBound(highestWall);
}

/** The notes a page's items name (a version's, a drawing's content's). */
export const notesNamedBy = (items: readonly HistoryItem[]): string[] =>
  [...new Set(items.flatMap((i) => (i.kind === "version" ? [i.version.noteId] : i.kind === "blob" ? [] : [i.noteId])))];

/** Of the notes a page names, as the import reads them (spine/stampedImport.ts): those this database holds that have a version list (a note, a board or a
 *  tag, not a system note: note_version_in_scope), those it holds that have none, and those it deleted for good. */
type HistoryNotes = { held: ReadonlySet<string>; withoutVersions: ReadonlySet<string>; goneForGood: ReadonlySet<string>;
  /** the generation each held note is in here (sync_note_gen): a version of another generation is not stored (permanent-delete redesign §2.9) */
  gens: ReadonlyMap<string, number>;
  /** a bundle's receiver only: notes alive by their stamps that the merge did not make here (their parent is gone here); their versions are not stored and hold the
   *  history number back (writeBundleHistory `heldBack`), never refused: the note may be made here later */
  notMadeHere?: ReadonlySet<string> };

/** The first steps of writing checked history items, one rule for a snapshot's page and a bundle: every note they name is one this node holds with a version list,
 *  or deleted for good (`unknown_note` otherwise); the blobs kept in `scope` are stored (only those not there). Returns which notes keep their versions and which
 *  items `scope` keeps (`body`: the texts, and the blobs not marked as a drawing's only). */
async function startWritingHistory(items: readonly HistoryItem[], notes: HistoryNotes, scope: HistoryScope, side: HistorySide) {
  for (const n of notesNamedBy(items)) {
    if (notes.withoutVersions.has(n)) throw refuse(side, { join: "join_history_shape", bundle: "bundle_history_shape" }, "a version of a note that has no version list (a tag or the system's own)");
    if (!notes.held.has(n) && !notes.goneForGood.has(n) && !notes.notMadeHere?.has(n)) throw refuse(side, { join: "join_history_unknown_note", bundle: "bundle_history_unknown_note" }, "a version or a drawing's content names a note this device never had");
  }
  const keep = (noteId: string) => notes.held.has(noteId);
  /** a version is stored when its note is held here, in the generation it was made in; one of an earlier (or later) generation is skipped like one of a note deleted
   *  for good (permanent-delete redesign §2.9, §5 「#1988 合進去之後要改什麼」 point 2) */
  const keepVersion = (v: WireVersion) => notes.held.has(v.noteId) && notes.gens.get(v.noteId) === v.gen;
  const kept = (i: HistoryItem): boolean => scope === "all" || (i.kind === "blob" ? !i.inkOnly : i.kind === "version" && i.version.unit === "body");
  await putTexts(items.filter((i): i is BlobItem => i.kind === "blob" && kept(i)));
  return { keep, keepVersion, kept };
}

/** Write a checked page's items: content first (only what is not there), then the versions (only those not there; one held with another identity refuses the
 *  page) with every position they came with. In scope `body` the drawings' history is left out (their versions, chunks, manifests and the blobs only they name).
 *  A version of a note deleted for good here is not stored: it comes back in `skipped`, with what the digest needs of it. A note this node never had, or one
 *  that has no version list, refuses the page. Runs in the caller's transaction; a refusal rolls the page back whole. */
export async function writeHistoryItems(workspaceId: string, items: readonly HistoryItem[], notes: HistoryNotes, scope: HistoryScope, side: HistorySide = "join",
  brought: readonly string[] = contentsBroughtBy(items)): Promise<{ stored: number; skipped: SkippedVersion[]; bases: string[] }> {
  const { keep, keepVersion, kept } = await startWritingHistory(items, notes, scope, side);
  const chunks = items.filter((i): i is Extract<HistoryItem, { kind: "ink_chunk" }> => i.kind === "ink_chunk" && keep(i.noteId) && kept(i));
  if (chunks.length) {
    await snapshotRows(`INSERT INTO ink_chunks (workspace_id, node_id, hash, content, size_bytes) SELECT $1::uuid, c."noteId", c.hash, c.content, octet_length(c.content)
                          FROM jsonb_to_recordset($2::jsonb) AS c("noteId" uuid, hash text, content text) ON CONFLICT (node_id, hash) DO NOTHING`,
      [workspaceId, JSON.stringify(chunks.map((c) => ({ noteId: c.noteId, hash: c.hash, content: c.content })))]);
  }
  for (const m of items) {
    if (m.kind !== "ink_manifest" || !keep(m.noteId) || !kept(m)) continue;
    if (!(await storeManifest(workspaceId, m, side))) throw refuse(side, { join: "join_history_shape", bundle: "bundle_history_shape" }, "a manifest lists a chunk that did not come before it");
  }

  const versions = items.flatMap((i) => (i.kind === "version" && kept(i) ? [i.version] : []));
  const toStore = versions.filter(keepVersion);
  const skipped = await wireVersionDigests(versions.filter((v) => !keepVersion(v)));
  await storeVersions(workspaceId, toStore, side, brought);
  return { stored: toStore.length, skipped, bases: basesNamedBy(items) };
}

/** Store a drawing's manifest once every chunk it lists is here: the whole value its chunks make, as the source had it, must hash to the manifest's hash (§3.4).
 *  Its size is added up first, from what is stored, so a manifest that lists one chunk a million times is refused before anything is joined. False (nothing
 *  written) when a chunk it lists is not here yet. */
async function storeManifest(workspaceId: string, m: { noteId: string; hash: string; chunks: string }, side: HistorySide): Promise<boolean> {
  const parts = chunkHashesOf(m.chunks);
  const sizes = new Map((await snapshotRows<{ hash: string; n: number }>(`SELECT hash, char_length(content) AS n FROM ink_chunks WHERE node_id = $1::uuid AND hash = ANY($2::text[])`,
    [m.noteId, [...new Set(parts)]])).rows.map((r) => [r.hash, r.n] as const));
  if (!parts.every((p) => sizes.has(p))) return false;
  if (parts.reduce((sum, p) => sum + sizes.get(p)!, 0) > MAX_HISTORY_VALUE_CHARS) throw refuse(side, { join: "join_history_shape", bundle: "bundle_history_shape" }, "a manifest makes a value larger than a value can be");
  const stored = new Map((await snapshotRows<{ hash: string; content: string }>(`SELECT hash, content FROM ink_chunks WHERE node_id = $1::uuid AND hash = ANY($2::text[])`,
    [m.noteId, [...sizes.keys()]])).rows.map((r) => [r.hash, r.content] as const));
  const value = parts.map((p) => stored.get(p)!).join("");
  if (!contentMatchesHash(value, m.hash)) throw refuse(side, { join: "join_history_hash", bundle: "bundle_history_hash" }, "a drawing's chunks do not make the value its manifest names");
  await snapshotRows(`INSERT INTO ink_manifests (workspace_id, node_id, hash, chunks, size_bytes) VALUES ($1, $2, $3, decode($4, 'hex'), $5) ON CONFLICT (node_id, hash) DO NOTHING`,
    [workspaceId, m.noteId, m.hash, m.chunks, Buffer.byteLength(value, "utf8")]);
  return true;
}

// ── Content came with it ────────────────────────────────────────────────────────────────────────────────────────────────
//
// CONTENT CAME WITH IT: a received version names its content by hash, and blobs is one table for the whole server (every workspace's texts, versions, values).
// So "the content is here" says nothing about whose it is: a sender that knows the hash of a text it cannot read could send a version of a note it shares whose
// content is that hash, without the text; stored, that version would make this node send the text on (as the version's content, and as the note's base: a
// version of the note is a tie, TIED TO ITS NOTE) and show it in the note's history. A version is stored only when its content came with the same transfer (any
// page of the bundle, any `blobs` page of the history part: `brought`), or this node already holds it as the same note's: a version of that note and unit with
// that content, a link of that note (note_base_links), or a drawing's manifest of that note (manifests and chunks are kept per note). An honest sender always
// sends the content of every version it sends (readHistoryItems, readBundleHistory), so no honest transfer is refused (docs/decisions/sync-trust-line.md).

/** SQL: content `hash` of unit `unit` is held here as note `note`'s (all three are SQL expressions of the caller's statement). */
const contentOfTheNoteSql = (note: string, unit: string, hash: string): string => `(EXISTS (SELECT 1 FROM note_versions cv WHERE cv.note_id = ${note} AND cv.unit = ${unit} AND cv.content_hash = ${hash})
  OR (${unit} = 'body' AND EXISTS (SELECT 1 FROM note_base_links cl WHERE cl.note_id = ${note} AND cl.hash = ${hash}))
  OR (${unit} <> 'body' AND EXISTS (SELECT 1 FROM ink_manifests cm WHERE cm.node_id = ${note} AND cm.hash = ${hash})))`;

/** CONTENT CAME WITH IT for a whole checked bundle, before anything of it is written (one piece, or the plan of one taken in segments): every version's content is
 *  one of its blobs, a drawing's manifest it brings for the same note, or held here as that note's (contentOfTheNoteSql), or the version is held here already.
 *  Read only. storeVersions asks the same as it writes. */
export async function assertContentCameWithIt(items: readonly HistoryItem[], side: HistorySide): Promise<void> {
  const blobs = new Set(contentsBroughtBy(items));
  const manifests = new Set(items.flatMap((i) => (i.kind === "ink_manifest" ? [`${i.noteId}/${i.hash}`] : [])));
  const open = items.flatMap((i) => (i.kind === "version" && i.version.contentHash && !blobs.has(i.version.contentHash) && !manifests.has(`${i.version.noteId}/${i.version.contentHash}`)
    ? [{ noteId: i.version.noteId, unit: i.version.unit, key: i.version.key, contentHash: i.version.contentHash }] : []));
  if (open.length === 0) return;
  if ((await snapshotRows(
    `SELECT 1 FROM jsonb_to_recordset($1::jsonb) AS w("noteId" uuid, unit text, key text, "contentHash" text)
      WHERE NOT EXISTS (SELECT 1 FROM note_versions v WHERE v.note_id = w."noteId" AND v.unit = w.unit AND v.version_key = w.key)
        AND NOT ${contentOfTheNoteSql('w."noteId"', "w.unit", 'w."contentHash"')}
      LIMIT 1`, [JSON.stringify(open)])).rows.length > 0) {
    throw refuse(side, { join: "join_history_shape", bundle: "bundle_history_shape" }, "a version whose content neither came with it nor is this note's here");
  }
}

/** The content items a transfer brings, by hash (CONTENT CAME WITH IT): its blobs. */
export const contentsBroughtBy = (items: readonly HistoryItem[]): string[] => [...new Set(items.flatMap((i) => (i.kind === "blob" ? [i.hash] : [])))];

/** Store checked versions of notes this node holds, whose content is here: only those not there (one held with another identity refuses), with every position
 *  they came with (a version held already gains the positions it came with now: §2.5, a set that only grows). */
/** A writer named by id is a person of this workspace, or someone this database no longer holds at all (a member removed since: their versions stay theirs);
 *  an id that is another kind of actor here (a session, an agent, a person of another workspace) is not one. */
async function checkWriters(workspaceId: string, versions: readonly WireVersion[], side: HistorySide): Promise<void> {
  const people = [...new Set(versions.flatMap((v) => (v.authorId ? [v.authorId] : [])))];
  if (people.length === 0) return;
  const other = (await snapshotRows<{ n: number }>(`SELECT count(*)::int AS n FROM actors WHERE id = ANY($2::uuid[]) AND NOT (workspace_id = $1 AND type = 'human')`, [workspaceId, people])).rows[0]!.n;
  if (other > 0) throw refuse(side, { join: "join_history_shape", bundle: "bundle_history_shape" }, "a version names as its writer someone who is not a person of this workspace");
}

/** A text version held already takes the typing marks it came with now, put together with its own as spine/typingMarks.ts does: taken twice, or two bundles
 *  in either order, it ends the same. (A device that keeps only some versions is given a note's marks on one it keeps, which it may hold already.) */
async function addTypingMarks(workspaceId: string, toStore: readonly WireVersion[], inserted: readonly { note: string; key: string; unit: string }[]): Promise<void> {
  const added = new Set(inserted.map((v) => `${v.note}/${v.unit}/${v.key}`));
  const came = new Map(toStore.flatMap((v) => (v.typingMarks && !added.has(`${v.noteId}/${v.unit}/${v.key}`) ? [[`${v.noteId}/${v.key}`, v.typingMarks] as const] : [])));
  if (came.size === 0) return;
  const keys = [...came.keys()].map((k) => k.split("/") as [string, string]);
  const held = (await snapshotRows<{ note: string; key: string; typing_marks: TypingMarks | null }>(
    `SELECT v.note_id::text AS note, v.version_key AS key, v.typing_marks FROM unnest($2::uuid[], $3::text[]) AS w(note, key)
       JOIN note_versions v ON v.workspace_id = $1 AND v.note_id = w.note AND v.unit = 'body' AND v.version_key = w.key`,
    [workspaceId, keys.map(([note]) => note), keys.map(([, key]) => key)])).rows;
  const changed = held.flatMap((r) => {
    const marks = typingMarksTogether([...(r.typing_marks ? [r.typing_marks] : []), came.get(`${r.note}/${r.key}`)!])!;
    return JSON.stringify(marks) === JSON.stringify(r.typing_marks) ? [] : [{ note: r.note, key: r.key, marks }];
  });
  if (changed.length === 0) return;
  await snapshotRows(
    `UPDATE note_versions v SET typing_marks = w.marks FROM jsonb_to_recordset($2::jsonb) AS w(note uuid, key text, marks jsonb)
      WHERE v.workspace_id = $1 AND v.note_id = w.note AND v.unit = 'body' AND v.version_key = w.key`, [workspaceId, JSON.stringify(changed)]);
}

async function storeVersions(workspaceId: string, toStore: readonly WireVersion[], side: HistorySide, brought: readonly string[]): Promise<{ versions: number; positions: number; edits: number }> {
  const added = { versions: 0, positions: 0, edits: 0 };
  if (toStore.length) {
    await checkWriters(workspaceId, toStore, side);
    const json = JSON.stringify(toStore);
    // an earlier text is not held to a note's length: a merged view, an editor's base_markdown and a note older than the bound are longer, and the database
    // holds them (docs/decisions/sync-trust-line.md, the first layer); MAX_HISTORY_VALUE_CHARS bounds its content as any value (checkHistoryItems)
    const missing = (await snapshotRows<{ receipt: string | null }>(
      `SELECT CASE WHEN w.unit <> 'body' THEN 'ink/' || w."noteId"::text || '/' || w."contentHash" END AS receipt FROM jsonb_to_recordset($2::jsonb) AS w("noteId" uuid, unit text, key text, "contentHash" text)
        WHERE w."contentHash" IS NOT NULL AND NOT (w."contentHash" = ANY($3::text[]))
          AND NOT EXISTS (SELECT 1 FROM note_versions v WHERE v.note_id = w."noteId" AND v.unit = w.unit AND v.version_key = w.key)
          AND NOT ${contentOfTheNoteSql('w."noteId"', "w.unit", 'w."contentHash"')}
        LIMIT 1`, [workspaceId, json, [...new Set(brought)]])).rows[0];
    if (missing) {
      // Never admit a missing drawing. If this join saw its manifest, the same pages can restore it after cleanup.
      if (side === "join" && missing.receipt && (await snapshotRows(
        `SELECT 1 FROM sync_join WHERE workspace_id = $1 AND history_brought ? $2::text`, [workspaceId, missing.receipt])).rows.length) {
        throw refuse(side, { join: "join_history_content_gone", bundle: "bundle_history_content_gone" }, "a drawing manifest was removed between pages", 409);
      }
      throw refuse(side, { join: "join_history_shape", bundle: "bundle_history_shape" }, "a version whose content neither came with it nor is this note's here");
    }
    const inserted = (await snapshotRows<{ note: string; key: string; unit: string }>(
      `WITH ins AS (INSERT INTO note_versions (workspace_id, note_id, unit, version_key, kind, title, content_hash, at, clock_wall, clock_counter, ordinal, recorded_by, author_kind, author_id, restored_from, source_name, gen, typing_marks)
       SELECT $1::uuid, v."noteId", v.unit, v.key, v.kind, v.title, v."contentHash", v.at, v.wall, v.counter, v.ordinal, v."recordedBy", v."authorKind", v."authorId", v."restoredFrom", v."sourceName", v.gen, v."typingMarks"
         FROM jsonb_to_recordset($2::jsonb) AS v("noteId" uuid, unit text, key text, kind text, title text, "contentHash" text, at text, wall bigint, counter int, ordinal int,
                                                 "recordedBy" text, "authorKind" text, "authorId" uuid, "restoredFrom" text, "sourceName" text, gen int, "typingMarks" jsonb)
       ON CONFLICT (note_id, unit, version_key) DO NOTHING RETURNING note_id, version_key, unit)
       SELECT note_id::text AS note, version_key AS key, unit FROM ins`, [workspaceId, json])).rows;
    added.versions = inserted.length;
    // a version this node already held must be the same version: one key, one identity (§2.2, history_version_clash)
    const clash = (await snapshotRows(
      `SELECT 1 FROM jsonb_to_recordset($2::jsonb) AS w("noteId" uuid, unit text, key text, kind text, title text, "contentHash" text, at text, wall bigint, counter int, ordinal int,
                                                      "authorKind" text, "authorId" uuid, "restoredFrom" text, "sourceName" text)
         ${receivedByKey}
        WHERE (v.kind, v.title, v.content_hash, CASE WHEN v.version_key LIKE 'b:%' THEN NULL ELSE v.at END, v.clock_wall, v.clock_counter, v.ordinal, v.author_kind, v.author_id, v.restored_from, v.source_name)
              IS DISTINCT FROM (w.kind, w.title, w."contentHash", CASE WHEN w.key LIKE 'b:%' THEN NULL ELSE w.at END, w.wall, w.counter, w.ordinal, w."authorKind", w."authorId", w."restoredFrom", w."sourceName")
        LIMIT 1`, [workspaceId, json])).rows.length > 0;
    if (clash) throw refuse(side, { join: "join_history_clash", bundle: "bundle_history_clash" }, "a version this device holds came again with other content: one of the two devices was restored or copied", 409);
    // its content came first (the blobs layer): a version whose content is not here any more (the cleanup took it in between; the same file sent again writes
    // the content pages again and puts it back) would make the commit check of migration 220 fail the page without a code
    const early = (await snapshotRows(
      `SELECT 1 FROM jsonb_to_recordset($2::jsonb) AS w("noteId" uuid, unit text, key text)
         ${receivedByKey}
        WHERE v.content_hash IS NOT NULL AND NOT ${contentHeldSql} LIMIT 1`, [workspaceId, json])).rows.length > 0;
    if (early) throw refuse(side, { join: "join_history_content_gone", bundle: "bundle_history_content_gone" }, "a version whose content is not on this device (any more)", 409);
    await addTypingMarks(workspaceId, toStore, inserted);
    added.positions = (await snapshotRows<{ n: number }>(
      `WITH ins AS (INSERT INTO note_version_positions (workspace_id, note_id, unit, version_key, origin, seq)
       SELECT $1::uuid, w."noteId", w.unit, w.key, p.value->>0, (p.value->>1)::bigint
         FROM jsonb_to_recordset($2::jsonb) AS w("noteId" uuid, unit text, key text, positions jsonb) CROSS JOIN LATERAL jsonb_array_elements(w.positions) AS p
       ON CONFLICT DO NOTHING RETURNING 1) SELECT count(*)::int AS n FROM ins`, [workspaceId, json])).rows[0]!.n;
    added.edits = await storeEdits(workspaceId, toStore, side, inserted.filter((v) => v.unit === "body"));
  }
  return added;
}

/** Where the next records sent again to a receiver start (`of` names the sender, workspace and receiver). In memory: after a restart it begins at the newest
 *  again, and goes on from there. */
const sentAgainFrom = new Map<string, number>();

/** The `seenParents` of a transfer: those of the versions among `items` as this node holds them, then, in what room is left, of the versions of the notes
 *  `again.notes`: a record a receiver could not get with its version (it came by way of a build without them) reaches it here, while the note still holds two
 *  versions. More than one transfer takes: each goes on where the last to this receiver stopped, the newest versions first, so every record gets there. */
export async function seenParentsOf(items: readonly HistoryItem[], again: { notes: readonly string[]; of: string } | null): Promise<SeenParents[]> {
  const sent = items.flatMap((i) => (i.kind === "version" && i.version.unit === "body" && i.version.edit ? [{ noteId: i.version.noteId, key: i.version.key }] : []));
  const columns = `SELECT e.note_id::text AS "noteId", e.version_key AS key, e.parent_keys[2:] AS parents`;
  const ofItems = sent.length === 0 ? [] : (await snapshotRows<SeenParents>(
    `${columns} FROM jsonb_to_recordset($1::jsonb) AS w("noteId" uuid, key text) ${byKey("note_body_edits", "e", 'e.note_id = w."noteId" AND e.version_key = w.key')}
      WHERE cardinality(e.parent_keys) > 1 ORDER BY 1, 2 LIMIT ${MAX_SEEN_PER_PAGE}`, [JSON.stringify(sent)])).rows;
  if (!again?.notes.length) return ofItems;
  const held = (await snapshotRows<SeenParents>(
    `${columns} FROM note_body_edits e JOIN note_versions v ON v.note_id = e.note_id AND v.unit = 'body' AND v.version_key = e.version_key
      WHERE e.note_id = ANY($1::uuid[]) AND cardinality(e.parent_keys) > 1
      ORDER BY COALESCE(v.clock_wall, 0) DESC, v.clock_counter DESC NULLS LAST, e.note_id, e.version_key`, [again.notes])).rows;
  const listed = new Set(ofItems.map((s) => `${s.noteId}/${s.key}`));
  const out = [...ofItems];
  const start = held.length ? (sentAgainFrom.get(again.of) ?? 0) % held.length : 0;
  let looked = 0;
  for (; looked < held.length && out.length < MAX_SEEN_PER_PAGE; looked++) {
    const record = held[(start + looked) % held.length]!;
    if (!listed.has(`${record.noteId}/${record.key}`)) out.push(record);
  }
  if (held.length) sentAgainFrom.set(again.of, (start + looked) % held.length);
  return out;
}

/** Add `seenParents` to the edits held here that do not have them yet; an entry whose edit is not held here changes nothing. The same version named with
 *  other parents refuses the transfer, as two different edits of one version do. Call after the versions are written. Returns the notes it changed. */
export async function storeSeenParents(workspaceId: string, seen: unknown, side: HistorySide): Promise<string[]> {
  if (!seenParentsAreWellFormed(seen)) throw refuse(side, { join: "join_history_shape", bundle: "bundle_history_shape" }, "what versions say they also hold is not in its form");
  if (!seen?.length) return [];
  const json = JSON.stringify(seen);
  const wanted = `jsonb_to_recordset($1::jsonb) AS w("noteId" uuid, key text, parents jsonb)`;
  const keys = "ARRAY(SELECT jsonb_array_elements_text(w.parents))";
  const changed = (await snapshotRows<{ note: string }>(`UPDATE note_body_edits e SET parent_keys = e.parent_keys[1:1] || ${keys} FROM ${wanted}
      WHERE e.note_id = w."noteId" AND e.version_key = w.key AND e.workspace_id = $2 AND cardinality(e.parent_keys) = 1 RETURNING e.note_id::text AS note`, [json, workspaceId])).rows;
  const other = (await snapshotRows(`SELECT 1 FROM ${wanted} JOIN note_body_edits e ON e.note_id = w."noteId" AND e.version_key = w.key AND e.workspace_id = $2
      WHERE e.parent_keys[2:] IS DISTINCT FROM ${keys} LIMIT 1`, [json, workspaceId])).rows.length > 0;
  if (other) throw refuse(side, { join: "join_history_clash", bundle: "bundle_history_clash" }, "a version this device holds came again with another edit: one of the two devices was restored or copied", 409);
  return [...new Set(changed.map((r) => r.note))];
}

/** The most text (in characters) storeEdits reads of the versions edits are made on in one statement. */
const EDIT_PARENTS_PER_READ_CHARS = 8 * 1024 * 1024;

type EditAddress = { note: string; key: string };
type Replay = EditAddress & { hash: string; size: number; target: string; lands: string; ops: BodyEditOp[] };

/** Only newly installed parents can make an earlier edit checkable. Check those before comparing a resend with the stored copy:
 *  a correct replacement may arrive on the same page as its missing parent. */
async function storeEdits(workspaceId: string, versions: readonly WireVersion[], side: HistorySide, parents: EditAddress[]): Promise<number> {
  if (parents.length) {
    const pending = (await snapshotRows<Replay>(
      `SELECT e.note_id::text AS note, e.version_key AS key, b.hash, char_length(b.content) AS size, v.content_hash AS target, e.lands, e.ops
         FROM jsonb_to_recordset($1::jsonb) AS p(note uuid, key text)
         JOIN note_body_edits e ON e.note_id = p.note AND e.parent_keys[1] = p.key AND e.workspace_id = $2
         JOIN note_versions v ON v.note_id = e.note_id AND v.unit = 'body' AND v.version_key = e.version_key
         JOIN note_versions pv ON pv.note_id = p.note AND pv.unit = 'body' AND pv.version_key = p.key AND pv.gen = e.gen
         JOIN blobs b ON b.hash = pv.content_hash`, [JSON.stringify(parents), workspaceId])).rows;
    const invalid = await invalidEdits(pending);
    if (invalid.length) {
      // A transfer nested in a mutation must respect the initiating actor's restrictions.
      const actor = currentCascadeActor();
      if (actor) assertUndoableBy(actor);
      await snapshotRows(
        `DELETE FROM note_body_edits e USING jsonb_to_recordset($1::jsonb) AS w(note uuid, key text)
          WHERE e.note_id = w.note AND e.version_key = w.key AND e.workspace_id = $2`, [JSON.stringify(invalid), workspaceId]);
    }
  }
  const withEdit = versions.filter((v): v is WireVersion & { edit: WireEdit } => v.edit !== undefined);
  if (withEdit.length === 0) return 0;
  const rowsOf = (list: readonly (WireVersion & { edit: WireEdit })[]) =>
    JSON.stringify(list.map((v) => ({ noteId: v.noteId, key: v.key, parent: v.edit.parents[0], gen: v.gen, by: v.edit.by, source: v.edit.source, lands: v.edit.lands, ops: v.edit.ops, moves: v.edit.moves, move_notes: v.edit.moveNotes })));
  const json = rowsOf(withEdit);
  const cols = `w("noteId" uuid, key text, parent text, gen int, by text, source text, lands text, ops jsonb, moves jsonb, move_notes jsonb)`;
  // New edits and potential clashes, each with the hash and size of its parent's text when this node holds that version and its text
  const fresh = (await snapshotRows<{ note: string; key: string; hash: string | null; size: number | null; clash: boolean }>(
    `SELECT w."noteId"::text AS note, w.key, pb.hash, pb.n AS size, e.version_key IS NOT NULL AS clash
       FROM jsonb_to_recordset($1::jsonb) AS ${cols}
       LEFT JOIN note_body_edits e ON e.note_id = w."noteId" AND e.version_key = w.key
       LEFT JOIN LATERAL (SELECT b.hash, char_length(b.content) AS n FROM note_versions pv JOIN blobs b ON b.hash = pv.content_hash
                           WHERE pv.note_id = w."noteId" AND pv.unit = 'body' AND pv.version_key = w.parent AND pv.gen = w.gen LIMIT 1) pb ON true
      WHERE e.version_key IS NULL OR (e.parent_keys[1:1], e.parent_by, e.source, e.lands, e.ops, e.moves, e.move_notes)
            IS DISTINCT FROM (ARRAY[w.parent], w.by, w.source, w.lands, w.ops, w.moves, w.move_notes)`, [json])).rows;
  if (fresh.length === 0) return 0;
  const byAddr = new Map(withEdit.map((v) => [`${v.noteId}/${v.key}`, v] as const));
  const checks: Replay[] = [];
  const wanted = new Set<string>();
  for (const row of fresh) {
    const addr = `${row.note}/${row.key}` as const;
    wanted.add(addr);
    const v = byAddr.get(addr)!;
    if (row.hash !== null) checks.push({ ...row, hash: row.hash, size: row.size!, target: v.contentHash!, lands: v.edit.lands, ops: v.edit.ops });
  }
  for (const r of await invalidEdits(checks)) wanted.delete(`${r.note}/${r.key}`);
  const accepted = withEdit.filter((v) => wanted.has(`${v.noteId}/${v.key}`));
  if (!accepted.length) return 0;
  const clash = fresh.some((r) => r.clash && wanted.has(`${r.note}/${r.key}`));
  if (clash) throw refuse(side, { join: "join_history_clash", bundle: "bundle_history_clash" }, "a version this device holds came again with another edit: one of the two devices was restored or copied", 409);
  return (await snapshotRows<{ n: number }>(
    `WITH ins AS (INSERT INTO note_body_edits (workspace_id, note_id, version_key, gen, parent_keys, parent_by, source, lands, ops, moves, move_notes)
     SELECT $1::uuid, v.note_id, v.version_key, v.gen, ARRAY[w.parent], w.by, w.source, w.lands, w.ops, w.moves, w.move_notes
       FROM jsonb_to_recordset($2::jsonb) AS ${cols} JOIN note_versions v ON v.note_id = w."noteId" AND v.unit = 'body' AND v.version_key = w.key
     ON CONFLICT (note_id, version_key) DO NOTHING RETURNING 1) SELECT count(*)::int AS n FROM ins`,
    [workspaceId, rowsOf(accepted)])).rows[0]!.n;
}

/** Read each parent once in bounded batches. Never log text or operations. */
async function invalidEdits(checks: Replay[]): Promise<EditAddress[]> {
  const invalid: EditAddress[] = [];
  const sizes = new Map(checks.map((r) => [r.hash, r.size]));
  const waiting = new Map<string, Replay[]>();
  for (const r of checks) {
    const group = waiting.get(r.hash) ?? [];
    group.push(r);
    waiting.set(r.hash, group);
  }
  const hashes = [...sizes.keys()].sort();
  for (let at = 0; at < hashes.length;) {
    const part: string[] = [];
    for (let chars = 0; at < hashes.length && (part.length === 0 || chars + sizes.get(hashes[at]!)! <= EDIT_PARENTS_PER_READ_CHARS); at++) { part.push(hashes[at]!); chars += sizes.get(hashes[at]!)!; }
    for (const b of (await snapshotRows<{ hash: string; content: string }>(`SELECT b.hash, b.content FROM unnest($1::text[]) AS w(hash) ${byKey("blobs", "b", "b.hash = w.hash")}`, [part])).rows) {
      for (const v of waiting.get(b.hash) ?? []) {
        const made = applyBodyEditOps(b.content, v.ops);
        if (made === null || (v.lands === "exact" && !contentMatchesHash(made, v.target))) {
          invalid.push({ note: v.note, key: v.key });
        }
      }
    }
  }
  if (invalid.length) log.warn("body-edits", "discarded edits that do not replay; kept their versions", { count: invalid.length });
  return invalid;
}

/** The bases a page's items bring (THE BASES), in the page's order. */
export const basesNamedBy = (items: readonly HistoryItem[]): string[] => items.flatMap((i) => (i.kind === "blob" && i.base === true ? [i.hash] : []));

/** The digest rows of versions as they travel, from the items themselves, by the same SQL function as a stored one's: those a receiver does not store (their
 *  note is gone for good here), and what the join dry run's source half sent (scripts/joinDryRun.ts). */
export async function wireVersionDigests(versions: readonly WireVersion[]): Promise<SkippedVersion[]> {
  if (versions.length === 0) return [];
  return (await snapshotRows<SkippedVersion>(
    `SELECT w."noteId"::text || '/' || w.unit || '/' || w.key AS k, w."noteId"::text || '/' || w.unit AS nu,
            note_version_digest(w."noteId", w.unit, w.key, w.kind, w.title, w."contentHash", w.at, w.wall, w.counter, w.ordinal, w."authorKind", w."authorId", w."restoredFrom", w."sourceName",
              (SELECT jsonb_agg(e ORDER BY (e->>0) COLLATE "C", (e->>1)::bigint) FROM jsonb_array_elements(w.positions) e)) AS h,
            CASE WHEN w."contentHash" IS NULL THEN NULL WHEN w.unit = 'body' THEN 'body:' || w."contentHash" ELSE 'ink:' || w."noteId" || ':' || w."contentHash" END AS c,
            w.unit, w."restoredFrom"
       FROM jsonb_to_recordset($1::jsonb) AS w("noteId" uuid, unit text, key text, kind text, title text, "contentHash" text, at text, wall bigint, counter int, ordinal int,
                                               "authorKind" text, "authorId" uuid, "restoredFrom" text, "sourceName" text, positions jsonb)`,
    [JSON.stringify(versions)])).rows;
}

// ── Change bundles (batch 4) ────────────────────────────────────────────────────────────────────────────────────────────
//
// A change bundle carries the versions another node lacks, by the HISTORY LABEL's numbers (§3.2–§3.3): the `note_versions` label of a Have, one number per origin,
// next to the labels of the stamped units and never taken from them (a node whose rows are complete and whose history is not must not let a third node think it holds
// that history: §3.3). A version is in a bundle when one of its positions (origin, seq) is above what the receiver holds of that origin and at most what the sender
// holds; it travels with its content: a text whole (a blob), a drawing's earlier value whole when it is stored as a blob, else its MANIFEST only, its chunks fetched by
// hash afterwards (§3.4; one value can be 30 MB). THE NUMBER FOLLOWS THE CONTENT: a received drawing version whose chunks are not all here waits in
// note_versions_waiting (migration 313) and holds back the number of the origins it travels from (waitingFloor) until they arrive (promoteWaitingVersions).
// Read in the bundle's one read snapshot, with its cut (spine/stampedBundle.ts THE CUT): a version and the stamps of its write commit in one transaction under one
// number, so the versions a read sees are exactly those up to its cut; the receiver stores what it lacks and adds the positions it did not know (§2.5).
// A version names the GENERATION of its note it was made in (WireVersion.gen): a receiver stores only those of the generation its note is in here (startWritingHistory).

/** The label of the history's numbers in a Have (spine/stampedBundle.ts): not a stamped table, so never in CARRIED_LABELS and never written by haveOfAll. */
export const HISTORY_LABEL = "note_versions";
/** A second number per origin in sync_origins.have, of a node that keeps the text history only (spine/stampedBundle.ts historyTaken `body`): the TEXT versions are
 *  here up to it, the drawings' were left out. Never in a Have: such a node asks from it (historyAskedOf), so it is not sent the same versions again, and still
 *  claims nothing of that origin's history to others. A node that takes every version does not read it, so what was left out is asked for again. */
export const TEXT_HISTORY_LABEL = "note_versions_text";

/** Per origin, the lowest number a version waiting for its content holds back: this node's history number of that origin stops below it. A waiting version holds back
 *  only the positions it was received at above what this node then held of their origin (`holdsBack`): a number this node had already said it holds is never taken
 *  back. A broken one (its chunks do not make the value its manifest names) holds nothing back: no sender can complete it. */
export async function waitingFloor(workspaceId: string): Promise<Map<string, number>> {
  return new Map((await snapshotRows<{ origin: string; first: string }>(
    `SELECT p.value->>0 AS origin, min((p.value->>1)::bigint)::text AS first
       FROM note_versions_waiting w CROSS JOIN LATERAL jsonb_array_elements(COALESCE(w.version->'holdsBack', '[]'::jsonb)) AS p
      WHERE w.workspace_id = $1 AND NOT w.broken GROUP BY 1`, [workspaceId])).rows
    .map((r) => [r.origin, Number(r.first)] as const));
}

/** What this node holds of each origin's versions: the history number it wrote (`stored`, sync_origins.have's history label), never past a version still waiting
 *  for its content. The one rule of "held" for the history label (spine/stampedBundle.ts historyHeldOf uses it for every reader: a request's `have`, a bundle's
 *  `holds`, the receiver's gap check). */
export function heldHistory(stored: Readonly<Record<string, number>>, floor: ReadonlyMap<string, number>): Record<string, number> {
  return Object.fromEntries(Object.entries(stored).map(([o, n]) => [o, floor.has(o) ? Math.min(n, floor.get(o)! - 1) : n]));
}

/** The versions a bundle carries (and their content), read in the caller's read snapshot: those with a position (o, s), `base[o] < s ≤ holds[o]`, of a note the reader
 *  may read (`scopeOf`) and whose content this node holds. One the reader may not read, or whose content is not here, is WITHHELD: `withheld[o]` is the lowest such
 *  number of each origin, and the receiver's number stops below it (as the rows do, I5). Each version carries its positions up to what the sender holds of their
 *  origin, and its note's generation. Items: content first (blobs, manifests), then the versions. */
export async function readBundleHistory(workspaceId: string, scopeOf: ScopeFactory, range: { base: Readonly<Record<string, number>>; holds: Readonly<Record<string, number>> },
  add: (item: HistoryItem) => void, notesSent: readonly string[]): Promise<{ withheld: Record<string, number> }> {
  // THE BASES first: the texts the body heads of the notes this bundle sends name as their base, held here, whatever the history label says (a receiver that takes
  // the note's heads now needs them to show the merge; its history numbers do not cover a text no version names). The receiver stores them before the rows
  // (spine/stampedImport.ts storeBases), so what follows from the rows already finds them.
  const bases = await bodyBasesOf(workspaceId, notesSent);
  for (const part of chunksOf(bases)) {
    for (const b of (await snapshotRows<{ hash: string; content: string }>(`SELECT b.hash, b.content FROM unnest($1::text[]) AS w(hash) ${byKey("blobs", "b", "b.hash = w.hash")} ORDER BY b.hash COLLATE "C"`, [part])).rows) {
      add({ kind: "blob", hash: b.hash, content: b.content, base: true });
    }
  }
  const basesSent = new Set(bases);
  const origins = Object.keys(range.holds).filter((o) => range.holds[o]! > (range.base[o] ?? 0)).sort();
  const withheld: Record<string, number> = {};
  if (origins.length === 0) return { withheld };
  const params: unknown[] = [workspaceId, origins, origins.map((o) => range.base[o] ?? 0), origins.map((o) => range.holds[o]!)];
  const scope = scopeOf(params);
  const rows = (await snapshotRows<{ note: string; unit: string; key: string; hash: string | null; readable: boolean; held: boolean; at: [string, number][] }>(
    `WITH r AS (SELECT * FROM unnest($2::text[], $3::bigint[], $4::bigint[]) AS r(origin, base, upto)),
          k AS (SELECT p.note_id, p.unit, p.version_key, jsonb_agg(jsonb_build_array(p.origin, p.seq)) AS at
                  FROM r JOIN note_version_positions p ON p.workspace_id = $1 AND p.origin = r.origin AND p.seq > r.base AND p.seq <= r.upto
                 GROUP BY p.note_id, p.unit, p.version_key)
     SELECT v.note_id::text AS note, v.unit, v.version_key AS key, v.content_hash AS hash, (${scope.node("v.note_id")}) AS readable,
            (v.content_hash IS NULL OR ${contentHeldSql}) AS held, k.at
       FROM k JOIN note_versions v ON v.note_id = k.note_id AND v.unit = k.unit AND v.version_key = k.version_key
      ORDER BY v.note_id, v.unit COLLATE "C", v.version_key COLLATE "C"`, params)).rows;
  const sent: Planned[] = [];
  for (const r of rows) {
    if (r.readable && r.held) { sent.push({ noteId: r.note, unit: r.unit, key: r.key, contentHash: r.hash }); continue; }
    for (const [o, seq] of r.at) withheld[o] = Math.min(withheld[o] ?? Infinity, Number(seq));
  }
  // content: each blob once (by hash; a base already sent above is not sent again), a drawing stored as chunks as its manifest only (its chunks are fetched by hash: readChunks)
  const hashes = [...new Set(sent.flatMap((v) => (v.contentHash && !basesSent.has(v.contentHash) ? [v.contentHash] : [])))].sort();
  const inBlobs = new Set<string>();
  for (const part of chunksOf(hashes)) {
    for (const b of (await snapshotRows<{ hash: string; content: string }>(`SELECT b.hash, b.content FROM unnest($1::text[]) AS w(hash) ${byKey("blobs", "b", "b.hash = w.hash")} ORDER BY b.hash COLLATE "C"`, [part])).rows) {
      inBlobs.add(b.hash);
      add({ kind: "blob", hash: b.hash, content: b.content });
    }
  }
  const pairs = [...new Set(sent.flatMap((v) => (v.unit !== "body" && v.contentHash && !inBlobs.has(v.contentHash) ? [`${v.noteId}/${v.contentHash}`] : [])))].sort();
  for (const part of chunksOf(pairs)) {
    for (const m of (await snapshotRows<{ note: string; hash: string; chunks: string }>(
      `SELECT m.node_id::text AS note, m.hash, encode(m.chunks, 'hex') AS chunks
         FROM unnest($1::uuid[], $2::text[]) AS w(note, hash) ${byKey("ink_manifests", "m", "m.node_id = w.note AND m.hash = w.hash AND m.workspace_id = $3")}
        ORDER BY m.node_id, m.hash COLLATE "C"`, [part.map((p) => p.split("/")[0]!), part.map((p) => p.split("/")[1]!), workspaceId])).rows) {
      add({ kind: "ink_manifest", noteId: m.note, hash: m.hash, chunks: m.chunks });
    }
  }
  const held = JSON.stringify(range.holds);
  for (const part of chunksOf(sent)) {
    for (const version of (await snapshotRows<WireVersion>(
      `SELECT v.note_id::text AS "noteId", v.unit, v.version_key AS key, v.kind, v.title, v.content_hash AS "contentHash", v.at, v.clock_wall::float8 AS wall,
              v.clock_counter AS counter, v.ordinal, v.recorded_by AS "recordedBy", v.author_kind AS "authorKind", v.author_id::text AS "authorId",
              v.restored_from AS "restoredFrom", v.source_name AS "sourceName", v.gen, v.typing_marks AS "typingMarks", ${wireEditSql} AS edit,
              (SELECT jsonb_agg(jsonb_build_array(p.origin, p.seq) ORDER BY p.origin COLLATE "C", p.seq) FROM note_version_positions p
                WHERE p.note_id = v.note_id AND p.unit = v.unit AND p.version_key = v.version_key AND p.seq <= COALESCE(($4::jsonb ->> p.origin)::bigint, -1)) AS positions
         FROM unnest($1::uuid[], $2::text[], $3::text[]) AS w(note, unit, key) ${versionByKey}
        ORDER BY v.note_id, v.unit COLLATE "C", v.version_key COLLATE "C"`,
      [part.map((v) => v.noteId), part.map((v) => v.unit), part.map((v) => v.key), held])).rows) {
      add({ kind: "version", version: asWire(version) });
    }
  }
  return { withheld };
}

/** What a bundle's history did on the receiver, counting only what it WROTE (a bundle taken again writes none of it): versions stored, positions added (to a version
 *  stored now or held already), edits stored (THE EDITS: of a version stored now, or held already without one), versions now waiting for their chunks (new, or gaining a position while they wait), versions not stored because their note is gone
 *  for good here or is in another generation, and waiting versions found broken (their chunks make another value than their manifest names). */
export type BundleHistoryReport = { versions: number; positions: number; edits: number; waiting: number; skipped: number; broken: number };

/** The identity of a version as two copies compare it (§2.5): everything but its positions, recorded_by and generation; a baseline's time is this node's record. */
const identityOf = (v: WireVersion) => JSON.stringify([v.noteId, v.unit, v.key, v.kind, v.title, v.contentHash, v.key.startsWith("b:") ? null : v.at, v.wall, v.counter, v.ordinal,
  v.authorKind, v.authorId, v.restoredFrom, v.sourceName]);
/** A version as it waits: the wire version, and the positions it holds the history number back at (waitingFloor). */
type WaitingVersion = WireVersion & { holdsBack?: [string, number][] };
const sortedPositions = (ps: Iterable<[string, number]>): [string, number][] =>
  [...new Map([...ps].map((p) => [`${p[0]}/${p[1]}`, p] as const)).values()].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] - b[1]));

/**
 * Write the history of a checked bundle (checkHistoryItems, side `bundle`), in the caller's transaction, after its rows: its content (only what is not here), each
 * version not held yet (one held, or waiting, with another identity refuses the bundle: `bundle_history_clash`) and every position it came with. A drawing version
 * whose chunks are not all here waits (note_versions_waiting) with its manifest, holding back the history number at the positions above `stored` (what this node
 * held of each origin before this bundle); one the bundle names no content for is refused. `scope` `body`: the drawings' history is left out. A version of a note gone
 * for good here, or of another generation of it, is not stored (counted); a note this node never had refuses the bundle (`bundle_history_unknown_note`).
 */
export async function writeBundleHistory(workspaceId: string, items: readonly HistoryItem[], notes: HistoryNotes, scope: HistoryScope,
  stored: Readonly<Record<string, number>>, brought: readonly string[] = contentsBroughtBy(items)): Promise<BundleHistoryReport & { heldBack: Record<string, number> }> {
  const side: HistorySide = "bundle";
  if (items.some((i) => i.kind === "ink_chunk")) throw refuse(side, { join: "join_history_shape", bundle: "bundle_history_shape" }, "a bundle carries a drawing's manifest, its chunks are fetched by hash");
  const { keep, keepVersion, kept } = await startWritingHistory(items, notes, scope, side);
  /** manifests whose chunks are not all here: the versions naming them wait */
  const pending = new Map<string, string>();
  for (const m of items) {
    if (m.kind !== "ink_manifest" || !keep(m.noteId) || !kept(m)) continue;
    if (!(await storeManifest(workspaceId, m, side))) pending.set(`${m.noteId}/${m.hash}`, m.chunks);
  }
  const versions = items.flatMap((i) => (i.kind === "version" && kept(i) ? [i.version] : []));
  const toStore = versions.filter(keepVersion);
  /** per origin, the lowest position of a version not stored because its note is not made here: the history number stays below it */
  const heldBack: Record<string, number> = {};
  for (const v of versions) if (notes.notMadeHere?.has(v.noteId)) for (const [o, n] of v.positions) heldBack[o] = Math.min(heldBack[o] ?? Infinity, n);
  const addr = (v: WireVersion) => `${v.noteId}/${v.unit}/${v.key}`;
  const noteIds = [...new Set(toStore.map((v) => v.noteId))];
  // the copies of these versions that wait here: one key, one identity, whether it is stored now or waits on
  const waitingHere = new Map(noteIds.length === 0 ? [] : (await snapshotRows<{ k: string; version: WaitingVersion; chunks: string; broken: boolean }>(
    `SELECT note_id::text || '/' || unit || '/' || version_key AS k, version, encode(chunks, 'hex') AS chunks, broken FROM note_versions_waiting WHERE workspace_id = $1 AND note_id = ANY($2::uuid[])`,
    [workspaceId, noteIds])).rows.map((r) => [r.k, r] as const));
  for (const v of toStore) {
    const before = waitingHere.get(addr(v));
    if (before && identityOf(before.version) !== identityOf(v)) throw refuse(side, { join: "join_history_clash", bundle: "bundle_history_clash" }, "a version this device holds came again with other content: one of the two devices was restored or copied", 409);
  }
  // which of them this node cannot store yet: not held already, and their content is not here (a text's always comes with it; a drawing's may be waiting)
  const absent = new Set(toStore.length === 0 ? [] : (await snapshotRows<{ k: string }>(
    `SELECT w."noteId"::text || '/' || w.unit || '/' || w.key AS k
       FROM jsonb_to_recordset($1::jsonb) AS w("noteId" uuid, unit text, key text, "contentHash" text)
      WHERE w."contentHash" IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM note_versions v WHERE v.note_id = w."noteId" AND v.unit = w.unit AND v.version_key = w.key)
        AND NOT EXISTS (SELECT 1 FROM blobs b WHERE b.hash = w."contentHash")
        AND NOT (w.unit <> 'body' AND EXISTS (SELECT 1 FROM ink_manifests m WHERE m.node_id = w."noteId" AND m.hash = w."contentHash"
              AND NOT EXISTS (SELECT 1 FROM generate_series(0, length(m.chunks) / 32 - 1) i
                               WHERE NOT EXISTS (SELECT 1 FROM ink_chunks c WHERE c.node_id = m.node_id AND c.hash = encode(substring(m.chunks FROM i * 32 + 1 FOR 32), 'hex')))))`,
    [JSON.stringify(toStore.map((v) => ({ noteId: v.noteId, unit: v.unit, key: v.key, contentHash: v.contentHash })))])).rows.map((r) => r.k));
  const now = toStore.filter((v) => !absent.has(addr(v)));
  const later = toStore.filter((v) => absent.has(addr(v)));
  const added = await storeVersions(workspaceId, now, side, brought);
  let waiting = 0;
  if (later.length) {
    if (later.some((v) => v.unit === "body")) throw refuse(side, { join: "join_history_shape", bundle: "bundle_history_shape" }, "a text version comes with its text");
    await checkWriters(workspaceId, later, side);
    // the manifest of a waiting version: the one this bundle brought, or the one another version of the same content is waiting with (not a broken one)
    const manifestOf = new Map([...waitingHere.values()].filter((r) => !r.broken).map((r) => [`${r.version.noteId}/${r.version.contentHash}`, r.chunks] as const));
    for (const v of later) {
      const chunks = pending.get(`${v.noteId}/${v.contentHash}`) ?? manifestOf.get(`${v.noteId}/${v.contentHash}`);
      if (chunks === undefined) throw refuse(side, { join: "join_history_shape", bundle: "bundle_history_shape" }, "a drawing version comes with its content or its manifest");
      const before = waitingHere.get(addr(v));
      const positions = sortedPositions([...(before?.version.positions ?? []), ...v.positions]);
      // the positions above what this node held before this bundle: only those may hold the number back (a number it said it holds is never taken back)
      const holdsBack = sortedPositions([...(before?.version.holdsBack ?? []), ...v.positions.filter(([o, n]) => n > (stored[o] ?? 0))]);
      const fresh = before?.broken && pending.has(`${v.noteId}/${v.contentHash}`); // a broken copy and a new manifest for it: tried again
      if (before && !fresh && positions.length === before.version.positions.length && holdsBack.length === (before.version.holdsBack ?? []).length) continue; // nothing new
      const version: WaitingVersion = { ...v, recordedBy: before?.version.recordedBy ?? v.recordedBy, positions, holdsBack };
      await snapshotRows(
        `INSERT INTO note_versions_waiting (workspace_id, note_id, unit, version_key, content_hash, chunks, version) VALUES ($1, $2, $3, $4, $5, decode($6, 'hex'), $7::jsonb)
         ON CONFLICT (note_id, unit, version_key) DO UPDATE SET version = EXCLUDED.version,
           chunks = CASE WHEN $8 THEN EXCLUDED.chunks ELSE note_versions_waiting.chunks END, broken = note_versions_waiting.broken AND NOT $8`,
        [workspaceId, v.noteId, v.unit, v.key, v.contentHash, chunks, JSON.stringify(version), fresh === true]);
      waiting++;
    }
  }
  // a version that waited may be complete now (its content came with this bundle under another version, or its chunks are here since)
  const promoted = await promoteWaitingVersions(workspaceId, side, brought);
  return { versions: added.versions + promoted.versions, positions: added.positions + promoted.positions, edits: added.edits, waiting, skipped: versions.length - toStore.length, broken: promoted.broken, heldBack };
}

/** Move every waiting version whose content is here now into note_versions (its manifest stored, its hash checked: the chunks must make the value it names); the
 *  insert takes it out of the waiting table (trigger note_versions_stop_waiting, migration 313: a version is never both waiting and stored). One whose chunks are
 *  all here and make ANOTHER value is marked broken, not thrown: a lying manifest must not refuse every later bundle (the chunks can arrive by any way: a fetch,
 *  this node's own drawing, the current value of a received row), and a broken version holds no number back (waitingFloor). In the caller's transaction. */
async function promoteWaitingVersions(workspaceId: string, side: HistorySide = "bundle", brought: readonly string[] = []): Promise<{ moved: number; versions: number; positions: number; broken: number }> {
  const ready = (await snapshotRows<{ note: string; unit: string; key: string; hash: string; chunks: string; version: WaitingVersion; held: boolean }>(
    `SELECT w.note_id::text AS note, w.unit, w.version_key AS key, w.content_hash AS hash, encode(w.chunks, 'hex') AS chunks, w.version,
            (EXISTS (SELECT 1 FROM note_versions v WHERE v.note_id = w.note_id AND v.unit = w.unit AND v.version_key = w.version_key)
             OR (EXISTS (SELECT 1 FROM blobs b WHERE b.hash = w.content_hash) AND (w.content_hash = ANY($2::text[]) OR ${contentOfTheNoteSql("w.note_id", "w.unit", "w.content_hash")}))
             OR EXISTS (SELECT 1 FROM ink_manifests m WHERE m.node_id = w.note_id AND m.hash = w.content_hash)) AS held
       FROM note_versions_waiting w
      WHERE w.workspace_id = $1 AND NOT w.broken
        AND NOT EXISTS (SELECT 1 FROM generate_series(0, length(w.chunks) / 32 - 1) i
                         WHERE NOT EXISTS (SELECT 1 FROM ink_chunks c WHERE c.node_id = w.note_id AND c.hash = encode(substring(w.chunks FROM i * 32 + 1 FOR 32), 'hex')))
      ORDER BY w.note_id, w.unit COLLATE "C", w.version_key COLLATE "C"`, [workspaceId, [...new Set(brought)]])).rows;
  const out = { moved: 0, versions: 0, positions: 0, broken: 0 };
  for (const r of ready) {
    if (!r.held) {
      try {
        await storeManifest(workspaceId, { noteId: r.note, hash: r.hash, chunks: r.chunks }, side);
      } catch (e) {
        if (!(e instanceof HistoryRefused)) throw e;
        await snapshotRows(`UPDATE note_versions_waiting SET broken = true WHERE note_id = $1 AND unit = $2 AND version_key = $3`, [r.note, r.unit, r.key]);
        out.broken++;
        continue;
      }
    }
    const { holdsBack: _h, ...version } = r.version;
    // its value is the one its chunks make (storeManifest checked it, or a version or manifest of this note holds it): this note's content
    const added = await storeVersions(workspaceId, [version], side, r.held ? brought : [r.hash]);
    out.moved++; out.versions += added.versions; out.positions += added.positions; // the waiting copy goes with the insert (trigger note_versions_stop_waiting)
  }
  return out;
}

/** The chunks this node still lacks for its waiting versions (not the broken ones), by (note, hash): what it asks a sender for (readChunks there;
 *  services/stampedBundle.ts historyChunksWanted). Asked again after a cut-off fetch, only what is still missing. */
export async function wantedChunks(workspaceId: string, limit: number | null = null): Promise<{ noteId: string; hash: string }[]> {
  return (await snapshotRows<{ noteId: string; hash: string }>(
    `SELECT DISTINCT w.note_id::text AS "noteId", encode(substring(w.chunks FROM i * 32 + 1 FOR 32), 'hex') AS hash
       FROM note_versions_waiting w CROSS JOIN LATERAL generate_series(0, length(w.chunks) / 32 - 1) i
      WHERE w.workspace_id = $1 AND NOT w.broken
        AND NOT EXISTS (SELECT 1 FROM ink_chunks c WHERE c.node_id = w.note_id AND c.hash = encode(substring(w.chunks FROM i * 32 + 1 FOR 32), 'hex'))
      ORDER BY 1, 2 LIMIT $2`, [workspaceId, limit])).rows;
}

/** The most bytes of chunk content one fetch answers (a chunk is at most MAX_INK_CHUNK_CHARS): the asker asks again for the rest (wantedChunks). */
const CHUNKS_PER_FETCH_BYTES = 4 * 1024 * 1024;

/** The chunks of `wanted` this node holds, of notes the reader may read, as content items (in the caller's read snapshot), in the order asked, up to `maxBytes` of
 *  content (at least one chunk): the asker takes them and asks again for what is still missing. A pair it does not hold is left out. */
export async function readChunks(workspaceId: string, scopeOf: ScopeFactory, wanted: readonly { noteId: string; hash: string }[], maxBytes = CHUNKS_PER_FETCH_BYTES): Promise<HistoryItem[]> {
  const out: HistoryItem[] = [];
  let bytes = 0;
  for (const part of chunksOf(wanted)) {
    const params: unknown[] = [workspaceId, part.map((w) => w.noteId), part.map((w) => w.hash)];
    const scope = scopeOf(params);
    for (const c of (await snapshotRows<{ note: string; hash: string; content: string }>(
      `SELECT c.node_id::text AS note, c.hash, c.content FROM unnest($2::uuid[], $3::text[]) WITH ORDINALITY AS w(note, hash, n) ${byKey("ink_chunks", "c", "c.node_id = w.note AND c.hash = w.hash AND c.workspace_id = $1")}
        WHERE ${scope.node("c.node_id")} ORDER BY w.n`, params)).rows) {
      const size = Buffer.byteLength(c.content, "utf8");
      if (out.length > 0 && bytes + size > maxBytes) return out;
      out.push({ kind: "ink_chunk", noteId: c.note, hash: c.hash, content: c.content });
      bytes += size;
    }
  }
  return out;
}

/** Store fetched chunks (each checked: its content hashes to its hash, no longer than a chunk may be) that a waiting version lists, then move every version that
 *  is complete now (promoteWaitingVersions; one whose chunks make another value than its manifest names is marked broken). A chunk no waiting version wants is not
 *  stored (a fetch again after the versions moved stores nothing). In the caller's transaction; a chunk that is not what its hash says refuses the whole call. */
export async function writeChunks(workspaceId: string, items: readonly HistoryItem[]): Promise<{ stored: number; unwanted: number; promoted: number; broken: number }> {
  const side: HistorySide = "bundle";
  if (!Array.isArray(items) || !items.every((i) => isObject(i) && i.kind === "ink_chunk")) throw refuse(side, { join: "join_history_shape", bundle: "bundle_history_shape" }, "what is fetched by hash is a drawing's chunks");
  checkHistoryItems({ layer: "blobs", items: [...items] }, { source: "", cut: 0, former: {}, brought: {}, local: "" }, side);
  const wanted = new Set((await wantedChunks(workspaceId)).map((w) => `${w.noteId}/${w.hash}`));
  const chunks = (items as Extract<HistoryItem, { kind: "ink_chunk" }>[]).filter((c) => wanted.has(`${c.noteId}/${c.hash}`));
  if (chunks.length) {
    await snapshotRows(`INSERT INTO ink_chunks (workspace_id, node_id, hash, content, size_bytes) SELECT $1::uuid, c."noteId", c.hash, c.content, octet_length(c.content)
                          FROM jsonb_to_recordset($2::jsonb) AS c("noteId" uuid, hash text, content text) ON CONFLICT (node_id, hash) DO NOTHING`,
      [workspaceId, JSON.stringify(chunks.map((c) => ({ noteId: c.noteId, hash: c.hash, content: c.content })))]);
  }
  const promoted = await promoteWaitingVersions(workspaceId, side);
  return { stored: chunks.length, unwanted: items.length - chunks.length, promoted: promoted.moved, broken: promoted.broken };
}
