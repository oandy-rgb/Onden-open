// The import half of copying a workspace to an empty database with every row's write stamp kept (docs/architecture/proposals/
// add-device-snapshot-2026-11-15.md §3–4). THE ONE ENTRY that writes rows and the stamps that came with them, exactly as
// received. It is a named, counted exception to "writes go through spine/mutate.ts": there is no actor and no event, the
// authority is the database's own joining state (migration 204's sync_join), and the only caller is services/stampedJoin.ts
// (stampedImport.guard.test.ts lists the allowed callers; a route calls the service, never this file).
//
// WHY A SEPARATE ENTRY: the stamp triggers only stamp a column whose value changed (db/migrations/190), so rebuilding a row by
// "insert it old, update it new" leaves an edited field with the wrong stamp. Here the rows are written final and the stamps as
// they were; for that transaction the triggers stand aside (stamps.ts standAsideForImport) and write neither stamps nor
// structure_log lines. They are as before when the transaction ends.
//
// THE STATE MACHINE (sync_join, one row):  beginJoin → applyStampedPage × N (idempotent, any page again with the same content is
// a no-op) → markJoinDone (every page present, the receiver's digest equals the source's, no (origin, seq) with two contents, nothing
// left to stamp: ONE transaction) | cancelJoin (everything the snapshot wrote is removed and the empty shell is made again at once, with the
// person who was joining back in it; a process that dies half way is taken back the same way at the next boot, db.ts migrate()).
//
// WHO BECOMES WHO (the one rule): the person who joins is the signed-in owner of the empty database (the route needs that). Their sign-in
// is linked to ONE person of the snapshot, `hello.person`, who must be a human and the owner of the snapshot's workspace (a source only
// exports for its owner); so they have exactly that person's role there. Nothing else in a request body picks a person, a role or a
// permission; the workspace id it names is the id the database then has. A snapshot is as trusted as the owner of the empty database, who
// can already do anything to this machine. While joining, no ordinary write is accepted for the workspace (stamps.ts stampTransaction).
//
// WHAT IS REFUSED, before any write of the page: a stamp whose origin is this node (or anything but the snapshot's source, its former ids,
// the other origins it says it holds and genesis); a stamp beyond what the source says it holds of that origin (its cut, a former id's number,
// a brought origin's number for that label); a (origin, seq) that appears with two different contents; a batch whose highest clock reading is further ahead of this
// machine's clock than MAX_FOREIGN_CLOCK_AHEAD_MS; a table the classification does not carry; a column a snapshot does not carry
// (a membership epoch, an invitation, a sealed address); a row of another workspace; a person that signs in through the
// snapshot; a page whose number was applied with other content. The page is written in one savepoint: a refusal leaves nothing.

import { randomUUID } from "node:crypto";
import { sql } from "kysely";
import { db } from "../dbKysely.js";
import { assertActorsFromTheCentre } from "./actorsInBundles.js";
import { discardUnfinishedJoins, ensureShellWorkspace, planThisTransactionForTablesAsTheyAre, restoreShellPerson, withTransaction, type ShellPerson } from "../db.js";
import { nativeBypassEnabled } from "../nativeBypass.js";
import { cutToUnits, isUuid } from "@onden/markdown";
import { BROWSER_INK_HISTORY_LIMIT_BYTES } from "@onden/markdown/contract";
import { CodedStatusError } from "../statusError.js";
import type { ActorCtx } from "../types.js";
import { isSha256Hex, sha256Hex } from "../utils.js";
import { requirePerson } from "./authority.js";
import { withEventTransaction } from "./eventTransaction.js";
import { liveNodeSql, notTagNodeSql } from "./nodeSql.js";
import { STAMP_NUMBER_CLASH_SQL, assertForeignClockWithinBound, advanceClockFor, isNodeId, localNodeId, standAsideForImport, type ClockReading } from "./stamps.js";
import { CARRIED_LABELS, DISMISSED, UNIT_SOURCES, checkMergedRows, isDeleteHeld, jsonSourceOf, localSlugsOf, mayKeepValue, rowMatchOf, storeMergedRows, storeMergedUnits, type IncomingUnit, type RowsReport, type SkewGate, type UnitMergeReport } from "./stampedMerge/index.js";
import { BUNDLE_SCOPE, MAX_BROUGHT_ORIGINS, broughtBound, bundleOf, bundleRefused, haveAt, haveOfAll, historyAskedOf, historyTaken, normalizeHave, originsOf, realignedLabels, type Have } from "./stampedBundle.js";
import { joinPieces, type WirePage } from "./bundlePieces.js";
import { assertInboxEmpty, clearInbox, firstInboxHistory, firstInboxSegment, writeInboxHistory, writeInboxOutcome, inboxRowNumbers, lockInboxHeader, changesWhatIsHere, movesNote, planWithLeans, putInboxPage, readInboxPage, rowOfItem, workspacesWithInbox, writeInboxHeader, writeInboxSegment, type NoteHere, type SegmentLimits } from "./stampedInbox.js";
import { seenParentsAreWellFormed } from "./bodyParents.js";
import { carriedColumns, columnsEmptyUntilAllIn, compareDigests, computeSnapshotDigest, readCarriedRows, snapshotRows, type BundleItem, type ChangeBundle, type DigestDifference, type SnapshotItem, type StampedPage, type TableDigest, type WireStamp } from "./snapshotSql.js";
import { SHELL_EMPTY_CHECKS, SNAPSHOT_SPECS, snapshotSpec, wholeWorkspace, type SnapshotSpec } from "./snapshotTables.js";
import { SYSTEM_EXTERNAL_ID_SQL } from "./systemActor.js";
import { systemActorFor } from "./systemJobs.js";
import { SYNC_DATA_SHAPE_VERSION, mergeRulesOfShapes } from "./syncDataShape.js";
import { partsProblem, genProblem, madeBeforeSecondGeneration } from "./stampParts.js";
import { outerSealingProblem, sealedTextProblem, sealedValuesProblem, spaceSealingProblem, shreddedKeyProblem } from "./spaceSealing.js";
import { deriving, receivedDerivation } from "./receivedDerivation.js";
import { HISTORY_LABEL, TEXT_HISTORY_LABEL, assertContentCameWithIt, basesNamedBy, checkHistoryItems, contentsBroughtBy, headsNamingBases, storeBases, notesNamedBy, versionsForHeads, versionsWithTheirTexts, receivedHistoryDigests, heldHistoryOf, ownPositionSql, tieBases, storeSeenParents, writeBundleHistory, writeHistoryItems,
  type BundleHistoryReport, type HistoryDigests, type HistoryItem, type HistoryPage, type HistoryScope, type SkippedVersion } from "./historyLayer.js";
import { config } from "../config.js";
import { appendAll } from "@onden/markdown/contract";

class JoinRefused extends CodedStatusError {}
const refuse = (code: string, message: string, status: 400 | 409 | 413 | 422 = 422) => new JoinRefused(status, code, message);
/** A refusal of the join with a code the client can branch on (the stream form of the upload uses it for what is wrong with a line). */
export const joinRefused = refuse;

/** `shellPersonId`: the signed-in person of this (empty) database who is joining. Their row is saved with the join and put back if it is given
 *  up (cancelJoin) or cut off by a dead process (db.ts migrate()): a refused join leaves the same person, with the same sign-in, in the
 *  empty database. Null: the shell has no person of its own to keep. */
/** `former`: the ids the source had before it was restored and took a new one (StampedPage.former, the snapshot's first line), each with the highest
 *  number of it the source holds; their stamps are the source's own. Absent or `{}`: a source that was never restored.
 *  `brought`: the other origins the source holds, per label and origin as far as it holds them (StampedPage.brought, a Have of spine/stampedBundle.ts). Absent or `{}`: none. */
export type JoinInput = { workspaceId: string; sourceNode: string; cutSeq: number; personActorId: string; shellPersonId?: string | null; former?: Record<string, number>; brought?: Have };

type JoinRow = {
  workspace_id: string; source_node: string; cut_seq: string; source_former: Record<string, number>; source_brought: Record<string, Record<string, number>>; state: "joining" | "done"; person_actor_id: string | null;
  page_hashes: Record<string, string>; applied_through: number;
  /** The history part (migration 312): its pages' hashes, how far it is in, its state, what is kept of it, what the source left out, what this node skipped,
   *  and the bases its pages brought (spine/historyLayer.ts THE BASES). */
  history_hashes: Record<string, string>; history_through: number; history_state: HistoryState; history_scope: HistoryScope; history_left_out: number; history_skipped: SkippedVersion[];
  history_bases: string[];
  /** The file the history part comes from when it is not the join's own (a refill, beginHistoryRefill): its cut, former ids and other origins. */
  history_from: HistoryFrom | null;
};
type HistoryFrom = { cut: number; former: Record<string, number>; brought: Record<string, Record<string, number>> };
/** What the pages of the history part must say they are of, and what vouches for its positions: the join's own file, or the newer file of a refill. */
const historyHeader = (join: JoinRow) => ({
  source: join.source_node, cut: join.history_from?.cut ?? Number(join.cut_seq), former: join.history_from?.former ?? join.source_former, brought: join.history_from?.brought ?? join.source_brought,
});

/** How many former ids a snapshot may name. A server takes one more id each time it is restored from a backup (scripts/restore.sh), so the list is
 *  as long as the number of restores in its life; 32 restores is far past any server this is for, and the bound keeps a file from naming millions.
 *  The same bound as for the other origins it brings (spine/stampedBundle.ts MAX_BROUGHT_ORIGINS). */
const MAX_FORMER_IDS = MAX_BROUGHT_ORIGINS;

/** The snapshot says its source holds writes of THIS node (in `former` or `brought`): this database once sent bundles under the same node id, was emptied without taking a
 *  new one, and joins again. Refused (its own code: the copy is not damaged, this device has to start over with a new id, own-node-transport proposal §3.5), and before
 *  anything is written: the join would take those stamps as another node's, and this node would number its next writes again from 1 (review round 1, B6). */
const thisNodeNamed = () => refuse("join_origin_is_this_node", "the snapshot says its source holds writes made by this node, under this node's id: this device has to start over with a new node id", 409);

/** The `former` of a join, checked: at most MAX_FORMER_IDS node ids (not the source, not this node) with whole numbers. Refused whole otherwise. */
function checkedFormer(former: unknown, sourceNode: string, local: string | null): Record<string, number> {
  if (former === undefined) return {};
  const bad = () => refuse("join_bad_former", "the ids a restored source had before are an object of node ids and whole numbers");
  if (former === null || typeof former !== "object" || Array.isArray(former)) throw bad();
  const entries = Object.entries(former);
  if (entries.length > MAX_FORMER_IDS) throw refuse("join_bad_former", `a snapshot names at most ${MAX_FORMER_IDS} ids its source had before`);
  for (const [origin, n] of entries) {
    if (origin === local) throw thisNodeNamed();
    if (!isNodeId(origin) || origin === sourceNode || !Number.isSafeInteger(n) || (n as number) < 0) throw bad();
  }
  return former as Record<string, number>;
}

/** The `brought` of a join, checked (docs/decisions/sync-trust-line.md, the first layer): an object of carried labels, each an object of node ids with whole numbers;
 *  at most MAX_BROUGHT_ORIGINS origins over all labels; none of them the source, a former id of the source or genesis (this node: join_origin_is_this_node) (each of those is vouched for, or
 *  refused, in its own way). Refused whole otherwise (`join_bad_brought`). The form before data shape 6 (one number per origin) is refused too, never read as labels. */
function checkedBrought(brought: unknown, sourceNode: string, local: string | null, former: Record<string, number>): Record<string, Record<string, number>> {
  if (brought === undefined) return {};
  const bad = (why: string) => refuse("join_bad_brought", `the other origins a source holds are an object of carried labels, each an object of node ids and whole numbers (${why})`);
  if (!isObject(brought)) throw bad("not an object");
  const origins = new Set<string>();
  for (const [label, of] of Object.entries(brought)) {
    if (!CARRIED_LABELS.includes(label)) throw bad("a label a bundle does not carry, or one number per origin");
    if (!isObject(of)) throw bad("a label that is not an object");
    for (const [origin, n] of Object.entries(of)) {
      if (origin === local) throw thisNodeNamed();
      if (!isNodeId(origin)) throw bad("an origin that is not a node id");
      if (origin === sourceNode || Object.hasOwn(former, origin)) throw bad("the source itself or a former id of the source");
      if (!Number.isSafeInteger(n) || (n as number) < 0) throw bad("a number that is not a whole number");
      origins.add(origin);
    }
  }
  if (origins.size > MAX_BROUGHT_ORIGINS) throw refuse("join_bad_brought", `a snapshot names at most ${MAX_BROUGHT_ORIGINS} other origins its source holds`);
  return brought as Record<string, Record<string, number>>;
}


// The tables a fresh install already holds rows in (the class tags and settings the migrations make, the default and system spaces, the
// System account). Every OTHER carried table (spine/snapshotTables.json) must be empty in a shell: a new table added to the list is
// covered without anyone remembering this one. syncClasses.integration.test.ts checks that a freshly made database passes.
const INSTALL_TABLES = ["workspaces", "actors", "spaces", "space_members", "content_nodes", "node_tags", "function_refs"];

/** Whether the workspace this database made for itself is still the one it made: nothing in it was written by a person. Nothing is
 *  taken for empty because it looks empty in one table; the answer is "no" when ANY of these holds, and a database where someone
 *  already wrote is refused (it would be deleted whole):
 *    - a stamp with an author that is not genesis (every write through the write entry has an author; the install's own writes
 *      have none), in any table;
 *    - a domain event of anyone but the system (the sign-in's own ACTOR_CREATED is not one), or a second person, an agent other than the System account, a token, an AI
 *      connection or an uploaded file;
 *    - a row in any carried table that a fresh install leaves empty, or a note that is neither a tag nor made by the system.
 *  What it cannot see: a database whose history was pruned and whose people-made rows all carry genesis stamps (made before
 *  stamps existed, kept by migration 202) and sit only in the install-time tables above, as unedited tags or spaces. */
/** The codes of the checks that name a table by something a person recognises (the rest are `rows_of_<table>`). */
const TABLE_CHECK_CODES: Record<string, string> = { actor_prefs: "prefs" };

/** The signs that someone wrote in a workspace (each query finds any row = not empty), with the table-by-table ones a snapshot carries. */
function shellChecks(): { code: string; sql: string }[] {
  return [
    ...SHELL_EMPTY_CHECKS.map((check) => ({ code: check.code, sql: check.sql.replace("{systemExternalId}", SYSTEM_EXTERNAL_ID_SQL).replace("{notTag}", notTagNodeSql()) })),
    ...SNAPSHOT_SPECS.filter((spec) => !INSTALL_TABLES.includes(spec.table))
      .map((spec) => ({ code: TABLE_CHECK_CODES[spec.table] ?? `rows_of_${spec.table}`, sql: `SELECT 1 FROM "${spec.table}"` })), // the WHOLE table, not the rows a snapshot would select (a suggestion that was decided is not carried, but a shell that holds one was used)
  ];
}

async function shellIsEmpty(workspaceId: string): Promise<{ empty: true } | { empty: false; code: string }> {
  for (const check of shellChecks()) if ((await snapshotRows(`${check.sql} LIMIT 1`, [workspaceId])).rows.length > 0) return { empty: false, code: check.code };
  return { empty: true };
}

/** What a database holds that is a person's own, all of which a join deletes: COUNTS only, by kinds a person recognises (never a title or a text), so a
 *  confirmation can say what is about to go. A database a join accepts holds none of it. Each count is one of the signs shellIsEmpty looks for
 *  (`of` names the check by its code), so "what makes a database not empty" and "what a join deletes" are one definition and the install's own rows are in neither. */
export type JoinRemoval = { own_notes: number; trash: number; own_tags: number; spaces: number; files: number; prefs: number };
const REMOVAL_COUNTS: { key: keyof JoinRemoval; of: string; and?: () => string }[] = [
  // As the person counts them: a task in a note (a hidden child of it) is part of that note, and the trash holds what 「最近刪除」 lists (no hidden notes).
  { key: "own_notes", of: "own_notes", and: () => `${liveNodeSql()} AND NOT (hidden AND parent_id IS NOT NULL)` },
  { key: "trash", of: "own_notes", and: () => `NOT (${liveNodeSql()}) AND hidden = false` },
  { key: "own_tags", of: "own_tags" },
  { key: "spaces", of: "spaces" },
  { key: "files", of: "files" },
  { key: "prefs", of: "prefs" },
];

/** The one answer to "would this database accept a join": `beginJoin` acts on it and the read-only probe (services/stampedJoin.ts
 *  `joinReadiness`) returns it, so the two cannot disagree. `incoming` is the snapshot the join is for; the probe has none yet, so the one
 *  check that needs it (a snapshot made on this very node) is left to `beginJoin`.
 *  `kind` is the STABLE CODE of what made a database not empty: the `code` of a check in spine/snapshotTables.json `$shellEmptyChecks`
 *  (person_writes, person_events, more_than_one_person, other_agent, access_token, ai_connection, files, own_tags, spaces, own_function_refs,
 *  module_switch, applied_tag, own_notes, …), `prefs` for actor_prefs, `rows_of_<table>` for the other tables, or `more_than_one_workspace`.
 *  A screen words it from the code; the code is never shown. The counts of JoinRemoval use the same codes (`trash` is the notes of `own_notes` in the trash). */
type JoinDecision =
  | { ready: true; shellIds: string[] }
  | { ready: false; code: "join_in_progress" | "join_history_arriving" | "join_history_missing" | "join_already_done" | "join_from_self" | "join_not_empty"; kind: string | null; message: string };

