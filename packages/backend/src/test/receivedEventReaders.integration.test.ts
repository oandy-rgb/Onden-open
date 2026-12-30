// Every reader of domain_events has an answer for an event taken from another node (spine/receivedEvents.ts marks it: received, the time it was written, its
// author, no way back): 處理 (read like a local event, and why that is right), 忽略 (left out, and why), or 拒絕 (refused with a plain reason: restore's
// `made_elsewhere`). RECEIVED_EVENT_READERS below is the one list; the first test reads the readers from the code (the product's TypeScript and the functions
// and triggers this database holds), so a new reader without an answer, or an answer of a reader that is gone, fails. Every answer names the test below that
// shows it on a real received event: two databases of this process, B joined from A's snapshot, A's writes taken by B in a change bundle.
//
// SAFETY: databases made from the migrated template (PGlite, or new databases on a `_test` server); nothing shared is touched.
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { Hono } from "hono";
import ts from "typescript";
import { event, q, withTransaction } from "../db.js";
import { apiOnError } from "../httpError.js";
import type { ActorCtx } from "../types.js";
import { withEventTransaction } from "../spine/eventTransaction.js";
import { formerServersField, stampTransaction } from "../spine/stamps.js";
import { createToken } from "../services/agentTokens.js";
import { updateNode } from "../services/nodeUpdate.js";
import { listEvents } from "../services/eventQuery.js";
import { restoreEvent } from "../services/eventRestore/restore.js";
import { chainRootIds, eventChain } from "../services/eventChain.js";
import { inboxQueue } from "../services/inboxQueue.js";
import { reviewEvents } from "../services/eventReview.js";
import { agentRunsStartedBetween } from "../services/history/agentRuns.js";
import { undoAgentRun } from "../services/history/agentRunUndo.js";
import { activityByDay, notesEditedOn } from "../services/history/activity.js";
import { noteStatesAt } from "../services/history/pointInTime.js";
import { rewindWorkspace } from "../services/history/rewind.js";
import { systemTidiesBetween } from "../services/history/systemTidies.js";
import { listNoteVersions } from "../services/history/noteVersions.js";
import { recentVersions } from "../services/history/recentVersions.js";
import { listBodyHistoryRows } from "../services/nodeReads.js";
import { EVENT_WRITTEN_AT_CUT_SQL, EVENT_WRITTEN_AT_SQL, lastContentEdits, bodySavedAfterCreation } from "../services/history/bodyEvents.js";
import { dayLens } from "../services/dayLens.js";
import { actorStats } from "../services/actors.js";
import { buildSyncDelta } from "../services/sync/index.js";
import { buildBootstrap } from "../services/sync/bootstrap.js";
import { membershipDigest } from "../services/sync/membership.js";
import { collectOrphanBlobs } from "../services/maintenance/prune.js";
import { deleteUnreferencedBlobs, purgedContent } from "../services/purgedContent.js";
import { keptText } from "../services/patchedValue.js";
import { deleteEventMeta, trashNode } from "../services/nodeTrash.js";
import { revertAttributeConflict } from "../services/attributeWrites.js";
import { taskMintedNextOccurrence } from "../services/tasksStore.js";
import { sessionRootForCall } from "../services/agentSessionGuard.js";
import { configureRunner, revertSession, setRunnerEnabled } from "../services/agentSessions.js";
import { isAiPaused } from "../spine/aiPause.js";
import { pendingCascadeIntents, runDispatcherCatchup } from "../services/dispatcherQueue.js";
import { discardAbandonedRestore } from "../services/backupRestoreUndo.js";
import { previewBackupRestore } from "../services/backupRestore.js";
import type { BackupReader } from "../services/backupFile.js";
import type { BackupNote } from "../services/backupArchive.js";
import { buildCandidate } from "../modules/website/publishing/snapshot.js";
import { importExtras, type BackupExtras } from "../services/backupExtras.js";
import { measureHistory, writeHistoryFile } from "../services/backupHistory.js";
import { appendImportedVersions } from "../spine/importedHistory.js";
import { NO_INVERSE_PATCH } from "../spine/inversePatch.js";
import { restoreNodeVersion } from "../services/nodeUpdate.js";
import { listIgnoredNoteSkills, listNoteSkills } from "../services/harness/noteSkills.js";
import { createNote } from "../services/noteCreate.js";
import { RECEIVED_EVENT_E_SQL, appendReceivedEvents } from "../spine/receivedEvents.js";
import { runCascade } from "../spine/mutate.js";
import { pruneEvents } from "../db.js";
import { setModulesOn } from "./helpers/setModulesOn.js";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { awaitAllDispatchers } from "../services/dispatcherQueue.js";
import tasksRouter from "../modules/tasks/routes.js";
import { localDayId } from "../localDay.js";
import { sha256Hex } from "../utils.js";
import { RealNode, onNode } from "./helpers/distSim/realNode.js";
import { buildSourceWorld, capture, fillFrom, openNode } from "./helpers/stampedWorld.js";
import { admit, exchange, nodeIdOf, peerOf, writeAsOwner, type Peer } from "./helpers/stampedBundleWorld.js";
import { registerShippedModules } from "./helpers/registerShippedModules.js";
import { isTestDatabase } from "./helpers/testDatabase.js";

registerShippedModules();

type Answer = "處理" | "忽略" | "拒絕";
/** A reader's answer for a received event: what it does, why that is right, and the test below that shows it (the title of an `it`, or the start of one). */
type ReaderAnswer = { answer: Answer; why: string; test: string };

const T = {
  list: "the event list shows a received change like a local one and never offers to undo it; undoing it is refused",
  chain: "a received change is caused by nothing here and causes nothing here: a chain of its own",
  review: "an AI's change taken by bundle is not in this node's review list and cannot be approved or rejected here",
  runs: "an AI's save taken by bundle is no agent run here and is not undone here",
  head: "a received event moves the workspace's event head as a local one does",
  restored: "how far a restored server's backup went counts a received change at its arrival here, never at the other device's clock",
  edits: "History's day lists, the day lens, a note's last edit and an AI's statistics count a received save as an edit by who wrote it",
  versions: "a received save of a note with versions mints no version here: the version its origin minted is in the list once, as its origin recorded it; the save is in the note's event list",
  pointInTime: "the workspace at a moment counts a change made on another device at the time it was written, and going back to that moment leaves it",
  blobs: "a received save's text stays while its event names it",
  base: "a save made here after a received one records the received text as its base",
  meta: "a note's last changer and the delete that holds it in the trash are the received change's",
  byKind: "the readers that look for a kind of event no received change records find none",
  tasks: "a recurring task whose next occurrence another device made has made it here too",
  triggers: "the triggers on domain_events take a received event as a local one",
  restore: "a note a failed or a running restore wrote, changed on another device since, is kept as new work",
  place: "undoing an earlier move here never writes over a place another device gave the note since, also on the same key or by its parent alone",
  respace: "a sibling group another device respaced is recorded here as respaced: an earlier key of the old numbering is not written back",
} as const;

/**
 * Every product reader of domain_events (a file of src/, a function or a trigger of the database) and its answer. Found by the first test; only exact.
 * The times a reader cuts DAYS by (History's day lists, the day page, the day lens, an AI's statistics) are the arrival's: a cut by the time a change
 * was written serves no index yet (spine/stampedMerge/README.md 「接上傳輸前必須完成」, the day page); a list of one note's saves is shown at the time
 * each was written (bodyEvents.ts EVENT_WRITTEN_AT_SQL).
 */
