import { adoptsLegacyNativeStore, getAccountStorageScope } from "./accountStorage";
import { handedAt, seenSaves } from "./saveOrder";
import type { WorkspaceSettings } from "./workspaceMirror";
// ───────────────────────────────────────────────────────────────────────────
// localDb — thin main-thread RPC client over the sql.js worker.
//
// The entire sql.js instance (init, every query, export, and the periodic
// IndexedDB save) lives in localDbWorker.ts so that opening or searching a
// large local vault never blocks the UI thread. This module is just a typed
// postMessage bridge: it keeps the SAME async public API the rest of the app
// already awaits, so callers (useAppData, useOverviewSearch, settings) are
// unchanged. Before this split sql.js ran inline on the main thread and only
// db.export() was idle-deferred, so bootstrap hydration and search janked.
// ───────────────────────────────────────────────────────────────────────────
import type { Bootstrap, ContentNode, NodeEdge, NodeTask, NodeAttribute, NotePointer, Workspace, Canvas, CanvasMeta, CanvasData, Tag } from "./api";
import type { CanvasMembershipKey } from "./canvasMemberships";
import { setLocalCopyUnavailable } from "./localCopyStatus";
import type { LocalDbRequest, LocalDbResponse } from "./localDbWorker";
import { LocalDbError, localDbErrorCode } from "./localDbErrors";
import { noteClientTooOld } from "./buildVersion";
import { PREFS, removePref, setPref } from "./prefs";
import { getLocalCopyState, runsWithoutLocalCopy, setLocalCopy } from "./localCopyState";
import type { Snippet } from "@onden/markdown/snippet";
import { snippetsOf, type LocalSearchHit } from "./localSearchSnippets";
import type { WriteTarget } from "./pendingWriteTargets";
import { withQueuedTaskEdits, type QueuedTaskEdits } from "./pendingTaskProjection";
import { onPageHide } from "./pageHide";
import { isTemporarySession } from "./temporarySession";
import type { AttributeDelta, CanvasMembership, SyncDelta as WireSyncDelta } from "@onden/contract";

let worker: Worker | null = null;
let nextId = 1;
const pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }>();

/** A call that takes this long means the worker is gone or hung (a 100 MB
 *  export on a phone is seconds, not a minute). Opening the copy reads the
 *  whole snapshot, so it gets longer. The liveness check below notices a
 *  worker whose thread stopped much sooner; these limits catch one whose
 *  thread is free but whose call never ends (storage that never answers). */
export const LOCAL_DB_CALL_TIMEOUT_MS = 60_000;
export const LOCAL_DB_INIT_TIMEOUT_MS = 45_000;

/** Liveness: while a call waits, the page asks the worker every
 *  LOCAL_DB_PING_MS whether its thread still runs. The worker answers a ping
 *  ahead of its queue (localDbWorker), so a busy worker (a long export
 *  awaiting storage) keeps answering; one that heard nothing for
 *  LOCAL_DB_UNRESPONSIVE_MS (its thread is stuck, or it ended without an
 *  error event) is replaced. A synchronous step longer than this on a phone
 *  (seconds today) would be ended as hung. */
const LOCAL_DB_PING_MS = 5_000;
const LOCAL_DB_UNRESPONSIVE_MS = 20_000;
let lastHeard = 0;
let lastCheck = 0;
let liveness: ReturnType<typeof setInterval> | null = null;
let nextPing = 1;

function stopLiveness(): void {
  if (liveness !== null) clearInterval(liveness);
  liveness = null;
}

function watchLiveness(): void {
  if (liveness !== null) return;
  lastHeard = lastCheck = Date.now();
  liveness = setInterval(() => {
    if (pending.size === 0 || !worker) { stopLiveness(); return; }
    const now = Date.now();
    // This page's own timers ran late (a hidden tab, a long task on the main
    // thread): an answer may be waiting behind them, so count from now.
    if (now - lastCheck > 2 * LOCAL_DB_PING_MS) lastHeard = now;
    lastCheck = now;
    if (now - lastHeard >= LOCAL_DB_UNRESPONSIVE_MS) {
      resetWorker(new LocalDbError("local_copy_unresponsive", "The local copy is not responding"));
      return;
    }
    worker.postMessage({ ping: nextPing++ } satisfies LocalDbPing);
  }, LOCAL_DB_PING_MS);
}

/** Throw the worker away: every call waiting on it fails now, and the next
 *  call starts a fresh one. The page shows "local copy unavailable" until one
 *  answers. */
function resetWorker(reason: Error): void {
  const dead = worker;
  worker = null;
  dead?.terminate();
  stopLiveness();
  for (const [id, slot] of pending) {
    pending.delete(id);
    clearTimeout(slot.timer);
    slot.reject(reason);
  }
  if (!runsWithoutLocalCopy()) setLocalCopy("restarting");
}