export async function decideJoin(incoming: { sourceNode: string } | null): Promise<JoinDecision> {
  const no = (code: Extract<JoinDecision, { ready: false }>["code"], message: string, kind: string | null = null): JoinDecision => ({ ready: false, code, kind, message });
  if ((await snapshotRows(`SELECT 1 FROM sync_join WHERE state = 'joining'`)).rows.length > 0) return no("join_in_progress", "a join is already running");
  // ANY finished join, not only this snapshot's workspace: a database that was joined holds a working workspace, never an empty shell.
  // The notes of a join are in and its earlier versions are not: the same file again brings in the rest (services/stampedSnapshotStream.ts), or the person stops waiting (giveUpHistory).
  if ((await snapshotRows(`SELECT 1 FROM sync_join WHERE history_state = 'arriving'`)).rows.length > 0) return no("join_history_arriving", "the notes are in, their earlier versions are not all in yet");
  // joined before a snapshot carried any history, or the person stopped waiting for it: a file of the same source brings in only its history part (beginHistoryRefill)
  if ((await snapshotRows(`SELECT 1 FROM sync_join WHERE state = 'done' AND history_state IN ('missing', 'given_up')`)).rows.length > 0) return no("join_history_missing", "this device has no earlier versions of its notes");
  if ((await snapshotRows(`SELECT 1 FROM sync_join`)).rows.length > 0) return no("join_already_done", "this database was already joined");
  if (incoming && incoming.sourceNode === (await localNodeId().catch(() => null))) return no("join_from_self", "a snapshot made on this node is not joined to this node");
  const shells = (await snapshotRows<{ id: string }>(`SELECT id::text FROM workspaces`)).rows;
  // A shell may carry the same id (copies of one packaged database do): it is empty, so it is replaced like any other.
  // The invariant the rest of this file leans on: from here until the join ends the database holds exactly ONE workspace (the one being
  // filled). More than one is refused here, the shell is deleted by beginJoin, no route or service makes a workspace, and writes into the
  // joining one are refused (stamps.ts stampTransaction). So a row without a workspace column (node_tags, node_edges…) can only
  // belong to it, and the page check does not look workspace by workspace for them.
  if (shells.length > 1) return no("join_not_empty", "this database holds more than one workspace (more_than_one_workspace)", "more_than_one_workspace");
  for (const shell of shells) {
    const found = await shellIsEmpty(shell.id);
    if (!found.empty) return no("join_not_empty", `this database already holds content of its own (${found.code})`, found.code);
  }
  return { ready: true, shellIds: shells.map((s) => s.id) };
}

/** What a join would delete (see JoinRemoval) from the workspace(s) the database holds now; reads only. */
export async function readJoinRemoval(): Promise<JoinRemoval> {
  const checks = shellChecks();
  const shells = (await snapshotRows<{ id: string }>(`SELECT id::text FROM workspaces`)).rows;
  const removal: JoinRemoval = { own_notes: 0, trash: 0, own_tags: 0, spaces: 0, files: 0, prefs: 0 };
  for (const { key, of, and } of REMOVAL_COUNTS) {
    const check = checks.find((c) => c.code === of);
    if (!check) throw new Error(`no shell check named "${of}"`);
    const sql = check.sql.replace(/^SELECT 1 FROM/, "SELECT count(*)::text AS n FROM") + (and ? ` AND ${and()}` : "");
    // a check that names no workspace (an uploaded file) counts the whole table once
    for (const shell of sql.includes("$1") ? shells : shells.filter((_, at) => at === 0)) removal[key] += Number((await snapshotRows<{ n: string }>(sql, [shell.id])).rows[0]!.n);
  }
  return removal;
}

/** Start joining: the workspace the database made for itself is empty (else refused, by `decideJoin`) and is removed, a join record says
 *  what is being filled. Until `markJoinDone` the database is not a working one (it has no workspace). */
export async function beginJoin(input: JoinInput): Promise<void> {
  if (!Number.isSafeInteger(input.cutSeq) || input.cutSeq < 0) throw refuse("join_bad_cut", "the cut is a whole number of at least 0");
  if (!isNodeId(input.sourceNode)) throw refuse("join_bad_source", "the source of a snapshot is named by its node id");
  await withTransaction(async () => {
    const decision = await decideJoin({ sourceNode: input.sourceNode });
    if (!decision.ready) throw refuse(decision.code, decision.message, decision.code === "join_from_self" ? 422 : 409);
    let shellPerson: ShellPerson | null = null;
    for (const shellId of decision.shellIds) {
      if (input.shellPersonId) {
        shellPerson = (await snapshotRows<ShellPerson>(
          `SELECT a.id::text, a.name, a.external_id, a.write_mode, COALESCE((SELECT w.owner_actor_id = a.id FROM workspaces w WHERE w.id = a.workspace_id), false) AS owner
             FROM actors a WHERE a.id::text = $1 AND a.workspace_id = $2 AND a.type = 'human'`, [input.shellPersonId, shellId])).rows[0] ?? null;
      }
      // Everything the empty workspace owns goes with it (the foreign keys cascade). The cascade runs the stamp triggers, which leave
      // tombstones and a clock behind: they go last, so the workspace that replaces it (maybe under the same id) starts clean.
      // Its events go too: the only ones an empty shell has are the sign-in's own (ACTOR_CREATED, which the first sign-in of every person writes),
      // and the table lets an event go only inside a transaction that opts in (db.ts pruneEvents, migration 051): this one, for this delete only.
      await snapshotRows(`SELECT set_config('myapp.allow_event_prune', 'on', true)`);
      await snapshotRows(`DELETE FROM workspaces WHERE id = $1`, [shellId]);
      await snapshotRows(`SELECT set_config('myapp.allow_event_prune', '', true)`);
      await snapshotRows(`DELETE FROM sync_stamps WHERE workspace_id = $1`, [shellId]);
      await snapshotRows(`DELETE FROM sync_stamp_heads WHERE workspace_id = $1`, [shellId]);
      await snapshotRows(`DELETE FROM sync_clock WHERE workspace_id = $1`, [shellId]);
      // and what it knew of other nodes: a shell restored and renewed (or one an owner admitted a node to) has rows, and under the same workspace id (copies of one
      // packaged database share it) they would stand beside the snapshot's own, ON CONFLICT DO NOTHING keeping the shell's meaning of an id the source names
      await snapshotRows(`DELETE FROM sync_origins WHERE workspace_id = $1`, [shellId]);
    }
    const local = await localNodeId().catch(() => null);
    const former = checkedFormer(input.former, input.sourceNode, local);
    const brought = checkedBrought(input.brought, input.sourceNode, local, former);
    await snapshotRows(
      `INSERT INTO sync_join (workspace_id, source_node, cut_seq, person_actor_id, shell_person, source_former, source_brought) VALUES ($1, $2, $3, $4, $5::jsonb, $6::jsonb, $7::jsonb)`,
      [input.workspaceId, input.sourceNode, input.cutSeq, input.personActorId, shellPerson ? JSON.stringify(shellPerson) : null, JSON.stringify(former), JSON.stringify(brought)]);
  });
}