const RECEIVED_EVENT_READERS: Readonly<Record<string, ReaderAnswer>> = {
  // ---- 拒絕 -------------------------------------------------------------------------------------------------------------------------------------------------
  "services/eventRestore/place.ts": { answer: "處理", test: T.place,
    why: "a received change of the note's parent or order is a placement that stands (no undo here takes it back), though it carries no key: only `fields`. "
      + "A respace it took is recorded as `order_respaced` (services/receivedEvents.ts), so withoutStalePlace reads it as a local one (the respace test)" },
  "services/eventRestore/restore.ts": { answer: "拒絕", test: T.list,
    why: "its inverse was never recorded here: restoreBlockedReason refuses `made_elsewhere` before anything is read or written (a person restores a version instead)" },
  // ---- 忽略 -------------------------------------------------------------------------------------------------------------------------------------------------
  "services/inboxQueue.ts": { answer: "忽略", test: T.review,
    why: "an AI's change is reviewed on the device where the AI worked; its groups are local chains, which no received event is in" },
  "services/eventReview.ts": { answer: "忽略", test: T.review,
    why: "as the inbox: approving or rejecting it here would decide on this node what the AI's own node reviews; a received AI event is no reviewable event here" },
  "services/history/agentRuns.ts": { answer: "忽略", test: T.runs,
    why: "a run is undone where the AI worked; here it would undo a change this node did not write. The text before a local run counts received saves (lastBodyHashBeforeSql)" },
  "services/history/agentRunUndo.ts": { answer: "忽略", test: T.runs,
    why: "it undoes only the runs agentRuns.ts lists (none of received saves); its markers are tx_meta.undoes_agent_run, which a received event never carries" },
  "services/history/systemTidies.ts": { answer: "忽略", test: T.byKind,
    why: "a tidy pass is listed on the node that ran it: a received save records no ui_context (spine/receivedEvents.ts), so it is an edit here, not a pass" },
  "services/history/rewind.ts": { answer: "處理", test: T.pointInTime,
    why: "its steps come from pointInTime.ts (a received change at the time it was written); its own cards are tx_meta.rewind_id, never carried; a received save after a rewind is new work its undo keeps" },
  "services/attributeWrites.ts": { answer: "忽略", test: T.byKind,
    why: "it reads ATTRIBUTE_CONFLICT by id, a kind no received change records (services/receivedEvents.ts RECEIVED_EVENTS): the conflict is this node's own" },
  "spine/aiPause.ts": { answer: "忽略", test: T.byKind,
    why: "it reads AGENT_RUNNER_TOGGLED, a kind no received change records: each device keeps its own switch for the AIs it runs, so a pause elsewhere is not one here" },
  "services/agentSessionGuard.ts": { answer: "忽略", test: T.chain,
    why: "it counts the writes of a local session's chain (triggered_by from the session's root). Unreachable by a received event: appendReceivedEvents records no cause even inside a cascade, so it is in no chain (asserted)" },
  "services/agentSessions.ts": { answer: "忽略", test: T.chain,
    why: "a session's chain and the suggestions accepted for it (tx_meta.suggested_by): a received event is in no chain (asserted) and carries no suggested_by, so a revert never touches it" },
  "services/dispatcherQueue.ts": { answer: "忽略", test: T.chain,
    why: "its catch-up reads the event that queued an intent; unreachable by a received event: a received change is derived in the bundle's transaction and queues no intent (asserted: no pending intent names one)" },
  "spine/importedHistory.ts": { answer: "處理", test: T.versions,
    why: "a received event of the note is part of its life here: the earliest non-imported event, a received creation too, is when the note began here, and no carried version may be later" },
  // ---- 處理 -------------------------------------------------------------------------------------------------------------------------------------------------
  "services/eventQuery.ts": { answer: "處理", test: T.list,
    why: "History's event list is this node's log: a received change is listed, with restorable false (`made_elsewhere`), and its cascade preview is itself" },
  "services/eventChain.ts": { answer: "處理", test: T.chain, why: "a received event has no cause here (triggered_by is null): its chain is itself" },
  "services/backupRestoreUndo.ts": { answer: "處理", test: T.restore,
    why: "the restore's chain is local; any later event about a restored note, a received one too, is new work that keeps it (touchedSince)" },
  "services/backupRestore.ts": { answer: "處理", test: T.restore,
    why: "a note saved after a restore wrote it, here or on another device, is not replaced by a newer version (sessionNoteUntouched counts every edit: the preview counts it a copy, not an update)" },
  "services/sync/bootstrap.ts": { answer: "處理", test: T.head, why: "its cursor is the log's head, which a received event moves as a local one; its recent events list it" },
  "services/sync/delta.ts": { answer: "處理", test: T.head, why: "a received change re-ships what it changed to this node's tabs, as a local one (services/receivedEvents.ts)" },
  "services/sync/membership.ts": { answer: "處理", test: T.head, why: "the membership version's cursor is the log's head" },
  "modules/website/publishing/snapshot.ts": { answer: "處理", test: T.head, why: "the snapshot's cursor is the log's head, a lower bound of what it holds" },
  "services/backupExtras.ts": { answer: "處理", test: T.head, why: "a restored site snapshot's cursor is the log's head" },
  "spine/stamps.ts": { answer: "處理", test: T.restored,
    why: "how far the backup of a restored server went (formerServersField) is the last operation it held, a received one too: it is cut by created_at, the arrival here, so another node's clock moves nothing" },
  "services/history/activity.ts": { answer: "處理", test: T.edits,
    why: "a received save is an edit of the note, by the author spine/receivedEvents.ts names (a person or an AI this node holds); its day is the arrival's" },
  "services/dayLens.ts": { answer: "處理", test: T.edits, why: "what an AI touched on a day includes what it touched on another device; the day is the arrival's" },
  "services/actors.ts": { answer: "處理", test: T.edits, why: "an AI's statistics count its changes made on another device, attributed to it; it records no tool call here" },
  "services/history/bodyEvents.ts": { answer: "處理", test: T.edits,
    why: "a received save is a save (the day page, a note's last edit, the text before a cut); who saved it is its author (bodySavedAfterCreation: a person's save counts)" },
  "services/history/noteVersions.ts": { answer: "處理", test: T.versions,
    why: "a note without versions lists its saves, a received one at the time it was written (EVENT_WRITTEN_AT_SQL)" },
  "services/history/storedVersions.ts": { answer: "忽略", test: T.versions,
    why: "versions are minted by the node that wrote them and travel with history batch 4; a received save mints none here (README 「接上傳輸前必須完成」)" },
  "services/history/recentVersions.ts": { answer: "處理", test: T.versions,
    why: "notes with versions: as storedVersions.ts; a note without versions lists its saves, a received one at the time it was written" },
  "services/nodeReads.ts": { answer: "處理", test: T.versions, why: "as noteVersions.ts: a note without versions lists its saves, a received one at the time it was written" },
  "services/backupHistory.ts": { answer: "處理", test: T.versions, why: "a backup's history of a note without versions holds its saves, received ones too; of a note with versions, its versions" },
  "services/history/pointInTime.ts": { answer: "處理", test: T.pointInTime,
    why: "the text, life and birth of a note at T count a received change at the time it was written, its save with the note's versions (it mints none here)" },
  "services/nodeUpdate.ts": { answer: "處理", test: T.versions, why: "restoring a version of a note without versions by the number of its save: a received save is a save of the note" },
  "services/harness/noteSkills.ts": { answer: "處理", test: T.meta,
    why: "a skill note is its author's when they made it and saved it last, here or on another device (the event names them); an author this node does not hold is no one" },
  "services/nodeTrash.ts": { answer: "處理", test: T.meta, why: "the delete that holds a note in the trash may be a received one; it records no ui_context, so it reads as a plain delete" },
  "services/tasksStore.ts": { answer: "處理", test: T.tasks,
    why: "a next occurrence another device made is made: its creation names the successor's id (derived from the task), as a local one also says rolled_from" },
  "db.ts": { answer: "處理", test: T.base,
    why: "a local save's base is the text the note had, a received one's too; the sweep of old non-save events takes received ones as local (this node's record)" },
  "services/contentReferences.ts": { answer: "處理", test: T.blobs, why: "a text a received event names is referenced, as a local one" },
  "services/purgedContent.ts": { answer: "處理", test: T.blobs, why: "a permanent delete erases what received events of the note name, and a sweep keeps what one names" },
  "services/patchedValue.ts": { answer: "處理", test: T.blobs, why: "a text a received event of the note names is one of its kept texts" },
  // ---- the database ----------------------------------------------------------------------------------------------------------------------------------
  "function note_version_before_event": { answer: "忽略", test: T.versions, why: "it reads the versions an event recorded; a received event records none (minted with history batch 4)" },
  "function note_versions_backfill": { answer: "忽略", test: T.versions, why: "a one-time fill of versions from local saves (migration 220), before any event was received" },
  "function tag_versions_backfill": { answer: "忽略", test: T.versions, why: "a one-time fill of tag versions (migration 231), before any event was received" },
  "trigger assert_actor_ref": { answer: "處理", test: T.triggers, why: "a received event names an actor this node holds, or the no-one signature (not uuid-shaped)" },
  "trigger domain_events_immutable": { answer: "處理", test: T.triggers, why: "a received event is never changed, as a local one" },
  "trigger domain_events_prevent_delete": { answer: "處理", test: T.triggers, why: "a received event is kept, as a local one" },
  "trigger node_event_meta_record": { answer: "處理", test: T.meta, why: "who last changed a note: the received change's author (the no-one signature when this node does not hold them)" },
  "trigger note_version_link_event": { answer: "忽略", test: T.versions, why: "a bundle stands the version triggers aside (migration 220 note_version_exempt 'import'): a received save mints no version here" },
};

const SRC = join(import.meta.dirname, "..");
function productionFiles(dir = SRC): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const path = join(dir, e.name);
    if (e.isDirectory()) return e.name === "test" ? [] : productionFiles(path);
    return e.name.endsWith(".ts") && !e.name.endsWith(".test.ts") && !e.name.endsWith(".generated.ts") ? [path] : [];
  });
}
/** SQL that reads the log (FROM / JOIN, a DELETE's FROM included; the name bare, quoted or with its schema), the query builder's selectFrom / joins of
 *  it, or the table named through `sql.table`. */