/** Not an answer to a call: the worker reporting on itself. */
export type LocalDbEvent = { event: "snapshot-save"; ok: boolean };
/** The liveness question and its answer (see LOCAL_DB_PING_MS). */
export type LocalDbPing = { ping: number };
export type LocalDbPong = { pong: number };

/** Set once this page is put away for good (`endLocalCopyWithPage`): no worker is started for it again. */
let pageEnded = false;

function getWorker(): Worker {
  if (pageEnded) throw new LocalDbError("local_copy_unresponsive", "This page was put away");
  // The one place sql.js comes from (localDbWorker.ts). A page whose notes the backend on this device keeps never starts it
  // (localCopyState.ts "keptByNode"; guard: src/test/guards/localNodeNoSqlJs.guard.test.ts).
  if (getLocalCopyState() === "keptByNode") throw new LocalDbError("local_copy_unavailable", "This page keeps no copy: the backend on this device does");
  if (!worker) {
    const fresh = new Worker(new URL("./localDbWorker.ts", import.meta.url), { type: "module" });
    worker = fresh;
    fresh.onmessage = (ev: MessageEvent<LocalDbResponse | LocalDbEvent | LocalDbPong>) => {
      if (worker !== fresh) return;
      lastHeard = Date.now();
      const msg = ev.data;
      if ("pong" in msg) { for (const answered of awaitingPong.splice(0)) answered(); return; }
      if (getLocalCopyState() === "restarting") setLocalCopy("ok"); // it answers: the replay worked
      if ("event" in msg) { setLocalCopyUnavailable(!msg.ok); return; }
      const slot = pending.get(msg.id);
      if (!slot) return;
      pending.delete(msg.id);
      clearTimeout(slot.timer);
      if (pending.size === 0) stopLiveness();
      if (msg.ok) slot.resolve(msg.result);
      else {
        slot.reject(msg.code ? new LocalDbError(msg.code, msg.error) : new Error(msg.error));
        // A copy written by a newer build is not this page's to use or change: run from server data and offer the reload.
        if (msg.code === "local_copy_too_new") queueMicrotask(() => { useMemoryOnlyLocalCopy(); noteClientTooOld(); });
      }
    };
    // A worker-level failure (e.g. wasm load) or a message that cannot be read:
    // fail the calls in flight so callers' fallbacks fire instead of hanging,
    // and start over with a new worker on the next call.
    fresh.onerror = (ev) => { if (worker === fresh) resetWorker(new LocalDbError("local_copy_unresponsive", ev.message || "localDb worker error")); };
    fresh.onmessageerror = () => { if (worker === fresh) resetWorker(new LocalDbError("local_copy_unresponsive", "localDb worker message error")); };
  }
  return worker;
}

// A page whose notes the backend on this device keeps has no copy (localCopyState.ts "keptByNode"): what each call answers there
// (done, empty or refused) is lib/localDbKeptByNode.ts, loaded on the first call of such a page, so its table is not in the boot JS.
function call<T>(op: string, args: unknown[] = [], timeoutMs = LOCAL_DB_CALL_TIMEOUT_MS): Promise<T> {
  const state = getLocalCopyState();
  if (state === "keptByNode") return import("./localDbKeptByNode").then((m) => m.keptByNodeAnswer<T>(op));
  if (state === "unresponsive") return Promise.reject(new LocalDbError("local_copy_unresponsive", "The local copy is not responding"));
  if (state === "none") return Promise.reject(new LocalDbError("local_copy_unavailable", "This device has no local copy"));
  return callWorker<T>(op, args, timeoutMs);
}

function callWorker<T>(op: string, args: unknown[], timeoutMs: number): Promise<T> {
  const id = nextId++;
  const req: LocalDbRequest = { id, op, args, storageScope: getAccountStorageScope(), adoptLegacy: adoptsLegacyNativeStore(), ...(isTemporarySession() ? { temporary: true } : {}) };
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => resetWorker(new LocalDbError("local_copy_unresponsive", `localDb ${op} timed out`)), timeoutMs);
    pending.set(id, { resolve: resolve as (v: unknown) => void, reject, timer });
    try { getWorker().postMessage(req); watchLiveness(); }
    catch (error) { pending.delete(id); clearTimeout(timer); reject(error instanceof Error ? error : new Error(String(error))); }
  });
}

const awaitingPong: Array<() => void> = [];

/** Load the worker's code without opening the copy (the first call opens it): resolves once the worker answers a ping,
 *  so the service worker has seen every file the worker is made of. */
export function startLocalDbWorker(): Promise<void> {
  if (getLocalCopyState() === "keptByNode") return Promise.resolve();
  return new Promise((resolve) => {
    awaitingPong.push(resolve);
    getWorker().postMessage({ ping: 0 } satisfies LocalDbPing);
  });
}

/** Take in the queue other tabs and the installed app wrote (see the worker). */
export async function catchUpWithOtherTabs(): Promise<void> {
  await call<void>("catchUpWithOtherTabs");
}