const sortedJson = (value: unknown): string => JSON.stringify(value, (_k, v) => (v && typeof v === "object" && !Array.isArray(v)
  ? Object.fromEntries(Object.entries(v as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) : v));

function stampsOf(item: SnapshotItem): WireStamp[] {
  return item.kind === "row" ? item.stamps : item.kind === "life" ? [item.stamp] : [];
}

/** What a write says it had seen: origin → whole number ≥ 0 (a genesis value is named `genesis:<hash>` with 0). Absent: a source that does not send it (every unit is
 *  taken to have been written over nothing). The one test of the form, for a snapshot and a change bundle alike: stored as it is, any other form breaks the next local
 *  write of that unit (migration 205 sync_saw_merge reads it with jsonb_each and a bigint cast). */
const isSaw = (saw: unknown): boolean => saw === undefined
  || (saw !== null && typeof saw === "object" && !Array.isArray(saw) && Object.entries(saw).every(([o, n]) => o.length > 0 && Number.isSafeInteger(n) && (n as number) >= 0));
function checkSaw(saw: unknown): void {
  if (!isSaw(saw)) throw refuse("join_stamp_saw", "what a write had seen is not an object of whole numbers");
}
const isObject = (o: unknown): o is Record<string, unknown> => typeof o === "object" && o !== null && !Array.isArray(o);
const isText = (v: unknown) => v === null || typeof v === "string";
/** What a copy of a write says of its value, the ONE test of its form for a snapshot and a change bundle alike (review of PR #1853, round 9, point 3): a head's value is a
 *  text or null, or it says it has none (`valueless`, then no value); a stamp's `kept` is absent or null, `{ text }` with a text or null, or `{ none: true }`. */
/** What a write knew beyond its `saw` (review of PR #1907, round 2, point 4): an object or nothing; the keys the merge reads have their form (`from`, the note a
 *  `parent` write moved it from, and `space`, the space a note that went for good was shown in (its tombstone, migration 218 section 8): an id as the database
 *  writes it, lower case, or null (the derivation casts it to uuid and matches it as text: round 3, point 4); `seen`, what a permanent delete had held: per unit
 *  a `saw` (lifeMetaProblem checks a delete has this form), or on a creation over a row made afresh an object of whole numbers, as `saw`; `quiet`: true or false;
 *  `base`, the text a body write was made from (migration 250), recorded as its event's base_hash: a SHA-256 in lower-case hex, or null for none; `on`, the notes a
 *  creation of a hanging row hangs on, lifeMetaProblem checks; `parent_gen`, the generation of its parent a note's creation or `parent` write named (migration 297):
 *  a whole number above 1). `resent` is refused: no node sends a row again since generations (migration 262), and a shape-15 copy that did is no write
 *  this node can hold. Any other key is kept as it came. */
const isNoteIdText = (v: unknown): boolean => v === null || (typeof v === "string" && isUuid(v) && v === v.toLowerCase());
const isMeta = (m: unknown): boolean => m === undefined || m === null || (isObject(m)
  && (!Object.hasOwn(m, "from") || isNoteIdText(m.from)) && (!Object.hasOwn(m, "space") || isNoteIdText(m.space))
  && (!Object.hasOwn(m, "seen") || (m.seen !== undefined && (isSaw(m.seen) || isDeleteHeld(m.seen))))
  && (!Object.hasOwn(m, "quiet") || typeof m.quiet === "boolean")
  && (!Object.hasOwn(m, "parent_gen") || (Number.isSafeInteger(m.parent_gen) && (m.parent_gen as number) > 1))
  && !Object.hasOwn(m, "resent")
  && (!Object.hasOwn(m, "base") || m.base === null || isSha256Hex(m.base))
  && (!Object.hasOwn(m, "tag_rewrite") || m.tag_rewrite === true));
const isWireHead = (h: unknown): boolean => isObject(h) && (h.value === undefined || isText(h.value))
  && (h.valueless === undefined || h.valueless === false || (h.valueless === true && (h.value ?? null) === null)) && isSaw(h.saw) && isMeta(h.meta);
const isKept = (k: unknown): boolean => k === undefined || k === null || (isObject(k) && Object.keys(k).length === 1 && ((Object.hasOwn(k, "text") && isText(k.text)) || k.none === true));
const isWireStamp = (st: unknown): boolean => isObject(st) && typeof st.rowKey === "string" && st.rowKey.length > 0 && typeof st.field === "string" && st.field.length > 0
  && isSaw(st.saw) && isMeta(st.meta) && isKept(st.kept) && Array.isArray(st.heads) && st.heads.every(isWireHead);
/**

/**
 * The count of parts a package says for a write against the count this node already stored for the same (origin, seq), in any unit and either table (migration
 * 260): two counts of one write are one write with two contents, whichever came first (two bundles, two pages of a snapshot, two units). partsProblem compares
 * a package with itself; the merge compares two copies of one unit (unit.ts sameWrite); this compares the package with every unit this node holds of the write.
 * Inside the caller's transaction, before anything of the package is written. Returns what is wrong, or null. One look-up per write of the package
 * (sync_stamps_write_idx, sync_stamp_heads_write_idx), in migration 260's sync_stamp_parts_held_clash, which keeps the planner on those indexes.
 */
async function storedPartsClash(workspaceId: string, stamps: Iterable<WireStamp>): Promise<string | null> {
  const said = new Map<string, { origin: string; seq: number; parts: number }>();
  for (const s of stamps) for (const w of [s, ...s.heads]) {
    const parts = (w as { parts?: unknown }).parts;
    if (w.origin !== GENESIS_ORIGIN && typeof parts === "number") said.set(`${w.origin}:${w.seq}`, { origin: w.origin, seq: w.seq, parts });
  }
  if (said.size === 0) return null;
  const clash = await sql<{ origin: string; seq: string; said: number; held: number }>`
    SELECT write_origin AS origin, write_seq::text AS seq, said, held FROM sync_stamp_parts_held_clash(${workspaceId}::uuid, ${JSON.stringify([...said.values()])}::jsonb)`.execute(db);
  const c = clash.rows[0];
  return c ? `one write (${c.origin}:${c.seq}) says it wrote ${c.said} parts, and this node holds it as ${c.held}` : null;
}

/**
 * A value a stamp says it kept, at the door (a snapshot and a change bundle alike): kept only where a value may be kept (dbUnits.ts mayKeepValue: a row of any
 * table, including since migration 273 a row that hangs on a note, its rescue; never a key of a JSON column; no column that names another row keeps an emptied
 * id any more, migration 265; what migration 273's CHECK says, refused here with a code), and a value like any other: the check of its table's unit (dbUnits.ts
 * RowSource.check).
 */
function keptProblem(st: WireStamp): string | null {
  if (st.field === DISMISSED) return setAsideProblem(st);
  const kept = st.kept;
  if (!kept || !("text" in kept)) return null;
  const src = UNIT_SOURCES.find((x) => x.label === st.label);
  if (!src || !mayKeepValue(st.label, st.field)) return "a value kept where no value is kept";
  return src.check?.row({ texts: { [st.field]: kept.text }, values: undefined, bodyLength: () => undefined }) ?? null;
}

/** What a row's life events say in their `meta`, at the door (a snapshot and a change bundle alike). A permanent delete (a tombstone of a row's `*`, the stamp or a
 *  head) says what it held per unit (data shape 24: stampedMerge/life.ts `DeleteHeld`, migration 275), never one number per origin for the whole row (the form
 *  before, which said more than was held); a creation over a row made afresh says what it was made over in that older form (rows.ts droppedBySeen), as before.
 *  A creation of a row that hangs on notes may say which (`meta.on`, data shape 35, migration 296): one id or null per note it hangs on, in the slots of its
 *  table's `hangsOn`, at least one id; on no other stamp. Null when it is in its form; otherwise what is wrong. */
function lifeMetaProblem(st: WireStamp): string | null {
  for (const w of [st, ...st.heads]) {
    const m = w.meta as Record<string, unknown> | null | undefined;
    if (!m || typeof m !== "object") continue;
    if (st.field === "*" && w.deleted && Object.hasOwn(m, "seen") && !isDeleteHeld(m.seen)) return "what a permanent delete held is not said per unit";
    if (Object.hasOwn(m, "on")) {
      const src = UNIT_SOURCES.find((x) => x.label === st.label);
      const on = m.on;
      if (st.field !== "*" || w.deleted || !src?.hangsOn || src.goesWithNote) return "the notes a row hangs on are said by a creation of a row that hangs on notes only";
      if (!Array.isArray(on) || on.length !== src.hangsOn.length || !on.every(isNoteIdText) || !on.some((n) => n !== null)) return "the notes a row hangs on are not one id per note it hangs on";
    }
  }
  return null;
}

/** One set-aside's `meta` (stampedMerge/life.ts dismissMeta): `items`, at least one, each a generation (a whole number ≥ 1), a field of the row (not `*` nor
 *  `*dismissed`) and what was set aside of it (a `saw`); `after`, the life events it came after, each `origin:seq`. */
const isSetAsideMeta = (m: unknown): boolean => isObject(m) && Array.isArray(m.items) && m.items.length > 0
  && m.items.every((d) => isObject(d) && Number.isSafeInteger(d.gen) && (d.gen as number) >= 1 && typeof d.field === "string" && d.field.length > 0
    && d.field !== DISMISSED && d.field !== "*" && isObject(d.saw) && isSaw(d.saw))
  && Array.isArray(m.after) && m.after.every((k) => typeof k === "string" && /^[^:]+:\d+$/.test(k));
/** A row's `*dismissed` stamp (data shape 23): of a table's row (not a key of a JSON column), never a tombstone, no value, an empty `saw` (a set-aside covers no
 *  other), and the same of each head. Null when it is one; otherwise what is wrong. */
function setAsideProblem(st: WireStamp): string | null {
  if (!UNIT_SOURCES.some((x) => x.label === st.label)) return "a set-aside of a unit that is not a row's";
  const one = (c: { deleted: boolean; saw: unknown; meta: unknown }, value: unknown) =>
    !c.deleted && (value === undefined || value === null) && isObject(c.saw) && Object.keys(c.saw).length === 0 && isSetAsideMeta(c.meta);
  if (!one(st, st.kept ?? undefined) || !st.heads.every((h) => one(h, h.value) && h.valueless !== true)) return "a set-aside that is not in its form";
  return null;
}

/** The header of a page, of the rows or of the history part: the data shape this node speaks, and the same workspace, source, cut, former ids and other origins as the
 *  snapshot's first line. */
function checkPageHeader(page: StampedPage | HistoryPage, join: JoinRow, of = { source: join.source_node, cut: Number(join.cut_seq), former: join.source_former, brought: join.source_brought }): void {
  if (page.dataShape !== SYNC_DATA_SHAPE_VERSION) throw refuse("join_data_shape", `the page has data shape ${String(page.dataShape)}, this node has ${SYNC_DATA_SHAPE_VERSION} (${mergeRulesOfShapes(page.dataShape)}): upgrade the older node first`, 409);
  // which sealed spaces the page holds (spine/spaceSealing.ts): every page of this data shape says it, rows and history alike, and today it must be none
  const sealing = outerSealingProblem(page);
  if (sealing === "absent" || sealing === "malformed") throw refuse("join_bad_page", "a page says which sealed spaces it holds");
  if (sealing === "sealed") throw refuse("join_sealed_space", "the page holds a sealed space, which this node cannot take yet");
  if (page.workspaceId !== join.workspace_id) throw refuse("join_wrong_workspace", "the page is of another workspace");
  if (page.source !== of.source) throw refuse("join_wrong_source", "the page was made on another node");
  if (page.cut !== of.cut) throw refuse("join_wrong_cut", "the page belongs to another export of the source (a different cut)");
  if (sortedJson(page.former ?? {}) !== sortedJson(of.former)) throw refuse("join_wrong_former", "the page names other former ids of the source than the snapshot's first line");
  if (sortedJson(page.brought ?? {}) !== sortedJson(of.brought)) throw refuse("join_wrong_brought", "the page names other origins of the source than the snapshot's first line");
  if (!Number.isInteger(page.page) || page.page < 1) throw refuse("join_bad_page", "a page number is a whole number from 1");
}

/** Everything about the page that can be checked without writing: shape, tables, columns, workspace, stamps. Returns the readings. */
async function checkPage(page: StampedPage, join: JoinRow, local: string, spacesAlreadyIn: boolean): Promise<ClockReading[]> {
  if (page.layer !== "rows") throw refuse("join_layer_not_done", `the ${String(page.layer)} layer is not done yet`);
  checkPageHeader(page, join);
  // the origins the snapshot vouches for: the source, the ids it had before it was restored, the other origins it holds, and the genesis stamp
  const brought = join.source_brought;
  const broughtOrigins = originsOf(brought);
  const vouched = new Set([join.source_node, GENESIS_ORIGIN, ...Object.keys(join.source_former), ...broughtOrigins]);
  // a former id, or another origin the source holds, is held only as far as the source says (markJoinDone writes that number), and the source's own writes up to its
  // cut: a stamp past the number is a lie, as bundle_stamp_beyond_cut is in a bundle
  const beyondFormer = () => refuse("join_stamp_beyond_former", "a stamp of a former id of the source is beyond what the source says it holds of it");
  const beyond = (label: string, w: { origin: string; seq: number }): JoinRefused | null => {
    if (w.origin === join.source_node) return w.seq > Number(join.cut_seq) ? refuse("join_stamp_beyond_cut", "a stamp of the source is beyond the cut of the snapshot") : null;
    if (w.seq > (join.source_former[w.origin] ?? Infinity)) return beyondFormer();
    if (broughtOrigins.has(w.origin) && w.seq > broughtBound(brought, label, w.origin)) return refuse("join_stamp_beyond_brought", "a stamp of another origin the source holds is beyond what the source says it holds of it");
    return null;
  };
  const seen = new Map<string, string>();
  const readings: ClockReading[] = [];
  // The order is part of the format: the rows of a table come after the rows of the tables before it in snapshotTables.json. It matters
  // because writing the workspace and the people makes the database's own triggers add a default space, personal spaces and an owner;
  // those are cleared right after, which would also clear the snapshot's own spaces (and, through them, its notes) if they were in.
  let highest = -1;
  for (const item of page.items) {
    const spec = snapshotSpec(item.table);
    if (!spec) throw refuse("join_table_not_carried", "a table the snapshot does not carry");
    // before any other check of the item reads it: a value written as a sealed envelope at a place declared for one (spaceSealing.ts ENVELOPE_PLACES; a row's values
    // were never checked for it: an object in a text column was taken as the text of its JSON), and a space's sealing that is not `none` or not written by its creation
    const sealedValue = sealedTextProblem(item) ?? await sealedValuesProblem(item, spec.table);
    if (sealedValue) throw refuse("join_sealed_value", `${sealedValue}: this node cannot take sealed values yet`);
    const sealedSpace = spaceSealingProblem(item);
    if (sealedSpace) throw refuse("join_sealed_space", `${sealedSpace}: this node cannot take sealed spaces yet`);
    const shredded = shreddedKeyProblem(item);
    if (shredded === "absent") throw refuse("join_stamp_shape", "a row the source does not hold says which data key its delete destroyed (none today)");
    if (shredded === "set") throw refuse("join_sealed_space", "a delete of the snapshot destroyed a data key of a sealed space, which this node cannot take yet");
    if (item.kind === "row") {
      const at = SNAPSHOT_SPECS.indexOf(spec);
      if (at < highest || (spacesAlreadyIn && (spec.table === "workspaces" || spec.table === "actors"))) throw refuse("join_order", "the rows of the snapshot are not in the order of its table list");
      highest = at;
      const allowed = new Set(await carriedColumns(spec));
      for (const column of Object.keys(item.values)) if (!allowed.has(column)) throw refuse("join_column_not_carried", `a column a snapshot does not carry: ${spec.table}.${column}`);
      const ws = item.values.workspace_id ?? (spec.table === "workspaces" ? item.values.id : undefined);
      if (ws !== undefined && ws !== join.workspace_id) throw refuse("join_wrong_workspace", "a row of another workspace");
      if (spec.table === "actors" && item.values.type === "human" && item.values.external_id != null) throw refuse("join_sign_in_not_carried", "a person's sign-in does not travel in a snapshot");
    } else if (item.kind === "refs") {
      if (!spec.deferred) throw refuse("join_table_not_carried", "refs for a table that has none");
      for (const column of Object.keys(item.values)) if (!spec.deferred.includes(column)) throw refuse("join_column_not_carried", `not a deferred column: ${spec.table}.${column}`);
    }
    for (const stamp of stampsOf(item)) {
      if (stamp.origin === local) throw refuse("join_stamp_from_this_node", "a stamp made on this node cannot come from a snapshot");
      if (!vouched.has(stamp.origin)) throw refuse("join_stamp_origin", "a stamp of an origin the snapshot does not vouch for");
      if (!spec.stamps?.some((d) => d.label === stamp.label)) throw refuse("join_stamp_label", "a stamp of a kind this table does not have");
      if (![stamp.seq, stamp.wall, stamp.counter].every((n) => Number.isSafeInteger(n) && n >= 0)) throw refuse("join_stamp_number", "a stamp number that is not a whole number");
      const past = beyond(stamp.label, stamp);
      if (past) throw past;
      const content = `${stamp.wall}/${stamp.counter}/${stamp.author ?? "~"}/${stamp.device ?? "~"}`;
      const id = `${stamp.origin}/${stamp.seq}`;
      if (seen.has(id) && seen.get(id) !== content) throw refuse("join_stamp_conflict", "one stamp number with two different contents");
      seen.set(id, content);
      readings.push({ wall: stamp.wall, counter: stamp.counter });
      checkSaw(stamp.saw);
      if (!isWireStamp(stamp)) throw refuse("join_stamp_shape", "a stamp that does not say its row, its unit, what it kept and its heads in the format");
      const kept = keptProblem(stamp);
      if (kept) throw refuse("join_stamp_shape", `a value a stamp kept is not one its table holds (${kept})`);
      const seenWrong = lifeMetaProblem(stamp);
      if (seenWrong) throw refuse("join_stamp_shape", `${seenWrong} (${stamp.label})`);
      for (const head of stamp.heads ?? []) {
        if (head.origin === local) throw refuse("join_stamp_from_this_node", "a stamp made on this node cannot come from a snapshot");
        if (!vouched.has(head.origin)) throw refuse("join_stamp_origin", "a stamp of an origin the snapshot does not vouch for");
        if (![head.seq, head.wall, head.counter].every((n) => Number.isSafeInteger(n) && n >= 0)) throw refuse("join_stamp_number", "a stamp number that is not a whole number");
        const headPast = beyond(stamp.label, head);
        if (headPast) throw headPast;
        if (typeof head.contentHash !== "string" || (head.origin === "genesis") !== /^[0-9a-f]{64}$/.test(head.contentHash)) throw refuse("join_head_shape", "a head of a unit that does not say what it holds");
        checkSaw(head.saw);
        readings.push({ wall: head.wall, counter: head.counter });
      }
    }
  }
  const parts = partsProblem(page.items.flatMap(stampsOf));
  if (parts) throw refuse(parts.kind === "clash" ? "join_stamp_conflict" : "join_stamp_shape", parts.why);
  const gens = genProblem(page.items.flatMap(stampsOf));
  if (gens) throw refuse(madeBeforeSecondGeneration(page.items.flatMap(stampsOf)) ? "join_older_file" : "join_stamp_shape", gens);
  const held = await storedPartsClash(page.workspaceId, page.items.flatMap(stampsOf));
  if (held) throw refuse("join_stamp_conflict", held);
  return readings;
}

const quote = (name: string) => `"${name.replaceAll('"', '""')}"`;

async function insertRows(spec: SnapshotSpec, rows: Record<string, unknown>[]): Promise<void> {
  const cols = await carriedColumns(spec);
  // written empty only where a foreign key would refuse a row that comes later (snapshotSql.ts columnsEmptyUntilAllIn); refs sets every deferred column after
  const emptied = await columnsEmptyUntilAllIn(spec), deferred = new Set(spec.deferred ?? []);
  const placeholders = Object.entries(spec.placeholders ?? {});
  const targets = [...cols, ...placeholders.map(([c]) => c)];
  const picks = [...cols.map((c) => (emptied.has(c) ? "NULL" : `r.${quote(c)}`)), ...placeholders.map(([, expr]) => expr)];
  // a table with no primary key still has a unique index that says when a row is the same one: writing a row again is then a no-op
  const conflict = spec.pk.length === 0 ? "ON CONFLICT DO NOTHING" : `ON CONFLICT (${spec.pk.map(quote).join(", ")}) DO ` +
    (targets.every((c) => spec.pk.includes(c) || deferred.has(c)) ? "NOTHING" : `UPDATE SET ${targets.filter((c) => !spec.pk.includes(c) && !deferred.has(c)).map((c) => `${quote(c)} = EXCLUDED.${quote(c)}`).join(", ")}`);
  await snapshotRows(
    `INSERT INTO ${quote(spec.table)} (${targets.map(quote).join(", ")})
     SELECT ${picks.join(", ")} FROM jsonb_populate_recordset(NULL::${quote(spec.table)}, $1::jsonb) r ${conflict}`, [JSON.stringify(rows)]);
}

async function setRefs(spec: SnapshotSpec, refs: { key: Record<string, unknown>; values: Record<string, unknown> }[]): Promise<void> {
  const deferred = spec.deferred!;
  await snapshotRows(
    `UPDATE ${quote(spec.table)} t SET ${deferred.map((c) => `${quote(c)} = COALESCE(v.${quote(c)}, t.${quote(c)})`).join(", ")}
       FROM jsonb_populate_recordset(NULL::${quote(spec.table)}, $1::jsonb) v WHERE ${spec.pk.map((c) => `t.${quote(c)} = v.${quote(c)}`).join(" AND ")}`,
    [JSON.stringify(refs.map((r) => ({ ...r.key, ...r.values })))]);
}

async function insertStamps(workspaceId: string, stamps: WireStamp[]): Promise<void> {
  if (stamps.length === 0) return;
  await snapshotRows(
    `INSERT INTO sync_stamps (workspace_id, table_name, row_key, field, origin, seq, hlc_wall, hlc_counter, author, device, deleted, saw, meta, kept_value, parts, gen, gen_other)
     SELECT $1::uuid, s."label", s."rowKey", s.field, s.origin, s.seq, s.wall, s.counter, s.author, s.device, s.deleted, COALESCE(s.saw, '{}'::jsonb), s.meta, s.kept, s.parts, s.gen, s.gen_other
       FROM jsonb_to_recordset($2::jsonb) AS s("label" text, "rowKey" text, field text, origin text, seq bigint, wall bigint, counter int, author text, device uuid, deleted boolean, saw jsonb, meta jsonb, kept jsonb, parts int, gen int, gen_other int)
     ON CONFLICT (workspace_id, table_name, row_key, field) DO UPDATE SET
       origin = EXCLUDED.origin, seq = EXCLUDED.seq, hlc_wall = EXCLUDED.hlc_wall, hlc_counter = EXCLUDED.hlc_counter,
       author = EXCLUDED.author, device = EXCLUDED.device, deleted = EXCLUDED.deleted, saw = EXCLUDED.saw, meta = EXCLUDED.meta, kept_value = EXCLUDED.kept_value, parts = EXCLUDED.parts, gen = EXCLUDED.gen, gen_other = EXCLUDED.gen_other`,
    [workspaceId, JSON.stringify(stamps)]);
  const withHeads = stamps.filter((s) => s.heads.length > 0);
  if (withHeads.length === 0) return;
  await snapshotRows(
    `INSERT INTO sync_stamp_heads (workspace_id, table_name, row_key, field, origin, seq, content_hash, hlc_wall, hlc_counter, author, device, deleted, saw, meta, value, valueless, parts, gen, gen_other)
     SELECT $1::uuid, w."label", w."rowKey", w.field, h.origin, h.seq, h."contentHash", h.wall, h.counter, h.author, h.device, h.deleted, COALESCE(h.saw, '{}'::jsonb), h.meta, h.value, COALESCE(h.valueless, false), h.parts, h.gen, h.gen_other
       FROM jsonb_to_recordset($2::jsonb) AS w("label" text, "rowKey" text, field text, heads jsonb)
      CROSS JOIN LATERAL jsonb_to_recordset(w.heads) AS h(origin text, seq bigint, "contentHash" text, wall bigint, counter int, author text, device uuid, deleted boolean, saw jsonb, meta jsonb, value text, valueless boolean, parts int, gen int, gen_other int)
     ON CONFLICT DO NOTHING`,
    [workspaceId, JSON.stringify(withHeads.map((s) => ({ label: s.label, rowKey: s.rowKey, field: s.field, heads: s.heads })))]);
}

/** Rows the database's own triggers make when a workspace or a person is inserted (the default space, a personal space and its
 *  member, the owner) are not the snapshot's: the snapshot's own come after them in the page order. */
async function clearWhatInsertTriggersMade(workspaceId: string): Promise<void> {
  await snapshotRows(`DELETE FROM spaces WHERE workspace_id = $1`, [workspaceId]);
  await snapshotRows(`SELECT set_config('onden.owner_transfer', 'none', true)`);
  await snapshotRows(`UPDATE workspaces SET owner_actor_id = NULL WHERE id = $1`, [workspaceId]);
  await snapshotRows(`SELECT set_config('onden.owner_transfer', '', true)`);
}

async function lockJoin(workspaceId: string): Promise<JoinRow> {
  const row = (await snapshotRows<JoinRow>(
    `SELECT workspace_id::text, source_node, cut_seq::text, source_former, source_brought, state, person_actor_id::text, page_hashes, applied_through,
            history_hashes, history_through, history_state, history_scope, history_left_out, history_skipped, history_from, history_bases
       FROM sync_join WHERE workspace_id = $1 FOR UPDATE`, [workspaceId])).rows[0];
  if (!row) throw refuse("join_not_started", "no join was started for this workspace", 409);
  return row;
}

/** Write one page. Applying a page again with the same content changes nothing; with other content it is refused. Returns whether
 *  anything was written now. A page of the history part (layer `blobs` or `history`) goes to applyHistoryPage. */
export async function applyStampedPage(page: StampedPage | HistoryPage): Promise<{ applied: boolean }> {
  if (page.layer !== "rows") return applyHistoryPage(page);
  return withEventTransaction(page.workspaceId, async () => {
    const join = await lockJoin(page.workspaceId);
    if (join.state !== "joining") throw refuse("join_already_done", "this join is finished", 409);
    const hash = sha256Hex(sortedJson(page));
    const before = join.page_hashes[String(page.page)];
    if (before !== undefined) {
      if (before === hash) return { applied: false };
      throw refuse("join_page_changed", "this page number was already applied with other content", 409);
    }
    const spacesAlreadyIn = (await snapshotRows(`SELECT 1 FROM spaces WHERE workspace_id = $1 LIMIT 1`, [page.workspaceId])).rows.length > 0;
    const readings = await checkPage(page, join, await localNodeId(), spacesAlreadyIn);
    assertForeignClockWithinBound(readings.reduce((m, r) => Math.max(m, r.wall), 0));
    await standAsideForImport(page.workspaceId);

    let written = 0;
    for (let i = 0; i < page.items.length;) {
      const first = page.items[i]!;
      let j = i;
      while (j < page.items.length && page.items[j]!.kind === first.kind && page.items[j]!.table === first.table) j++;
      const group = page.items.slice(i, j);
      const spec = snapshotSpec(first.table)!;
      if (first.kind === "row") {
        // a column whose id names a row this node does not hold keeps that id (migration 265: read as none until that row is here; XS7)
        await insertRows(spec, group.map((g) => (g as Extract<SnapshotItem, { kind: "row" }>).values));
        await insertStamps(page.workspaceId, group.flatMap(stampsOf));
        written += group.length;
        if (spec.table === "workspaces" || spec.table === "actors") await clearWhatInsertTriggersMade(page.workspaceId);
      } else if (first.kind === "life") {
        await insertStamps(page.workspaceId, group.flatMap(stampsOf));
      } else {
        const refs = group.map((g) => g as Extract<SnapshotItem, { kind: "refs" }>);
        await setRefs(spec, refs.map((r) => ({ key: r.key, values: r.values })));
      }
      i = j;
    }
    await advanceClockFor(page.workspaceId, readings);
    const hashes = { ...join.page_hashes, [String(page.page)]: hash };
    let through = 0;
    while (hashes[String(through + 1)] !== undefined) through++;
    await snapshotRows(
      `UPDATE sync_join SET page_hashes = $2::jsonb, applied_through = $3, rows_applied = rows_applied + $4, import_batches = import_batches + 1 WHERE workspace_id = $1`,
      [page.workspaceId, JSON.stringify(hashes), through, written]);
    return { applied: true };
  });
}

/** Where a join's history part is (migration 312 sync_join.history_state). */
type HistoryState = "arriving" | "done" | "given_up" | "missing";
// BROWSER_INK_HISTORY_LIMIT_BYTES (@onden/markdown, shared with the screen's room estimate): the threshold of the proposal's §10 question 4, decided 2026-11-22
// ("都按建議"): "在 50 MB 以內，瀏覽器版就全部存。超過的話，先只存內文歷史，並在畫面上說明。" Measured as the question says, by the drawings' chunks and manifests
// (and the blobs only drawings name): HistoryPage.inkBytes.

/** What this node keeps of a history part (`history_scope`), decided once, at its first page: the text history only (`body`) when the source holds no more
 *  (`textOnly`), or on the browser version when the drawings' history is over BROWSER_INK_HISTORY_LIMIT_BYTES; all of it otherwise. `inkBytes: null`: not known
 *  (no page of the history part arrived: handHistoryToBundles), which the browser version takes as over its threshold, since the bundles that bring the rest
 *  would otherwise store every drawing's history in its memory whatever its size. Pure, but for the one setting it reads.
 *    historyScopeKept({ textOnly: false, inkBytes: 80_000_000 })   // "body" on the browser version, "all" elsewhere */
function historyScopeKept(page: { textOnly: boolean; inkBytes: number | null }): HistoryScope {
  if (page.textOnly) return "body";
  return config.is("ONDEN_BROWSER_APP", "1") && (page.inkBytes === null || page.inkBytes > BROWSER_INK_HISTORY_LIMIT_BYTES) ? "body" : "all";
}

/** The join record of a workspace, as the caller may show it (page numbers and counts only). `historyState`: where its history part is (`arriving`: the notes are in,
 *  the history part is not; `done` (all in, or the rest handed to the bundles: handHistoryToBundles); `given_up`: the person stopped waiting for it; `missing`: joined before a snapshot carried any; given_up and missing: this device
 *  has no earlier versions of the source, is no snapshot source, and a file of the same source brings them in); `historyCut`: the cut of the file the history part comes
 *  from (the join's, or a refill's newer one); `historyThrough`: the
 *  history part is in up to that page; `historyScope`: `body` when only the text history is kept (the browser version over the threshold); `historyLeftOut`: versions
 *  the source holds without their content, so not sent. `historyDone`: the history part is no longer arriving. */
export async function readJoinProgress(workspaceId: string): Promise<{
  state: "joining" | "done"; sourceNode: string; cutSeq: number; appliedThrough: number; pages: number[]; rowsApplied: number;
  historyState: HistoryState; historyCut: number; historyRefill: boolean; historyThrough: number; historyScope: HistoryScope; historyLeftOut: number; historyDone: boolean;
} | null> {
  const row = (await snapshotRows<{ state: "joining" | "done"; source_node: string; cut_seq: string; applied_through: number; page_hashes: Record<string, string>; rows_applied: string;
    history_state: HistoryState; history_through: number; history_scope: HistoryScope; history_left_out: number; history_from: HistoryFrom | null }>(
    `SELECT state, source_node, cut_seq::text, applied_through, page_hashes, rows_applied::text, history_state, history_through, history_scope, history_left_out, history_from
       FROM sync_join WHERE workspace_id = $1`,
    [workspaceId])).rows[0];
  return row ? {
    state: row.state, sourceNode: row.source_node, cutSeq: Number(row.cut_seq), appliedThrough: row.applied_through, pages: Object.keys(row.page_hashes).map(Number).sort((a, b) => a - b),
    rowsApplied: Number(row.rows_applied), historyState: row.history_state, historyCut: row.history_from?.cut ?? Number(row.cut_seq), historyRefill: row.history_from !== null, historyThrough: row.history_through, historyScope: row.history_scope,
    historyLeftOut: row.history_left_out, historyDone: row.history_state !== "arriving",
  } : null;
}

/** Whether a rows page is the one this join applied under its number (a file sent again to bring in the rest of its history part: its rows are not written again). */
export async function rowsPageAlreadyApplied(page: StampedPage): Promise<boolean> {
  const row = (await snapshotRows<{ page_hashes: Record<string, string> }>(`SELECT page_hashes FROM sync_join WHERE workspace_id = $1`, [page.workspaceId])).rows[0];
  return row?.page_hashes[String(page.page)] === sha256Hex(sortedJson(page));
}

/**
 * Take one page of the HISTORY PART (spine/historyLayer.ts): after the notes are in (markJoinDone; the workspace is in use meanwhile), while it is arriving. Pages
 * come in order, from 1 (`join_history_order` otherwise); a page again with the same content writes nothing new, with other content it is refused
 * (`join_page_changed`), so a transfer cut at any page is resumed by sending the pages again (from the start or from the next one) and rewrites nothing. A content
 * page again writes what of its content is not there any more (the cleanup may have taken it while its versions had not arrived), so
 * sending the same file again is always a way on. The header is the rows pages' (the same source, cut, former and brought). The first page decides what is kept
 * (`history_scope`): the text history only when the source holds no more (HistoryPage.textOnly), or on the browser version when the drawings' history is over
 * BROWSER_INK_HISTORY_LIMIT_BYTES. A page is checked whole
 * and written in one transaction: a refusal (`join_history_*`) leaves the database as it was.
 */
async function applyHistoryPage(page: HistoryPage): Promise<{ applied: boolean }> {
  return withEventTransaction(page.workspaceId, async () => {
    const join = await lockJoin(page.workspaceId);
    if (join.state !== "done") throw refuse("join_history_order", "the earlier versions come after the notes, and the notes are not all in yet", 409);
    const header = historyHeader(join);
    checkPageHeader(page, join, header);
    if (!Number.isSafeInteger(page.inkBytes) || page.inkBytes < 0) throw refuse("join_history_shape", "a page says what the drawings' history takes, as a whole number");
    if (typeof page.textOnly !== "boolean") throw refuse("join_history_shape", "a page says whether its source holds the text history only");
    if (page.page > 1 && page.textOnly && join.history_scope !== "body") throw refuse("join_history_shape", "a page says its source holds the text history only, and the first page did not");
    const hash = sha256Hex(sortedJson(page));
    const before = join.history_hashes[String(page.page)];
    if (before !== undefined && before !== hash) throw refuse("join_page_changed", "this page number was already applied with other content", 409);
    if (join.history_state !== "arriving") {
      if (before !== undefined) return { applied: false };
      throw refuse("join_page_extra", "the earlier versions are not arriving any more", 409);
    }
    const vouch = { ...header, local: await localNodeId() };
    const refill = join.history_from !== null;
    if (before !== undefined) {
      // a content page again: what of its content the cleanup took since is written again (only what is missing: nothing is rewritten)
      if (page.layer === "blobs") {
        checkHistoryItems(page, vouch);
        const { bases } = await writeHistoryItems(page.workspaceId, page.items, await notesHeldHere(page.workspaceId, notesNamedBy(page.items), refill), join.history_scope);
        await tieReceivedBases(page.workspaceId, bases);
        await snapshotRows(`UPDATE sync_join SET history_brought = history_brought || $2::jsonb WHERE workspace_id = $1`, [page.workspaceId, broughtJson(page.items)]);
      }
      return { applied: false };
    }
    if (page.page !== join.history_through + 1) throw refuse("join_history_order", "the parts of the earlier versions come in order", 409);
    // the text history only: the source holds no more (textOnly), or this is the browser version and the drawings' history is over its threshold
    const scope: HistoryScope = page.page === 1 ? historyScopeKept({ textOnly: page.textOnly, inkBytes: page.inkBytes }) : join.history_scope;
    checkHistoryItems(page, vouch);
    // a version is stored when its content came with the history part (any of its `blobs` pages, kept in sync_join.history_brought) or is the note's here
    // (spine/historyLayer.ts CONTENT CAME WITH IT)
    const named = [...new Set(page.items.flatMap((i) => (i.kind === "version" && i.version.contentHash ? [i.version.contentHash] : [])))];
    const earlier = named.length === 0 ? [] : (await snapshotRows<{ hash: string }>(
      `SELECT w.hash FROM unnest($2::text[]) AS w(hash) WHERE (SELECT history_brought FROM sync_join WHERE workspace_id = $1) ? w.hash`, [page.workspaceId, named])).rows.map((r) => r.hash);
    const { skipped, bases } = await writeHistoryItems(page.workspaceId, page.items, await notesHeldHere(page.workspaceId, notesNamedBy(page.items), refill), scope, "join",
      [...contentsBroughtBy(page.items), ...earlier]);
    await storeSeenParents(page.workspaceId, page.seenParents, "join");
    await tieReceivedBases(page.workspaceId, bases);
    await snapshotRows(`UPDATE sync_join SET history_hashes = history_hashes || $2::jsonb, history_through = $3, history_scope = $4,
                               history_skipped = ${appended("history_skipped", "$5")}, history_bases = ${appended("history_bases", "$6")}, history_brought = ${appended("history_brought", "$7")}
                         WHERE workspace_id = $1`,
      [page.workspaceId, JSON.stringify({ [String(page.page)]: hash }), page.page, scope, JSON.stringify(skipped), JSON.stringify(bases), broughtJson(page.items)]);
    return { applied: true };
  });
}

/** `column` of sync_join with the JSON array or object `param` appended, for an UPDATE's SET. With nothing to append the column is assigned itself: the database
 *  keeps the value it stored, where `column || '[]'` writes all of it again, and these lists grow with the whole history while every page updates the row. */
const appended = (column: "history_skipped" | "history_bases" | "history_brought", param: `$${number}`): string =>
  `CASE WHEN ${param}::jsonb IN ('[]', '{}') THEN ${column} ELSE ${column} || ${param}::jsonb END`;

/** Plain hashes record blobs. A drawing receipt is note-specific and only distinguishes cleanup from a malformed page. */
const broughtJson = (items: readonly HistoryItem[]): string => JSON.stringify(Object.fromEntries([
  ...contentsBroughtBy(items),
  ...items.flatMap((i) => i.kind === "ink_manifest" ? [`ink/${i.noteId}/${i.hash}`] : []),
].map((h) => [h, true])));

/** Each base received (stored already) is tied to the notes this database holds whose live body heads name it (the rows they go with are in): this node may send
 *  it on as theirs (spine/historyLayer.ts TIED TO ITS NOTE). A head of a note deleted for good here ties nothing. */
async function tieReceivedBases(workspaceId: string, bases: readonly string[]): Promise<string[]> {
  const named = await headsNamingBases(workspaceId, bases);
  if (named.length === 0) return [];
  const here = await notesHeldHere(workspaceId, [...new Set(named.map((t) => t.note))]);
  const ties = named.filter((t) => here.held.has(t.note) || here.withoutVersions.has(t.note));
  await tieBases(workspaceId, ties);
  return [...new Set(ties.map(t => t.note))];
}

/** Of `ids`, the notes this database holds that have a version list (with the generation each is in here: sync_note_gen, migration 262), those it holds that have
 *  none (a system note: note_version_in_scope), and those it deleted for good (the row's life is even: sync_row_life, migration 262, the one place SQL reads whether a
 *  row is alive): what a page of the history part or a bundle's versions may name. In a refill (`notesMayBeNewer`: the file is newer than the
 *  notes this device took) a note it never had is one the source wrote since: its versions are skipped like those of a note deleted here, never refused. */
async function notesHeldHere(workspaceId: string, ids: string[], notesMayBeNewer = false) {
  if (ids.length === 0) return { held: new Set<string>(), withoutVersions: new Set<string>(), goneForGood: new Set<string>(), gens: new Map<string, number>(), notMadeHere: new Set<string>() };
  // by the table list (the copy names no core table in SQL text: guards/nodeStoreOwnership.guard.test.ts), the whole workspace: live or in the trash
  const rows = await readCarriedRows("content_nodes", workspaceId, rowMatchOf(UNIT_SOURCES.find((src) => src.table === "content_nodes")!, ids), "'{}'::jsonb", () => wholeWorkspace());
  const held = new Set<string>(), withoutVersions = new Set<string>();
  // which of them have a version list: the database's one rule (note_version_in_scope, migrations 220 and 231), asked, not copied
  const found = [...rows];
  const inScope = new Set(found.length === 0 ? [] : (await snapshotRows<{ id: string }>(
    `SELECT r.id FROM unnest($1::text[], $2::text[], $3::text[]) AS r(id, node_type, source_type) WHERE note_version_in_scope(r.node_type, r.source_type)`,
    [found.map(([id]) => id), found.map(([, row]) => String(row.v.node_type)), found.map(([, row]) => (row.v.source_type === null || row.v.source_type === undefined ? null : String(row.v.source_type)))])).rows.map((r) => r.id));
  for (const [id] of found) (inScope.has(id) ? held : withoutVersions).add(id);
  const gens = new Map(held.size === 0 ? [] : (await snapshotRows<{ id: string; gen: number }>(
    `SELECT id::text, sync_note_gen($1, id) AS gen FROM unnest($2::uuid[]) AS id`, [workspaceId, [...held]])).rows.map((r) => [r.id, r.gen] as const));
  const missing = ids.filter((n) => !rows.has(n));
  if (notesMayBeNewer) return { held, withoutVersions, goneForGood: new Set(missing), gens };
  const lives = new Map(missing.length === 0 ? [] : (await snapshotRows<{ id: string; life: number }>(
    `SELECT id, sync_row_life($1, 'content_nodes', id) AS life FROM unnest($2::text[]) AS id`, [workspaceId, missing])).rows.map((r) => [r.id, Number(r.life)] as const));
  const goneForGood = new Set(missing.filter((id) => (lives.get(id) ?? 0) > 0 && lives.get(id)! % 2 === 0));
  // alive by its stamps, and no row here: a note the merge did not make on this node (its parent is gone here: rule 4.9, dbRows.ts); its stamps are here all the same
  const notMadeHere = new Set(missing.filter((id) => (lives.get(id) ?? 0) % 2 === 1));
  return { held, withoutVersions, goneForGood, gens, notMadeHere };
}

/** Every page of the history part is in and the versions this node received (their identity, positions and content, with those it skipped because it deleted
 *  their note for good meanwhile) equal what the source said it sent: the join's history part is done, and this node may be a snapshot source again
 *  (services/stampedSnapshot.ts snapshotSourceNode). Compared with the source's digest of what this node keeps (all, or the text history only). ONE transaction under
 *  the event lock. Not arriving any more: nothing to do. Refuses (nothing changes) otherwise: `join_page_missing`, `join_page_extra`, `join_history_digest_mismatch`. */
/** `textOnly`: the source holds the text history only (the manifest says it as every page does: HistoryPage.textOnly). A file of such a source with no page at all
 *  says it here only, so the join is recorded as text history only then too, never "all of it". */
export async function markHistoryDone(workspaceId: string, expected: { pages: number; digests: HistoryDigests; textOnly?: boolean }): Promise<void> {
  await withEventTransaction(workspaceId, async () => {
    const join = await lockJoin(workspaceId);
    if (join.state !== "done") throw refuse("join_history_order", "the earlier versions come after the notes, and the notes are not all in yet", 409);
    if (join.history_state !== "arriving") return;
    for (let p = 1; p <= expected.pages; p++) if (join.history_hashes[String(p)] === undefined) throw refuse("join_page_missing", `page ${p} of the earlier versions did not arrive`, 409);
    if (Object.keys(join.history_hashes).length !== expected.pages) throw refuse("join_page_extra", "more pages of the earlier versions arrived than the snapshot has", 409);
    // the pages decide what is kept (applyHistoryPage); a manifest that says text only after pages that did not is no file of one source
    if (expected.textOnly === true && join.history_scope !== "body" && expected.pages > 0) throw refuse("join_history_shape", "the end of the earlier versions says text only, and their pages did not");
    const scope: HistoryScope = expected.textOnly === true ? "body" : join.history_scope;
    const want = expected.digests[scope];
    if (!want) throw refuse("join_history_shape", "the end of the earlier versions does not say what they add up to");
    const leftOut = { all: expected.digests.all.leftOut, body: expected.digests.body.leftOut };
    const held = (await receivedHistoryDigests(workspaceId, await localNodeId(), join.history_skipped, leftOut, join.history_bases, heldHistoryOf(historyHeader(join).brought)))[scope];
    if (sortedJson(held) !== sortedJson(want)) {
      throw refuse("join_history_digest_mismatch", `the earlier versions differ from the source's (versions ${held.versions - want.versions >= 0 ? "+" : ""}${held.versions - want.versions}, content ${held.contents - want.contents >= 0 ? "+" : ""}${held.contents - want.contents}, restored from ${held.dangling - want.dangling})`, 409);
    }
    await snapshotRows(`UPDATE sync_join SET history_state = 'done', history_left_out = $2, history_scope = $3, history_brought = '{}'::jsonb WHERE workspace_id = $1`, [workspaceId, want.leftOut, scope]);
    // the history label (proposal §3.3): this node now holds the source's versions up to the file's cut, every one with its content (the text history only: its texts,
    // TEXT_HISTORY_LABEL). Only then, and only of the source:
    // a part the source sent with versions left out (no content) holds no number (its versions come again by bundle, and are stored once);
    // the other origins the source brought start at 0 too (the file says how far the source held their ROWS, not their versions). A part that brought no version
    // at all vouches for nothing either: the number stays 0 and the next bundle sends the source's versions again (storing only what is missing)
    // A refill (history_from: a file newer than this device's notes) skips the versions of notes it does not hold YET (the source wrote them since); those notes come
    // by bundle later, and their versions with them only if the number has not passed them: a refill that skipped any claims nothing
    const skippedNewer = join.history_from !== null && join.history_skipped.length > 0;
    if (want.leftOut === 0 && want.versions > 0 && !skippedNewer) await raiseHistoryHeld(workspaceId, join.source_node, scope, historyHeader(join).cut);
  });
}

/** The number of sync_origins.have that moves when a node takes `scope` of an origin's versions. */
const historyLabelOf = (scope: HistoryScope): string => (scope === "all" ? HISTORY_LABEL : TEXT_HISTORY_LABEL);

/** Raise this node's history number of `origin` to `n` (never lower): the one writer of it besides applyChangeBundle. */
async function raiseHistoryHeld(workspaceId: string, origin: string, scope: HistoryScope, n: number): Promise<void> {
  await snapshotRows(
    `UPDATE sync_origins SET have = have || jsonb_build_object($3::text, GREATEST(COALESCE((have ->> $3)::bigint, 0), $4::bigint)) WHERE workspace_id = $1 AND origin = $2`,
    [workspaceId, origin, historyLabelOf(scope), n]);
}

/** Remove every version this node received (none of its positions is its own: historyLayer.ts ownPositionSql, with every id it had before a restore its own
 *  too, since no source's file is known to bring those back); their content goes with the next cleanup. In the caller's transaction.
 *  A person's act only, never a temporary session's: what is removed comes back only with the file again. */
async function removeReceivedVersions(actor: ActorCtx, workspaceId: string): Promise<number> {
  requirePerson(actor, "remove the earlier versions this device received");
  return (await snapshotRows<{ n: number }>(
    `WITH gone AS (DELETE FROM note_versions v WHERE v.workspace_id = $1
        AND NOT EXISTS (SELECT 1 FROM note_version_positions p WHERE p.note_id = v.note_id AND p.unit = v.unit AND p.version_key = v.version_key AND ${ownPositionSql("$2", "'{}'::jsonb")})
      RETURNING 1) SELECT count(*)::int AS n FROM gone`, [workspaceId, await localNodeId()])).rows[0]!.n;
}

/** The person stops waiting for the earlier versions of a join: what had arrived of them is removed (the versions this node
 *  received; their content goes with the next cleanup), and the join's history part is `given_up`: like a join before migration 312 (`missing`), this device has
 *  no earlier versions of the source, so it is no snapshot source until a file of the source brings them in (beginHistoryRefill). Nothing of this node's own
 *  versions is touched. Only while it is arriving (`join_history_not_arriving` otherwise). */
export async function giveUpHistory(actor: ActorCtx, workspaceId: string): Promise<{ removed: number }> {
  // a person, never a temporary session: what is removed comes back only with the file again (sessionDeletes.guard.test.ts)
  requirePerson(actor, "stop waiting for the earlier versions of a snapshot");
  return withEventTransaction(workspaceId, async () => {
    const join = await lockJoin(workspaceId);
    if (join.state !== "done" || join.history_state !== "arriving") throw refuse("join_history_not_arriving", "the earlier versions of this device are not arriving", 409);
    // the state first: the trigger note_version_keep_skipped (migration 312) keeps a removed version's digest only while the history part is `arriving`, so
    // deleting before would append one entry per removed row to history_skipped (each append rewriting the whole list) only to clear it after
    await snapshotRows(`UPDATE sync_join SET history_state = 'given_up', history_skipped = '[]'::jsonb, history_bases = '[]'::jsonb, history_brought = '{}'::jsonb WHERE workspace_id = $1`, [workspaceId]);
    return { removed: await removeReceivedVersions(actor, workspaceId) };
  });
}

/** A join from the owner's centre (services/peerJoin.ts joinHub) whose history part stopped before its end (the device stopped after its notes were in, or the
 *  stream broke or was refused in the history part): the rest of the earlier versions comes by change bundle instead, and the join's history part is `done` with
 *  what had arrived kept. Such a device cannot take "the same file" again: the centre's next snapshot has another cut (its rows would be refused) and, read before
 *  the device says it joined, would move the cut the centre waits to hear (peerAdmission.ts recordJoined). Left `arriving`, the device would take no version from
 *  any bundle (historyTaken) and be no snapshot source, for good.
 *  Why `done` says nothing untrue: what arrived is the source's, each version with its content (applyHistoryPage); no history number was raised for it
 *  (markHistoryDone raises the source's only after the digests are equal), so this device holds every origin's history number at 0 and its next exchange's pull
 *  brings every version it lacks (spine/historyLayer.ts readBundleHistory: from the number it asks with; what it holds already is not stored again). A third
 *  device joining from this one is vouched for this device's own versions only (markHistoryDone raises the source's number only), so nothing it lacks is claimed.
 *  `history_scope` stays what the first page decided; when no page came it is decided here without the drawings' size (historyScopeKept: the text
 *  history only on the browser version, all of it elsewhere). Only while it is arriving; otherwise (no join here, a join still running, a history
 *  part done, given up or missing) nothing changes (`handed: false`). */
export async function handHistoryToBundles(workspaceId: string): Promise<{ handed: boolean; bases: string[] }> {
  return withEventTransaction(workspaceId, async () => {
    const join = (await snapshotRows<{ history_bases: string[]; history_through: number; history_scope: HistoryScope }>(
      `SELECT history_bases, history_through, history_scope FROM sync_join WHERE workspace_id = $1 AND state = 'done' AND history_state = 'arriving' FOR UPDATE`, [workspaceId])).rows[0];
    if (!join) return { handed: false, bases: [] };
    // no page came, so nothing decided what is kept: decided now, the drawings' size not known (the browser version keeps the text history only)
    const scope = join.history_through === 0 ? historyScopeKept({ textOnly: false, inkBytes: null }) : join.history_scope;
    await snapshotRows(`UPDATE sync_join SET history_state = 'done', history_scope = $2, history_left_out = 0, history_brought = '{}'::jsonb WHERE workspace_id = $1`, [workspaceId, scope]);
    return { handed: true, bases: join.history_bases };
  });
}

/** A device without the earlier versions of its notes (`missing`: joined before migration 312; `given_up`) takes them from a file of the SAME source
 *  (the owner's decision of 2026-11-23): only the file's history part, never its rows (the notes stay as they are). The file may be newer than the
 *  notes this device took: its header (cut, former ids, other origins) is what its history pages must carry and what vouches for their positions
 *  (`history_from`), and a version of a note this device never had is skipped, counted in the digest like one deleted here meanwhile (notesHeldHere). The
 *  history part starts again from page 1 and is `arriving`. Refuses: `join_history_not_missing` (this device is not without its history), `join_history_other_source`
 *  (a file of another device), `join_history_other_file` (a file older than the notes this device took). */
export async function beginHistoryRefill(actor: ActorCtx, workspaceId: string, file: { source: string; cut: number; former?: Record<string, number>; brought?: Record<string, Record<string, number>> }): Promise<void> {
  await withEventTransaction(workspaceId, async () => {
    const join = await lockJoin(workspaceId);
    if (join.state !== "done" || (join.history_state !== "missing" && join.history_state !== "given_up")) throw refuse("join_history_not_missing", "this device is not without its earlier versions", 409);
    if (file.source !== join.source_node) throw refuse("join_history_other_source", "the file was made on another device than the one this device took its notes from", 409);
    if (!Number.isSafeInteger(file.cut) || file.cut < Number(join.cut_seq)) throw refuse("join_history_other_file", "the file is older than the notes this device took", 409);
    const from: HistoryFrom = { cut: file.cut, former: file.former ?? {}, brought: file.brought ?? {} };
    // what bundles brought of split notes meanwhile (historyLayer.ts THE VERSIONS THAT GO WITH THE HEADS), before the state: the file's digest is over what it brings
    await removeReceivedVersions(actor, workspaceId);
    await snapshotRows(
      `UPDATE sync_join SET history_state = 'arriving', history_from = $2::jsonb, history_hashes = '{}'::jsonb, history_through = 0, history_scope = 'all', history_left_out = 0,
              history_skipped = '[]'::jsonb, history_bases = '[]'::jsonb, history_brought = '{}'::jsonb WHERE workspace_id = $1`, [workspaceId, JSON.stringify(from)]);
  });
}

/** The two databases hold different things: which tables, rows or stamps, and by how many (counts only, never content). */
class JoinDigestMismatch extends CodedStatusError {
  constructor(readonly differences: DigestDifference[]) {
    super(409, "join_digest_mismatch", `the copy differs from the source in: ${differences.map((d) => `${d.table} (${d.what}, ${d.countDifference >= 0 ? "+" : ""}${d.countDifference})`).join(", ")}`);
  }
}

/** All `pages` pages are in, what this database holds equals what the source said it sent (`digest`), no (origin, seq) names two
 *  contents, and nothing a stamp trigger would stamp is left without one (migration 202's pass finds none; it also takes this database's
 *  own baseline of the structure). Then the join is done and the person's sign-in, when one is given, is linked to the person's row.
 *  ONE transaction under the workspace's write lock: the digest is of exactly what becomes the workspace and nothing can be written
 *  between the comparison and "done". The digest is of the whole workspace (a snapshot fills an empty one, so what is there is what was
 *  sent: equal exactly when nothing was lost, added or changed); it needs no operator, so nothing of the request stands in for one.
 *  Refuses (nothing changes) when any of that is not so.
 *
 *  WHO THE SIGN-IN BECOMES: the person the hello named (`join.person_actor_id`) must be a human AND the owner of the snapshot's workspace
 *  (only an owner exports); nothing else of a request picks a person, a role or a permission. */
export async function markJoinDone(workspaceId: string, expected: { pages: number; digest: TableDigest[] }, localLogin: string | null): Promise<void> {
  await withEventTransaction(workspaceId, async () => {
    const join = await lockJoin(workspaceId);
    if (join.state !== "joining") throw refuse("join_already_done", "this join is finished", 409);
    for (let p = 1; p <= expected.pages; p++) if (join.page_hashes[String(p)] === undefined) throw refuse("join_page_missing", `page ${p} did not arrive`, 409);
    if (Object.keys(join.page_hashes).length !== expected.pages) throw refuse("join_page_extra", "more pages arrived than the snapshot has", 409);
    const differences = compareDigests(expected.digest, await computeSnapshotDigest(workspaceId, wholeWorkspace));
    if (differences.length > 0) throw new JoinDigestMismatch(differences);
    const clash = await snapshotRows(STAMP_NUMBER_CLASH_SQL, [workspaceId, 1]);
    if (clash.rows.length > 0) throw refuse("join_stamp_conflict", "one stamp number with two different contents", 409);
    if (join.person_actor_id) {
      const person = (await snapshotRows<{ type: string; owner: boolean }>(
        `SELECT a.type, (w.owner_actor_id = a.id) IS TRUE AS owner FROM actors a JOIN workspaces w ON w.id = a.workspace_id WHERE a.id = $1 AND a.workspace_id = $2`,
        [join.person_actor_id, workspaceId])).rows[0];
      if (person?.type !== "human") throw refuse("join_person_missing", "the snapshot names a person it does not hold", 409);
      if (!person.owner) throw refuse("join_person_not_owner", "the snapshot names a person who does not own the workspace", 409);
      if (localLogin !== null) await snapshotRows(`UPDATE actors SET external_id = $1 WHERE id = $2 AND workspace_id = $3`, [localLogin, join.person_actor_id, workspaceId]);
    }
    const pass = (await snapshotRows<{ stamps_added: string }>(`SELECT * FROM sync_genesis_pass()`)).rows[0];
    if (Number(pass?.stamps_added ?? 0) > 0) {
      // the tables of the stamps this very transaction just wrote (their xmin is its id)
      const added = await snapshotRows<{ t: string }>(`SELECT DISTINCT table_name AS t FROM sync_stamps WHERE workspace_id = $1 AND xmin::text = (txid_current() % 4294967296)::text ORDER BY 1`, [workspaceId]);
      const tables = added.rows.map((r) => r.t);
      throw refuse("join_unstamped_rows", `the snapshot left rows without a stamp (${tables.join(", ")})`, 409);
    }
    // the node this workspace was filled from is the first origin it accepts bundles from (migration 206), held up to the cut of the snapshot
    await snapshotRows(
      `INSERT INTO sync_origins (workspace_id, origin, vouched_by, have) VALUES ($1, $2, 'snapshot', $3::jsonb)
       ON CONFLICT (workspace_id, origin) DO NOTHING`, [workspaceId, join.source_node, JSON.stringify(haveOfAll(Number(join.cut_seq)))]);
    // the ids the source had before it was restored: origins the source brought (vouched_by = the source, as applyChangeBundle writes them; not a sender), held up to what the source held
    for (const [origin, held] of Object.entries(join.source_former)) {
      await snapshotRows(
        `INSERT INTO sync_origins (workspace_id, origin, vouched_by, have) VALUES ($1, $2, $3, $4::jsonb) ON CONFLICT (workspace_id, origin) DO NOTHING`,
        [workspaceId, origin, join.source_node, JSON.stringify(haveOfAll(held))]);
    }
    // the other origins the source holds: origins the source brought (vouched_by = the source, not a sender), each held per label exactly as far as the source held it,
    // so this node knows what its source knew and a bundle from anyone who holds more sends only what is new (checkPage took no stamp of them past these numbers)
    for (const origin of [...originsOf(join.source_brought)].sort()) {
      const have = Object.fromEntries(Object.entries(join.source_brought).flatMap(([label, of]) => (Object.hasOwn(of, origin) ? [[label, of[origin]!]] : [])));
      await snapshotRows(
        `INSERT INTO sync_origins (workspace_id, origin, vouched_by, have) VALUES ($1, $2, $3, $4::jsonb) ON CONFLICT (workspace_id, origin) DO NOTHING`,
        [workspaceId, origin, join.source_node, JSON.stringify(have)]);
    }
    await snapshotRows(`UPDATE sync_join SET state = 'done', finished_at = now() WHERE workspace_id = $1`, [workspaceId]);
  });
}

/** Give up: everything the snapshot wrote is removed (the workspace and what it owns, its stamps, its clock, the join record), and the
 *  empty shell is made again in the same transaction (db.ts ensureShellWorkspace, the one definition boot uses) with the person who was
 *  joining back in it (restoreShellPerson): the database is empty AND usable the moment this returns. */
export async function cancelJoin(workspaceId: string): Promise<void> {
  await withTransaction(async () => {
    const row = (await snapshotRows<{ state: string }>(`SELECT state FROM sync_join WHERE workspace_id = $1 FOR UPDATE`, [workspaceId])).rows[0];
    if (!row) return;
    if (row.state !== "joining") throw refuse("join_already_done", "a finished join is not cancelled; the workspace is in use", 409);
    const run = { query: (text: string, params?: unknown[]) => snapshotRows<any>(text, params) };
    const person = await discardUnfinishedJoins(run, workspaceId);
    // The empty workspace again, in this process: the person can sign in and join again without a restart.
    await ensureShellWorkspace(run, nativeBypassEnabled());
    if (person) await restoreShellPerson(run, person);
  });
}

/** The one place the stamp triggers stand aside for a merge (the counted exception, sync_clock.merge_batches). A workspace with no clock yet, or one that is being joined, takes nothing. */
async function openMerge(workspaceId: string): Promise<void> {
  await standAsideForImport(workspaceId, "merge");
  // A merge looks every row up by its key, while the rows of the bundle grow the tables inside ONE transaction: every statement of it is planned for the tables
  // as they are now (db.ts; stampedBundleScale.integration.test.ts counts the rows).
  await planThisTransactionForTablesAsTheyAre();
  const active = (await snapshotRows<{ on: boolean }>(`SELECT sync_import_active($1::uuid) AS on`, [workspaceId])).rows[0]!.on;
  if (!active) throw refuse("merge_not_open", "this workspace does not take merged units now (it has no clock yet, or it is being joined)", 409);
}

/**
 * Writes units received from another node into a workspace that is not being joined, with the stamps they came with (the merge core's answer,
 * spine/stampedMerge/dbUnits.ts). The same switch as a snapshot import (migrations 204 / 205 `sync_import_active`, reason "merge"): the stamp triggers stand
 * aside for this transaction, which counts in sync_clock.merge_batches. It decides nothing about who may write: the caller has checked the sender, and domain
 * effects of a changed row are the caller's too. A change bundle is taken by `applyChangeBundle` below, which is the product's entry; this one is for single units.
 */
export async function mergeUnitsIntoWorkspace(workspaceId: string, incoming: readonly IncomingUnit[], gate?: SkewGate): Promise<UnitMergeReport> {
  return withEventTransaction(workspaceId, async () => {
    await openMerge(workspaceId);
    return storeMergedUnits(workspaceId, incoming, gate);
  });
}

/** What taking a bundle did. */
type BundleReport = RowsReport & {
  sender: string;
  /** For each label and origin the receiver now holds further than before (or knew nothing of): the number it holds now (a Have). */
  advanced: Record<string, Record<string, number>>;
  /** What the bundle's versions did here (spine/historyLayer.ts writeBundleHistory): what they wrote, what waits for a drawing's chunks, what was skipped (their note
   *  is gone for good here, or in another generation), what was found broken. All 0 while a snapshot's history part is not done here (historyTaken), but for what
   *  goes with the heads on a device that ended without it (historyLayer.ts). */
  history: BundleHistoryReport;
};

/**
 * Admit `node` to this workspace: its bundles are taken from now on. THE ONLY WAY a node that did not give this one its snapshot becomes a sender (with star transport the
 * centre admits each device once; a device admits the centre by taking its snapshot). Who may admit is the caller's to decide (the owner, in the pairing step, a later batch).
 * Holding nothing of it yet is `have = 0`. Admitting again changes nothing. This node's own node id is not admitted (it is this node).
 * An origin this node knows only because another node brought it (vouched_by is that node's id: a bundle's sender or a snapshot's source, markJoinDone) BECOMES a sender,
 * keeping what this node holds of it: a node that joined from B holds A's writes as far as B did, and taking A's bundles from there sends only what is new
 * (snapshotBrought.integration.test.ts, A→B, B→C, then C↔A). An id this node had itself (`self-restore`) never becomes one.
 */
export async function admitSyncNode(workspaceId: string, node: string, vouchedBy = "admitted"): Promise<void> {
  if (!node || node === GENESIS_ORIGIN) throw refuse("sync_bad_node", "a node id is needed");
  await withEventTransaction(workspaceId, async () => {
    if (node === (await localNodeId())) throw refuse("sync_node_is_self", "this node is not admitted to itself", 409);
    const known = (await snapshotRows<{ vouched_by: string }>(`SELECT vouched_by FROM sync_origins WHERE workspace_id = $1 AND origin = $2 FOR UPDATE`, [workspaceId, node])).rows[0];
    // a row whose vouched_by is a node id is an origin that node brought: it becomes a sender, what this node holds of it (`have`) stays
    if (known && isNodeId(known.vouched_by) && (vouchedBy === "snapshot" || vouchedBy === "admitted")) {
      await snapshotRows(`UPDATE sync_origins SET vouched_by = $3 WHERE workspace_id = $1 AND origin = $2`, [workspaceId, node, vouchedBy]);
    } else if (!known) {
      await snapshotRows(`INSERT INTO sync_origins (workspace_id, origin, vouched_by) VALUES ($1, $2, $3) ON CONFLICT (workspace_id, origin) DO NOTHING`, [workspaceId, node, vouchedBy]);
    }
  });
}

/**
 * Stop taking `node`'s bundles: an admitted sender's sync_origins row says `'revoked'` from now on, so applyChangeBundle refuses what it sends (`bundle_unknown_sender`:
 * it takes only 'snapshot' and 'admitted' senders). The row stays, with what this node holds of that origin: its writes taken before stay held, and they are still passed
 * on to others like every origin's. Admitting the same id again changes nothing (admitSyncNode's ON CONFLICT): a removed device comes back only as a new node (it joins
 * again from an empty database, docs/architecture/proposals/own-node-transport-2026-11-22.md §3.5). Only a node this one ADMITTED is revoked; a snapshot's source or an
 * origin another node brought is left as it is. Runs in the caller's transaction (the workspace's event lock, like every sender change).
 *    await revokeSyncNode(workspaceId, device.peerNode)
 */
export async function revokeSyncNode(workspaceId: string, node: string): Promise<void> {
  await withEventTransaction(workspaceId, async () => {
    await snapshotRows(`UPDATE sync_origins SET vouched_by = 'revoked' WHERE workspace_id = $1 AND origin = $2 AND vouched_by = 'admitted'`, [workspaceId, node]);
  });
}
const GENESIS_ORIGIN = "genesis";

const isOrigin = (o: string): boolean => o === GENESIS_ORIGIN || isNodeId(o);
/** What a header says of a label's origin, -1 when it says nothing: its own keys only (review of PR #1907, round 1, point 12: `holds["constructor"]` is Object's function,
 *  and a comparison with it is false, so a stamp of that origin passed the beyond-cut check). */
const heldOf = (have: Have, label: string, origin: string): number => haveAt(have, label, origin) ?? -1;
/** Every (label, origin, number) of a Have. */
const entriesOf = (have: Have): [string, string, number][] => Object.entries(have).flatMap(([label, of]) => Object.entries(of).map(([o, n]) => [label, o, n] as [string, string, number]));

function checkBundleShape(workspaceId: string, bundle: ChangeBundle): void {
  if (bundle.layer !== "changes" || bundle.scope !== BUNDLE_SCOPE) throw bundleRefused("bundle_scope", "this is not a change bundle of this node's stamped tables", 422);
  if (bundle.dataShape !== SYNC_DATA_SHAPE_VERSION) throw bundleRefused("bundle_data_shape", `the bundle has data shape ${String(bundle.dataShape)}, this node has ${SYNC_DATA_SHAPE_VERSION} (${mergeRulesOfShapes(bundle.dataShape)}): the older node has to be upgraded first`);
  if (bundle.workspaceId !== workspaceId) throw bundleRefused("bundle_wrong_workspace", "the bundle is of another workspace", 422);
  // which sealed spaces the bundle holds (spine/spaceSealing.ts): every bundle of this data shape says it, and today it must be none
  const sealing = outerSealingProblem(bundle);
  if (sealing === "absent" || sealing === "malformed") throw bundleRefused("bundle_malformed", "a bundle says which sealed spaces it holds", 422);
  if (sealing === "sealed") throw bundleRefused("bundle_sealed_space", "the bundle holds a sealed space, which this node cannot take yet", 422);
  // the labels it carries whole (a label realigned once, spine/stampedBundle.ts realignedLabels; data shape 37): always said, empty for an ordinary bundle
  if (!Object.hasOwn(bundle, "realign")) throw bundleRefused("bundle_malformed", "a bundle says which labels it carries whole (none for an ordinary bundle)", 422);
  realignedLabels(bundle.realign);
  // the header's numbers are per label and origin (data shape 6); the form before it, one number per origin, is refused with its own code, never read as labels
  normalizeHave(bundle.base);
  normalizeHave(bundle.upTo);
  normalizeHave(bundle.holds);
  if (!isNodeId(bundle.sender) || !Number.isSafeInteger(bundle.cut) || bundle.cut < 0) throw bundleRefused("bundle_malformed", "a bundle names its sender by its node id, and its cut", 422);
  // every origin it speaks of is a node id (or genesis), in its header and in its stamps
  if (![...originsOf(bundle.upTo), ...originsOf(bundle.holds), ...originsOf(bundle.base)].every(isOrigin)) throw bundleRefused("bundle_malformed", "a bundle names an origin that is not a node id", 422);
  // the receiver holds after the bundle at most what the sender holds
  if (entriesOf(bundle.upTo).some(([label, o, n]) => n > heldOf(bundle.holds, label, o))) throw bundleRefused("bundle_malformed", "a bundle says its receiver will hold more than its sender holds", 422);
  if (!Array.isArray(bundle.items)) throw bundleRefused("bundle_malformed", "a bundle's items are a list", 422);
  if (!Array.isArray(bundle.history)) throw bundleRefused("bundle_malformed", "a bundle's versions are a list (data shape 22)", 422);
  // the versions of the sender's own origin it holds: no further than its cut (it mints each with its content, in its own transaction)
  if ((haveAt(bundle.holds, HISTORY_LABEL, bundle.sender) ?? 0) > bundle.cut) throw bundleRefused("bundle_malformed", "a bundle says its sender holds versions of its own beyond its cut", 422);
  for (const item of bundle.items) {
    // the form of an item, before anything reads it (review of PR #1853, round 7, point 2: a wrong form was a TypeError, never a coded refusal): a row with its list of
    // stamps, or a tombstone with one stamp; each stamp an object with a list of heads; each head's value a text or null; `meta` in its form (isMeta)
    const it = item as unknown as Record<string, unknown>;
    // a text written as a sealed envelope, and a space's sealing that is not `none` or not written by its creation: their own codes, before the form check below
    // would call an envelope a malformed text (an envelope in a row's values is looked for against this node's columns: checkBundleAgainstNode)
    if (isObject(it)) {
      const sealedValue = sealedTextProblem(it);
      if (sealedValue) throw bundleRefused("bundle_sealed_value", `${sealedValue}: this node cannot take sealed values yet`, 422);
      const sealedSpace = spaceSealingProblem(it);
      if (sealedSpace) throw bundleRefused("space_sealed_unsupported", `${sealedSpace}: this node cannot take sealed spaces yet`, 422);
    }
    const wire = isObject(it) && it.kind === "row" ? it.stamps : isObject(it) && it.kind === "life" ? [it.stamp] : undefined;
    if (!Array.isArray(wire) || !wire.every(isWireStamp)) {
      throw bundleRefused("bundle_malformed", "an item of the bundle is a row with its stamps or a life item with its stamp: each stamp names its row and unit by text, says what it had seen as an object of whole numbers, what it knew beyond (meta: a note it was moved from is a note id), and has its list of heads, each head's value a text or null", 422);
    }
    // a row the sender does not hold says which data key its delete destroyed (spine/spaceSealing.ts, place 4): null today
    const shredded = shreddedKeyProblem(it);
    if (shredded === "absent") throw bundleRefused("bundle_malformed", "a row the sender does not hold says which data key its delete destroyed (none today)", 422);
    if (shredded === "set") throw bundleRefused("bundle_sealed_space", "a delete of the bundle destroyed a data key of a sealed space, which this node cannot take yet", 422);

    // only the labels this node carries (stampedMerge/dbUnits.ts CARRIED_LABELS): anything else is not a bundle of this shape
    if (!CARRIED_LABELS.includes(item.table)) throw bundleRefused("bundle_scope", "a bundle item of a table a bundle does not carry", 422);
    // A row item is a row the sender holds: it carries the row's values and each unit's text, both objects. A row the sender does not hold travels as its stamps
    // (`kind: "life"` items, spine/stampedBundle.ts), each with the value it kept when it has one; its values are checked as any other (dbRows.ts checkReceived),
    // and a row item without values or texts is not a bundle of this shape (review of PR #1853, round 6, point 1).
    const objects = item.kind !== "row" || [item.values, item.texts].every((o) => typeof o === "object" && o !== null && !Array.isArray(o));
    if (item.kind === "row" && !(objects && Object.values(item.texts).every((t) => t === null || typeof t === "string"))) {
      throw bundleRefused("bundle_malformed", "a row of the bundle carries its values and the text of its units (a row the sender does not hold travels as its stamps)", 422);
    }
    const stamps = item.kind === "row" ? item.stamps : [item.stamp];
    if (stamps.some((s) => !CARRIED_LABELS.includes(s.label))) throw bundleRefused("bundle_scope", "a stamp of a table a bundle does not carry", 422);
    for (const st of stamps) { const why = keptProblem(st); if (why) throw bundleRefused("bundle_malformed", `a value a stamp kept is not one it may keep (${st.label}.${st.field}: ${why})`, 422); }
    for (const st of stamps) { const why = lifeMetaProblem(st); if (why) throw bundleRefused("bundle_malformed", `${why} (${st.label})`, 422); }
    for (const s of stamps) for (const w of [s, ...s.heads]) {
      if (![w.seq, w.wall, w.counter].every((n) => Number.isSafeInteger(n) && n >= 0)) throw bundleRefused("bundle_malformed", "a stamp number that is not a whole number", 422);
      if (!isOrigin(w.origin)) throw bundleRefused("bundle_malformed", "a stamp of the bundle names an origin that is not a node id", 422);
      if (w.origin === GENESIS_ORIGIN) continue;
      // nothing of an origin beyond what the sender says it holds of that label: a stamp past the cut is a read that was not one snapshot, or a lie
      if (w.seq > heldOf(bundle.holds, s.label, w.origin)) throw bundleRefused("bundle_stamp_beyond_cut", "a stamp of the bundle is beyond what its sender says it holds", 422);
    }
  }
  const parts = partsProblem(bundle.items.flatMap((item) => (item.kind === "row" ? item.stamps : [item.stamp])));
  if (parts) throw parts.kind === "clash" ? bundleRefused("bundle_stamp_clash", parts.why) : bundleRefused("bundle_data_shape", parts.why, 422);
  const gens = genProblem(bundle.items.flatMap((item) => (item.kind === "row" ? item.stamps : [item.stamp])));
  if (gens) throw bundleRefused("bundle_data_shape", gens, 422);
}

/** The highest clock reading among the stamps the receiver does not hold yet: a row is sent whole, so a bundle also carries stamps the receiver has (its own, or below `base`), and what it made itself is no foreign clock. */
function foreignWall(bundle: ChangeBundle, local: string): number {
  let max = 0;
  for (const item of bundle.items) for (const s of item.kind === "row" ? item.stamps : [item.stamp]) for (const w of [s, ...s.heads]) {
    if (w.origin === GENESIS_ORIGIN || w.origin === local || w.seq <= (haveAt(bundle.base, s.label, w.origin) ?? 0)) continue;
    max = Math.max(max, w.wall);
  }
  return max;
}

/**
 * THE ONE ENTRY that takes a change bundle (spine/stampedBundle.ts readChangeBundle made it): the stamps another node has and this one does not, for the units of every table of UNIT_SOURCES and their JSON keys,
 * merged by the merge core, ONE transaction for the whole bundle, with the same stand-aside switch as a snapshot (reason "merge", `openMerge`): there is no second bypass.
 * Refused whole, nothing written, with a code the caller branches on:
 *   bundle_data_shape        another SYNC_DATA_SHAPE_VERSION (spine/syncDataShape.ts)
 *   bundle_unknown_sender    the sender is not an origin this workspace accepts (sync_origins: its snapshot's source, or a node `admitSyncNode` admitted)
 *   bundle_gap               per label and origin the bundle starts past what this node holds (`base` > held): take a snapshot instead
 *   bundle_stamp_clash       a stamp (origin, seq) this node already holds is in the bundle with other content (a restored backup or a cloned profile made it twice)
 *   bundle_sender_restored   the sender holds less of ITSELF than this node does (it was restored from an older copy; also refused when it reads, spine/stampedBundle.ts)
 *   bundle_own_origin_ahead  the bundle says its sender holds writes of THIS node's origin beyond what this node ever made: this node was restored from an older backup
 *   bundle_stamp_beyond_cut, bundle_malformed, bundle_scope, bundle_wrong_workspace, bundle_from_self   the bundle is not what it says
 *   bundle_sealed_space, bundle_sealed_value, space_sealed_unsupported   it holds a sealed space, a value written as a sealed envelope, or a space's sealing that is not
 *                            `none` or not written by its creation (spine/spaceSealing.ts: places reserved for sealed spaces, refused until they are done)
 *   bundle_bad_have, bundle_have_per_origin   its base, upTo or holds is not a Have (per label and origin); the second: it is the form before data shape 6
 *   stamp_clock_ahead        a clock further ahead than the bound (spine/stamps.ts): offer it again later
 *   merge_not_open           this workspace is being joined, or has no clock
 *   bundle_history_shape, bundle_history_hash, bundle_history_unknown_note, bundle_history_clash   a version or its content is not what it says (spine/historyLayer.ts
 *                            checkHistoryItems / writeBundleHistory: the same checks as a snapshot's history part, docs/decisions/sync-trust-line.md the first layer)
 * Taken a second time, a bundle changes nothing. The same stamp with the same content is skipped (re-delivery); knowledge only moves forward.
 *   bundle_no_derivation     nothing filled spine/receivedDerivation.ts (services/receivedDerivation.ts was not loaded): a bundle is never taken without what follows from it
 *   bundle_derivation_failed (422) a step of what follows from the rows failed in a way the same bundle would fail again (services/receivedDerivation.ts names the step and notes)
 * What follows from the rows (their links, paragraph rows' display, trash and purge, spaces, slugs, types, the website copy, the membership epoch) is derived in the same
 * transaction once every row is in (spine/receivedDerivation.ts; batch 4a): it writes no unit. Its last step writes this node's own events of the received changes
 * (services/receivedEvents.ts, marked by spine/receivedEvents.ts; batch 4b): node-local, never carried.
 * Not done here, on purpose: who may send (`admitSyncNode`'s caller), the tables not carried yet (NOT_CARRIED_YET in test/stampedBundleSources.integration.test.ts), a transport.
 */
export async function applyChangeBundle(workspaceId: string, bundle: ChangeBundle): Promise<BundleReport> {
  checkBundleShape(workspaceId, bundle);
  return withEventTransaction(workspaceId, async () => {
    await assertInboxEmpty(workspaceId);
    await openMerge(workspaceId);
    const local = await checkBundleAgainstNode(workspaceId, bundle);
    // the texts its notes' heads were written over, before the rows: what follows from them (the shown bodies) finds them (historyLayer.ts THE BASES)
    await storeBases(bundle.history);
    const report = await mergeBundleItems(workspaceId, bundle.items, bundle.sender);
    // the versions after the rows (a version of a note this bundle makes finds it), before what this node holds moves: the numbers move only once they are written
    const { heldBack, ...history } = await takeBundleHistory(workspaceId, bundle.history, contentsBroughtBy(bundle.history));
    await takeSeenParents(workspaceId, bundle.seenParents);
    const advanced = await advanceAfterBundle(workspaceId, { ...bundle, upTo: capHistory(bundle.upTo, heldBack) }, local, highestForeignReading(bundle.items, local));
    return { ...report, sender: bundle.sender, advanced, history };
  });
}

const NO_HISTORY: BundleHistoryReport = { versions: 0, positions: 0, edits: 0, waiting: 0, skipped: 0, broken: 0 };

/** `upTo` with the history label held below every version this node did not store because the merge did not make its note here (`heldBack`: the lowest position of
 *  each origin among them): the number never passes a version this node lacks for a reason that can end (the note may be made here later), so a later bundle sends
 *  it again (as the rows' I5). */
function capHistory(upTo: Have, heldBack: Readonly<Record<string, number>>): Record<string, Record<string, number>> {
  const out = Object.fromEntries(Object.entries(upTo).map(([l, of]) => [l, { ...of }])) as Record<string, Record<string, number>>;
  for (const [o, first] of Object.entries(heldBack)) {
    const of = (out[HISTORY_LABEL] ??= {});
    if (Object.hasOwn(of, o)) of[o] = Math.min(of[o]!, first - 1);
  }
  return out;
}

/** What a bundle says its versions also hold (spine/bodyParents.ts THE WIRE), written once its versions are in; a note it changes has its view worked out
 *  again, so the order a record arrived in does not show. */
async function takeSeenParents(workspaceId: string, seenParents: unknown): Promise<void> {
  const notes = await storeSeenParents(workspaceId, seenParents, "bundle");
  if (notes.length === 0) return;
  const derivation = receivedDerivation();
  if (!derivation) throw noDerivation();
  await deriving("the text shown after receiving what its versions hold", notes, () => derivation.afterHistory(workspaceId, notes));
}

/** THE SEAM both ways of taking a bundle write its versions through (the whole bundle in one transaction; in segments, each history row of the inbox after every row
 *  segment): what this node keeps of them (historyTaken), written after the rows, in the caller's transaction. A version still waiting holds back the history number
 *  only at positions above what this node held before (the stored numbers, read here, before advanceAfterBundle moves them). */
async function takeBundleHistory(workspaceId: string, history: readonly HistoryItem[], brought: readonly string[]): Promise<BundleHistoryReport & { heldBack: Record<string, number> }> {
  // the bases it brought (stored before the rows: storeBases) are tied to the notes whose heads now name them, whether or not this node takes the versions
  const notes = await tieReceivedBases(workspaceId, basesNamedBy(history));
  if (notes.length) {
    const derivation = receivedDerivation();
    if (!derivation) throw noDerivation();
    await deriving("the text shown after receiving its base", notes, () => derivation.afterBases(workspaceId, notes));
  }
  const taken = await historyTaken(workspaceId);
  const items = taken === null ? [] : taken === "heads" ? await versionsForHeads(workspaceId, history) : history;
  if (items.length === 0) return { ...NO_HISTORY, heldBack: {} };
  const stored = Object.fromEntries((await snapshotRows<{ origin: string; n: string | null }>(
    `SELECT origin, have ->> $2 AS n FROM sync_origins WHERE workspace_id = $1`, [workspaceId, HISTORY_LABEL])).rows.map((r) => [r.origin, Number(r.n ?? 0)] as const));
  const named = notesNamedBy(items);
  const written = await writeBundleHistory(workspaceId, items, await notesHeldHere(workspaceId, named), taken === "all" ? "all" : "body", stored, brought);
  const derivation = receivedDerivation();
  if (!derivation) throw noDerivation();
  await deriving("the text shown after receiving its versions", named, () => derivation.afterHistory(workspaceId, named));
  return written;
}

/** The refusals of a bundle against what this node holds of its sender and of the origins it names (inside the caller's transaction, before anything of it is written):
 *  everything applyChangeBundle refuses besides the bundle's form (checkBundleShape) and its rows (mergeBundleItems). Returns this node's id. */
async function checkBundleAgainstNode(workspaceId: string, bundle: ChangeBundle): Promise<string> {
  const local = await localNodeId();
  if (bundle.sender === local) throw bundleRefused("bundle_from_self", "a bundle made by this node is not taken by this node");
  assertForeignClockWithinBound(foreignWall(bundle, local));
  const rows = (await snapshotRows<{ origin: string; vouched_by: string; have: Record<string, number> }>(`SELECT origin, vouched_by, have FROM sync_origins WHERE workspace_id = $1`, [workspaceId])).rows;
  // what this node holds of each origin, per label (a label it never took: 0); an origin without a row is one it knows nothing of
  const known = new Map(rows.map((r) => [r.origin, r.have] as const));
  // the history label: from where this node's own requests ask (spine/stampedBundle.ts historyAskedOf, the one rule), never past a version still waiting
  const historyHere = await historyAskedOf(workspaceId, rows, { node: local, cut: 0 });
  const heldHere = (label: string, origin: string): number => (label === HISTORY_LABEL ? historyHere[origin] : known.get(origin)?.[label]) ?? 0;
  // a SENDER is a node this one was given by its snapshot or admitted; an origin another sender brought is accepted in stamps (it is vouched for) but is not a sender: star transport, a device exchanges with the centre only
  if (!rows.some((r) => r.origin === bundle.sender && (r.vouched_by === "snapshot" || r.vouched_by === "admitted"))) throw bundleRefused("bundle_unknown_sender", "this workspace does not take bundles from that node (it was not admitted)");
  const ownMax = Number((await snapshotRows<{ next_seq: string }>(`SELECT next_seq FROM sync_clock WHERE workspace_id = $1`, [workspaceId])).rows[0]?.next_seq ?? 1) - 1;
  if (entriesOf(bundle.holds).some(([, o, n]) => o === local && n > ownMax)) throw bundleRefused("bundle_own_origin_ahead", "the sender holds writes of this node that this node never made: it was restored from an older copy");
  if (entriesOf(bundle.base).some(([label, o, n]) => o === bundle.sender && n > (haveAt(bundle.upTo, label, o) ?? 0))) throw bundleRefused("bundle_sender_restored", "the bundle claims less of its sender than this node holds of it: the sender was restored from an older copy");
  // (`holds`: what the sender has of the origin; its `upTo` can stop lower, below a write it withheld from this reader, and still bring writes past it). Label by label: a
  // label this node holds less of than the bundle starts from is a gap even when every other label of that origin is not
  for (const [label, origin, holds] of entriesOf(bundle.holds)) {
    if (origin === local) continue;
    const base = haveAt(bundle.base, label, origin) ?? 0, mine = heldHere(label, origin);
    if (base > mine && holds > mine) throw bundleRefused("bundle_gap", `the bundle starts after what this node holds of ${origin} (${label}): take a snapshot instead`);
  }
  // people and AI operators arrive only as the main server wrote them (migration 237; the merge's triggers stand aside). Here, so both ways in check it on the whole
  // bundle before anything of it is written: in one piece, and in segments when the bundle is planned, before its first segment
  await assertActorsFromTheCentre(workspaceId, bundle);
  // a row's value written as a sealed envelope in a column that is not jsonb (spaceSealing.ts ENVELOPE_PLACES): which columns are jsonb is this node's schema
  for (const item of bundle.items) {
    // the table the item writes: its label's (a JSON label writes its row's table); a label this node does not carry is refused by the merge
    const table = UNIT_SOURCES.find((u) => u.label === (jsonSourceOf(item.table)?.of ?? item.table))?.table;
    const sealedValue = table ? await sealedValuesProblem(item, table) : null;
    if (sealedValue) throw bundleRefused("bundle_sealed_value", `${sealedValue}: this node cannot take sealed values yet`, 422);
  }
  // the count of parts of a write this node already holds (migration 260): the same number, or the bundle says one write two ways
  const held = await storedPartsClash(workspaceId, bundle.items.flatMap((item) => (item.kind === "row" ? item.stamps : [item.stamp])));
  if (held) throw bundleRefused("bundle_stamp_clash", held);
  // the versions (proposal §3.2–§3.4), checked whole before anything is written, on both ways in: positions of the sender as far as it holds its own versions, of every
  // other origin as far as it says it holds that origin's versions, of this node as far as this node made them (a copy it sent, relayed back with another position)
  const historyHolds = bundle.holds[HISTORY_LABEL] ?? {};
  const vouch = { source: bundle.sender, cut: historyHolds[bundle.sender] ?? 0, former: {}, brought: { [HISTORY_LABEL]: historyHolds }, local, localBound: ownMax };
  if (bundle.history.some((i) => isObject(i) && i.kind === "ink_chunk")) throw bundleRefused("bundle_history_shape", "a bundle carries a drawing's manifest, its chunks are fetched by hash", 422);
  checkHistoryItems({ layer: "blobs", items: bundle.history.filter((i) => isObject(i) && i.kind !== "version") }, vouch, "bundle");
  checkHistoryItems({ layer: "history", items: bundle.history.filter((i) => !isObject(i) || i.kind === "version") }, vouch, "bundle");
  if (!seenParentsAreWellFormed(bundle.seenParents)) throw bundleRefused("bundle_history_shape", "what versions say they also hold is not in its form", 422);
  // a version's content came with the bundle or is the note's here (spine/historyLayer.ts CONTENT CAME WITH IT): refused here, before any row is taken, in one piece
  // and when planned in segments alike
  await assertContentCameWithIt(bundle.history, "bundle");
  return local;
}

/** THE SEAM both ways of taking a bundle write through (the whole bundle in one transaction, or one segment of it: receiveChangeBundle): the merge of `items` and what is
 *  derived from it (batch 4a: spine/receivedDerivation.ts, before and after the rows), inside the caller's transaction with the merge open (openMerge). So the derivation
 *  of a segment commits with that segment's rows, once: no committed state holds received rows whose derived rows were not worked out, and a process that dies between
 *  segments leaves nothing to derive later. A row the merge or its checks refuse refuses the bundle (the transaction rolls back). */
async function mergeBundleItems(workspaceId: string, items: readonly BundleItem[], sender: string): Promise<RowsReport> {
  // what follows from the rows written here (spine/receivedDerivation.ts): never rows without it
  const derivation = receivedDerivation();
  if (!derivation) throw noDerivation();
  const prepared = await deriving("what is read before the rows are written", [], () => derivation.before(workspaceId, items));
  const report = await storeMergedRows(workspaceId, items, sender);
  if (report.rejected.length) throw refusalOf(report.rejected);
  // links, paragraph rows, trash and purge, spaces, types, the site, the epoch (batch 4a), once every row of `items` is in, in the same transaction
  await deriving("the finishing step", [], () => derivation.after(prepared, { workspaceId, units: report.events, bodiesStored: report.bodiesStored, followedSpaces: report.followedSpaces }));
  return report;
}

const noDerivation = () => bundleRefused("bundle_no_derivation", "this node cannot work out what follows from received rows (services/receivedDerivation.ts is not loaded): nothing was taken");

/** The refusal a list of refused rows makes (the first names the row). */
function refusalOf(rejected: RowsReport["rejected"]): CodedStatusError {
  const clash = rejected.some((r) => r.reason === "same-stamp-different-content");
  const first = rejected[0]!;
  return clash ? bundleRefused("bundle_stamp_clash", `a stamp this node already holds is in the bundle with other content (unit ${first.unit ?? "?"} of row ${first.row} of ${first.table ?? "?"}): one of the two nodes was restored or copied`) : bundleRefused("bundle_malformed", `a write of the bundle is not in the format${first.reason === "malformed" && first.unit ? ` (${first.table ?? "?"}: ${first.unit})` : ""}`, 422);
}

/** The highest clock reading of another node among `items` (a row is sent whole: its stamps of this node are no foreign clock). The clock follows it once the bundle is taken. */
function highestForeignReading(items: readonly BundleItem[], local: string): ClockReading | null {
  let top: ClockReading | null = null;
  for (const item of items) for (const s of item.kind === "row" ? item.stamps : [item.stamp]) for (const w of [s, ...s.heads]) {
    if (w.origin === local) continue;
    if (!top || w.wall > top.wall || (w.wall === top.wall && w.counter > top.counter)) top = { wall: w.wall, counter: w.counter };
  }
  return top;
}

/** The last step of taking a bundle (inside the caller's transaction, under the event lock): what this node holds moves forward to the bundle's `upTo`, label by label (never
 *  back), and this node's clock follows the highest foreign reading. Returns what moved. */
async function advanceAfterBundle(workspaceId: string, bundle: Pick<ChangeBundle, "upTo" | "sender">, local: string, highest: ClockReading | null): Promise<Record<string, Record<string, number>>> {
  const known = new Map((await snapshotRows<{ origin: string; have: Record<string, number> }>(`SELECT origin, have FROM sync_origins WHERE workspace_id = $1`, [workspaceId])).rows.map((r) => [r.origin, r.have] as const));
  // knowledge only moves forward, label by label: an origin this node knew nothing of is written with every label the bundle names (vouched by the sender). The
  // history label by what this node takes of the versions (historyTaken; none, or `heads`: it does not move): what it says it holds is what it was sent and wrote
  // (takeBundleHistory ran before; a version still waiting holds the number back where it is read: heldHistory)
  const took = await historyTaken(workspaceId), taken = took === "heads" ? null : took; // `heads` moves no number
  const advanced: Record<string, Record<string, number>> = {};
  const moved = new Map<string, Record<string, number>>();
  for (const [sent, origin, upTo] of entriesOf(bundle.upTo)) {
    if (origin === local || (sent === HISTORY_LABEL && taken === null)) continue;
    const label = sent === HISTORY_LABEL ? historyLabelOf(taken!) : sent;
    const mine = known.get(origin)?.[label], next = Math.max(mine ?? 0, upTo);
    // the history label of an origin this node knows, still at 0: an absent label reads as 0 already (nothing moved, nothing to write)
    if (sent === HISTORY_LABEL && known.has(origin) && next === (mine ?? 0)) continue;
    if (!known.has(origin) || mine === undefined || next > mine) {
      (advanced[label] ??= {})[origin] = next;
      moved.set(origin, { ...moved.get(origin), [label]: next });
    }
  }
  for (const [origin, have] of [...moved].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    await snapshotRows(
      `INSERT INTO sync_origins (workspace_id, origin, vouched_by, have) VALUES ($1, $2, $3, $4::jsonb)
       ON CONFLICT (workspace_id, origin) DO UPDATE SET have = sync_origins.have || $4::jsonb`, [workspaceId, origin, bundle.sender, JSON.stringify(have)]);
  }
  await advanceClockFor(workspaceId, highest ? [highest] : []);
  return advanced;
}

/** What taking a bundle in segments did in this process: the reports of the segments it took (a segment taken before a restart reports nothing here), and at the end what moved. */
type SegmentedReport = RowsReport & { sender: string; segments: number; advanced: Record<string, Record<string, number>>;
  /** what the bundle's versions did, over every history row this process took (a row taken before a restart reports nothing here) */
  history: BundleHistoryReport };
/** `limits`: the size of a segment (stampedInbox.ts SEGMENT_LIMITS). Test seams: `afterSegment` runs after segment `n` was committed, and with 0 once the plan is (a
 *  test throws there: the process died); `afterPlanStep` after each write of the plan; `inSegment` inside segment `n`'s transaction, before its rows are written. */
type SegmentOptions = {
  /** What must still hold of the SENDER when this node accepts the bundle (services/peerExchange.ts takePush: the device stands, and the first stage's assumptions
   *  about the workspace hold). Runs inside the transaction that marks the bundle planned, under the workspace's event lock, the one commit after which the
   *  bundle is this node's to take (it goes on from the inbox alone, even after a restart): a refusal there gives the inbox up and nothing of the bundle is taken.
   *  The inbox's header says the bundle needs it (written with its first page), so a later runner, which has no such check (resumeChangeBundles: the timer, a
   *  restart, after this call failed without a refusal), gives the bundle up unplanned (`inbox_sender_unchecked`, nothing taken) and the sender offers it again. */
  admit?: () => Promise<void>;
  limits?: SegmentLimits; afterSegment?: (n: number) => Promise<void>;
  /** test seam: runs after the history row of page `n` was taken and committed (a test throws there: the process died between two of them) */
  afterHistory?: (n: number) => Promise<void>; afterPlanStep?: (step: string) => Promise<void>; inSegment?: (n: number) => Promise<void>;
  /** for tests: in each rehearsal's transaction before its merge, and after one that did not pass (with whether the segment leans on an earlier one) */
  rehearsal?: { around?: (when: "start" | "end") => Promise<void>; before?: (n: number) => Promise<void>; refused?: (n: number, leans: boolean, error: unknown) => Promise<void> };
};

/** How many notes' slugs one statement of the plan reads. */
const SLUG_READ_IDS = 2_000;

/** How many times a segment may fail without a refusal (a lost connection, a lock that waited too long, an error of the database itself) before the inbox is given up. */
const MAX_INBOX_ATTEMPTS = 5;
/** Who takes a bundle through the inbox: no person, a node sends it and a timer goes on with it (spine/systemJobs.ts). */
const INBOX_ACTOR = systemActorFor("change-bundle-inbox");
/** The codes of a bundle given up that was not refused: the same bundle can be taken when it comes again. */
const COMES_AGAIN = new Set(["inbox_attempts_spent", "inbox_node_changed", "bundle_page_missing", "inbox_sender_unchecked"]);

/**
 * THE OTHER WAY to take a change bundle (proposal §2.10, batch 6): the same checks and the same merge as `applyChangeBundle`, in bounded transactions, through the inbox
 * (spine/stampedInbox.ts, migration 228). Ends in the state taking it in one piece ends in. In order:
 *   1. each page into the inbox, one short transaction each (a page of another bundle while one is here: `peer_busy`, nothing written; a page or a bundle past
 *      INBOX_LIMITS: `bundle_too_large`, the inbox given up);
 *   2. the plan, before anything is taken: the pages make one bundle (bundleOf), its form and its header against this node pass (the refusals of applyChangeBundle), the
 *      segments are worked out (planWithLeans) and every segment's rows pass the merge's checks (checkMergedRows), each read in a short transaction; then the segments
 *      are written, this node's clock catches up with the bundle's highest reading (so a save made between segments is stamped after every write of the bundle, as
 *      it would be after the bundle in one piece) and the header is marked `planned`. A refusal here gives the inbox up: nothing of the bundle is taken, as in one piece;
 *   3. each segment in a transaction of its own under the event lock, which also removes the segment's row; the finishing step (`have` moves to the bundle's `upTo`, the
 *      inbox is emptied) in one more. A process that dies after any of them goes on at its next start, and a running one every few minutes (resumeChangeBundles), from
 *      the inbox alone. A segment that fails without a refusal is tried again up to MAX_INBOX_ATTEMPTS times; then the inbox is given up.
 * Before the first segment writes, each is REHEARSED (rehearseSegments: taken alone, rolled back): a refusal that only writing finds (a unique key, a CHECK, a deferred
 * check, OD215, a derivation that fails) in a segment that leans on no earlier one refuses the whole bundle there, as in one piece. WHAT THE REHEARSAL CANNOT SEE is
 * listed in the README of spine/stampedMerge (「接上傳輸前必須完成」), each kind pinned in test/stampedInbox.integration.test.ts: then the segments before the refusing
 * one stay (each passed every check: what a smaller legal bundle leaves), `have` does not move, and the inbox is given up with an outcome that says part was taken (the caller is answered `bundle_refused_in_part`).
 * The trust line allows that state on these conditions (docs/decisions/sync-trust-line.md, the exception of 2026-11-24 for a bundle taken in segments).
 */
export async function receiveChangeBundle(workspaceId: string, pages: readonly WirePage[], options: SegmentOptions = {}): Promise<SegmentedReport> {
  // a second call for a bundle this process is taking now (another sender, or the same request again after a timeout) changes nothing of it: it is not let near
  // the plan (its token) or the segments, and it does not end the first call's hold
  if (receivingHere.has(workspaceId)) throw bundleRefused("peer_busy", "this node is still taking another bundle; offer this one again once it is done", 409);
  receivingHere.add(workspaceId);
  try {
    return await receiveHere(workspaceId, pages, options);
  } catch (e) {
    // a failure that is no refusal (a lost connection, the database going away) left the inbox behind, and every bundle offered or asked for meanwhile is
    // `peer_busy`: the host's runner goes on with it within seconds, not at its next pass (inboxLeftBehind)
    if (!(e instanceof CodedStatusError)) leftBehind?.(workspaceId);
    throw e;
  } finally {
    receivingHere.delete(workspaceId);
  }
}

/** What waits of a push of `sender` that came in several requests (spine/pushRequests.ts) is dropped: it starts over, or one of its requests was refused. Nothing of it
 *  was taken. Left as it is: another bundle, and one this process is taking now. */
export async function dropUnfinishedPush(workspaceId: string, sender: string): Promise<void> {
  if (receivingHere.has(workspaceId)) return;
  await withTransaction(async () => {
    const held = await lockInboxHeader(workspaceId);
    if (held?.more && held.state === "receiving" && held.bundle.sender === sender) await clearInbox(INBOX_ACTOR, workspaceId);
  });
}

let leftBehind: ((workspaceId: string) => void) | null = null;
/** Who is told when a bundle this process was taking stopped on a failure that is no refusal (the request is gone; the inbox stays, and the node answers
 *  `peer_busy` until it is taken or given up): the host's runner of the inbox (services/stampedJoin.ts startResumingReceivedChangeBundles registers services/inboxGoOn.ts goOnSoon), which goes on with it
 *  at once, with `feedEnded` (the pages of that request will not come). Not told on a refusal: the inbox is given up then. null: nobody (a test that runs no runner).
 *    inboxLeftBehind((workspaceId) => goOnSoon(workspaceId)); */
export function inboxLeftBehind(listener: ((workspaceId: string) => void) | null): void {
  leftBehind = listener;
}

/** The workspaces this process is taking a bundle of right now, by a request (receiveChangeBundle) or the timer (resumeChangeBundles): whichever comes second leaves
 *  it alone (the request is told `peer_busy`, the timer skips it), so one runner owns an inbox's plan and segments at a time. One process per database: a runner of
 *  another process is not seen here, so at start-up every inbox is this process's to go on with. */
const receivingHere = new Set<string>();
/** How long a bundle still `receiving` (not all its pages in) waits for its sender after the last page before the timer gives it up (bundle_page_missing). */
const PAGE_WAIT_MS = 10 * 60 * 1000;

async function receiveHere(workspaceId: string, pages: readonly WirePage[], options: SegmentOptions): Promise<SegmentedReport> {
  try {
    for (const page of pages) await withEventTransaction(workspaceId, () => putInboxPage(workspaceId, page, options.admit !== undefined));
  } catch (e) {
    // a refused page of this bundle gives its inbox up (one of another bundle, `peer_busy`, wrote nothing and leaves the other bundle alone)
    if (e instanceof CodedStatusError && e.code !== "peer_busy") await withTransaction(() => clearInbox(INBOX_ACTOR, workspaceId));
    throw e;
  }
  await planInbox(workspaceId, options.limits, options.afterPlanStep, options.rehearsal, options.admit);
  await options.afterSegment?.(0);
  return takeInbox(workspaceId, options);
}

/** What became of one inbox (resumeChangeBundles): `taken` names the bundle's sender and how many units it stored; `failed` (no refusal: counted, it waits for the
 *  next runner) carries the error for the server's log; `given up` its code. */
type ResumedInbox = { workspaceId: string; outcome: "taken" | "given up" | "failed"; sender?: string; stored?: number; code?: string; error?: string };

/** For every workspace whose inbox holds a bundle (at start-up, and every few minutes while the server runs: server.ts): a bundle whose pages did not all arrive is
 *  given up (nothing of it was taken, and its sender will send again), as is one planned on another node id (this database was restored); one that did arrive is
 *  planned if it was not, and taken to the end. Returns what became of each. An error that is no refusal counts as an attempt (MAX_INBOX_ATTEMPTS: countFailure) and is
 *  reported as `failed`; the other workspaces go on. */
export async function resumeChangeBundles(options: {
  startup?: boolean;
  /** A workspace whose bundle this process's request stopped taking (inboxLeftBehind): a bundle of it still `receiving` is not waited for, as at start-up. */
  feedEnded?: string;
  afterPlanStep?: SegmentOptions["afterPlanStep"];
} = {}): Promise<ResumedInbox[]> {
  const out: ResumedInbox[] = [];
  for (const workspaceId of await withTransaction(() => workspacesWithInbox())) {
    // a bundle this process is taking now is alive: not taken over (its plan's token, its rehearsals); nor, on the timer, one whose pages are still coming in
    if (receivingHere.has(workspaceId)) continue;
    // and while the timer goes on with it, a request for the same workspace is the second call (peer_busy): one owner of an inbox at a time in this process
    receivingHere.add(workspaceId);
    try {
      const held = await withTransaction(() => lockInboxHeader(workspaceId));
      // between two requests of one push no request is taking the inbox, and that is no end of its pages (spine/pushRequests.ts)
      const waitForPages = !options.startup && (options.feedEnded !== workspaceId || held?.more === true);
      if (waitForPages && held?.state === "receiving" && Date.now() - (held.pageAt ?? 0) < PAGE_WAIT_MS) continue;
      if (held?.node && held.node !== await localNodeId()) throw bundleRefused("inbox_node_changed", "the inbox was planned on another node id (this database was restored): it is given up", 409);
      await planInbox(workspaceId, undefined, options.afterPlanStep);
      const taken = await takeInbox(workspaceId);
      out.push({ workspaceId, outcome: "taken", sender: taken.sender, stored: taken.stored });
    } catch (e) {
      // a failure that is no refusal was counted where it happened (countFailure); the next workspace is not kept waiting for it
      if (!(e instanceof CodedStatusError)) { out.push({ workspaceId, outcome: "failed", error: cutToUnits(e instanceof Error ? e.message : String(e), 500) }); continue; }
      await giveUp(workspaceId, e.code);
      out.push({ workspaceId, outcome: "given up", code: e.code });
    } finally {
      receivingHere.delete(workspaceId);
    }
  }
  return out;
}

/** A failure that is no refusal, while planning or taking a segment: counted in the header (one count for both); past MAX_INBOX_ATTEMPTS the inbox is given up
 *  (`inbox_attempts_spent`), else it waits for the next runner (server.ts, every few minutes). */
async function countFailure(workspaceId: string, e: unknown): Promise<void> {
  const attempts = await withTransaction(async () => {
    const h = await lockInboxHeader(workspaceId);
    if (!h) return 0;
    const n = (h.attempts ?? 0) + 1;
    await writeInboxHeader(workspaceId, { ...h, attempts: n, failure: cutToUnits(e instanceof Error ? e.message : String(e), 500) });
    return n;
  });
  if (attempts >= MAX_INBOX_ATTEMPTS) await giveUp(workspaceId, "inbox_attempts_spent");
}

/** The inbox given up: every row of it gone, and the outcome kept (writeInboxOutcome): its code, whether part of the bundle was taken, whether the same bundle can come
 *  again; the screen that shows it (a later batch) words it through the app's own sentences (frontend lib/serverSentences.ts: `bundle_refused_in_part` when part was
 *  taken, else the code's own), never a sentence stored here. Returns whether part was taken; nothing when the inbox was given up already. The node takes and sends
 *  bundles again at once. */
async function giveUp(workspaceId: string, code: string): Promise<boolean> {
  return withTransaction(async () => {
    const h = await lockInboxHeader(workspaceId);
    if (!h) return false;
    // a segment taken: the plan was written, and fewer of its segments are left than it had
    const part = h.state === "planned" && (await inboxRowNumbers(workspaceId, "segment")).length < h.segments;
    await clearInbox(INBOX_ACTOR, workspaceId);
    await writeInboxOutcome(workspaceId, { code, part, again: COMES_AGAIN.has(code), at: new Date().toISOString() });
    return part;
  });
}

/** Thrown out of a rehearsal's transaction to roll it back: what it wrote, and what it queued for after the commit (the outbox's drain, realtime ticks:
 *  spine/txHooks.ts runs no commit hook on a rollback), are gone. Not a failure. */
const REHEARSED = "rehearsed";
const rehearsed = () => Object.assign(new Error("a rehearsal is rolled back"), { [REHEARSED]: true });
const isRehearsed = (e: unknown) => e instanceof Error && REHEARSED in e;

/**
 * Step 2b of receiveChangeBundle: before the first segment writes, each segment is taken once ALONE, in an event
 * transaction of its own that is then rolled back, as the segment would be taken (openMerge, mergeBundleItems: the merge, every write-time check, the derivation).
 * A refusal of a segment that leans on no earlier one (planWithLeans) refuses the whole bundle here, with its own code, before anything of it is written. One that
 * leans on an earlier segment ran without what it names (a child without its parent): it proves nothing and the bundle goes on (it is taken for real once the earlier
 * segment is in). A failure that is no refusal proves nothing either: the real take meets it and counts it. Each rehearsal holds the event lock as long as the
 * segment would (the same bound); the whole takes about twice the segments' time. What it cannot see is in the README of spine/stampedMerge (「接上傳輸前必須完成」).
 */
async function rehearseSegments(workspaceId: string, sender: string, segments: readonly BundleItem[][], leans: readonly boolean[], rehearsal?: SegmentOptions["rehearsal"]): Promise<void> {
  await rehearsal?.around?.("start");
  for (const [i, items] of segments.entries()) {
    try {
      await withEventTransaction(workspaceId, async () => {
        await openMerge(workspaceId);
        await rehearsal?.before?.(i + 1);
        await mergeBundleItems(workspaceId, items, sender);
        throw rehearsed();
      });
    } catch (e) {
      if (isRehearsed(e)) continue;
      await rehearsal?.refused?.(i + 1, leans[i]!, e);
      if (e instanceof CodedStatusError && !leans[i]) throw e;
    }
  }
  await rehearsal?.around?.("end");
}

/** `fn` in an event transaction that is then rolled back (what it wrote, and the commit hooks it queued, are gone); returns what it returned, or throws what it threw. */
async function rolledBack<T>(workspaceId: string, fn: () => Promise<T>): Promise<T> {
  let out: { value: T } | null = null;
  try {
    await withEventTransaction(workspaceId, async () => { out = { value: await fn() }; throw rehearsed(); });
  } catch (e) {
    if (!isRehearsed(e)) throw e;
  }
  return out!.value;
}

/** Another runner took over the plan of this inbox (its token is in the header): this one stops and leaves the inbox to it. Not a refusal: nothing is given up. */
const PLAN_TAKEN_OVER = "planTakenOver";
const planTakenOver = () => Object.assign(new Error("another runner is planning this inbox"), { [PLAN_TAKEN_OVER]: true });
const isPlanTakenOver = (e: unknown) => e instanceof Error && PLAN_TAKEN_OVER in e;

/** Step 2 of receiveChangeBundle (nothing to do when the inbox is empty or already planned). A refusal gives the inbox up and is thrown. One runner plans at a time:
 *  the first transaction writes a token in the header, and every later write of the plan checks it under the header's lock (a second runner's token stops the first). */
async function planInbox(workspaceId: string, limits?: SegmentLimits, afterPlanStep?: (step: string) => Promise<void>, rehearsal?: SegmentOptions["rehearsal"], admit?: SegmentOptions["admit"]): Promise<void> {
  const token = randomUUID();
  const held = await withTransaction(async () => {
    const h = await lockInboxHeader(workspaceId);
    if (h && h.state !== "planned") await writeInboxHeader(workspaceId, { ...h, plan: token });
    return h;
  });
  if (!held || held.state === "planned") return;
  // a bundle whose sender must be checked again as it is accepted, and no check here: given up before anything is planned (the catch below would count it as tried)
  if (held.admit && !admit) {
    await giveUp(workspaceId, "inbox_sender_unchecked");
    throw bundleRefused("inbox_sender_unchecked", "the bundle's sender can be checked only while it sends: it is given up, and the sender offers it again", 409);
  }
  // not a refusal of the bundle (it would give the inbox up): this process is missing a part of itself; the inbox waits for one that has it
  if (!receivedDerivation()) throw new Error(noDerivation().message);
  const mine = async <T>(fn: () => Promise<T>): Promise<T> => withTransaction(async () => {
    if ((await lockInboxHeader(workspaceId))?.plan !== token) throw planTakenOver();
    return fn();
  });
  try {
    const numbers = await withTransaction(() => inboxRowNumbers(workspaceId, "page"));
    const arrived: WirePage[] = [];
    for (const n of numbers) arrived.push(await withTransaction(() => readInboxPage(workspaceId, held.bundle, n)));
    const bundle = bundleOf(arrived);
    const pages = joinPieces(arrived);
    checkBundleShape(workspaceId, bundle);
    // read only, so rolled back: opening the merge counts in sync_clock.merge_batches, and a bundle refused later (its rows, a rehearsal) changed nothing
    const local = await rolledBack(workspaceId, async () => { await openMerge(workspaceId); return checkBundleAgainstNode(workspaceId, bundle); });
    const notes = [...new Set(bundle.items.map(rowOfItem).filter((r) => r.table === "content_nodes" && isUuid(r.key)).map((r) => r.key))];
    const moving = new Set(bundle.items.filter((i) => movesNote(i, (label, origin) => haveAt(bundle.base, label, origin) ?? 0)).map((i) => rowOfItem(i).key));
    const slugs = new Map<string, NoteHere>();
    for (let at = 0; at < notes.length; at += SLUG_READ_IDS) {
      for (const [k, v] of await withTransaction(() => localSlugsOf(workspaceId, notes.slice(at, at + SLUG_READ_IDS), moving))) slugs.set(k, { ...v, moves: moving.has(k) });
    }
    for (const k of moving) if (!slugs.has(k)) slugs.set(k, { own: null, below: [], moves: true });
    const holds = (label: string, origin: string) => haveAt(bundle.base, label, origin) ?? 0;
    const { segments, leans } = planWithLeans(bundle.items, slugs, limits, (item) => changesWhatIsHere(item, holds));
    for (const items of segments) {
      const rejected = await withTransaction(() => checkMergedRows(workspaceId, items));
      if (rejected.length) throw refusalOf(rejected);
    }
    await rehearseSegments(workspaceId, bundle.sender, segments, leans, rehearsal);
    // the texts its notes' heads were written over, before any segment of rows: what follows from them (the shown bodies) finds them (historyLayer.ts THE BASES;
    // content-addressed blobs: a bundle given up after this leaves only texts the cleanup takes)
    await mine(() => storeBases(bundle.history));
    // a plan written before (a process that died while planning) goes first: its segments may be more than this one's
    await mine(() => clearInbox(INBOX_ACTOR, workspaceId, { kind: "segment" }));
    for (const [i, items] of segments.entries()) {
      await mine(() => writeInboxSegment(workspaceId, i + 1, items));
      await afterPlanStep?.(`segment ${i + 1}`);
    }
    // the versions, one row per page that had any: taken after every segment of rows (a version names a note a segment brings), before `have` moves
    await mine(() => clearInbox(INBOX_ACTOR, workspaceId, { kind: "history" }));
    // a device that keeps only the versions that go with the heads (or may by the time they are taken: the person gives up waiting) decides row by row what to
    // keep, so each row holds its versions' texts; nothing is left out here, since by the time the rows are taken it may keep every version (the history part
    // came to its end), and then the history number moves past all of them
    const taken = await withTransaction(() => historyTaken(workspaceId));
    const historyRows = taken === null || taken === "heads"
      ? versionsWithTheirTexts(pages.map((p) => p.history)).map((history, i) => ({ n: i + 1, history }))
      : pages.map((p) => ({ n: p.page, history: p.history }));
    for (const { n, history } of historyRows) {
      if (history.length === 0) continue;
      await mine(() => writeInboxHistory(workspaceId, n, history));
      await afterPlanStep?.(`history ${n}`);
    }
    const highest = highestForeignReading(bundle.items, local);
    await withEventTransaction(workspaceId, async () => {
      const h = await lockInboxHeader(workspaceId);
      if (h?.plan !== token) throw planTakenOver();
      await admit?.();
      await advanceClockFor(workspaceId, highest ? [highest] : []);
      await writeInboxHeader(workspaceId, { ...h, state: "planned", segments: segments.length, highest, node: local, brought: contentsBroughtBy(bundle.history) });
    });
  } catch (e) {
    // refused before anything of it was written: given up with its outcome (a sender that is there is answered with the code as well); a failure that is no
    // refusal counts as one attempt, as a segment's does (another runner having taken the plan over is neither)
    if (e instanceof CodedStatusError) await giveUp(workspaceId, e.code);
    else if (!isPlanTakenOver(e)) await countFailure(workspaceId, e);
    throw e;
  }
  // the pages are not needed once the plan is written (one transaction each: a page is up to a page's bytes)
  for (const n of await withTransaction(() => inboxRowNumbers(workspaceId, "page"))) await withTransaction(() => clearInbox(INBOX_ACTOR, workspaceId, { kind: "page", n }));
}

/** Step 3 of receiveChangeBundle: every segment still in the inbox, then the finishing step. */
async function takeInbox(workspaceId: string, options: SegmentOptions = {}): Promise<SegmentedReport> {
  const total: SegmentedReport = { events: [], bodiesStored: [], rejected: [], rescued: [], orphaned: [], hanging: [], duplicateRefs: [], duplicateRows: [], notices: [], followedSpaces: [], keptSpaces: [],
    created: 0, removed: 0, stored: 0, structureLines: 0, sender: "", segments: 0, advanced: {}, history: { ...NO_HISTORY } };
  if (!receivedDerivation()) throw new Error(noDerivation().message);
  for (;;) {
    const step = await withEventTransaction(workspaceId, async () => {
      const held = await lockInboxHeader(workspaceId);
      if (!held || held.state !== "planned") return { done: true as const, sender: held?.bundle.sender ?? "", advanced: {} };
      const segment = await firstInboxSegment(workspaceId);
      // every segment of rows is in: the versions, one history row a transaction (the same checks and writes as a bundle in one piece: takeBundleHistory)
      const versions = segment ? null : await firstInboxHistory(workspaceId);
      if (versions) {
        await openMerge(workspaceId);
        // the content every page of the bundle brought (written down when it was planned): a version and its content may be in different pages
        const { heldBack, ...history } = await takeBundleHistory(workspaceId, versions.history, [...contentsBroughtBy(versions.history), ...(held.brought ?? [])]);
        // the finishing step moves what this node holds to the header's `upTo`: never past a version it lacks because its note is not made here
        if (Object.keys(heldBack).length) await writeInboxHeader(workspaceId, { ...held, bundle: { ...held.bundle, upTo: capHistory(held.bundle.upTo, heldBack) } });
        await clearInbox(INBOX_ACTOR, workspaceId, { kind: "history", n: versions.n });
        return { done: false as const, n: versions.n, report: null, history };
      }
      if (!segment) {
        // the finishing step: what this node holds moves, the inbox is empty (the checks of the header were made when it was planned: no other bundle can have moved
        // what this node holds since, `peer_busy`; the clock caught up then)
        if (held.bundle.seenParents?.length) {
          await openMerge(workspaceId);
          await takeSeenParents(workspaceId, held.bundle.seenParents);
        }
        const advanced = await advanceAfterBundle(workspaceId, held.bundle, await localNodeId(), null);
        await clearInbox(INBOX_ACTOR, workspaceId);
        return { done: true as const, sender: held.bundle.sender, advanced };
      }
      await openMerge(workspaceId);
      await options.inSegment?.(segment.n);
      // the people and AI operators of this segment, checked again against this node as it is now (the plan checked the whole bundle; a row of `actors` here may have
      // changed since); a segment with none costs nothing
      await assertActorsFromTheCentre(workspaceId, { ...held.bundle, items: segment.items, history: [] });
      const report = await mergeBundleItems(workspaceId, segment.items, held.bundle.sender);
      await clearInbox(INBOX_ACTOR, workspaceId, { kind: "segment", n: segment.n });
      return { done: false as const, n: segment.n, report, history: null };
    }).catch(async (e: unknown) => {
      if (e instanceof CodedStatusError) {
        // segments before this one are in (the trust line's exception of 2026-11-24): the caller is not told "none were taken in"
        if (await giveUp(workspaceId, e.code)) throw bundleRefused("bundle_refused_in_part", `part of the bundle was taken; a later segment was refused (${e.code}): ${e.message}`, 409);
        throw e;
      }
      await countFailure(workspaceId, e);
      throw e;
    });
    if (step.done) return { ...total, sender: step.sender, advanced: step.advanced };
    if (step.history) {
      for (const k of ["versions", "positions", "waiting", "skipped", "broken"] as const) total.history[k] += step.history[k];
      await options.afterHistory?.(step.n);
      continue;
    }
    if (!step.report) continue;
    for (const k of ["events", "bodiesStored", "rescued", "orphaned", "hanging", "duplicateRefs", "duplicateRows", "notices", "followedSpaces"] as const) appendAll(total[k] as unknown[], step.report[k]);
    total.keptSpaces = step.report.keptSpaces.length ? step.report.keptSpaces : total.keptSpaces;
    for (const k of ["created", "removed", "stored", "structureLines"] as const) total[k] += step.report[k];
    total.segments++;
    await options.afterSegment?.(step.n);
  }
}