const READS_EVENTS = /\b(?:FROM|JOIN)\s+(?:public\.)?"?domain_events\b|\b(?:selectFrom|innerJoin|leftJoin|rightJoin|fullJoin|deleteFrom)\(\s*["'`]domain_events\b|\bsql\.table\(\s*["'`]domain_events\b/i;
const printer = ts.createPrinter({ removeComments: true });

/** Whether a product file's text reads the log. */
function readsEvents(text: string): boolean {
  if (!text.includes("domain_events")) return false;
  // a comment that names the table is no read: the file as TypeScript prints it without its comments (strings and templates kept as written)
  return READS_EVENTS.test(printer.printFile(ts.createSourceFile("scanned.ts", text, ts.ScriptTarget.Latest, false, ts.ScriptKind.TS)));
}

async function readersInCode(): Promise<string[]> {
  const files = productionFiles().filter((f) => readsEvents(readFileSync(f, "utf8"))).map((f) => relative(SRC, f));
  const functions = (await q<{ name: string }>(
    `SELECT DISTINCT p.proname AS name FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = current_schema() AND p.prosrc ~* '\\m(from|join)\\s+(public\\.)?domain_events\\M'`)).rows.map((r) => `function ${r.name}`);
  const triggers = (await q<{ name: string }>(
    `SELECT DISTINCT p.proname AS name FROM pg_trigger t JOIN pg_proc p ON p.oid = t.tgfoid
      WHERE t.tgrelid = 'domain_events'::regclass AND NOT t.tgisinternal`)).rows.map((r) => `trigger ${r.name}`);
  return [...files, ...functions, ...triggers].sort();
}

const open: RealNode[] = [];
const closeAll = async () => { for (const n of open.splice(0)) await n.close().catch(() => undefined); };

/** A (holding the workspace) and B, which joined from A's snapshot; each takes the other's bundles. `before` runs on A before the snapshot. */
async function pair(before?: (a: Peer) => Promise<unknown>): Promise<{ a: Peer; b: Peer }> {
  const [na, nb] = [await openNode("a"), await openNode("b")];
  open.push(na, nb);
  const world = await buildSourceWorld(na);
  const a = peerOf("A", na, world);
  if (before) await onNode(a.node, () => before(a));
  await fillFrom(nb, world, await capture(na, world, 1_000_000));
  const b = peerOf("B", nb, world);
  await admit(a, b); await admit(b, a);
  return { a, b };
}
const write = (p: Peer, method: string, path: string, body?: unknown): Promise<any> => onNode(p.node, async () => {
  const r = await p.call(method, path, body);
  await awaitAllDispatchers();
  return r;
});
const note = async (p: Peer, title: string, markdown: string): Promise<string> =>
  (await write(p, "POST", "/api/nodes", { id: randomUUID(), title, markdown, space_id: p.space })).id as string;
const textOf = (p: Peer, id: string) => onNode(p.node, async () => (await q<{ markdown: string }>(`SELECT markdown FROM content_nodes WHERE id = $1`, [id])).rows[0]!.markdown);
/** An AI operator of the workspace with a writing token, made on A before the snapshot (so B holds it), and an edit member of A's space. */
async function makeAgent(a: Peer): Promise<ActorCtx> {
  const id = randomUUID();
  await writeAsOwner(a, `INSERT INTO actors (id, workspace_id, name, type) VALUES ($1, $2, 'Helper AI', 'agent')`, [id, a.ws]);
  await writeAsOwner(a, `INSERT INTO space_members (space_id, actor_id, permission, ai_write_mode) VALUES ($1, $2, 'edit', 'apply') ON CONFLICT (space_id, actor_id) DO NOTHING`, [a.space, id]);
  const token = await createToken(id, { access: "write", allowedTools: null, expiresAt: null, issuedBy: null, sessionId: null });
  return { id, name: "Helper AI", role: "editor", type: "agent", tokenScope: { tokenId: token.id, allowedTools: null, access: "write", writeMode: "apply", expiresAt: null } };
}
/** The same AI with a token of `p`'s (tokens never leave their node). */
const agentOn = (p: Peer, agent: ActorCtx): Promise<ActorCtx> => onNode(p.node, async () =>
  ({ ...agent, tokenScope: { ...agent.tokenScope!, tokenId: (await createToken(agent.id, { access: "write", allowedTools: null, expiresAt: null, issuedBy: null, sessionId: null })).id } }));
const aiSaves = (a: Peer, agent: ActorCtx, id: string, markdown: string) => onNode(a.node, async () => {
  await updateNode(a.ws, id, { markdown }, { actor: agent });
  await awaitAllDispatchers();
});
type EventRow = { id: string; event_type: string; actor_type: string; actor_id: string; tx_meta: Record<string, unknown>; payload: Record<string, unknown>; triggered_by_event_id: string | null };
/** The received events about `target` on `p`, oldest first. */
const receivedAbout = (p: Peer, target: string) => onNode(p.node, async () => (await q<EventRow>(
  `SELECT id::text, event_type, actor_type, actor_id, tx_meta, payload, triggered_by_event_id::text FROM domain_events
    WHERE workspace_id = $1 AND target_id = $2 AND tx_meta->>'received' = 'true' ORDER BY domain_events.id`, [p.ws, target])).rows);
const headOf = (p: Peer) => onNode(p.node, async () => (await q<{ n: string }>(`SELECT COALESCE(MAX(id), 0)::text AS n FROM domain_events WHERE workspace_id = $1`, [p.ws])).rows[0]!.n);
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("the scan for readers of domain_events", () => {
  // Each form a product file reads the log in, and the forms that only name it. The scan of the first test below runs on exactly this.
  const READS: Readonly<Record<string, string>> = {
    "raw SQL": "await q(`SELECT id FROM domain_events WHERE workspace_id = $1`, [ws]);",
    "raw SQL, a join over lines": "`SELECT 1 FROM content_nodes n\n   JOIN\n domain_events e ON e.target_id = n.id::text`",
    "raw SQL, a DELETE": "`DELETE FROM domain_events e WHERE e.id = $1`",
    "raw SQL, quoted": "await q(`SELECT 1 FROM \"domain_events\" WHERE id = $1`, [id]);",
    "raw SQL, schema-qualified": "`SELECT 1 FROM public.domain_events`",
    "Kysely selectFrom": "await db.selectFrom(\"domain_events\").select(\"id\").execute();",
    "Kysely selectFrom with an alias": "db.selectFrom(\"domain_events as e\")",
    "Kysely innerJoin": "db.selectFrom(\"content_nodes as n\").innerJoin(\"domain_events as e\", \"e.id\", \"n.deleted_by_event_id\")",
    "Kysely leftJoin": "db.selectFrom(\"x\").leftJoin('domain_events as e', 'e.id', 'x.id')",
    "sql.table": "await sql`SELECT max(id) FROM ${sql.table(\"domain_events\")}`.execute(db);",
  };
  const NAMES_ONLY: Readonly<Record<string, string>> = {
    "a line comment": "// reads FROM domain_events in the other module\nexport const x = 1;",
    "a block comment": "/** Kept current by a trigger on domain_events: SELECT * FROM domain_events (migration 130). */\nexport const y = 2;",
    "a column named after it": "/** domain_events.actor_id of the job's events. */ actorId: string;",
    "an insert": "`INSERT INTO domain_events (workspace_id) VALUES ($1)`",
  };
  it("finds every form of a read and no mere mention", () => {
    expect({
      missed: Object.entries(READS).filter(([, text]) => !readsEvents(text)).map(([form]) => form),
      takenForReads: Object.entries(NAMES_ONLY).filter(([, text]) => readsEvents(text)).map(([form]) => form),
    }).toEqual({ missed: [], takenForReads: [] });
  });
});