/** Open the local copy. Success also ends "none": a later open may work. */
export async function initLocalDb(): Promise<void> {
  await callWorker<void>("initLocalDb", [], LOCAL_DB_INIT_TIMEOUT_MS);
  setLocalCopy("ok");
}

/** The worker never answered (hung, timed out, crashed): unlike an answer that
 *  says the copy cannot be opened, this says nothing about the copy itself. */
function unanswered(error: unknown): boolean {
  return localDbErrorCode(error) === "local_copy_unresponsive";
}

/** Open the copy for this page (boot). An answer that it cannot be opened
 *  leaves "none" (memory-only). A worker that does not answer is replaced and
 *  asked once more; still nothing, and the page goes on "unresponsive": as
 *  "none" for every call, but the copy on disk is left alone and
 *  reopenStalledLocalCopy (the workspace check, reconnect) tries again.
 *  Bounded: two opens, each ended by the liveness check or its time limit. */
export async function openLocalCopy(): Promise<void> {
  if (getLocalCopyState() === "keptByNode") return;
  for (let attempt = 0; ; attempt++) {
    try { await initLocalDb(); return; }
    catch (error) {
      if (!unanswered(error)) { stopUsingWorker("none"); return; }
      if (attempt >= 1) { stopUsingWorker("unresponsive"); return; }
    }
  }
}

let reopening: Promise<boolean> | null = null;
/** "unresponsive": try a fresh worker once (single-flight). True when the copy
 *  is usable now, whether it was already or the reopen worked; the queue it
 *  holds is then sent by the caller's next flush. Any other state: nothing to do. */
export function reopenStalledLocalCopy(): Promise<boolean> {
  if (getLocalCopyState() !== "unresponsive") return Promise.resolve(!runsWithoutLocalCopy());
  reopening ??= initLocalDb().then(() => true, (error: unknown) => {
    stopUsingWorker(unanswered(error) ? "unresponsive" : "none");
    return false;
  }).finally(() => { reopening = null; });
  return reopening;
}

/** The page goes into the back/forward cache and is opened anew if it comes back (BrowserAppShell): end its worker, as
 *  closing the tab would. WebKit keeps a cached page's IndexedDB transaction open (the whole-copy save that leaving
 *  starts), and the next page then cannot open the copy, so what was typed just before is not sent. Calls fail from here
 *  on: a write that cannot be queued stays in its recovery entry, which the next page takes over. */
export function endLocalCopyWithPage(): void {
  pageEnded = true;
  if (getLocalCopyState() !== "keptByNode") stopUsingWorker("unresponsive");
}

function stopUsingWorker(state: "none" | "unresponsive"): void {
  const dead = worker;
  worker = null;
  dead?.terminate();
  stopLiveness();
  const reason = state === "none"
    ? new LocalDbError("local_copy_unavailable", "This device has no local copy")
    : new LocalDbError("local_copy_unresponsive", "The local copy is not responding");
  for (const [id, slot] of pending) {
    pending.delete(id);
    clearTimeout(slot.timer);
    slot.reject(reason);
  }
  // No worker saves this device's copy from here on, and the copy's own notice says so ("none" or "unresponsive"):
  // the storage-full one would be a second notice about the same copy, with a Retry that has no worker to ask.
  setLocalCopyUnavailable(false);
  setLocalCopy(state);
}

/** The copy could not be opened: run from server data only (see LocalCopyState).
 *  Writes go straight to the server (getPendingWrites() is empty: there is no
 *  queue to be behind), and nothing is kept for offline. */
function useMemoryOnlyLocalCopy(): void {
  stopUsingWorker("none");
}

/** The page's databases are about to be deleted on purpose (lib/browserAppBridge): the worker goes first. Left running,
 *  it would find its stored copy gone and store what it holds again. */
export function endLocalDbBeforeErase(): void {
  if (worker) resetWorker(new LocalDbError("local_copy_unavailable", "The local copy is being erased"));
}

/** Tests: drop the worker and what waits on it (localCopyState has its own reset). */
export function _resetLocalDbForTests(): void {
  worker?.terminate();
  worker = null;
  stopLiveness();
  reopening = null;
  pageEnded = false;
  for (const slot of pending.values()) clearTimeout(slot.timer);
  pending.clear();
}

/** Drop everything this account holds locally for the workspace (access revoked). */
export async function wipeWorkspaceMirror(): Promise<void> {
  await call<void>("wipeWorkspaceMirror");
}

export async function loadBootstrap(): Promise<Bootstrap | null> {
  const stored = await call<(Bootstrap & { queued?: QueuedTaskEdits }) | null>("loadBootstrap");
  return stored && withQueuedTaskEdits<Bootstrap>(stored);
}

/** The cached workspace for the first paint: loadBootstrap without edges,
 *  pointers, tasks, suggestions, graph positions and the notes' attrs maps
 *  (those come back empty). Read them with loadBootstrapRelations and
 *  loadAttributePage, then merge (data/bootRest). */
export async function loadBootstrapList(): Promise<Bootstrap | null> {
  return call<Bootstrap | null>("loadBootstrapList");
}

/** What loadBootstrapList left out besides attrs: the workspace's edges,
 *  pointers, tasks, suggestions and graph positions, in one request. */
export async function loadBootstrapRelations(): Promise<Pick<Bootstrap, "edges" | "pointers" | "tasks" | "suggestions" | "graph_positions">> {
  return withQueuedTaskEdits(await call<Pick<Bootstrap, "edges" | "pointers" | "tasks" | "suggestions" | "graph_positions">>("loadBootstrapRelations"));
}

/** One page of attribute rows (drawings excluded) for the notes' attrs maps:
 *  pass 0, then the previous page's `next`; `next` is null on the last page.
 *  Each page is a separate request, so others run between pages. */
export async function loadAttributePage(after: number, limit: number): Promise<{ rows: Array<{ node_id: string; key: string; value: string }>; next: number | null }> {
  return call("loadAttributePage", [after, limit]);
}

/** Receive remote content while preserving still-pending note text on readable
 * nodes and reconstructing absent notes from durable create input. Revoked
 * cached metadata/relations are removed. Returns the projection the UI must use.
 * Cache persistence is scheduled;
 * this is not a new durable-write acknowledgement. */
/** `answer_stale`: the bootstrap was read before what the copy knows (lib/answerPositions.ts) and was not stored. */
export async function persistBootstrap(data: Bootstrap): Promise<Bootstrap & AnswerRefusal> {
  // No copy: nothing is queued locally, so the server's data is the projection (the page alone judges it).
  if (runsWithoutLocalCopy()) return data;
  return withQueuedTaskEdits<Bootstrap & AnswerRefusal>(await call("persistBootstrap", [data]));
}

/** Offline copy for large workspaces (bodies stay out of the in-memory store).
 *  One page of notes whose body this device has not downloaded, most recently
 *  updated first. Pass "" to start, then the previous page's `next`; `next` is
 *  null on the last page. */
export async function missingBodyIds(cursor: string, limit: number): Promise<{ ids: string[]; next: string | null }> {
  return call<{ ids: string[]; next: string | null }>("missingBodyIds", [cursor, limit]);
}

/** Save downloaded bodies locally; never replaces newer text or queued notes.
 *  Resolves to how many were stored. */
export async function storeDownloadedBodies(bodies: Array<{ id: string; markdown: string }>): Promise<number> {
  return call<number>("storeDownloadedBodies", [bodies]);
}

/** The body this device holds for a note, or null if it was never downloaded. */
export async function getStoredBody(id: string): Promise<string | null> {
  return call<string | null>("getStoredBody", [id]);
}

/** Drop a note's stored body after the server refused it (kept while local edits are queued). */
export async function forgetBody(id: string): Promise<boolean> {
  return call<boolean>("forgetBody", [id]);
}

/** Same pending-text contract as persistBootstrap, including remote deletes. */
/** Apply one sync answer to the local copy, unless it was read before what the copy knows (lib/answerPositions.ts):
 *  then nothing is applied and the result says `stale` (or `serverChanged`, another server identity). */
export async function applySync(delta: SyncDelta): Promise<AppliedSyncDelta> {
  return call<AppliedSyncDelta>("applySync", [delta]);
}

/** Remember an optimistic task edit the server refused until its confirmed row is stored. */
export async function holdRejectedTask(id: string): Promise<void> {
  await call<void>("holdRejectedTask", [id]);
}

/** Notes whose place the server has to be asked about again: a refused write had drawn them elsewhere. Kept with the
 *  copy, so a page opened later asks too. */
export async function holdPlaceRead(id: string): Promise<void> {
  if (runsWithoutLocalCopy()) return;
  await call<void>("holdPlaceRead", [id]);
}
export async function getPlaceReads(): Promise<string[]> {
  if (runsWithoutLocalCopy()) return [];
  return call<string[]>("getPlaceReads");
}
export async function donePlaceRead(id: string): Promise<void> {
  if (runsWithoutLocalCopy()) return;
  await call<void>("donePlaceRead", [id]);
}

/** A write was acknowledged at `position`: the copy's watermark rises (lib/answerPositions.ts). */
export async function raiseWatermark(position: string): Promise<void> {
  await call<void>("raiseWatermark", [position]);
}

/** The page refused an answer the copy had applied: take the cursor back to `to`. */
export async function rewindCursor(to: string): Promise<void> {
  await call<void>("rewindCursor", [to]);
}

/** The server went back: the copy's watermark starts over and a rebuild is owed until a whole bootstrap is stored.
 *  `alreadyOwed`: it was owed before (the person was told then). Throws when the copy could not record it. */
export async function forgetCopyWatermark(): Promise<{ alreadyOwed: boolean }> {
  return call<{ alreadyOwed: boolean }>("forgetCopyWatermark", []);
}

/** An answer the copy refused as read before its watermark (lib/answerPositions.ts), with that watermark. */
export type AnswerRefusal = { answer_stale?: true; answer_watermark?: string | null; answer_server?: string | null };