describe.skipIf(!isTestDatabase())("every reader of domain_events answers a received event (A15)", () => {
  it("every reader found in the code has an answer, every answer a reader and a test of this file", async () => {
    const node = await openNode("readers");
    let found: string[];
    try { found = await onNode(node, readersInCode); } finally { await node.close(); }
    const listed = Object.keys(RECEIVED_EVENT_READERS).sort();
    expect(found.filter((r) => !listed.includes(r)), "a reader of domain_events without an answer for a received event: add it to RECEIVED_EVENT_READERS, with a test").toEqual([]);
    expect(listed.filter((r) => !found.includes(r)), "an answer of a reader that no longer reads domain_events: take it out").toEqual([]);
    const self = readFileSync(join(import.meta.dirname, "receivedEventReaders.integration.test.ts"), "utf8");
    const titles = new Set([...self.matchAll(/\bit\(T\.(\w+)/g)].map((m) => m[1]!));
    for (const [reader, a] of Object.entries(RECEIVED_EVENT_READERS)) {
      const key = Object.entries(T).find(([, v]) => v === a.test)?.[0];
      expect(key && titles.has(key), `${reader}: its test "${a.test}" is in this file`).toBe(true);
      expect(a.why.length, `${reader}: why`).toBeGreaterThan(30);
    }
  }, 120_000); // a node of its own and every product file printed: 6.5 s on a loaded laptop, past the default 5 s

  /* ---- one world for the readers that only read: A writes, B takes it ------------------------------------------------------------------------------- */
  describe("on what B took", () => {
    let a: Peer, b: Peer, agent: ActorCtx;
    let edited: string, created: string, gone: string, system: string, systemWritten: number;
    let skillTag: string, skillMine: string, skillByAi: string, renamed: string, carried: string;
    let aiSave: EventRow, made: EventRow;
    beforeAll(async () => {
      ({ a, b } = await pair(async (a) => {
        agent = await makeAgent(a);
        // a tag whose members are skills (the skills module's tag holds its own function)
        skillTag = randomUUID();
        await writeAsOwner(a, `INSERT INTO content_nodes (id, workspace_id, source_type, node_type, title, slug, tag_schema)
          VALUES ($1, $2, 'manual', 'class_tag', 'skill', $3, '{"module":"skills"}'::jsonb)`, [skillTag, a.ws, `skill-${skillTag.slice(0, 8)}`]);
        await writeAsOwner(a, `INSERT INTO function_refs (workspace_id, function_id, holder_node_id, config) VALUES ($1, 'skills', $2, '{}'::jsonb)`, [a.ws, skillTag]);
      }));
      for (const p of [a, b]) await onNode(p.node, () => setModulesOn(p.ws, null));
      skillMine = await note(a, "My skill", "Summarise first.\n");
      skillByAi = await note(a, "A skill the AI changed", "Answer briefly.\n");
      for (const id of [skillMine, skillByAi]) await onNode(a.node, () => writeAsOwner(a, `INSERT INTO node_tags (node_id, tag_id) VALUES ($1, $2)`, [id, skillTag]));
      renamed = await note(a, "Renamed on A", "its text\n");
      carried = await note(a, "History carried in on B", "now\n");
      edited = await note(a, "Edited by an AI", "before\n");
      await exchange(a, b);
      await aiSaves(a, agent, edited, "after the AI\n");
      await aiSaves(a, agent, skillByAi, "Answer at length.\n");
      // A gives the AI an @name, turns it on and pauses it: a switch of A's own
      await onNode(a.node, async () => {
        await configureRunner(a.ws, agent.id, { handle: "helper" }, { actor: a.owner });
        for (const enabled of [true, false]) await setRunnerEnabled(a.ws, agent.id, enabled, { actor: a.owner });
        expect(await isAiPaused(agent.id), "paused on A").toBe(true);
      });
      await write(a, "PATCH", `/api/nodes/${renamed}`, { title: "Renamed on A, again" });
      created = await note(a, "Made on A", "made on A\n");
      // a system note has no versions: its saves are its history (a save written on A an hour before B takes it)
      system = randomUUID();
      await onNode(a.node, () => writeAsOwner(a, `INSERT INTO content_nodes (id, workspace_id, space_id, source_type, node_type, title, slug, markdown)
        VALUES ($1, $2, $3, 'system', 'content', 'A system note', $4, 'first\n')`, [system, a.ws, a.space, `system-${system.slice(0, 8)}`]));
      await exchange(a, b);
      gone = await note(a, "Deleted on A", "deleted on A\n");
      await exchange(a, b);
      await write(a, "PATCH", `/api/nodes/${system}`, { markdown: "saved on A before B took it\n" });
      systemWritten = Date.now();
      await write(a, "DELETE", `/api/nodes/${gone}`);
      await pause(2500); // taken well after it was written
      await exchange(a, b);
      // a save on B after the received ones (T.base)
      await write(b, "PATCH", `/api/nodes/${edited}`, { markdown: "after the AI\nand a line written on B\n" });
      aiSave = (await receivedAbout(b, edited)).find((e) => e.payload.body_hash === sha256Hex("after the AI\n"))!;
      made = (await receivedAbout(b, created)).find((e) => e.event_type === "NODE_CREATED")!;
      expect(aiSave, "B recorded the AI's save as received").toBeDefined();
      expect([aiSave.actor_type, aiSave.actor_id], "by the AI, which B holds").toEqual(["ai_agent", agent.id]);
      expect(made.actor_type).toBe("user");
    }, 600_000);
    afterAll(closeAll);

    it(T.list, async () => {
      const before = await textOf(b, edited);
      await onNode(b.node, async () => {
        const listed = await listEvents(b.owner, b.ws, { target_id: edited });
        if ("error" in listed) throw new Error(listed.error);
        const row = listed.events.find((e) => String(e.id) === aiSave.id);
        expect(row, "listed").toMatchObject({ restorable: false, restore_blocked_reason: "made_elsewhere" });
        expect(((await restoreEvent(aiSave.id, { actor: b.owner, workspaceId: b.ws, cascade: false })) as { code?: string }).code).toBe("made_elsewhere");
      });
      expect(await textOf(b, edited), "nothing was undone").toBe(before);
    }, 120_000);

    it(T.chain, async () => {
      await onNode(b.node, async () => {
        for (const e of [aiSave, made]) {
          expect(e.triggered_by_event_id, "caused by nothing here").toBeNull();
          expect(await eventChain(b.ws, e.id, { includeRoot: true })).toEqual([{ id: e.id, depth: 0 }]);
          expect((await chainRootIds([e.id], { maxDepth: 50 })).get(e.id)).toBe(e.id);
        }
        expect((await q(`SELECT 1 FROM dispatcher_pending WHERE event_id = ANY($1::bigint[])`, [[aiSave.id, made.id]])).rows, "it queued no derivation").toEqual([]);
        // dispatcherQueue.ts: its catch-up finds no intent of a received event (none is ever queued: the bundle derives in its own transaction)
        const received = (await q<{ id: string }>(`SELECT id::text FROM domain_events WHERE workspace_id = $1 AND tx_meta->>'received' = 'true'`, [b.ws])).rows.map((r) => r.id);
        expect(received.length).toBeGreaterThan(3);
        expect((await pendingCascadeIntents({ graceMs: 0 })).filter((i) => received.includes(String(i.event_id))), "no intent names a received event").toEqual([]);
        await runDispatcherCatchup({ graceMs: 0 });

        // A session of B's: its root, and one write of the AI in its chain. A received event appended while that chain's cascade is open (the most it
        // could ever be joined to it) records no cause: appendReceivedEvents passes none, and the ambient cascade is mutate()'s alone.
        const ai = await agentOn(b, agent);
        const session = (await q<{ id: string }>(
          `INSERT INTO agent_sessions (workspace_id, agent_actor_id, initiator_id, node_id, space_id, anchor_block_id, prompt, deadline_at, status)
           VALUES ($1, $2, $3, $4, $5, 'blk', 'p', now() + interval '1 hour', 'running') RETURNING id::text`, [b.ws, agent.id, b.owner.id, edited, b.space])).rows[0]!.id;
        const root = await withEventTransaction(b.ws, () => event(b.ws, "AGENT_SESSION_STARTED", "node", edited, { session_id: session }, "user", b.owner.id));
        await q(`UPDATE agent_sessions SET root_event_id = $2::bigint WHERE id = $1`, [session, root]);
        const write = await withEventTransaction(b.ws, () => event(b.ws, "NODE_HIDDEN_CHANGED", "node", edited, { hidden: false }, "ai_agent", ai.id, { triggeredBy: root }));
        const stamp = { origin: randomUUID(), seq: 1, wall: Date.now(), counter: 0, author: agent.id, device: null };
        await runCascade({ actor: b.owner, workspaceId: b.ws, authority: { kind: "node", nodeId: edited, op: "write_node" }, causeEventId: root }, () =>
          appendReceivedEvents(b.ws, [{ type: "NODE_UPDATED", targetType: "node", targetId: edited, payload: { fields: ["hidden"] }, stamp }]));
        const joined = (await q<{ id: string; cause: string | null }>(`SELECT id::text, triggered_by_event_id::text AS cause FROM domain_events
          WHERE workspace_id = $1 AND tx_meta->>'received' = 'true' ORDER BY domain_events.id DESC LIMIT 1`, [b.ws])).rows[0]!;
        expect(joined.cause, "a received event appended inside the session's cascade has no cause").toBeNull();
        expect((await eventChain(b.ws, root)).map((e) => e.id), "the session's chain: its own write alone").toEqual([write]);
        // agentSessionGuard.ts counts that chain; agentSessions.ts reverts it
        expect(await sessionRootForCall(session, b.ws)).toBe(root);
        await q(`UPDATE agent_sessions SET status = 'completed' WHERE id = $1`, [session]);
        await revertSession(session, { actor: b.owner });
        expect((await q(`SELECT event_id::text FROM event_reviews WHERE event_id = ANY($1::bigint[])`, [[joined.id, ...received]])).rows, "nothing received was decided by the revert").toEqual([]);
        expect((await q(`SELECT 1 FROM event_reviews WHERE event_id = $1::bigint`, [write])).rows, "the session's own write was").toHaveLength(1);
      });
    }, 120_000);

    it(T.head, async () => {
      // the log's head must be a received event: B's own saves (beforeAll, T.chain) come after the received ones, and a reader that took only local
      // events would see the same head as one that takes both. So the last step is an exchange.
      const last = await note(a, "Written on A, last", "the head\n");
      await exchange(a, b);
      const head = await headOf(b);
      const lastReceived = (await receivedAbout(b, last)).at(-1)?.id;
      expect(head, "the head is the last event B took").toBe(lastReceived);
      // the negative control: the head a reader that leaves received events out would see is not it, so each `toBe(head)` below fails for such a reader
      const localOnly = await onNode(b.node, async () => (await q<{ n: string }>(`SELECT COALESCE(MAX(e.id), 0)::text AS n FROM domain_events e
        WHERE e.workspace_id = $1 AND NOT ${RECEIVED_EVENT_E_SQL}`, [b.ws])).rows[0]!.n);
      expect(BigInt(localOnly) < BigInt(head), "a local-only head is behind").toBe(true);
      expect(() => expect(localOnly).toBe(head), "a reader of local events alone goes red").toThrow();
      await onNode(b.node, async () => {
        expect((await buildSyncDelta(b.owner, b.ws, { since: 0, known: [] })).head_event_id).toBe(head);
        const boot = await buildBootstrap(b.owner, b.ws, { slimBodies: true }) as unknown as { last_event_id: string; events: Array<{ id: string }> };
        expect(boot.last_event_id).toBe(head);
        expect(boot.events.map((e) => String(e.id)), "its recent events").toContain(head);
        expect((await membershipDigest(b.owner, b.ws, { expectedEpoch: undefined, expectedEventCursor: undefined })).event_cursor).toBe(head);
        expect(String((await buildCandidate(b.ws, { title: "the site", actor: null })).eventCursor), "a publish's cursor").toBe(head);
        const extras: BackupExtras = { version: 1, review: [], blockReview: [], focus: [], rss: [], prefs: [], moduleSettings: [], stickers: [], functionRefs: [], modules: null,
          site: { title: "restored site", home_node_id: null, payload: {}, artifact_ref: null, created_at: new Date().toISOString() } };
        await withTransaction(() => withEventTransaction(b.ws, async () => {
          await stampTransaction(b.ws, b.owner.id, { system: false, notAPerson: false });
          expect((await importExtras(b.ws, b.owner, extras, new Map(), new Map(), true, new Map(), new Map())).site).toBe(true);
        }));
        expect((await q<{ c: string }>(`SELECT event_cursor::text AS c FROM publish_snapshots WHERE workspace_id = $1 AND title = 'restored site'`, [b.ws])).rows[0]?.c,
          "a restored site snapshot's cursor").toBe(head);
      });
    }, 120_000);

    it(T.restored, async () => {
      const last = await note(a, "Written on A before the backup", "in the backup\n");
      await exchange(a, b);
      const taken = (await receivedAbout(b, last)).at(-1)!;
      await onNode(b.node, async () => {
        const arrived = (await q<{ at: Date }>(`SELECT created_at AS at FROM domain_events WHERE id = $1`, [taken.id])).rows[0]!.at;
        // the row a restore writes (spine/stamps.ts), taken back with the transaction: this node was never restored
        const undone = new Error("rolled back");
        await expect(withTransaction(async () => {
          await q(`INSERT INTO sync_origins (workspace_id, origin, vouched_by, since) VALUES ($1, $2, 'self-restore', clock_timestamp())`, [b.ws, randomUUID()]);
          const [former] = (await formerServersField(b.ws)).former_servers!;
          expect(former!.through, "the received event is the last operation held").toBe(new Date(arrived).toISOString());
          throw undone;
        })).rejects.toBe(undone);
      });
    }, 120_000);

    it(T.edits, async () => {
      const today = await onNode(b.node, async () => localDayId());
      await onNode(b.node, async () => {
        const day = await notesEditedOn(b.owner, b.ws, today);
        expect(day.find((n) => n.id === edited)?.actors, "the AI's edit, by its name").toContainEqual({ name: "Helper AI", kind: "agent" });
        expect(day.map((n) => n.id), "a note made on A is an edit of the day").toContain(created);
        expect((await activityByDay(b.owner, b.ws, 1, today))[0]!.agents).toBeGreaterThanOrEqual(1);
        expect((await dayLens(b.owner, b.ws, today)).items.filter((i) => i.kind === "agent").map((i) => i.ref?.id), "what the AI touched").toContain(edited);
        expect((await actorStats(b.owner, agent.id, 30)).by_event_type, "the AI's statistics").toContainEqual(expect.objectContaining({ event_type: "NODE_UPDATED" }));
        expect((await lastContentEdits(b.ws, [edited])).has(edited)).toBe(true);
        expect(await bodySavedAfterCreation(b.ws, edited), "the AI saved it after it was made").toBe(true);
      });
    }, 120_000);

    it(T.versions, async () => {
      const aiVersionSql = `SELECT version_key AS k, recorded_by AS by FROM note_versions WHERE note_id = $1 AND unit = 'body' AND content_hash = $2`;
      const onA = await onNode(a.node, async () => (await q<{ k: string; by: string }>(aiVersionSql, [edited, sha256Hex("after the AI\n")])).rows);
      const aId = await nodeIdOf(a);
      await onNode(b.node, async () => {
        // History batch 4 carries a note's versions in the change bundle: the AI's save minted its version on A, and B holds THAT version, once, as A
        // recorded it (its key, made on another device, by the AI). Taking the save made no version of B's own (the bundle stands the version triggers aside), so the
        // text is in the list exactly once, and the received EVENT is still no version (its id is no version's key).
        const versions = await listNoteVersions(b.ws, b.owner, edited, { raw: true });
        const aiVersions = versions?.filter((v) => v.markdown === "after the AI\n") ?? [];
        // by an AI, named by its kind only: the version carries no AI's id (bodyEvents.ts AUTHOR_REF_SQL, proposal §2.3), and B holds no event it was recorded with
        expect(aiVersions.map((v) => [v.on_another_device, v.actor_type, v.actor_name]), "the AI's version, once, from A").toEqual([[true, "ai_agent", null]]);
        const onB = (await q<{ k: string; by: string }>(aiVersionSql, [edited, sha256Hex("after the AI\n")])).rows;
        expect(onA.map((v) => v.by), "minted on A").toEqual([aId]);
        expect(onB, "B holds A's version as A recorded it, and none of its own").toEqual(onA);
        expect(aiVersions.map((v) => v.id)).toEqual(onA.map((v) => v.k));
        const recent = (await recentVersions(b.owner, b.ws, { limit: 50, offset: 0 })).rows as Array<{ node_id: string; id: unknown }>;
        expect(recent.filter((r) => r.node_id === edited).map((r) => String(r.id)), "a version, not the received save").not.toContain(aiSave.id);
        const rows = (await listBodyHistoryRows(b.owner, b.ws, edited)) as Array<{ id: unknown }>;
        expect(rows.map((r) => String(r.id)), "the version heads list A's version, not the received save").not.toContain(aiSave.id);
        expect(rows.filter((r) => String(r.id) === onA[0]!.k), "A's version among the heads, once").toHaveLength(1);
        // a note without versions: the received save is listed, at the time it was written
        const near = (at: unknown) => Math.abs(new Date(at as string).getTime() - systemWritten) < 1000;
        const saves = await listNoteVersions(b.ws, b.owner, system, { raw: true });
        expect(saves?.filter((v) => v.markdown === "saved on A before B took it\n").map((v) => near(v.changed_at)), "its saves").toEqual([true]);
        const save = (await receivedAbout(b, system)).find((e) => e.event_type === "NODE_UPDATED" && e.payload.body_hash)!.id;
        const heads = (await listBodyHistoryRows(b.owner, b.ws, system)) as Array<{ id: unknown; changed_at: unknown }>;
        expect(heads.filter((r) => String(r.id) === save).map((r) => near(r.changed_at)), "the version heads (GET /:id/versions)").toEqual([true]);
        const listed = ((await recentVersions(b.owner, b.ws, { limit: 50, offset: 0 })).rows as unknown as Array<{ id: unknown; changed_at: unknown }>).filter((r) => String(r.id) === save);
        expect(listed.map((r) => near(r.changed_at)), "recently changed").toEqual([true]);

        // backupHistory.ts: a backup of the note without versions holds its received saves
        expect((await measureHistory(b.ws, [system])).versions, "both received saves").toBe(2);
        const dir = mkdtempSync(join(tmpdir(), "received-history-"));
        try {
          const file = join(dir, "h.jsonl");
          expect((await writeHistoryFile(b.ws, system, file)).versions).toBe(2);
          expect(readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => (JSON.parse(l) as { markdown: string }).markdown))
            .toEqual(["first\n", "saved on A before B took it\n"]);
        } finally { rmSync(dir, { recursive: true, force: true }); }

        // importedHistory.ts: the note began here with its received creation; a carried version dated after it is refused, one before it is carried
        const at = (d: Date) => d.toISOString().replace(/\.(\d{3})Z$/, ".$1000Z");
        const version = (when: Date, text: string) => ({ sourceEventId: String(when.getTime()), kind: "updated" as const, at: at(when), title: "History carried in on B",
          bodyHash: sha256Hex(text), markdown: text, actorType: "user" as const, actorName: null, restoredFrom: null });
        const carry = (when: Date, text: string) => withTransaction(() => withEventTransaction(b.ws, async () => {
          await stampTransaction(b.ws, b.owner.id, { system: false, notAPerson: false });
          return appendImportedVersions(b.owner, b.ws, carried, [version(when, text)], NO_INVERSE_PATCH);
        }));
        await expect(carry(new Date(), "dated after the note began here\n")).rejects.toMatchObject({ reason: "futureVersion" });
        expect((await carry(new Date("2020-01-02T03:04:05Z"), "long before\n")).appended).toBe(1);

        // nodeUpdate.ts: a version of the note without versions named by the number of a received save is restored
        const first = (await receivedAbout(b, system)).find((e) => e.event_type === "NODE_CREATED")!.id;
        await restoreNodeVersion(b.ws, system, first, { actor: b.owner });
        expect(await textOf(b, system)).toBe("first\n");
      });
    }, 120_000);

    it(T.blobs, async () => {
      const hash = sha256Hex("after the AI\n");
      await onNode(b.node, async () => {
        await q(`UPDATE blobs SET created_at = now() - interval '400 days' WHERE hash = $1`, [hash]);
        await collectOrphanBlobs();
        expect(await deleteUnreferencedBlobs([hash]), "named by the received save").toEqual([]);
        expect((await q(`SELECT 1 FROM blobs WHERE hash = $1`, [hash])).rows).toHaveLength(1);
        expect(await keptText(b.ws, edited, hash)).toBe("after the AI\n");
        expect((await purgedContent(b.ws, [edited])).hashes).toContain(hash);
      });
    }, 120_000);

    it(T.base, async () => {
      const local = await onNode(b.node, async () => (await q<{ base: string | null; meta: Record<string, unknown> }>(
        `SELECT base_hash AS base, tx_meta AS meta FROM domain_events WHERE target_id = $1 AND payload ? 'body_hash' ORDER BY id DESC LIMIT 1`, [edited])).rows[0]!);
      expect(local.meta.received, "a local save").toBeUndefined();
      expect(local.base, "made from the text the AI wrote on A").toBe(sha256Hex("after the AI\n"));
      // db.ts pruneEvents: a received rename (no text) goes with the old non-save events, as a local one does; a received save stays
      const rename = (await receivedAbout(b, renamed)).find((e) => e.event_type === "NODE_UPDATED" && !e.payload.body_hash)!;
      expect(rename, "B recorded the rename as received").toBeDefined();
      await write(b, "PATCH", `/api/nodes/${created}`, { title: "Renamed on B" });
      const localRename = await onNode(b.node, async () => (await q<{ id: string }>(`SELECT id::text FROM domain_events WHERE target_id = $1 AND event_type = 'NODE_UPDATED'
        AND NOT (payload ? 'body_hash') ORDER BY domain_events.id DESC LIMIT 1`, [created])).rows[0]?.id);
      await onNode(b.node, async () => {
        await write(b, "PATCH", `/api/nodes/${edited}`, { markdown: "after the AI\nand a line written on B\nand one more\n" }); // the head is no rename
        await pruneEvents({ graceDays: 0 });
        const left = (await q<{ id: string }>(`SELECT id::text FROM domain_events WHERE id = ANY($1::bigint[])`, [[rename.id, aiSave.id, ...(localRename ? [localRename] : [])]])).rows.map((r) => r.id);
        expect(left, "the renames went, the save stayed").toEqual([aiSave.id]);
      });
    }, 120_000);

    it(T.meta, async () => {
      await onNode(b.node, async () => {
        const meta = (await q<{ actor_id: string }>(`SELECT actor_id FROM node_event_meta WHERE node_id = $1 ORDER BY last_event_at DESC LIMIT 1`, [created])).rows[0];
        expect(meta?.actor_id, "the person who made it on A").toBe(b.owner.id);
      });
      // harness/noteSkills.ts: a skill the owner made on A is theirs on B; one the AI changed last on A is ignored on B, as on A
      for (const p of [a, b]) {
        const skills = await onNode(p.node, () => listNoteSkills(p.owner, p.ws));
        const ignored = await onNode(p.node, () => listIgnoredNoteSkills(p.owner, p.ws));
        expect({ skills: skills.map((s) => s.id).filter((id) => [skillMine, skillByAi].includes(id)), ignored: ignored.map((s) => s.id) }, p.name)
          .toEqual({ skills: [skillMine], ignored: [skillByAi] });
      }
      // a bundle's delete sets no deleted_by_event_id here: no delete meta, so undoing it is a plain undelete (modules/tasks/deletion.ts "not_a_line")
      expect((await onNode(b.node, () => deleteEventMeta(b.ws, gone)))?.ui_context, "held in the trash by the received delete, a plain one").toBeUndefined();
    }, 120_000);

    it(T.byKind, async () => {
      await onNode(b.node, async () => {
        await expect(revertAttributeConflict({ workspaceId: b.ws, actor: b.owner, eventId: aiSave.id })).rejects.toMatchObject({ status: 404 });
        const tidies = await systemTidiesBetween(b.owner, b.ws, { from: new Date(0), to: new Date(Date.now() + 3_600_000) });
        expect(tidies).toEqual([]);
        expect((await q(`SELECT 1 FROM domain_events WHERE event_type = 'AGENT_RUNNER_TOGGLED'`)).rows, "A's pause came as no event").toEqual([]);
        expect(await isAiPaused(agent.id), "paused on A, not here").toBe(false);
      });
    }, 120_000);

    it(T.triggers, async () => {
      await onNode(b.node, async () => {
        await expect(q(`UPDATE domain_events SET payload = '{}'::jsonb WHERE id = $1::bigint`, [made.id])).rejects.toThrow();
        await expect(q(`DELETE FROM domain_events WHERE id = $1::bigint`, [made.id])).rejects.toThrow();
        expect(made.actor_id).toBe(b.owner.id);
      });
    }, 120_000);
  });

  /* ---- the readers that act: each on its own pair ------------------------------------------------------------------------------------------------- */
  // A describe of their own: an afterEach of the outer describe would also run after each test of "on what B took" and close the pair its beforeAll built
  // for all of them (the next test then reads a closed database, and what the beforeAll took has no node left to end it).
  describe("each on a pair of its own", () => {
    afterEach(closeAll);

    const placeOn = (p: Peer, id: string) => onNode(p.node, async () => (await q<{ parent_id: string | null; order_key: string }>(
      `SELECT parent_id::text, order_key FROM content_nodes WHERE id = $1`, [id])).rows[0]!);
    const lastMove = (p: Peer, id: string) => onNode(p.node, async () => (await q<{ id: string }>(
      `SELECT id::text FROM domain_events WHERE workspace_id = $1 AND target_id = $2 AND event_type = 'NODE_UPDATED' ORDER BY domain_events.id DESC LIMIT 1`, [p.ws, id])).rows[0]!.id);
    const undo = (p: Peer, eventId: string) => onNode(p.node, async () => {
      const r = await restoreEvent(eventId, { actor: p.owner, workspaceId: p.ws, cascade: false }) as { code?: string; detail?: string; restored?: boolean };
      await awaitAllDispatchers();
      return r;
    });

    it(T.place, async () => {
      const { a, b } = await pair();
      const [from, to] = [await note(a, "From", "from\n"), await note(a, "To", "to\n")];
      const child = async (title: string) => {
        const id = await note(a, title, `${title}\n`);
        await write(a, "PATCH", `/api/nodes/${id}`, { parent_id: from });
        return id;
      };
      const [again, reparented, renamedThere] = [await child("Moved again"), await child("Reparented"), await child("Renamed")];
      await exchange(a, b);
      // B's own moves: into another parent, and two reorders
      await write(b, "PATCH", `/api/nodes/${again}`, { parent_id: to });
      const moveIn = await lastMove(b, again);
      await write(b, "PATCH", `/api/nodes/${reparented}`, { order_key: "a7" });
      const reorder = await lastMove(b, reparented);
      await write(b, "PATCH", `/api/nodes/${renamedThere}`, { order_key: "a8" });
      const kept = await lastMove(b, renamedThere);
      await exchange(b, a);
      const [onKey, byParent] = [await placeOn(b, again), await placeOn(b, reparented)];
      // A moves the first out and back onto the same key, the second to another parent under the same key, and only renames the third
      await write(a, "PATCH", `/api/nodes/${again}`, { parent_id: from });
      await write(a, "PATCH", `/api/nodes/${again}`, { parent_id: to, order_key: onKey.order_key });
      await write(a, "PATCH", `/api/nodes/${reparented}`, { parent_id: to, order_key: "a7" });
      await write(a, "PATCH", `/api/nodes/${renamedThere}`, { title: "Renamed on A" });
      await exchange(a, b);
      expect(await placeOn(b, again), "same place as B's move left").toEqual(onKey);
      expect(await placeOn(b, reparented), "same key, another parent").toEqual({ parent_id: to, order_key: byParent.order_key });
      for (const [id, eventId] of [[again, moveIn], [reparented, reorder]] as const) {
        const before = await placeOn(b, id);
        const r = await undo(b, eventId);
        expect([r.code, r.detail?.includes("order_key")]).toEqual(["patch_conflict", true]);
        expect(await placeOn(b, id), "A's place stays").toEqual(before);
      }
      expect((await undo(b, kept)).restored, "a received rename placed nothing").toBe(true);
    }, 600_000);

    it(T.respace, async () => {
      const { a, b } = await pair();
      const parent = await note(a, "Group", "group\n");
      const child = async (title: string, key: string) => {
        const id = await note(a, title, `${title}\n`);
        await write(a, "PATCH", `/api/nodes/${id}`, { parent_id: parent, order_key: key });
        return id;
      };
      const [m, o, n] = [await child("m", "a1V"), await child("o", "a2V"), await child("n", "a5")];
      await exchange(a, b);
      await write(b, "PATCH", `/api/nodes/${n}`, { order_key: "a0" });
      const toFirst = await lastMove(b, n);
      await exchange(b, a);
      // a key too long on A: the whole group is renumbered, and n's new key happens to be the one it had
      await write(a, "PATCH", `/api/nodes/${o}`, { order_key: `a2${"V".repeat(40)}` });
      expect([(await placeOn(a, n)).order_key, (await placeOn(a, m)).order_key], "A respaced").toEqual(["a0", "a1"]);
      const taken = (await receivedAbout(b, n)).length;
      await exchange(a, b);
      expect((await placeOn(b, m)).order_key, "B took the respace").toBe("a1");
      expect((await receivedAbout(b, n)).length, "nothing of n itself arrived with it").toBe(taken);
      expect((await undo(b, toFirst)).code, "the old key is of the old numbering").toBe("already_in_state");
      expect((await placeOn(b, n)).order_key).toBe("a0");
    }, 600_000);

    // One write that touches several siblings is no respace: the other device's earlier places stay undoable as before.
    it("a tag merge taken from another device is no respace: an earlier reorder here still goes back", async () => {
      const { a, b } = await pair();
      const tag = async (name: string, parent?: string) => (await write(a, "POST", "/api/tags", { name, ...(parent ? { parent_id: parent } : {}) })).id as string;
      const [target, source] = [await tag("Target"), await tag("Source")];
      await tag("c1", source); await tag("c2", source); await tag("k0", target);
      const k = await tag("k", target);
      const k2 = await tag("k2", target);
      for (const [id, key] of [[k, "a1"], [k2, "a2"]] as const) await write(a, "PATCH", `/api/nodes/${id}`, { order_key: key });
      await exchange(a, b);
      const start = await placeOn(b, k);
      await write(b, "PATCH", `/api/nodes/${k}`, { order_key: "a9" });
      const reorder = await lastMove(b, k);
      await exchange(b, a);
      await write(a, "POST", `/api/tags/${source}/merge`, { target_id: target });
      await exchange(a, b);
      expect((await undo(b, reorder)).restored).toBe(true);
      expect(await placeOn(b, k)).toEqual(start);
    }, 600_000);

    it("two notes placed by one write are no respace: an earlier move here goes back to its own place", async () => {
      const { a, b } = await pair();
      const [parent, other] = [await note(a, "Group", "group\n"), await note(a, "Other", "other\n")];
      const child = async (title: string, key: string) => {
        const id = await note(a, title, `${title}\n`);
        await write(a, "PATCH", `/api/nodes/${id}`, { parent_id: parent, order_key: key });
        return id;
      };
      const [x, y, k] = [await child("x", "a0"), await child("y", "a1"), await child("k", "a2")];
      await exchange(a, b);
      const start = await placeOn(b, k);
      await write(b, "PATCH", `/api/nodes/${k}`, { parent_id: other });
      const move = await lastMove(b, k);
      await exchange(b, a);
      await onNode(a.node, async () => {
        await withEventTransaction(a.ws, async () => {
          await updateNode(a.ws, x, { order_key: "a5" }, { actor: a.owner });
          await updateNode(a.ws, y, { order_key: "a6" }, { actor: a.owner });
        });
        await awaitAllDispatchers();
      });
      await exchange(a, b);
      expect((await placeOn(b, y)).order_key, "B took the write").toBe("a6");
      expect((await undo(b, move)).restored).toBe(true);
      expect(await placeOn(b, k)).toEqual(start);
    }, 600_000);

    it(T.review, async () => {
      let agent!: ActorCtx;
      const { a, b } = await pair(async (a) => { agent = await makeAgent(a); });
      const id = await note(a, "Reviewed where it was made", "one\n");
      await exchange(a, b);
      await aiSaves(a, agent, id, "two\n");
      await exchange(a, b);
      const received = (await receivedAbout(b, id)).find((e) => e.actor_type === "ai_agent")!;
      expect(received).toBeDefined();
      await onNode(b.node, async () => {
        expect((await inboxQueue(b.owner, b.ws, { limit: 50, actorId: null, eventType: null, since: null })).events.map((e) => String(e.id))).not.toContain(received.id);
        expect((await reviewEvents(b.owner, b.ws, [received.id], "approve")).map((o) => o.status), "approve").toEqual(["not_found"]);
        expect((await reviewEvents(b.owner, b.ws, [received.id], "reject")).map((o) => o.status), "reject").toEqual(["not_found"]);
        expect((await q(`SELECT 1 FROM event_reviews WHERE event_id = $1::bigint`, [received.id])).rows, "nothing decided here").toEqual([]);
        expect((await q(`SELECT 1 FROM domain_events WHERE event_type = 'EVENT_APPROVED' AND target_id = $1`, [received.id])).rows).toEqual([]);
      });
      // control: the same AI's change made on B is reviewable there
      await aiSaves(b, await agentOn(b, agent), id, "three\n");
      const local = await onNode(b.node, async () => (await q<{ id: string }>(
        `SELECT id::text FROM domain_events WHERE target_id = $1 AND actor_type = 'ai_agent' AND NOT (tx_meta ? 'received') ORDER BY domain_events.id DESC LIMIT 1`, [id])).rows[0]!.id);
      await onNode(b.node, async () => {
        expect((await inboxQueue(b.owner, b.ws, { limit: 50, actorId: null, eventType: null, since: null })).events.map((e) => String(e.id))).toContain(local);
        expect((await reviewEvents(b.owner, b.ws, [local], "approve")).map((o) => o.status)).toEqual(["decided"]);
      });
    }, 600_000);

    it(T.runs, async () => {
      let agent!: ActorCtx;
      const { a, b } = await pair(async (a) => { agent = await makeAgent(a); });
      const id = await note(a, "Changed by an AI on A", "before\n");
      await exchange(a, b);
      await aiSaves(a, agent, id, "after the AI\n");
      await exchange(a, b);
      const received = (await receivedAbout(b, id)).find((e) => e.actor_type === "ai_agent")!;
      expect(received).toBeDefined();
      const runsOnB = () => onNode(b.node, () => agentRunsStartedBetween(b.owner, b.ws, new Date(0), new Date(Date.now() + 3_600_000)));
      expect((await runsOnB()).flatMap((r) => r.notes.map((n) => n.nodeId)), "no run of B's is the AI's work on A").not.toContain(id);
      // what the run of the received save would be called (legacy: the agent and its first event)
      const undone = await onNode(b.node, () => undoAgentRun(b.ws, `legacy:${agent.id}:${received.id}`, [id], { actor: b.owner }).catch((e: { status?: number }) => e.status));
      expect(undone, "no run to undo here").toBe(404);
      expect(await textOf(b, id), "the AI's change stays").toBe("after the AI\n");
      // control: the AI's save made on B is a run of B's, and undoing it puts the text back
      await aiSaves(b, await agentOn(b, agent), id, "after the AI, on B\n");
      const runs = await runsOnB();
      const run = runs.find((r) => r.notes.some((n) => n.nodeId === id));
      expect(run, "a run of B's own").toBeDefined();
      const result = await onNode(b.node, () => undoAgentRun(b.ws, run!.runId, [id], { actor: b.owner }));
      expect(result.undone).toEqual([id]);
      expect(await textOf(b, id)).toBe("after the AI\n");
    }, 600_000);

    it(T.pointInTime, async () => {
      const { a, b } = await pair();
      // made on B (it has B's version), changed on A before T; B takes the change after T
      const changed = await note(b, "Changed on A before T", "as B had it\n");
      // made on B, changed on A after T (control: a received change after T goes back as a local one does)
      const later = await note(b, "Changed on A after T", "as it was at T on both\n");
      // made on B, changed on B after T (control)
      const local = await note(b, "Changed on B after T", "as it was at T\n");
      await exchange(b, a); await exchange(a, b);
      await pause(1200);
      await write(a, "PATCH", `/api/nodes/${changed}`, { markdown: "changed on A before T\n" });
      const born = await note(a, "Made on A before T", "made before T\n");
      await pause(1200);
      const at = new Date();
      await pause(1200);
      await write(a, "PATCH", `/api/nodes/${later}`, { markdown: "changed on A after T\n" });
      await write(b, "PATCH", `/api/nodes/${local}`, { markdown: "changed on B after T\n" });
      const after = await note(b, "Made on B after T", "made after T\n");
      await exchange(a, b); // B takes A's changes after T, two of them written before it
      const states = new Map((await onNode(b.node, () => noteStatesAt(b.owner, b.ws, at, {}, undefined, { includeTrashedNewborn: false, includeTrashedThen: false }))).map((s) => [s.id, s.status]));
      const result = await onNode(b.node, () => rewindWorkspace(b.ws, { at, restoreIds: [changed, later, local], undeleteIds: [], deleteIds: [born, after] }, { actor: b.owner }));
      expect({ restored: result.restored.sort(), deleted: result.deleted, stale: result.stale.sort() }, "nothing written on A before T is taken back").toEqual({
        restored: [later, local].sort(), deleted: [after], stale: [born, changed].sort(),
      });
      expect(await textOf(b, changed)).toBe("changed on A before T\n");
      expect(await onNode(b.node, async () => (await q<{ deleted: boolean }>(`SELECT deleted_at IS NOT NULL AS deleted FROM content_nodes WHERE id = $1`, [born])).rows[0]!.deleted)).toBe(false);
      expect(Object.fromEntries([changed, born, later, local, after].map((id) => [id, states.get(id)])), "the workspace at T").toEqual({
        [changed]: "same", [born]: "same", [later]: "changed", [local]: "changed", [after]: "created_since",
      });
      expect(await textOf(b, later)).toBe("as it was at T on both\n");
      expect(await textOf(b, local)).toBe("as it was at T\n");
      // the cut reads the written time through the indexed function (EVENT_WRITTEN_AT_CUT_SQL), the shown time through the expression: one time, on every event
      const times = await onNode(b.node, async () => (await q<{ received: boolean; differ: boolean; moved: boolean }>(`SELECT ${RECEIVED_EVENT_E_SQL} AS received,
          ${EVENT_WRITTEN_AT_CUT_SQL} IS DISTINCT FROM ${EVENT_WRITTEN_AT_SQL} AS differ, ${EVENT_WRITTEN_AT_SQL} <> e.created_at AS moved
         FROM domain_events e WHERE e.workspace_id = $1`, [b.ws])).rows);
      expect(times.filter((t) => t.received && t.moved).length, "received events written before they arrived").toBeGreaterThan(0);
      expect(times.filter((t) => t.differ), "the function and the expression agree").toEqual([]);
    }, 600_000);

    it(T.restore, async () => {
      const { a, b } = await pair();
      const wrap = await note(b, "Restored from a backup", "");
      // what a restore writes: a root event, and notes made under it in its cascade (services/backupRestore.ts)
      const { root, made } = await onNode(b.node, async () => {
        const root = await withEventTransaction(b.ws, () => event(b.ws, "BACKUP_RESTORED", "workspace", b.ws, {}, "user", b.owner.id));
        const made: string[] = [];
        for (const title of ["Changed on A since", "Left alone"]) {
          await runCascade({ actor: b.owner, workspaceId: b.ws, authority: { kind: "node", nodeId: wrap, op: "write_node" }, causeEventId: root }, async () => {
            made.push((await createNote({ actor: b.owner, workspaceId: b.ws, title, markdown: `${title}\n`, parentId: wrap, event: { uiContext: "backup.restore" } })).node.id);
          });
        }
        return { root, made };
      });
      const [touched, alone] = made as [string, string];
      /** Whether restoring a newer version of note `id` into the same parent note would replace it (backupRestore.ts sessionNoteUntouched): the preview counts an
       *  update, not a copy. The backup is read from memory: the note as the restore wrote it, with a newer text. */
      const newerReplaces = (id: string) => onNode(b.node, async () => {
        const at = new Date().toISOString();
        const n: BackupNote = { id, node_type: "content", title: id === touched ? "Changed on A since" : "Left alone", slug: null, parent_id: wrap, space_id: b.space,
          hidden: false, source_type: "manual", created_at: at, updated_at: at, deleted_at: null, markdown: "a newer version from the backup\n", presentation: null,
          attributes: [], tags: [], file: null, media: [] };
        const reader = { manifest: {}, spaces: [], extras: null, noteIds: [id], historyNoteIds: new Set(), attachments: new Set(), readNote: async () => n,
          openHistory: () => null, countHistory: async () => ({ notes: 0, versions: 0, bytes: 0 }), attachmentSize: () => 0, close: () => undefined } as unknown as BackupReader;
        const { counts } = await previewBackupRestore(b.owner, b.ws, reader, "merge", b.space, { title: "Restored from a backup", id: wrap });
        expect(counts.notes_updated + counts.notes_conflict, "the note is either replaced or copied").toBe(1);
        return counts.notes_updated === 1;
      });
      expect(await onNode(b.node, () => eventChain(b.ws, root)).then((c) => c.length), "the notes are in the restore's chain").toBeGreaterThanOrEqual(2);
      expect(await newerReplaces(touched), "control: only the restore wrote it").toBe(true);
      await exchange(b, a);
      await write(a, "PATCH", `/api/nodes/${touched}`, { markdown: "changed on A after the restore wrote it\n" });
      await exchange(a, b);
      expect((await receivedAbout(b, touched)).some((e) => e.payload.body_hash), "B took A's save").toBe(true);
      // backupRestore.ts: a newer version from the backup does not replace it
      expect(await newerReplaces(touched), "saved on another device since").toBe(false);
      expect(await newerReplaces(alone)).toBe(true);
      // backupRestoreUndo.ts: discarding the restore (its notes put in the trash by the restore itself, as an abandoned one leaves them to be deleted for
      // good) keeps the one changed on another device since, and takes the one nobody touched
      await onNode(b.node, () => runCascade({ actor: b.owner, workspaceId: b.ws, authority: { kind: "node", nodeId: wrap, op: "write_node" }, causeEventId: root }, async () => {
        for (const id of made) await trashNode(b.owner, b.ws, id, { uiContext: "backup.restore" });
      }));
      const outcome = await onNode(b.node, () => discardAbandonedRestore(b.owner, b.ws, root));
      const still = await onNode(b.node, async () => (await q<{ id: string }>(`SELECT id::text FROM content_nodes WHERE id = ANY($1::uuid[])`, [made])).rows.map((r) => r.id));
      expect({ outcome, still }).toEqual({ outcome: { purged: 1, kept: 1 }, still: [touched] });
    }, 600_000);

    it(T.tasks, async () => {
      const { a, b } = await pair();
      const tasks = (p: Peer) => {
        const app = new Hono<{ Variables: { actor: ActorCtx | null } }>();
        app.onError(apiOnError);
        app.use("*", async (c, next) => { c.set("actor", p.owner); await next(); });
        app.route("/api/tasks", tasksRouter);
        return async (method: string, path: string, body?: unknown) => onNode(p.node, async () => {
          const res = await app.request(path, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
          expect(res.status, await res.clone().text()).toBeLessThan(300);
          await awaitAllDispatchers();
          return res.json() as Promise<{ id: string }>;
        });
      };
      const task = (await tasks(a)("POST", "/api/tasks", { id: randomUUID(), title: "Water the plants", when_date: localDayId(), recur: "1d", space_id: a.space })).id;
      await tasks(a)("PATCH", `/api/tasks/${task}`, { status: "done" });
      expect(await onNode(a.node, () => taskMintedNextOccurrence(a.ws, task)), "made on A").toBe(true);
      await exchange(a, b);
      expect(await onNode(b.node, () => taskMintedNextOccurrence(b.ws, task)), "B took the next occurrence A made").toBe(true);
      // control: a next occurrence deleted for good (on A, taken by B) is made no more, so finished again it is made anew (the owner's rule, 2026-11-23)
      const next = await onNode(a.node, async () => (await q<{ id: string }>(`SELECT target_id AS id FROM domain_events WHERE event_type = 'NODE_CREATED' AND payload->>'rolled_from' = $1`, [task])).rows[0]!.id);
      await write(a, "DELETE", `/api/nodes/${next}`);
      const preview = await write(a, "GET", `/api/nodes/${next}/purge-preview`);
      await write(a, "POST", `/api/nodes/${next}/purge`, { expected_ids: (preview.ids ?? preview.notes?.map((x: { id: string }) => x.id) ?? [next]) as string[] });
      await exchange(a, b);
      expect(await onNode(b.node, async () => (await q(`SELECT 1 FROM content_nodes WHERE id = $1`, [next])).rows.length), "B took the purge").toBe(0);
      expect([await onNode(a.node, () => taskMintedNextOccurrence(a.ws, task)), await onNode(b.node, () => taskMintedNextOccurrence(b.ws, task))], "A, B").toEqual([false, false]);
    }, 600_000);
  });
});