/** What the copy knows, including a rebuild or individual task reads still owed. */
export type CopyWatermark = { position: string | null; server: string | null; rebuildOwed?: boolean; tasksToRead?: string[] };

export async function getWatermark(): Promise<CopyWatermark> {
  return call<CopyWatermark>("getWatermark", []);
}

/** Receive a freshly authorized single-node read, using the same pending-text
 * projection as bootstrap and sync. Local optimistic writes use upsertNode. */
export async function persistRemoteNode(node: ContentNode, head?: string, serverId?: string): Promise<ContentNode & AnswerRefusal> {
  if (runsWithoutLocalCopy()) return node; // nothing to persist: the server's row is the projection (as persistBootstrap)
  return call<ContentNode & AnswerRefusal>("persistRemoteNode", [node, head, serverId]);
}

// ── Attribute mutation helpers (used by useAppData's offline write-through) ─

export async function upsertAttribute(
  nodeId: string, key: string, value: string, valueType = "text",
  isInheritable = false, source = "ui",
): Promise<void> {
  await call<void>("upsertAttribute", [nodeId, key, value, valueType, isInheritable, source]);
}

export async function removeAttribute(nodeId: string, key: string): Promise<void> {
  await call<void>("removeAttribute", [nodeId, key]);
}

/** Read one mirrored attribute value — offline cold-start fallback for ink
 *  hosts whose primary read is a network GET. Returns null when unmirrored. */
export async function getNodeAttribute(nodeId: string, key: string): Promise<string | null> {
  return call<string | null>("getNodeAttribute", [nodeId, key]);
}

export async function getNodeAttributeRecord(nodeId: string, key: string): Promise<NodeAttribute | null> {
  return call<NodeAttribute | null>("getNodeAttributeRecord", [nodeId, key]);
}

/** Advance ONLY the sync cursor — for deltas whose 500-event window carried
 *  nothing the frontend projects (governance/audit events). */
export async function setLastEventId(id: number | string): Promise<void> {
  await call<void>("setLastEventId", [id]);
}

/** `startingSync`: the read whose value a sync request is sent from (syncEngine.sync). Only that one moves the cursor
 *  back to an older stored copy's, once this tab has taken one in (localDbWorker adoptedCursor). */
export async function getLastEventId(options?: { startingSync?: boolean }): Promise<number> {
  if (runsWithoutLocalCopy()) return 0; // no copy, no cursor
  return call<number>("getLastEventId", options ? [options] : []);
}

/** The membership epoch the client last reconciled to (Step B). The client runs
 *  membership reconciliation ONLY when the server's epoch exceeds this. */
export async function setMembershipEpoch(epoch: number): Promise<void> {
  await call<void>("setMembershipEpoch", [epoch]);
}

export async function getMembershipEpoch(): Promise<number> {
  return call<number>("getMembershipEpoch");
}

/** The caller's spaces as this device last heard them from the server (lib/spaces.ts); null when none are kept
 *  (a new device, or a copy whose MIRROR_SCHEMA_VERSION changed since). Rejects when there is no copy. */
export async function loadSpaces(): Promise<unknown[] | null> {
  return call<unknown[] | null>("loadSpaces");
}

/** Keep the server's list of the caller's spaces in this account's copy. */
export async function storeSpaces(spaces: unknown[]): Promise<void> {
  await call<void>("storeSpaces", [spaces]);
}

/** A list the server last answered, kept in this account's copy under `key` ("views:<kind>:<id>": an owner's saved views,
 *  lib/ownerViews.ts); null when none is kept. Rejects when there is no copy. */
export async function loadKeptList(key: string): Promise<unknown[] | null> {
  return call<unknown[] | null>("loadKeptList", [key]);
}

export async function storeKeptList(key: string, list: unknown[]): Promise<void> {
  await call<void>("storeKeptList", [key, list]);
}

/** Keep a copy of server attribute values of a note this device holds but
 *  lacks those values of (a drawing read on open); existing copies win. */
export async function fillNodeAttributes(nodeId: string, rows: Array<{ key: string; value: string; value_type?: string; is_inheritable?: boolean; source?: string }>): Promise<void> {
  await call<void>("fillNodeAttributes", [nodeId, rows]);
}

/** Keep copies of server attribute values (several notes); existing copies
 *  win, notes this device does not hold are skipped. Resolves to rows kept. */
export async function fillAttributeRows(rows: Array<{ node_id: string; key: string; value: string; value_type?: string; is_inheritable?: boolean; source?: string }>): Promise<number> {
  return call<number>("fillAttributeRows", [rows]);
}

/** The offline drawing download's to-do list: drawings held notes lack, and
 *  copies that differ from the server's and may be replaced. */
export async function planDrawings(index: Array<{ node_id: string; key: string; size: number; hash?: string }>): Promise<{ missing: string[]; stale: Array<{ node_id: string; key: string; localHash: string }> }> {
  return call("planDrawings", [index]);
}

/** Replace stale copies with the server's value, each only while it still has
 *  the planned hash and no attribute write of its note is queued. */
export async function replaceStaleAttributeRows(rows: Array<{ node_id: string; key: string; value: string; value_type?: string; is_inheritable?: boolean; source?: string; expected_hash: string }>): Promise<number> {
  return call<number>("replaceStaleAttributeRows", [rows]);
}

/** Whether a download of every note body ran to the end on this device (and no slim bootstrap has brought rows without text since). */
export async function bodiesDownloaded(): Promise<boolean> {
  return call<boolean>("bodiesDownloaded");
}
export async function markBodiesDownloaded(done: boolean): Promise<void> {
  await call<void>("markBodiesDownloaded", [done]);
}
/** When the mirror last stored a whole bootstrap (ms since epoch), 0 if never. */
export async function getLastFullRefresh(): Promise<number> {
  return call<number>("getLastFullRefresh");
}

/** The COMPLETE local membership set (node ids ∪ task ids) for the CVR /
 *  reconciliation diff — task nodes are in readableNodeIdSet() but live in the
 *  local tasks table, so a nodes-only set mis-diffs them. */
export async function getAllMembershipIds(): Promise<string[]> {
  return call<string[]>("getAllMembershipIds");
}

/** The node ids the client currently holds (its CVR / "known" set). Sent on
 *  sync so the backend can emit deletes for any that LEFT the read set via a
 *  permission change (those carry no node-targeted event — HIGH gap #2). */
export async function getAllNodeIds(): Promise<string[]> {
  return call<string[]>("getAllNodeIds");
}

export async function upsertNode(n: ContentNode): Promise<void> {
  await call<void>("upsertNode", [n]);
}

/** The text of a note the server has taken from this device, put on the stored row (none is made). */
export async function keepSentText(id: string, text: { title?: string; markdown?: string }): Promise<void> {
  if (runsWithoutLocalCopy()) return;
  await call<void>("keepSentText", [id, text]);
}

/** The server answered a save of the note as one it had already taken (`deduped`): the copy keeps its text and reads
 *  the note again once nothing is queued for it (syncEngine.releaseHeldNotes). */
export async function readNoteAgain(id: string): Promise<void> {
  if (runsWithoutLocalCopy()) return;
  await call<void>("readNoteAgain", [id]);
}

export async function removeNode(id: string): Promise<void> {
  await call<void>("removeNode", [id]);
}

export async function upsertEdge(e: NodeEdge): Promise<void> {
  await call<void>("upsertEdge", [e]);
}

export async function removeEdge(id: string): Promise<void> {
  await call<void>("removeEdge", [id]);
}

export async function upsertWorkspace(workspace: Workspace, settings: WorkspaceSettings): Promise<void> {
  await call<void>("upsertWorkspace", [workspace, settings]);
}

export async function upsertTask(t: NodeTask): Promise<void> {
  await call<void>("upsertTask", [t]);
}

export async function removeTask(id: string): Promise<void> {
  await call<void>("removeTask", [id]);
}

// Canvas offline mirror (survives cold reload before the queue drains; canvases
// never travel through /api/sync, so this is fed by the GET /api/canvases[/:id]
// reads + the optimistic canvas writes). `data` optional: omit for a list-row
// meta upsert (keeps any existing layout), pass it to overwrite the layout.
export async function upsertCanvas(c: { id: string; title: string; created_at?: string | null; updated_at?: string | null; data?: CanvasData | null }): Promise<void> {
  await call<void>("upsertCanvas", [c]);
}

export async function removeCanvas(id: string): Promise<void> {
  await call<void>("removeCanvas", [id]);
}

export async function loadCanvases(): Promise<CanvasMeta[]> {
  return call<CanvasMeta[]>("loadCanvases");
}

export async function loadCanvas(id: string): Promise<Canvas | null> {
  return call<Canvas | null>("loadCanvas", [id]);
}

/** Make the mirror hold, for these notes on canvas `canvasId`, exactly the
 *  rows of `present` (a note of `nodeIds` absent from it is off the board).
 *  Resolves once the mirror took it (saved with the next snapshot). */
export async function putCanvasMemberships(canvasId: string, nodeIds: string[], present: CanvasMembership[]): Promise<void> {
  await call<void>("putCanvasMemberships", [canvasId, nodeIds, present]);
}

/** One note's hand-placed global-graph position in the mirror; null removes it. */
export async function putGraphPosition(nodeId: string, position: { x: number; y: number } | null): Promise<void> {
  await call<void>("putGraphPosition", [nodeId, position]);
}

/** `targets`: what the write acts on, recorded when queued; absent on rows
 *  queued by older builds — read them through writeTargets(), never the path. */
/** `handed_at`: when the save was handed over (lib/saveOrder.ts); `made_at`: the row's place in the queue (the worker's
 *  queuedAt). Both absent on rows of an older build. */
export type PendingWrite = { id: number; method: string; path: string; body: string | null; idem_key: string | null; attempts: number; targets?: WriteTarget[]; made_at?: number | null; handed_at?: number | null };
export type RejectedWrite = PendingWrite & { rejection: string };
export type RejectedRequest = Pick<PendingWrite, "method" | "path" | "body"> & { idem_key: string; handed_at?: number };

/** Preserve a directly refused request without ever making it replayable.
 * Resolves after disk commit. Reusing a key requires the exact same request. */
export async function storeRejectedWrite(request: RejectedRequest, reason: string): Promise<RejectedWrite> {
  return call<RejectedWrite>("storeRejectedWrite", [{ ...request, handed_at: request.handed_at ?? handedAt(request.idem_key) }, reason]);
}

export async function addPendingWrite(method: string, path: string, body: string | null, idemKey?: string | null): Promise<void> {
  // The row carries when the page handed the save over (saveOrder.ts), not when the worker got to it.
  await queueing(() => call<void>("addPendingWrite", [method, path, body, idemKey, handedAt(idemKey)]));
}

/** Marked before (a page killed while the row is being stored) and after (a read asked before it answers first). */
async function queueing(store: () => Promise<void>): Promise<void> {
  if (!runsWithoutLocalCopy()) setPref(PREFS.queueWaiting, "1");
  await store();
  setPref(PREFS.queueWaiting, "1");
}

/** Replace the request of the queued, unsent write `idemKey` (or queue it): see the worker's replacePendingWrite. */
export async function replacePendingWrite(method: string, path: string, body: string | null, idemKey: string): Promise<void> {
  await queueing(() => call<void>("replacePendingWrite", [method, path, body, idemKey, handedAt(idemKey)]));
}

export async function getPendingWrites(): Promise<PendingWrite[]> {
  if (runsWithoutLocalCopy()) return [];
  const queue = seenSaves(await call<PendingWrite[]>("getPendingWrites"));
  if (queue?.length) setPref(PREFS.queueWaiting, "1");
  else removePref(PREFS.queueWaiting);
  return queue;
}

export async function getOldestPendingWriteAt(): Promise<string | null> {
  return call<string | null>("getOldestPendingWriteAt");
}

/** Notes whose stored text was queued text kept over a newer server row and that nothing is queued for any more: the
 *  page reads them again (syncEngine.releaseHeldNotes; the worker's noteHeldText). */
export async function heldNotesNowSent(): Promise<string[]> {
  return call<string[]>("heldNotesNowSent");
}

/** `idemKey` (the row's own) finds the row when its id has moved (the worker's rowOf). */
export async function clearPendingWrite(id: number, idemKey?: string | null, replaced: string[] = []): Promise<void> {
  await call<void>("clearPendingWrite", [id, idemKey ?? null, replaced]);
}
/** Take the queued write of a key out so another can be queued under it (lib/data/keptWrites): unlike a sent, replaced or
 *  discarded one it did not end, so another tab's copy of it stands. */
export async function takeBackPendingWrite(idemKey: string): Promise<void> {
  await call<void>("clearPendingWrite", [0, idemKey, [], true]);
}

/** Retain the exact request outside automatic replay. Resolves after the
 * rejected state is durable; on failure the original pending row remains.
 * The request must still match, including across a local backup replacement. */
export async function rejectPendingWrite(write: PendingWrite, reason: string): Promise<RejectedWrite> {
  return call<RejectedWrite>("rejectPendingWrite", [write, reason]);
}

export async function getRejectedWrites(): Promise<RejectedWrite[]> {
  return seenSaves(await call<RejectedWrite[]>("getRejectedWrites"));
}

/** User-requested removal of a rejected local input; no server request.
 * Failed persistence retains the recovery entry. */
export async function dismissRejectedWrite(write: RejectedWrite): Promise<void> {
  return call<void>("dismissRejectedWrite", [write]);
}

export async function bumpPendingWriteAttempt(id: number, idemKey?: string | null): Promise<number> {
  return call<number>("bumpPendingWriteAttempt", [id, idemKey ?? null]);
}

/** `within`: only these notes are searched (narrowed before the row limit, so none of them is crowded out). */
export async function searchNodes(query: string, within?: readonly string[]): Promise<Array<{ id: string; snippet: Snippet | null }>> {
  return snippetsOf(await call<LocalSearchHit[]>("searchNodes", within ? [query, within] : [query]));
}

export async function exportDatabase(): Promise<File> {
  // The worker returns raw bytes (cheap to transfer); wrap them in a File here
  // so the download/import surfaces keep the same return type as before.
  const buf = await call<ArrayBuffer>("exportDatabase");
  return new File([buf], "onden.sqlite3", { type: "application/x-sqlite3" });
}

/** Replace the local snapshot after validation and durable storage. Rejects
 * unrelated/different-workspace backups and keeps the current DB on failure.
 * This does not restore server history, media files or browser preferences. */
export async function importDatabase(data: ArrayBuffer): Promise<void> {
  await call<void>("importDatabase", [data]);
}

// ── Close-path durability barrier ───────────────────────────────────────────
// The persist scheduler debounces the sql.js snapshot by 2s and runs it inside
// the worker. The scheduler's own pagehide/beforeunload flush is dead weight in
// the worker (no `window`), so a tab closed within that 2s window dropped the
// batch permanently. `installUnloadFlush()` wires the MAIN thread's real unload
// signals — pagehide and visibilitychange→hidden (the reliable mobile/bfcache
// hooks) — to a `flushLocalDbSync` RPC, which makes the worker export + write to
// IndexedDB IMMEDIATELY instead of after the debounce. This is the only channel
// on the close path that actually lands on disk. Queued writes and deletes are
// already on disk by then (the worker's journal, lib/localDbJournal), so the
// flush writes the snapshot only when mirror changes are pending.

/** Tell the worker to flush the pending snapshot to IndexedDB right now (cancels
 *  the debounce). Best-effort: it returns a promise but the unload path can't
 *  truly block on the round-trip — firing it the instant the page hides is what
 *  gives the IndexedDB write a chance to commit before teardown. */
export async function flushLocalDbSync(): Promise<void> {
  await call<void>("flushLocalDbSync");
}

/** Start the pending save of the copy now instead of after the debounce, and do not wait for it to reach disk, so
 *  calls made after this one are not held by it (flushLocalDbSync waits, and they wait behind it). */
export async function saveLocalCopyNow(): Promise<void> {
  await call<void>("saveLocalCopyNow");
}

/** Save the local copy again now, after "could not be saved" (storage full).
 *  Rejects while it still fails; success clears the notice by itself. */
export async function retryLocalSnapshotSave(): Promise<void> {
  await call<void>("retrySnapshotSave");
}

let unloadFlushInstalled = false;

/** Wire pagehide / visibilitychange→hidden to flushLocalDbSync. Idempotent (safe
 *  to call from every mount). Returns a disposer that removes the listeners. */
export function installUnloadFlush(): () => void {
  if (typeof window === "undefined" || unloadFlushInstalled) return () => {};
  unloadFlushInstalled = true;
  const flush = () => { void flushLocalDbSync().catch(() => {}); };
  // Both leaving signals relay to the worker's synchronous-intent flush.
  const stop = onPageHide(flush);
  return () => {
    stop();
    unloadFlushInstalled = false;
  };
}

export type { AttributeDelta };

/** What the app receives and applies for one sync: the server's SyncDelta (@onden/contract) with the few fields the app
 *  reads more loosely or through its own types. Everything not overridden here is the server's shape as it is. */
export type SyncDelta = Omit<WireSyncDelta, "last_event_id" | "head_event_id" | "resync_required" | "tags" | "nodes" | "pointers" | "canvas_memberships" | "site_config" | "chrome"> & {
  // PostgreSQL bigint ids arrive over JSON as decimal strings in production.
  last_event_id: number | string;
  /** Where the server's event log ends; a cursor beyond it means the server went back. Absent from an older server. */
  head_event_id?: string;
  /** Fail-closed escape hatch: the server couldn't compute a complete membership diff (the held set exceeded the diff
   *  cap). The client must drop its mirror and re-bootstrap to re-establish a correct baseline. */
  resync_required?: boolean;
  /** Complete currently visible tag catalog; omitted keeps the cached catalog, [] clears it. */
  tags?: Tag[];
  nodes: { upsert: ContentNode[]; delete: string[] };
  /** Sidebar pointers; `replace_for` works like edges. Older servers omit it. */
  pointers?: { upsert: NotePointer[]; delete: string[]; replace_for?: string[] };
  /** `delete`: the explicit removals applySync turns `replace_for` into, so its result carries explicit removals only. */
  canvas_memberships?: { upsert: CanvasMembership[]; delete?: CanvasMembershipKey[]; replace_for?: string[] };
  /** The site config and chrome, the reader's view as the bootstrap ships them; present only after they changed. */
  site_config?: Bootstrap["site_config"];
  chrome?: Bootstrap["chrome"];
};

/** Worker result, never a server permission or wire channel. Apply remote
 * deletes (including dependent cleanup) before these reconstructed own inputs. */
export type AppliedSyncDelta = SyncDelta & {
  pendingCreations?: ContentNode[];
  /** Notes whose server text the delta carried but a queued write of this device kept on top: once that write is
   *  gone, the server's row (the merge of both) is what to show (syncEngine.releaseHeldNotes). */
  heldText?: string[];
  /** The answer was read before what this copy knows (lib/answerPositions.ts): nothing was applied, the cursor did not
   *  move; ask again. `answer_watermark`: the copy's watermark then, counted in `answer_server`. */
  stale?: true;
  answer_watermark?: string | null;
  answer_server?: string | null;
  /** The answer comes from another server identity (another event log): nothing was applied; rebuild from a whole
   *  bootstrap. */
  serverChanged?: true;
};
