// The sync engine (depth audit D6): everything that keeps the on-device copy
// and the store in step with the server — boot (cached paint, slim/full
// bootstrap), refresh, sync() with the membership reconcile, lazy note bodies
// (hydrateNode + the in-memory LRU), scheduling offline downloads, reconnect and
// the user-folder export. It used to live in lib/useAppData; connectivity.ts
// now orders these steps over the window's lifecycle. Callers outside lib/data
// reach it through `dataSync` (sync.ts).
//
// Ordering and fail-closed rules are documented where they are enforced
// below (GAP-249 boot cursor, the membership dirty-latch, slim mode ⑤, the
// display gate). Behaviour is unchanged from useAppData.

import { takeMoveNotes } from "./moveNotes";
import { takeNoteConflictMarks } from "./noteConflictMarks";
import { announceDrawingChangesOf } from "../drawingChanges";
import { applyAnchorsOfDelta, replaceAllAnchors, replaceAllBindings, applyServerFeatures, restoreBlockAnchorsEnabled } from "../blockAnchorStore";
import { onIdle } from "./syncIdle";
import { rememberCopyServer } from "../copyServer";
import { api, nodeNeedsBody, readWithDeadline, noWorkspaceData, type Bootstrap, type ContentNode } from "../api";
import { SLIM_MODE_NODE_THRESHOLD } from "../slimMode";
import { openLocalCopy, reopenStalledLocalCopy, wipeWorkspaceMirror, loadBootstrapList, loadBootstrapRelations, loadAttributePage, persistBootstrap, getStoredBody, applySync, getLastEventId, setLastEventId, getMembershipEpoch, setMembershipEpoch, getAllMembershipIds, getLastFullRefresh, exportDatabase, importDatabase, getPendingWrites, getWatermark, type AppliedSyncDelta, type SyncDelta } from "../localDb";
import { getStoragePref, getStoredDirHandle, requestDirPermission, readDbFromDir, writeDbToDir } from "../fileSystemStorage";
import {
  getAppState, setAppState,
  setData, setOnline, setBootstrapped, setMembershipGated, setAccessRevoked, getNode } from "../appStore";
import { forgetVerifiedAccount } from "../accountStorage";
import { dropKeptPdfs } from "../keptPdfSpace";
import type { AccessRefusal } from "../accessRevoked";
import { canvasList } from "../canvasList";
import { targetIds, targetsEntity, withoutPendingCreates, type TargetedWrite } from "../pendingWriteTargets";
import { noteMembershipEpoch, restoreSpaces } from "./spaceList";
import { bindDomainLifecycle, canvasWriter } from "./domainWriters";
import { isBodyInUse } from "./draftActions";
import { forgetBodyVersions } from "./bodyVersions";
import { sendWrite } from "./onlineWrite";
import { flushPendingWrites, getReplayRejectionRevision, hasPendingWrite, takeInLeftWrites } from "./writeQueue";
import { RECORDS_TYPING } from "./typingDue";
import { withoutTypedRows } from "../typingMarks";
import { refreshPendingCount } from "./syncStatus";
import { setIncomingProblem } from "./incomingStatus";
import { isEmptyDelta, noteJournals, sharedRowsOver, syncDeltaOver, wholeBootstrapOver, type Held } from "./storeOps";
import { pendingFields, whenAnswered } from "./optimisticFields";
import { ASK_AGAIN_AT_MOST } from "../answerPositions";
import { askedNow, forgetWatermark, onServerRestored, holdWrites, pageWouldTake, sameServer, serverWentBack, startWatermarkFrom, syncLoopStarted, syncPassEnded, takeAnswer, type AnswerOutcome, type Asked } from "./writePositions";
import { reconcileMembership, type MembershipDigest, type MembershipPage, type MembershipProjection } from "./membershipReconcile";
import { webCryptoSha256 } from "./membershipDigest";
import { mergeAttributeRows, mergeBootstrapRelations } from "./bootRest";
import { projectBootstrapForPaint, reconcilePersistedBootstrap } from "./bootPaint";
import { isReadTimeout, isServerUnreachable } from "./writeErrors";
import { currentProtocolBlock } from "../protocolGate";
import { bindDeviceStatus } from "./deviceStatus";
import { backendReachable } from "../browserNetwork";
import { runsWithoutLocalCopy } from "../localCopyState";
import { BOOTSTRAP_HEADER_VALUE, decodeBootstrapWire } from "./bootstrapWire";
import { assertBootstrapShape, assertSyncDeltaShape } from "./wireShape";
import { later, readAgain, serverTruth, serverTruthOrTell } from "./serverTruthLoad";
import { heldNotesNowSent } from "../localDb";
import { downloadBodiesForOffline, downloadDrawingsForOffline, invalidateDrawingCoverage } from "./offlineCacheSync";
import { settleStorageStep, storageStep, storageStepFailed, storageStepOwed } from "./storageSteps";
import { hostCan } from "../hostCapabilities";
import { clearModuleState, registerModuleState } from "../moduleState";

// ── User-folder export (fs-access) ───────────────────────────────────────────

let dirHandle: FileSystemDirectoryHandle | null = null;
let syncTimer: ReturnType<typeof setTimeout> | null = null;

export function scheduleUserFolderSync(): void {
  if (!dirHandle) return;
  if (syncTimer) clearTimeout(syncTimer);
  syncTimer = setTimeout(() => {
    if (!dirHandle) return;
    // The folder copy is the person's own file: it gets every drawing, not
    // only those opened here (a lean bootstrap leaves them out).
    // A failure (disk full, the folder moved, its permission taken back) is owed: Settings says the folder's copy is
    // not current until a later write here succeeds (storageSteps.ts "folderCopy").
    const folder = dirHandle;
    void storageStep("folderCopy", async () => {
      // The drawings are a server read, not a storage step: offline, the folder still gets what this device holds.
      await downloadDrawingsForOffline({ force: true }).catch(() => null);
      await writeDbToDir(folder, await exportDatabase());
    });
  }, 2000);
}

// ── Module-level lifecycle actions (stable identities) ───────────────────────

/** The write queue as it was when a bootstrap was requested: what
 *  pruneCanvasMirror needs, with the server's time of the read, to tell a
 *  deleted board from a new one. */
async function canvasListMark(): Promise<{ queued: readonly TargetedWrite[] | null }> {
  return { queued: await getPendingWrites().catch(() => null) };
}

/** The canvas list is the canvas nodes in the store (lib/canvasList, D75).
 *  Once a bootstrap has landed, drop the offline layout of any board that is no
 *  longer one of them, so a board deleted on another device leaves this
 *  device's mirror too (canvasWriter.pruneMirror). Without the queue as it was,
 *  an in-flight create could look deleted: skip. */
function pruneCanvasMirror({ queued }: { queued: readonly TargetedWrite[] | null }, listedAt: string | undefined): void {
  // `listedAt` is the SERVER's time of the read (server_time): a board's
  // created_at is the server's clock, and this device's can be minutes ahead.
  // An older server sends none: leave the mirror as it is.
  if (!queued || !listedAt) return;
  void canvasWriter.pruneMirror(canvasList(getAppState().data.nodes), listedAt, queued).catch(() => null);
}

/** What the server's `features` turn on. Every read that carries them comes through here: the whole bootstrap, and the
 *  `?nodes=none` one, which is all a reopen with a local copy asks for. */
function applyFeatures(features: Bootstrap["features"]): void {
  applyServerFeatures(features);
  // Live editing: the server offers it, and this page can reach a room (not the trial, not a localNode page).
  setAppState({ liveEditingOffered: features?.realtime_collab === true && hostCan("liveEditing") });
}

/** A bootstrap the boot waits on (the slim first paint, or the full one when nothing painted): it gets the read
 *  deadline (readWithDeadline), and running out of it is the offline start, never an endless spinner. The background
 *  full download after a slim paint has none: nothing waits on it. */
const fetchBootstrapForBoot = (path: string) => readWithDeadline((signal) => fetchBootstrap(path, signal));

/** GET a bootstrap in its lean shape (backend services/sync/bootstrap.ts: no
 *  attrs maps, no drawings; the compact encoding is decoded by
 *  bootstrapWire), with each node's attrs map rebuilt from the typed
 *  `attributes` rows. An older server answers in the old shape, used
 *  as it is. */
async function fetchBootstrap(path: string, signal?: AbortSignal): Promise<Bootstrap> {
  const epochAtRequest = await getMembershipEpoch().catch(() => undefined);
  // Its rows reach memory only once it is taken (takeBootstrap); one read before a write this device was told about is
  // downloaded again there.
  const asked = askedNow();
  const data = decodeBootstrapWire(await api<Bootstrap>(path, { headers: { "X-Onden-Bootstrap": BOOTSTRAP_HEADER_VALUE }, signal }));
  assertBootstrapShape(data); // before anything below touches memory or the local copy
  applyFeatures(data.features);
  // New notes may have come with it, without their drawings.
  invalidateDrawingCoverage();
  const bootstrap = data.attrs_omitted === true ? withAttrsFromRows(data) : data;
  if (epochAtRequest !== undefined) membershipEpochAtRequest.set(bootstrap, epochAtRequest);
  bootstrapAsked.set(bootstrap, { path, asked });
  return bootstrap;
}

/** The membership epoch the mirror had reconciled to when each bootstrap was requested. A bootstrap lists
 *  the notes readable at its own moment; if a sync reconciled membership while it downloaded, landing it
 *  puts back a note that was revoked meanwhile, or drops one that was granted. */
const membershipEpochAtRequest = new WeakMap<Bootstrap, number>();

/** A bootstrap that landed needs the readable set checked again: the mirror's
 *  epoch moved while it downloaded (`atRequest` → `now`), unless the payload
 *  itself lists the readable set of that same epoch (`listedAt`, its own
 *  snapshot) — a cold device's first reconcile only caught up to what the
 *  payload already had. Checking again then raised the fail-closed gate a
 *  moment after load, under the person's typing (it ended IME compositions). */
export function bootstrapMembershipStale(atRequest: number | undefined, now: number, listedAt: number | undefined): boolean {
  return atRequest !== undefined && atRequest !== now && listedAt !== now;
}

async function membershipMovedSince(bootstrap: Bootstrap): Promise<boolean> {
  const atRequest = membershipEpochAtRequest.get(bootstrap);
  if (atRequest === undefined) return false;
  const now = await getMembershipEpoch().catch(() => atRequest);
  return bootstrapMembershipStale(atRequest, now, bootstrap.membership_epoch);
}

function withAttrsFromRows(data: Bootstrap): Bootstrap {
  const byNode = new Map<string, Record<string, string>>();
  for (const row of data.attributes ?? []) {
    const attrs = byNode.get(row.node_id);
    if (attrs) attrs[row.key] = row.value; else byNode.set(row.node_id, { [row.key]: row.value });
  }
  return { ...data, nodes: data.nodes.map((node) => ({ ...node, attrs: byNode.get(node.id) ?? {} })) };
}

// A whole bootstrap from the server replaces the store, edges and attrs
// included, so the mirror's rest (loadLocalRest) read before it is stale.
let wholeBootstrapGeneration = 0;
function setWholeBootstrap(data: Bootstrap): void {
  wholeBootstrapGeneration++;
  // With a local copy the queued text is laid over the rows already; a device with none (IndexedDB blocked, a private
  // window) takes a whole bootstrap every pass and has only the store's rule (storeOps.keepUnanswered).
  showServerCopy((prev) => wholeBootstrapOver(prev, data), "whole");
}

/** A server copy into the store through `over` (storeOps: every field whose edit still waits for its answer keeps the
 *  value held), and what it kept read again once that edit has its answer. */
function showServerCopy(over: (prev: Bootstrap) => { state: Bootstrap; held: Held }, coverage: "partial" | "whole" = "partial"): void {
  const { state: data, held } = over(getAppState().data);
  if (coverage === "whole") setAppState({ data, cachedRelationsPending: false, cachedRelationsUnreadable: false });
  else setData(data);
  for (const id of held.notes) readAgainWhenAnswered(id);
  for (const journal of held.rest) readRestWhenAnswered(journal);
}

const ATTRIBUTE_PAGE_ROWS = 10_000;

/** Warm boot, second phase: the edges, tasks, attrs … loadBootstrapList left
 *  out, read from the mirror in separate requests (so sync's requests run
 *  between them) and merged as each arrives (bootRest: the store wins). Skipped
 *  once a whole server bootstrap has replaced the store (that one carries them).
 *  A failed read is retried; if it keeps failing the lists show without their
 *  relations until the next full refresh, and the console says so. */
async function loadLocalRest(generation: number): Promise<void> {
  for (let attempt = 0; attempt < 3; attempt++) {
    if (generation !== wholeBootstrapGeneration) return;
    try {
      const relations = await loadBootstrapRelations();
      if (generation !== wholeBootstrapGeneration) return;
      setAppState(({ data }) => ({ data: mergeBootstrapRelations(data, relations), cachedRelationsPending: false }));
      for (let after = 0; ;) {
        const page = await loadAttributePage(after, ATTRIBUTE_PAGE_ROWS);
        if (generation !== wholeBootstrapGeneration) return;
        setData((prev) => mergeAttributeRows(prev, page.rows));
        if (page.next === null) return;
        after = page.next;
      }
    } catch (error) {
      if (attempt === 2) {
        console.warn("[onden] the cached edges and attributes could not be read", error);
        // Without its relations the list can neither keep waiting nor be taken for empty: say it could not be read.
        if (getAppState().cachedRelationsPending) setAppState({ cachedRelationsPending: false, cachedRelationsUnreadable: true });
      } else await new Promise((resolve) => setTimeout(resolve, 1000 * (attempt + 1)));
    }
  }
}

/** Read the mirror's relations again after they could not be read (the lists' 「再試一次」). */
export function retryLocalRest(): void {
  if (!getAppState().cachedRelationsUnreadable) return;
  setAppState({ cachedRelationsPending: true, cachedRelationsUnreadable: false });
  void loadLocalRest(wholeBootstrapGeneration);
}

/** Where a downloaded bootstrap came from (so a refused one can be downloaded again), and what this device knew when it
 *  was asked for (lib/data/writePositions.ts askedNow). */
const bootstrapAsked = new WeakMap<Bootstrap, { path: string; asked: Asked }>();

/** What a taken bootstrap carries besides the store's rows: the paragraph anchors and link bindings held in memory. */
function showBootstrapExtras(data: Bootstrap): void {
  const carried = data.nodes?.map((n) => n.id);
  replaceAllAnchors(data.note_anchors, carried);
  replaceAllBindings(data.note_link_bindings, carried);
}

/** An answer (a bootstrap, a membership page) could not be taken (lib/data/writePositions.ts takeAnswer). It never lowers
 *  the membership gate: only a finished membership check does. A server that went back is let in by its recovery
 *  (serverTruth.ts serverLostItsWrites, then a bootstrap that is taken and a check that finishes), not by going round the gate. */
class RefusedAnswer extends Error {}

/** The one door for a bootstrap of any kind (whole, slim, ?nodes=none): the local copy stores it and the store takes
 *  it (`toStore`) only if it was read after everything this device knows. One read below what this device knew when it
 *  was asked for means the server went back (lib/data/writePositions.ts serverWentBack): serverLostItsWrites, and this same
 *  bootstrap is that server's state now, taken. One read before an acknowledgement that arrived while it downloaded or
 *  was stored is downloaded again from where it came (fetchBootstrap; not a ?nodes=none refresh, which its next turn
 *  asks again) while new writes wait (holdWrites), so the next is read after them, ASK_AGAIN_AT_MOST times at most. The
 *  callers hold the landing turn or are the cold boot: no queue is sent meanwhile. */
async function takeBootstrap(next: Bootstrap, toStore: (applied: Bootstrap) => void): Promise<Bootstrap> {
  let release: (() => void) | undefined;
  try {
    for (let attempt = 0; ; attempt++) {
      let applied: Bootstrap | undefined;
      const answer = next;
      const from = bootstrapAsked.get(answer);
      // Before the copy is replaced: a restored server does not hold what this device saved after the backup.
      if (answer.former_servers && answer.nodes_omitted !== true && !runsWithoutLocalCopy()) {
        await (await serverTruth()).keepWordsTheRestoreLost(answer);
      }
      const outcome = await takeAnswer({
        // A ?nodes=none refresh is not a whole state: from another identity it is "changed" (the rebuild is owed).
        head: answer.last_event_id, serverId: answer.server_id, wholeState: answer.nodes_omitted !== true,
        asked: from?.asked,
        toCopy: async () => {
          const stored = await persistBootstrap(answer);
          return { value: stored as Bootstrap, stale: stored.answer_stale === true, copy: stored };
        },
        toStore: (stored) => { applied = stored; if (answer.nodes_omitted !== true) showBootstrapExtras(answer); toStore(stored); },
      });
      if (outcome === "taken" && applied) {
        if (answer.nodes_omitted !== true) rememberCopyServer(answer.server_id); // the copy counts in this server now
        return applied;
      }
      // The one path after the server went back (serverTruth.ts serverLostItsWrites): the watermark starts over (taken
      // next turn), the copy owes a rebuild, the person is told once.
      // Membership is checked again from the start after it, behind the gate (reconciledRejectionRevision).
      if (outcome === "lost") { await (await serverTruth()).serverLostItsWrites(); reconciledRejectionRevision = null; continue; }
      if (outcome !== "stale" || !from || attempt >= ASK_AGAIN_AT_MOST) throw new RefusedAnswer(outcome);
      release ??= holdWrites();
      // Under a read deadline (as serverTruth.readServerNode's ask again): new writes wait for it.
      next = await readWithDeadline((signal) => fetchBootstrap(from.path, signal));
    }
  } finally { release?.(); }
}

/** Cold boot: show `next` now, with the queued note text applied from one read
 *  of the queue, then have the worker write the mirror. Resolves with the
 *  worker's projection once it is persisted (a failure rejects, as
 *  persistBootstrap does; the paint stays). The store is reconciled with that
 *  projection only where the queue changed in between (bootPaint). `onPaint`
 *  runs right after the paint.
 *
 *  The queue is read before the worker is asked to write: the worker answers
 *  one request at a time, so a read posted behind the write waited for the
 *  whole write (seconds at 20k notes on a phone) and the paint with it. */
async function paintThenPersist(next: Bootstrap, onPaint: () => void): Promise<Bootstrap> {
  const pending = next.nodes_omitted === true ? [] : await getPendingWrites().then(withoutTypedRows).catch(() => null);
  // Unreadable queue: wait for the worker's own projection rather than show
  // text without the user's pending edits.
  // One the page would not take is not painted: it is downloaded again first.
  if (!pending || !pageWouldTake(next.last_event_id, next.server_id)) { const applied = await takeBootstrap(next, setWholeBootstrap); onPaint(); return applied; }
  // Painted before the copy has it (seconds at 20k notes on a phone).
  const painted = projectBootstrapForPaint(next, pending);
  setWholeBootstrap(painted);
  onPaint();
  // A save acknowledged while this was being stored (seconds at 20k notes): download again rather than fail the boot.
  return takeBootstrap(next, (applied) => setData((prev) => reconcilePersistedBootstrap(prev, painted, applied)));
}

// A bootstrap is downloaded without any lock and can take seconds on a phone,
// while sync() applies newer deltas. Landing it is therefore one step at a
// time and never alongside a sync(): it waits for the sync in flight, sync()
// waits for it, and a bootstrap older than the mirror's cursor rewinds the
// cursor to its own position (the worker) and triggers a sync that replays the
// difference. `bootstrapLanding` is set only while it is actually landing, so
// the two waits cannot meet in a cycle.
let bootstrapLanding: Promise<void> | null = null;
/** The sync() in flight is still waiting for boot's cursor (bootCursorReady): it writes nothing yet, and boot's
 *  own retry download must not wait for it, or each waits for the other. */
let syncWaitingForBoot = false;
let landingTail: Promise<unknown> = Promise.resolve();

/** Persist `next` and swap it into the store. `insideSync`: called by sync()
 *  itself (resync_required), which already is the only writer. */
async function landBootstrap(next: Bootstrap, { insideSync = false } = {}): Promise<Bootstrap> {
  const land = async () => {
    const before = await getLastEventId();
    const applied = await takeBootstrap(next, setWholeBootstrap);
    return { applied, rewound: await getLastEventId() < before, outdatedMembership: await membershipMovedSince(next) };
  };
  if (insideSync) return (await land()).applied; // sync() checks membership itself afterwards
  const turn = landingTail.catch(() => {}).then(async () => {
    while (syncInFlight && !syncWaitingForBoot) await syncInFlight.catch(() => {});
    let release!: () => void;
    bootstrapLanding = new Promise<void>((resolve) => { release = resolve; });
    try { return await land(); }
    finally { bootstrapLanding = null; release(); }
  });
  landingTail = turn;
  const { applied, rewound, outdatedMembership } = await turn;
  // The saved epoch alone would let the replay skip the reconcile: check the readable set once more.
  if (outdatedMembership) reconciledRejectionRevision = null;
  if (rewound || outdatedMembership) void sync();
  return applied;
}

// The browser's 'offline' events so far (wentOffline). A reply to a request
// sent before one of them says nothing about now: landing a moment after the
// event (an idle full bootstrap, measured 2026-10-31) it flipped the app back
// online while the browser was offline. The 'online' event's reconnect is what
// goes online again.
let offlineEvents = 0;

/** Online, because the server answered a request sent when `offlineEvents`
 *  was `since` — unless the browser has gone offline since. */
function answeredOnline(since: number): void {
  if (since === offlineEvents) setOnline(true);
}

export async function refresh(): Promise<void> {
  await refreshWhole({ insideSync: false });
}

/** refresh(), saying whether the whole bootstrap landed. Only a server that
 *  cannot be reached means offline: any other failure (the local copy, a
 *  refusal) leaves the connection state alone and is logged. */
async function refreshWhole(landing: { insideSync: boolean } = { insideSync: false }): Promise<boolean> {
  const since = offlineEvents;
  try {
    // ⑤ scale: a big workspace must refresh SLIM too — a full /api/bootstrap
    // here would re-pull every body into the heap (and, since bodies!=='none'
    // disables the LRU, leave them resident), defeating slim mode on every
    // reconnect / online-transition. Gate on the current node count, which the
    // slim bootstrap itself confirms.
    const big = (getAppState().data?.nodes.length ?? 0) >= SLIM_MODE_NODE_THRESHOLD;
    const mark = await canvasListMark();
    // Read before a write this device was told about: landBootstrap downloads it again (takeBootstrap).
    const next = await landBootstrap(await fetchBootstrap(big ? "/api/bootstrap?bodies=none" : "/api/bootstrap"), landing);
    answeredOnline(since);
    pruneCanvasMirror(mark, next.server_time);
    await canvasWriter.refreshOpenCanvas();
    return true;
  } catch (error) {
    if (getAppState().accessRevoked) return false;
    if (isServerUnreachable(error)) setOnline(false);
    else console.warn("[onden] the refresh failed", error);
    return false;
  } finally {
    setBootstrapped(true);
  }
}

// ── Reopen: deltas, not the whole bootstrap ──────────────────────────────────
//
// A device with a mirror and an event cursor is brought current by the sync
// deltas. It used to re-download the whole bootstrap on every reopen anyway —
// the slim one above 2,000 notes (3 MB at 5k, 10 MB at 20k, on a phone on 4G),
// the full one below — and again after every reconnect. Now the whole
// bootstrap comes at most once a day (FULL_REFRESH_MAX_AGE_MS, timed by the
// mirror's own record of its last snapshot) or when the server asks
// (resync_required); in between, only the ?nodes=none payload: the parts the
// delta does not carry (graph positions, suggestions, recent events, catalog,
// site config, chrome, the actor's flags), plus a full copy of the boards a
// note is on, which the delta otherwise keeps current (D98).

/** The longest a mirror goes without a whole bootstrap. */
export const FULL_REFRESH_MAX_AGE_MS = 24 * 60 * 60 * 1000;

/** True when this mirror has not stored a whole bootstrap in the last day
 *  (or never, or its clock says one is from the future). */
async function fullRefreshDue(): Promise<boolean> {
  let at: number;
  try { at = await getLastFullRefresh(); } catch { return true; }
  const age = Date.now() - at;
  return !(at > 0 && age >= -FULL_REFRESH_MAX_AGE_MS && age < FULL_REFRESH_MAX_AGE_MS);
}

/** The bootstrap fields a ?nodes=none payload refreshes; everything per-node stays as the store has it. The rows this
 *  device may be editing keep what still waits for its answer (storeOps.sharedRowsOver). */
function mergeBootstrapMeta(prev: Bootstrap, meta: Bootstrap): { state: Bootstrap; held: Held } {
  const held: Held = { notes: [], rest: [] };
  const carried = {
    workspace: meta.workspace, site_config: meta.site_config, chrome: meta.chrome, graph_positions: meta.graph_positions,
    ...(meta.tags !== undefined ? { tags: meta.tags } : {}),
  };
  return { state: {
    ...prev, ...carried, suggestions: meta.suggestions, events: meta.events, actor_role: meta.actor_role, actor_is_owner: meta.actor_is_owner, actor_id: meta.actor_id,
    can_review: meta.can_review, timezone: meta.timezone, canvas_memberships: meta.canvas_memberships, ...sharedRowsOver(prev, carried, held.rest),
  }, held };
}

/** Refresh what the sync delta does not carry (?nodes=none). An older server
 *  answers with the whole bootstrap instead (no nodes_omitted): left unused,
 *  as its capped full payload would replace a large mirror. Throws when the
 *  server cannot be reached or does not answer within the read deadline, or with RefusedAnswer when it was read before a write this device knows. */
export async function refreshMeta(): Promise<void> {
  const mark = await canvasListMark();
  const meta = await readWithDeadline((signal) => api<Bootstrap>("/api/bootstrap?nodes=none", { signal }));
  assertBootstrapShape(meta);
  if (meta.nodes_omitted !== true) return;
  applyFeatures(meta.features);
  // Read before a write this device knows: takeBootstrap refuses it (RefusedAnswer, which the callers drop); the next one.
  await takeBootstrap(meta, () => showServerCopy((prev) => mergeBootstrapMeta(prev, meta)));
  pruneCanvasMirror(mark, meta.server_time);
}

/** After a reconnect: the daily whole refresh when due, else the meta one. */
export async function refreshIfStale(): Promise<void> {
  if (await fullRefreshDue()) return refresh();
  await refreshMeta().catch(() => null);
}

/** A reopen's background refresh, once the gate is down: the whole bootstrap
 *  when the daily one is due (slim for a large workspace, which stays slim),
 *  else the meta one. Failures are quiet: the deltas already brought the
 *  mirror current, and the next reopen or reconnect tries again. */
async function refreshOnReopen(big: boolean): Promise<void> {
  if (!await fullRefreshDue()) return refreshMeta();
  if (!big) { await hydrateFullBootstrap(); return; }
  const mark = await canvasListMark();
  const next = await fetchBootstrap("/api/bootstrap?bodies=none");
  await landBootstrap(next);
  pruneCanvasMirror(mark, next.server_time);
}

// Fetch the FULL bootstrap (all node bodies) and swap it into the store,
// then persist the offline cache. Throws on failure so the inline caller's
// try/catch (which decides the no-shell fallback) can react; the deferred
// idle caller wraps it in its own catch (offline mid-idle is benign — the
// slim shell and lazy hydrateNode keep working).
export async function hydrateFullBootstrap(fetchFull: (path: string) => Promise<Bootstrap> = fetchBootstrap): Promise<string | undefined> {
  const since = offlineEvents;
  const next = await fetchFull("/api/bootstrap");
  await landBootstrap(next);
  answeredOnline(since);
  return next.server_time;
}

/** How much note text a slim session keeps in memory (④ LRU), in characters (`markdown.length`, UTF-16 units, so
 *  about 8 MB at two bytes each). By size, not by count: a pasted paper is worth a thousand short notes. The figure
 *  holds a few dozen very long notes (100,000 characters each) or thousands of ordinary ones, so what a phone's tab
 *  spends on opened notes stays small beside the rows of a workspace large enough to be slim. */
export const HYDRATED_BODY_BUDGET = 4_000_000;

// Lazy-body door: swap ONE node's full row (markdown + enriched fields)
// into the store. Used when a slim-bootstrap row is opened in the editor
// before the full payload has landed. Best-effort — a note this device never
// stored stays on the loading guard while offline.
//
// LRU (④): in a slim session every opened note accumulates its full body
// in memory forever — keep it within HYDRATED_BODY_BUDGET. Eviction returns a row to its slim shape
// (markdown "" + body_len kept) so nodeNeedsBody stays TRUE and a re-open
// re-hydrates; it NEVER runs once the full bootstrap landed
// (bodies !== "none"), because a full-mode row carries no body_len and an
// emptied body would read as the real one — the wipe hazard.
/** Notes whose body was put into the store, the one used (read in, or on screen) longest ago first. */
const hydratedLru = new Set<string>();
function touch(id: string): void {
  if (hydratedLru.delete(id)) hydratedLru.add(id);
}

/** How many views show each note's body now (hooks/useShownBodies.ts). */
const shownBodies = new Map<string, number>();
/** Keep these notes' bodies in memory until the returned release is called: they are on screen. */
export function holdBodies(ids: readonly string[]): () => void {
  for (const id of ids) { shownBodies.set(id, (shownBodies.get(id) ?? 0) + 1); touch(id); }
  return () => {
    for (const id of ids) {
      const left = (shownBodies.get(id) ?? 0) - 1;
      if (left > 0) shownBodies.set(id, left);
      else shownBodies.delete(id);
      touch(id);
    }
  };
}
// Notes to read from the server again: serverTruthLoad.ts readAgain.

later.sync = () => void sync();
later.again = () => { markSyncDirty(); void sync(); };
onServerRestored(later.again);
later.readWhenAnswered = (id) => readAgainWhenAnswered(id);

// The store kept a field of the note over a server copy because this device's edit of it had no answer yet
// (storeOps.serverCopyOver): read the note again once it has one, the way a note held behind the queue is.
function readAgainWhenAnswered(id: string): void {
  readAgain.add(id);
  void Promise.all(noteJournals(id).map(whenAnswered)).then(releaseHeldNotes).catch(() => {});
}

// A task, the workspace, a tag in the tag list or a graph position kept over a copy: read again once its edit has its
// answer — the rest of the bootstrap (?nodes=none), a task with the whole one (no read of one task carries a position).
const restWaiting = new Set<string>();
function readRestWhenAnswered(journal: string): void {
  if (restWaiting.has(journal)) return;
  restWaiting.add(journal);
  void whenAnswered(journal).then(() => { restWaiting.delete(journal); return journal.startsWith("task:") ? refresh() : refreshMeta(); }).catch(() => {});
}

async function releaseHeldNotes(): Promise<void> {
  // The copy's own list too (sync_state.held_text: any answer the queued text was kept over, or a single read the copy
  // refused, here or in another tab, before a reload). A copy that cannot answer releases nothing this round.
  const held = await Promise.resolve().then(() => heldNotesNowSent()).catch(() => [] as string[]);
  for (const id of held) readAgain.add(id);
  for (const id of [...readAgain]) {
    if (noteJournals(id).some((journal) => pendingFields(journal).size)) continue;
    if (await hasPendingWrite((write) => targetsEntity(write, "node", id))) continue;
    readAgain.delete(id);
    await hydrateNode(id);
  }
}

export function hydrateNode(id: string): Promise<void> {
  return hydrateInto(id, adoptBody);
}

/** hydrateNode, putting what it reads into the store through `adopt` (hydrateNodes.ts batches it). */
export async function hydrateInto(id: string, adopt: AdoptBody): Promise<void> {
  // Local first: show the body this device already stored (downloaded for
  // offline use or opened before) at once, then confirm with the server. A
  // newer server body replaces it — the editor adopts it while it has no unsaved
  // input (draftActions.applyRemoteNode); otherwise the save merges from the
  // shown text. Offline, the stored body is all there is.
  const before = getNode(id)?.markdown;
  const stored = await getStoredBody(id).catch(() => null);
  if (stored !== null) adopt(id, (row) => nodeNeedsBody(row), { markdown: stored });
  // The server's row, through the one door (serverTruth.ts readNoteFromServer, which also keeps a field with an edit
  // still waiting for its answer: storeOps.serverCopyOver). Not loaded (offline): the stored body stays.
  await (await serverTruthOrTell())?.readNoteFromServer(id, before, stored, adopt);
}

/** Put a body (or a full server row) into the store for one note, keeping the
 *  LRU of in-memory bodies (④). `when` is checked against the CURRENT row inside
 *  the update, so a row that changed since the read is left alone. `slimLength`
 *  turns the row back into a slim one (markdown "" + that body_len). */
export type AdoptBody = (id: string, when: (row: ContentNode) => boolean, fields: Partial<ContentNode>, slimLength?: number) => void;

export type Adoption = { id: string; when: (row: ContentNode) => boolean; fields: Partial<ContentNode>; slimLength?: number };

function adoptBody(id: string, when: (row: ContentNode) => boolean, fields: Partial<ContentNode>, slimLength?: number): void {
  adoptBodies([{ id, when, fields, slimLength }]);
}

/** adoptBody for several answers in one change of the store; answers for one note apply in the order given. */
export function adoptBodies(adoptions: readonly Adoption[]): void {
  if (adoptions.length === 0) return;
  const byId = new Map<string, Adoption[]>();
  for (const a of adoptions) {
    hydratedLru.delete(a.id);
    hydratedLru.add(a.id);
    byId.set(a.id, [...(byId.get(a.id) ?? []), a]);
  }
  setData((prev) => ({
    ...prev,
    nodes: prev.nodes.map((n) => (byId.get(n.id) ?? []).reduce((row, { when, fields, slimLength }) =>
      when(row) ? { ...row, ...fields, body_len: slimLength ?? fields.markdown?.length ?? 0 } : row, n)),
  }));
  keepBodiesWithinBudget(adoptions[adoptions.length - 1]!.id);
}

/** Return the bodies used longest ago to their slim shape until the rest fit HYDRATED_BODY_BUDGET. Sizes are read
 *  from the rows as they are now (a note grows while it is edited). The one rule of what stays whatever the size:
 *  the body just put in, a body on screen (holdBodies), a note with work on it (isBodyInUse), and every row of a
 *  full-mode session (above). */
function keepBodiesWithinBudget(justPut: string): void {
  if (getAppState().data.bodies !== "none") return;
  const sizeOf = (nid: string) => getNode(nid)?.markdown?.length ?? 0;
  let total = 0;
  for (const nid of hydratedLru) total += sizeOf(nid);
  const evict = new Set<string>();
  for (const nid of hydratedLru) {
    if (total <= HYDRATED_BODY_BUDGET) break;
    if (nid === justPut || shownBodies.has(nid) || isBodyInUse(nid) || !sizeOf(nid)) continue;
    total -= sizeOf(nid);
    evict.add(nid);
  }
  if (evict.size === 0) return;
  for (const nid of evict) { hydratedLru.delete(nid); forgetBodyVersions(nid); }
  // body_len is what says "there is a body, not here" (nodeNeedsBody): the length of the one taken out.
  setData((prev) => ({ ...prev, nodes: prev.nodes.map((n) => evict.has(n.id) ? { ...n, markdown: "", body_len: n.markdown?.length } : n) }));
}

// Init, online transitions and SSE share a sync pass. The write queue owns
// its own submission/replay serialization and optional cross-tab Web Lock.
let syncInFlight: Promise<{ ok: boolean }> | null = null;
// GAP-249: a fresh device takes its event cursor from the boot bootstrap. A
// sync started earlier (the SSE stream connects while that bootstrap is still
// loading) would read cursor 0 and replay the whole history, so on a device
// with no cursor yet, sync waits until boot has persisted its bootstrap or
// finished without one.
let bootCursorReady: Promise<void> = Promise.resolve();
// The latest boot() run (never rejects); only __resetSyncEngineForTests waits on it.
let bootInFlight: Promise<void> = Promise.resolve();
let releaseBootCursor: () => void = () => {};

// Membership dirty-latch (membership-and-permission-epoch.md "blind SSE + dirty-
// latch gate"). sync() is single-flight; a membership-change SSE that fires
// WHILE a sync is in flight would otherwise be coalesced into that in-flight
// pass — which reconciles the OLD epoch it captured and then LOWERS the gate,
// fail-open against the just-changed (possibly revoked) membership. The latch
// records "a fresh membership signal arrived mid-flight" so the finally re-runs
// sync() once more (re-raising the gate) to reconcile the NEW epoch.
let syncDirty = false;
// Cold-start safety net: the FIRST membership reconcile of a session runs
// unconditionally (a FULL diff), even if the epoch matches the persisted cursor.
// A cached mirror can be stale in ways the epoch alone won't flag — a bump missed
// while offline, or a row left by a merge bootstrap — so we re-diff once per
// session to delete anything no longer readable. A preserved replay refusal
// also invalidates the local set: a rejected creation produces no server event
// or epoch change, yet its optimistic node must be checked against the server.
// Capture the revision at check START so a later refusal cannot be acknowledged
// by an already-running check that never included that local node.
let reconciledRejectionRevision: number | null = null;
// This session's mirror was empty and a whole server bootstrap has just filled
// it: nothing it holds can be older than the answer the server gave moments ago
// (the bootstrap is read-policy filtered), so the first check need not hide the
// workspace up front. It still runs and raises the gate itself the moment the
// digest says the sets differ (a revocation in between). Consumed by the first
// check; any retry is fail-closed again.
let mirrorFilledThisSession = false;

function hasUncheckedReplayRefusal(): boolean {
  const revision = getReplayRejectionRevision();
  return revision > 0 && revision !== reconciledRejectionRevision;
}

// A membership-reconciliation delta carries ONLY node rows (revoked deletes or
// newly-readable upserts) and must NOT move the event cursor — so it reuses the
// CURRENT last_event_id. (applySync persists last_event_id; passing the current
// value keeps it unchanged while the node rows are applied to the mirror.)
function membershipDelta(lastEventId: number, nodes: SyncDelta["nodes"]): SyncDelta {
  return {
    last_event_id: lastEventId,
    nodes,
    edges: { upsert: [], delete: [] },
    tasks: { upsert: [], delete: [] },
    attributes: { upsert: [], delete: [] },
    workspace: null,
  };
}

/** Ids per membership page (the server's GET /sync/membership cap). */
const MEMBERSHIP_PAGE_LIMIT = 5000;

// The warm boot's digest request is started before the cached copy is read
// (boot), because it needs nothing from it: it asks for the server's readable
// set, not ours. The first reconcile of the session takes it when it answers
// the epoch sync reports; any other case (no answer, other epoch, too old) asks
// again as before. It only ever lets the reconcile skip pages when the sets are
// equal, so an old snapshot can cost a paged diff but never keeps a stale row.
const DIGEST_PREFETCH_MAX_AGE_MS = 30_000;
let digestPrefetch: { at: number; result: Promise<MembershipDigest | null> } | null = null;

function startDigestPrefetch(): void {
  if (!webCryptoSha256() || !backendReachable()) return;
  const result = readWithDeadline(signal => api<MembershipDigest>("/api/sync/membership/digest", { signal })).catch(() => null);
  digestPrefetch = { at: Date.now(), result };
}

/** The prefetched digest if it is the answer for `expected` (once), else null. */
async function takeDigestPrefetch(expected: number): Promise<MembershipDigest | null> {
  const taken = digestPrefetch;
  digestPrefetch = null;
  if (!taken || Date.now() - taken.at > DIGEST_PREFETCH_MAX_AGE_MS) return null;
  const digest = await taken.result;
  return digest && !digest.retry_required && digest.epoch === expected && typeof digest.digest === "string" ? digest : null;
}

// Reconcile on a changed epoch or the first sync of this session. Return the
// event position sync must still scan; sync owns the final display-gate release.
/** One delta, three places it lands: the local copy (worker), the screen's data, and the paragraph anchors held in
 *  memory (a deleted or revoked note's anchors go with it) — only if takeAnswer (lib/data/writePositions.ts) takes it:
 *  an answer read before what this device knows is not applied anywhere. `since`: the cursor its request started at. */
async function applyAndShow(delta: SyncDelta, request: { asked?: Asked; since?: number | string }): Promise<{ outcome: AnswerOutcome; applied?: AppliedSyncDelta }> {
  let applied: AppliedSyncDelta | undefined;
  const outcome = await takeAnswer({
    head: delta.head_event_id, serverId: delta.server_id, asked: request.asked, rewindTo: request.since,
    toCopy: async () => {
      const fromCopy = await applySync(delta);
      return { value: fromCopy, stale: fromCopy.stale === true, changed: fromCopy.serverChanged === true, copy: fromCopy };
    },
    toStore: (fromCopy) => {
      applied = fromCopy;
      applyAnchorsOfDelta(delta);
      showServerCopy((prev) => syncDeltaOver(prev, fromCopy));
      announceDrawingChangesOf(delta);
    },
  });
  return { outcome, applied };
}

async function maybeReconcileMembership(serverEpoch: number | undefined, tasksToRead: string[] | undefined, atRevision: number): Promise<string | undefined> {
  if (serverEpoch === undefined) return;
  // Offline: skip the reconcile entirely. A cold-start reconcile can still be
  // in-flight when the network drops (its /api/sync POST already succeeded);
  // raising the gate here and then failing the membership fetch would strand it
  // up ("Updating permissions…") and block offline capture. There's nothing to
  // reconcile against offline — membership re-checks on reconnect (handleOnline
  // → sync). Pairs with handleOffline lowering any gate already raised. Keyed on
  // backendReachable (the real browser network state; a backend in this browser
  // is always reachable) so it tracks the actual offline transition, not the
  // app's slower `online` flag.
  if (!backendReachable()) return;
  const localEpoch = await getMembershipEpoch();
  const rejectionRevision = getReplayRejectionRevision();
  // Only an EXACT match is "unchanged". A regression (serverEpoch < localEpoch —
  // e.g. the server restored a backup, rewinding the epoch) must NOT be read as
  // "no change": once known[] is retired, the stale local rows would never be
  // re-checked. Both > (advance) and < (regression) trigger a full reconcile —
  // which DELETES revoked rows (unlike a bootstrap merge, which only adds; see
  // localDbPersist). reconcile saves whatever epoch it converged to, even lower.
  // genuinely unchanged AND this session's cold-start full reconcile already ran
  // → skip the expensive path. The first reconcile of a session ALWAYS runs (the
  // cold-start safety net), even on an exact epoch match, to catch offline drift.
  // Never replace a later queued edit with the answer to an earlier refusal.
  const reread = new Set(atRevision === rejectionRevision ? tasksToRead : (await getWatermark()).tasksToRead);
  if (reread.size) for (const write of await getPendingWrites()) {
    for (const id of targetIds(write, "task")) reread.delete(id);
  }
  if (!reread.size && serverEpoch === localEpoch && reconciledRejectionRevision === rejectionRevision) {
    // sync() owns lowering the gate after any required event catch-up.
    return;
  }
  // The first reconcile of a session (cold start, offline drift) and a replay
  // refusal raise the display gate up front (fail-closed): the UI suppresses
  // possibly-restricted content until reconciliation and event catch-up
  // succeed. A plain epoch change raises it only once the digest says our set
  // differs (onSetDiffers) — an equal set needs no lock — and a throw
  // (network / epoch churn) raises it too, so stale content stays hidden.
  const filledThisSession = mirrorFilledThisSession && reconciledRejectionRevision === null && rejectionRevision === 0;
  mirrorFilledThisSession = false;
  const gateFirst = !filledThisSession && (reconciledRejectionRevision === null || reconciledRejectionRevision !== rejectionRevision);
  if (gateFirst) setMembershipGated(true);
  const lastId = await getLastEventId(); // pin the event cursor across the apply
  // A membership page is an answer too: its rows (and the ids it no longer lists) were read at its event_cursor.
  const takeMembership = async (d: SyncDelta) => {
    // Never judged as the server going back (no `asked`): the deltas around the check are.
    const { outcome } = await applyAndShow(d, {});
    if (outcome !== "taken") throw new RefusedAnswer(outcome);
  };
  const applyNodes = async (nodes: SyncDelta["nodes"], head: string | undefined) => {
    await takeMembership({ ...membershipDelta(lastId, nodes), ...(head !== undefined ? { head_event_id: head } : {}) });
  };
  const sha256 = webCryptoSha256();
  let setDiffersSeen = false;
  let result!: Awaited<ReturnType<typeof reconcileMembership>>;
  // A page read before a write this device was told about is asked for again: the check starts over, a few times
  // (each request leaves after the acknowledgement, so the next one is read after it).
  for (let attempt = 0; ; attempt++) try {
    result = await reconcileMembership({
    startEpoch: serverEpoch, reread,
    // (an answer can arrive after the browser went offline: the gate is down for offline work, and the check runs again on reconnect)
    onSetDiffers: () => { setDiffersSeen = true; if (backendReachable()) setMembershipGated(true); },
    // Pages of MEMBERSHIP_PAGE_LIMIT ids (an older server caps them lower),
    // only for the digest's unequal buckets when it names them.
    fetchPage: (cursor, expected, prefixes) =>
      readWithDeadline(signal => api<MembershipPage>(`/api/sync/membership?cursor=${encodeURIComponent(cursor)}&expected_epoch=${expected}`
        + `&limit=${MEMBERSHIP_PAGE_LIMIT}`
        + (prefixes?.length ? `&prefixes=${prefixes.join(",")}` : ""), { signal })),
    // The digest first: a set that matches needs no pages (one request instead
    // of 20 at 20k notes). No Web Crypto (plain-HTTP LAN page): pages only.
    ...(sha256 ? {
      sha256,
      // A server that answers but lacks the endpoint (an older one after a
      // rollback, a self-hosted server behind a newer app: 404/405, or any
      // other refusal) means no digest: page everything, as before. Only an
      // unreachable server fails the check.
      fetchDigest: async (expected: number) =>
        (await takeDigestPrefetch(expected)) ?? readWithDeadline(signal => api<MembershipDigest>(`/api/sync/membership/digest?expected_epoch=${expected}`, { signal }))
          .catch((error: unknown): MembershipDigest => {
            if (isServerUnreachable(error)) throw error;
            return { epoch: expected, event_cursor: "0" };
          }),
    } : {}),
    getLocalKnown: () => getAllMembershipIds(), // node ids ∪ task ids — the complete held set
    // Revoke = node deletes; applySync's node-delete cascades the node's edges /
    // attrs / tasks locally (the audit-#4 cascade), so deletes need only the ids.
    // A create still in the queue is unknown to the server, not revoked: keep its local rows until the POST lands.
    isolateRevoked: async (revoked, version) => {
      const doomed = withoutPendingCreates(revoked, await getPendingWrites());
      if (doomed.length) void dropKeptPdfs(); // which files those notes embed is not asked: every kept PDF goes
      if (doomed.length) await applyNodes({ upsert: [], delete: doomed }, version.event_cursor);
    },
    // Grant = the FULL projection (review #3): nodes + attributes + edges + tasks,
    // each in its proper delta channel so applySync persists every one (a node
    // upsert alone wouldn't write node_attributes / edges / task rows).
    fetchProjection: (ids, expectedEpoch) => readWithDeadline(signal => api<MembershipProjection>(`/api/sync/nodes`, {
      method: "POST", body: JSON.stringify({ ids, expected_epoch: expectedEpoch }), signal,
    })),
    applyProjection: async (res) => {
      const d: SyncDelta = {
        last_event_id: lastId, // pin the event cursor — membership rows don't advance it
        ...(typeof res.event_cursor === "string" ? { head_event_id: res.event_cursor } : {}),
        nodes: { upsert: res.nodes, delete: [] },
        edges: { upsert: res.edges, delete: [] },
        tasks: { upsert: res.tasks, delete: [] },
        ...(res.pointers ? { pointers: { upsert: res.pointers, delete: [] } } : {}),
        attributes: res.attributes,
        ...(res.note_anchors ? { note_anchors: res.note_anchors } : {}),
        ...(res.note_link_bindings ? { note_link_bindings: res.note_link_bindings } : {}),
        ...(res.canvas_memberships ? { canvas_memberships: res.canvas_memberships } : {}),
        ...(res.tags !== undefined ? { tags: res.tags } : {}),
        workspace: null,
      };
      assertSyncDeltaShape(d);
      await takeMembership(d);
    },
    saveEpoch: (epoch) => setMembershipEpoch(epoch),
    });
    break;
  } catch (error) {
    // Late (or another identity, which the next pass rebuilds for): asked again a few times, then the check fails.
    if (error instanceof RefusedAnswer && attempt < ASK_AGAIN_AT_MOST) continue;
    // The browser went offline mid-check: wentOffline() lowered the gate for offline work and the failure is the
    // network's, not a membership change; raising it again would strand it up (the start-of-check guard above is not enough).
    // A server that could not be reached, with nothing known to be unverified (the epoch is the one this device confirmed,
    // the digest has not shown a difference, no replay refusal waits for its check), gives the page its last confirmed copy:
    // the check was only the session's first one, and boot and reconnect already let that copy stand when the server is down.
    // A check that was told something changed (a newer epoch, a differing set, a refused write) stays behind the gate.
    const nothingUnverified = isServerUnreachable(error) && serverEpoch === localEpoch && !setDiffersSeen && !hasUncheckedReplayRefusal();
    if (backendReachable()) setMembershipGated(!nothingUnverified);
    throw error;
  }
  // FAIL-CLOSED: if the epoch kept moving and reconciliation never converged,
  // THROW — do NOT proceed as if membership were current (a revoked node could
  // still be local). We deliberately do NOT fall back to refresh(): a big-
  // workspace slim bootstrap MERGES (it adds rows, never deletes stale ones — see
  // localDbPersist), so refresh() can't remove a now-unreadable local row and is
  // NOT a complete cleanup. Only the reconcile's explicit revoked-delete is.
  // Throwing → sync() returns ok=false → the reconnect/cold-start gate stays
  // offline and retries; never "stale-but-trusted online".
  if (result.status === "restart-exhausted") {
    if (backendReachable()) setMembershipGated(true);
    throw new Error("membership reconciliation exhausted (snapshot churn) — staying gated");
  }
  reconciledRejectionRevision = rejectionRevision;
  return result.eventCursor; // sync must scan intervening events before lifting the gate
}

// Returns { ok } — ok=true means the pass completed AND any needed membership
// reconcile succeeded. The reconnect path gates setOnline on it (fail-closed):
// the broad catch resolves ok=false on ANY failure (network, or a reconcile that
// threw / exhausted) instead of swallowing it and looking successful.
// Called by the membership pipeline (onMembershipChanged) on an SSE membership
// tick. If a sync is in flight, the tick's fresh epoch would be coalesced into
// that stale pass — so latch it, and sync()'s finally re-runs once to reconcile
// the new epoch. (A no-op when no sync is in flight: the immediately-following
// sync() call then runs fresh with the new epoch, no re-run needed.) Kept
// SEPARATE from sync()'s plain single-flight so incidental concurrent sync()
// calls — a timer + a UI trigger overlapping — don't trigger a redundant pass.
export function markSyncDirty(): void {
  if (syncInFlight) syncDirty = true;
}

// A burst of permission changes (one rejected agent chain is several events)
// arrives as a few membership ticks. Each used to run its own gate → reconcile
// → release cycle, so the workspace locked and unlocked repeatedly and any
// keystroke landing in a locked moment was dropped. The gate still rises the
// instant a tick arrives (fail-closed); the reconcile waits until the ticks
// stop for MEMBERSHIP_SETTLE_MS, so a burst is one lock and one release.
const MEMBERSHIP_SETTLE_MS = 300;
let membershipSettle: ReturnType<typeof setTimeout> | null = null;

/** SSE membership tick: gate now, reconcile once the burst has settled. */
export function membershipChanged(): void {
  setMembershipGated(true);
  if (membershipSettle) clearTimeout(membershipSettle);
  membershipSettle = setTimeout(() => {
    membershipSettle = null;
    markSyncDirty();
    void sync();
  }, MEMBERSHIP_SETTLE_MS);
}

/** The live stream (SSE) reopened. Ticks sent while it was down are lost, so
 *  catch up with a sync: it compares the membership epoch and locks the
 *  workspace only when permissions changed meanwhile (or for the session's
 *  first check). A reconnect alone does not lock. On Linux, Chrome drops every
 *  open connection whenever the computer's network interfaces change (a
 *  container starting or stopping, Tailscale updating its routes), so
 *  reconnects are frequent there — locking on each one flashed the screen and
 *  pulled the cursor out of the editor. Content already on screen stays
 *  visible until the sync's epoch check returns. */
export function liveStreamReconnected(): void {
  markSyncDirty();
  void sync();
}

// A change the database announced while a pass was running (lib/data/taskChanges.ts): that pass may have read before the change
// committed, so one more runs after it. Unlike syncDirty it does not touch the membership gate.
let syncBehind = false;

/** The database announced a change that a screen shows (lib/data/taskChanges.ts): pull it now, not after the echo window of
 *  lib/liveInvalidation.ts. A pass already running is followed by one more, since it may have read before the change committed. */
export function syncForChange(): void {
  if (syncInFlight) { syncBehind = true; return; }
  void sync();
}

/** `unreachable`: the pass failed because the server could not be reached
 *  (writeErrors.isServerUnreachable: network error, timeout, 502/503/504),
 *  not because it answered with a refusal or the membership check could not
 *  finish. `heldForUpdate`: the pass never left the page — this page and the
 *  server speak different sync protocols (lib/protocolGate.ts), so nothing was
 *  asked; a reload (page too old) or the server's update (server too old) ends it. */
export type SyncResult = {
  ok: boolean; unreachable?: boolean; heldForUpdate?: boolean;
  /** More events wait than one pass takes; the next pass resumes. Not a failure. */ partial?: boolean;
};

/** The one rule for "the server did not answer" (owner decision 2026-11-15): a pass that failed because the server could
 *  not be reached is offline, never a lock. Boot and reconnect both ask this; only an answer from the server (a refusal,
 *  a membership change, a check that never converged) is fail-closed. A pass the protocol gate held back is the same
 *  case: the server was never asked, and the gate's own rule is that the page then shows its copy. Treating it as a
 *  refusal left a device whose page was older than a just-updated server on 「正在確認工作區資料…」 until the page was
 *  reloaded with the new version (production 2026-11-24, the first open after a deploy that changed the protocol). */
const serverNotReached = (result: SyncResult): boolean => !result.ok && (result.unreachable === true || result.heldForUpdate === true);

/** The workspace check's retry (MembershipGate, by hand or on its back-off): a copy whose worker stopped answering
 *  ("unresponsive") gets a fresh worker first, so the pass runs on the copy and sends what it queued, instead of
 *  downloading the whole workspace again without it. Then one sync pass. */
export async function recheckWorkspace(): Promise<SyncResult> {
  await reopenStalledLocalCopy();
  return sync();
}

/** Offline mode with the cached copy usable: the indicator off and the membership gate down. Membership is re-checked on
 *  the next reconnect (a person removed meanwhile is told then, the copy wiped). */
function stayOffline(reason?: "update"): void {
  setOnline(false, reason);
  setMembershipGated(false);
}

/** Asked again (sync()) since the last delta request left: that request may have read before what the caller saw. */
let askedMeanwhile = false;

export function sync(): Promise<SyncResult> {
  if (syncInFlight) { askedMeanwhile = true; return syncInFlight; }
  const run = (async (): Promise<SyncResult> => {
    const finishWorkspaceCheck = async () => {
      const refusalRevision = getReplayRejectionRevision();
      // Layouts never arrive in /sync. Check after replay/membership, before
      // releasing the view, and do not acknowledge a refusal arriving mid-read.
      // The read waits for the open board's write lane: a board save held for liveness (writePositions.ts) goes first,
      // or the two would wait for each other until the send deadline. The loop's answers are over unless it goes on.
      syncPassEnded();
      await canvasWriter.refreshOpenCanvas();
      if (refusalRevision !== getReplayRejectionRevision()) { syncLoopStarted(); return false; }
      // Another permission change is waiting (a settling burst, or a tick that
      // arrived during this pass): keep the workspace locked for that pass
      // instead of releasing it for a moment and locking it again.
      if (membershipSettle || syncDirty) return true;
      setMembershipGated(false);
      return true;
    };
    try {
      while (bootstrapLanding) await bootstrapLanding;
      syncWaitingForBoot = true;
      try { await bootCursorReady; } finally { syncWaitingForBoot = false; }
      while (bootstrapLanding) await bootstrapLanding;
      // Before the queue goes: which server the copy counts in (lib/copyServer.ts). A copy that cannot say fails below.
      if (!runsWithoutLocalCopy()) rememberCopyServer((await getWatermark().catch(() => null))?.server);
      await flushPendingWrites();
      await releaseHeldNotes();
      if (hasUncheckedReplayRefusal()) setMembershipGated(true);
      // No local copy: no cursor to move and no mirror to apply a delta to, so
      // the whole bootstrap IS the sync (it is read-policy-filtered, so it
      // settles the membership gate too).
      if (runsWithoutLocalCopy()) {
        const ok = await refreshWhole({ insideSync: true });
        if (ok) await finishWorkspaceCheck();
        return { ok };
      }
      // PG bigint ids are decimal strings in the real JSON response. Compare
      // their numeric value: lexical "1000" > "500" is false and used to trap
      // sync on one page until a manual retry advanced the persisted cursor.
      // What the copy knows now (other tabs raise it too), and whether a rebuild is still owed since the server went
      // back (a failed bootstrap, a reload, another tab): owed, it comes first.
      // A copy that cannot say fails the pass. One that counts in another log than this page (the page saw another
      // identity, and the rebuild that followed failed) owes the rebuild too, before its cursor is judged.
      const atRevision = getReplayRejectionRevision();
      const copy = await getWatermark();
      // A refused answer's rewind that failed (storageSteps.ts "copyCursor"): the copy's cursor may be past rows the
      // screen never took, so only a whole read brings them; settled once one is taken.
      const cursorOwed = storageStepOwed("copyCursor");
      if (!startWatermarkFrom(copy) || copy.rebuildOwed || cursorOwed) {
        reconciledRejectionRevision = null;
        if (!await refreshWhole({ insideSync: true })) return { ok: false, unreachable: !getAppState().online };
        if (cursorOwed) settleStorageStep("copyCursor");
      }
      let since: number | string = await getLastEventId({ startingSync: true });
      // Step C: the routine sync no longer sends `known[]`. Revocation/grant is
      // the membership pipeline's job now — the epoch-gated reconcile
      // (maybeReconcileMembership) + the cold-start full reconcile + the
      // membership_changed SSE tick + the on-reconnect handshake, all fail-closed
      // behind the display gate. So `POST /sync` is a pure event-delta pull; the
      // server's known[] diff is retired from the client path (kept only as a
      // legacy capability for GET callers / tests). This drops the per-sync
      // getAllMembershipIds()+payload cost.
      // The latest membership epoch the server reports this pass; after we're
      // caught up on events, reconcile membership iff it advanced.
      let serverMembershipEpoch: number | undefined;
      let requiredEventCursor = 0n;
      // Audit #3: the backend pages 500 events per delta. A window full of
      // events the frontend doesn't project (governance/audit) used to
      // early-return WITHOUT advancing the cursor — the client refetched the
      // same 500 forever and never saw anything newer. Empty deltas now
      // advance the cursor and fast-forward (bounded) to the next batch
      // that actually carries projections.
      syncLoopStarted(); // refusals from here hold the next write (lib/data/writePositions.ts); the queue was sent above
      for (let hop = 0; hop < 20; hop++) {
        // Writes held for liveness wait for this request's answer (lib/data/writePositions.ts).
        const asked = askedNow(since);
        askedMeanwhile = false;
        const delta: SyncDelta = await readWithDeadline(signal => api<SyncDelta>(`/api/sync`, {
          method: "POST",
          body: JSON.stringify({ since }), // Step C: no known[] — membership pipeline owns revocation
          signal,
        }));
        assertSyncDeltaShape(delta); // a bad answer ends the pass here: nothing applied, cursor unmoved
        takeNoteConflictMarks(delta.note_conflicts);
        takeMoveNotes(delta.move_notes);
        if (delta.resync_required) {
          // The server couldn't diff our (too-large) held set. Re-bootstrap to a
          // correct, read-policy-filtered baseline instead of trusting a partial
          // delta. refresh() swaps in the authoritative current readable set.
          const rejectionRevision = getReplayRejectionRevision();
          const ok = await refreshWhole({ insideSync: true });
          // The full read-filtered re-bootstrap IS the authoritative converge, so
          // LOWER the gate — otherwise the workspace stayed stuck on "Updating
          // permissions…" forever (the gate is raised on every reconnect/cache
          // paint and this branch returned without ever lowering it). Only stay
          // gated if the re-bootstrap itself failed (still offline).
          if (ok) {
            reconciledRejectionRevision = rejectionRevision;
            // A concurrent drain can reject new input while refresh is loading.
            // Finish another pass before reporting this projection as current.
            if (rejectionRevision !== getReplayRejectionRevision()) continue;
            if (!await finishWorkspaceCheck()) continue;
          }
          return { ok };
        }
        // The server went back (lib/data/writePositions.ts serverWentBack: read below what this device knew when the
        // request left, our cursor included), or the answer is another server's (another event log, said by an empty
        // delta as well): start over from a whole bootstrap (its cursor goes back in persistBootstrap) and re-check
        // membership from the start. A failed rebuild is still owed on the next pass (the copy's mark).
        const wentBack = serverWentBack(delta.head_event_id, delta.server_id, asked);
        if (wentBack || !sameServer(delta.server_id)) {
          // Another identity: the whole bootstrap's takeAnswer starts the watermark over (a failed one is found again).
          if (wentBack) await (await serverTruth()).serverLostItsWrites(false);
          reconciledRejectionRevision = null;
          if (!await refreshWhole({ insideSync: true })) return { ok: false, unreachable: !getAppState().online };
          since = await getLastEventId();
          continue;
        }
        serverMembershipEpoch = delta.membership_epoch ?? serverMembershipEpoch;
        noteMembershipEpoch(serverMembershipEpoch);
        // A delta read under another membership version than the copy holds is not taken (#3098): it left out what this
        // device could not read then (or showed what it may not read now), and a cursor stored from it would skip the
        // events of that time for the notes it still holds. The copy goes to that version first (the membership check
        // converges and saves it), and the same cursor is asked again, now read under the version the copy holds.
        // So the cursor in the copy was always read under its version. An older server says no version: as before.
        if (delta.membership_epoch !== undefined && delta.membership_epoch !== await getMembershipEpoch()) {
          const checked = await maybeReconcileMembership(serverMembershipEpoch, copy.tasksToRead, atRevision);
          // Offline there is nothing to check against: this pass ends; asking again would only spin to the hop cap.
          if (!backendReachable()) return { ok: false, unreachable: true };
          // No answer while online: another tab brought the shared copy to that version meanwhile.
          if (checked !== undefined && BigInt(checked) > requiredEventCursor) requiredEventCursor = BigInt(checked);
          continue;
        }
        if (isEmptyDelta(delta)) {
          if (BigInt(delta.last_event_id) > BigInt(since)) {
            await setLastEventId(delta.last_event_id);
            since = delta.last_event_id;
            continue; // more batches may follow
          }
          const membershipCursor = await maybeReconcileMembership(serverMembershipEpoch, copy.tasksToRead, atRevision);
          if (membershipCursor !== undefined) requiredEventCursor = BigInt(membershipCursor);
          if (BigInt(since) < requiredEventCursor) continue;
          if (serverMembershipEpoch !== undefined && reconciledRejectionRevision !== getReplayRejectionRevision()) continue;
          if (!await finishWorkspaceCheck()) continue;
          return { ok: true }; // truly caught up (+ membership reconciled if it advanced)
        }
        const taken = await applyAndShow(delta, { asked, since });
        if (taken.outcome === "changed") {
          // The copy holds another server identity (another event log): start over from a whole bootstrap.
          reconciledRejectionRevision = null;
          if (!await refreshWhole({ insideSync: true })) return { ok: false, unreachable: !getAppState().online };
          since = await getLastEventId();
          continue;
        }
        // Read before something this device knows: nothing applied, the cursor stays; ask again (a request sent now
        // is read after it). After a few in a row the next write waits for one answer (lib/data/writePositions.ts).
        if (taken.outcome === "stale") continue;
        const applied = taken.applied!;
        for (const id of applied.heldText ?? []) readAgain.add(id);
        // HIGH gap: a NON-empty batch used to RETURN here — so a long offline
        // gap or >500 events spanning multiple 500-event batches left the client
        // half-synced until the next sync trigger. Advance the cursor and keep
        // pulling within this pass until caught up (empty delta returns above),
        // bounded by the hop cap (20×500 = 10k events/pass; more continues on
        // the next sync). `known` is fixed for the pass (revocation diffs once).
        // Read up to the server's head, and nobody asked since: asking again would only answer "nothing".
        if (BigInt(delta.last_event_id) > BigInt(since)) {
          await setLastEventId(delta.last_event_id);
          since = delta.last_event_id;
          if (askedMeanwhile || delta.head_event_id === undefined || BigInt(since) < BigInt(delta.head_event_id)) continue;
        }
        const membershipCursor = await maybeReconcileMembership(serverMembershipEpoch, copy.tasksToRead, atRevision);
        if (membershipCursor !== undefined) requiredEventCursor = BigInt(membershipCursor);
        if (BigInt(since) < requiredEventCursor) continue;
        if (serverMembershipEpoch !== undefined && reconciledRejectionRevision !== getReplayRejectionRevision()) continue;
        if (!await finishWorkspaceCheck()) continue;
        return { ok: true }; // caught up, or the cursor didn't advance (no tight loop)
      }
      // Hop cap hit (>10k events this pass): NOT caught up, so membership was NOT
      // reconciled this pass → report ok=false so the reconnect gate stays offline
      // (fail-closed) until a later pass catches up + reconciles. Event progress
      // was still persisted (cursor advanced each hop), so the next pass resumes.
      return { ok: false, partial: true };
    } catch (error) {
      // A concurrent drain may have refused input while a remote read failed.
      // Keep unverified optimistic rows hidden until a later successful check.
      if (hasUncheckedReplayRefusal()) setMembershipGated(true);
      // Any failure — network, or a reconcile that threw/exhausted. Resolve
      // ok=false (do NOT swallow-and-look-successful): the reconnect path keeps
      // the client offline rather than flipping online on unresolved membership.
      // A fetch failure, a deadline or a gateway 502/503/504 (a deploy) means
      // the server was not reached — boot treats that as offline. Any other
      // answer, or a reconcile that could not finish, was reached.
      // The local edition never shows the gate (lib/hostCapabilities.ts), so this line is the one trace a check that
      // cannot finish leaves there (owner report 2026-11-23: its cause is still unknown).
      if (!hostCan("membershipCheck")) console.warn("[onden] the workspace check did not finish", error instanceof Error ? error.name : typeof error, error);
      const unreachable = isServerUnreachable(error);
      return { ok: false, unreachable };
    }
  })().then((pass): SyncResult => {
    // Whichever step stopped it: while the gate holds, no sync request leaves the page (lib/api.ts).
    const result = !pass.ok && currentProtocolBlock() !== null ? { ...pass, heldForUpdate: true } : pass;
    // The sync status says when the server's newer content is not arriving (it still reads "connected").
    if (!result.partial) setIncomingProblem(result.ok ? null : result.unreachable ? "unreachable" : "refused");
    return result;
  }).finally(() => {
    syncInFlight = null;
    syncPassEnded(); // writes held for liveness go (lib/data/writePositions.ts)
    // Asked while the pass was past its last request (the closing checks): one more pass reads for that caller.
    if (askedMeanwhile) { askedMeanwhile = false; syncBehind = true; }
    if (syncDirty) {
      // A membership signal arrived mid-flight. Re-raise the gate (the in-flight
      // pass may have lowered it against the stale epoch) and re-run sync() to
      // reconcile the NEW epoch — self-terminating: the re-run only re-latches if
      // yet another signal arrives during it.
      syncDirty = false;
      syncBehind = false;
      setMembershipGated(true);
      void sync();
    } else if (syncBehind) {
      syncBehind = false;
      void sync();
    }
  });
  syncInFlight = run;
  return run;
}

export async function generatePreview(): Promise<void> {
  if (!getAppState().online) return;
  await sendWrite("POST", "/api/preview");
  await refresh();
}

// ── The mutation layer, bound once against live store getters ───────────────

bindDomainLifecycle({ scheduleUserFolderSync, refresh });


// ── Lifecycle steps connectivity.ts orders ───────────────────────────────────

/** First load of the workspace: the cached copy (gated until membership is
 *  checked), the user folder when this browser has none, then the slim or
 *  full bootstrap and the first sync. `endedOffline`: boot finished without
 *  reaching the server, so the next offline→online flip must refresh. */
export function boot(): Promise<{ endedOffline: boolean }> {
  const run = runBoot();
  bootInFlight = run.then(() => {}, () => {});
  return run;
}

async function runBoot(): Promise<{ endedOffline: boolean }> {
  let endedOffline = false;
  let stoppedForUpdate = false;
  const since = offlineEvents;
  // A second boot (the host was swapped or re-attached) must not strand a
  // sync() still waiting on the first one's promise.
  releaseBootCursor();
  bootCursorReady = new Promise((resolve) => { releaseBootCursor = resolve; });
  bindDeviceStatus();
  // No local copy (IndexedDB blocked, snapshot unreadable): the server's data
  // is still shown and saved to; only the offline copy is missing, and the
  // page says so (useMemoryOnlyLocalCopy). A worker that does not answer is
  // not "no copy": openLocalCopy replaces it once, then goes on "unresponsive"
  // (the copy on disk untouched, reopened by the workspace check and reconnect).
  await openLocalCopy();
  // The spaces this device last heard, before anything paints or starts today's note: an offline start knows the
  // personal space too (lib/spaces.ts). The server's list replaces it when it answers.
  await restoreSpaces();
  // The watermark survives a reload with the copy (lib/answerPositions.ts); the page starts from it.
  startWatermarkFrom(await getWatermark().catch(() => ({})));
  // Only a device without a cursor needs the bootstrap's. One that already
  // synced keeps syncing in parallel with the boot (a warm reload's
  // membership check then overlaps the slim bootstrap, as before).
  const hasCursor = await getLastEventId().catch(() => 0) > 0;
  if (hasCursor) { releaseBootCursor(); startDigestPrefetch(); }
  void refreshPendingCount(); // seed the sync-status chip from the local queue

  // The browser snapshot owns acknowledged local writes. Folder export is
  // delayed and can fail: it must not replace a newer snapshot or undo an
  // explicit backup restore on the next startup. Import a folder only when
  // this browser has no workspace yet. A read that FAILED is not "no
  // workspace": the snapshot and its queue may be intact behind a timeout, and
  // the import replaces both.
  let localUnreadable = false;
  // What the previous page left unqueued goes into the queue first, so the first paint lays it over the copy.
  await takeInLeftWrites();
  let local = await loadBootstrapList().catch(() => { localUnreadable = true; return null; });

  // Load from user's folder if File System Access API is configured
  if (getStoragePref() === "fs-access") {
    const handle = await getStoredDirHandle().catch(() => null);
    if (handle) {
      const granted = await requestDirPermission(handle).catch(() => false);
      if (granted) {
        let usableFolder = true;
        if (!local && !localUnreadable) {
          const buffer = await readDbFromDir(handle).catch(() => { usableFolder = false; return null; });
          if (buffer) {
            await importDatabase(buffer).catch(() => { usableFolder = false; });
            local = await loadBootstrapList().catch(() => null);
          }
        }
        if (usableFolder) dirHandle = handle;
        else storageStepFailed("folderCopy", new Error("The folder's copy could not be read"));
      } else storageStepFailed("folderCopy", new Error("No permission to write to the folder"));
    } else storageStepFailed("folderCopy", new Error("The folder is no longer known"));
  }
  // Cold-start GATE-FIRST (fail-closed): if we're painting from a CACHED
  // mirror, raise the gate BEFORE the paint so possibly-stale/revoked content
  // never shows un-reconciled — even for a flash. The forced cold-start
  // reconcile (awaited sync below) lowers it on success; the offline catch
  // lowers it (cached-but-offline is the accepted offline-first limitation).
  // A fresh load (no cache) fetches read-filtered data directly — no gate.
  let startLocalRest = () => {};
  if (local) {
    setMembershipGated(true);
    const { note_anchors: heldAnchors, note_link_bindings: heldBindings, ...held } = local;
    replaceAllAnchors(heldAnchors);
    replaceAllBindings(heldBindings);
    restoreBlockAnchorsEnabled();
    const generation = ++wholeBootstrapGeneration;
    setAppState({ data: held, bootstrapped: true, cachedRelationsPending: true, cachedRelationsUnreadable: false });
    // The list is up; the edges, tasks and attrs follow when the thread is idle.
    // A reopen waits for the check: each merge re-renders the whole store (half
    // a second at 20k notes on a phone) behind a gate nobody can see through,
    // and ran in the middle of the check's own steps.
    let started = false;
    startLocalRest = () => { if (!started) { started = true; onIdle(() => { void loadLocalRest(generation); }); } };
    if (!hasCursor) startLocalRest();
  }
  let slimLanded = false;
  let bootServerTime: string | undefined;
  // ⑤ scale: at/above SLIM_MODE_NODE_THRESHOLD nodes the session STAYS slim
  // — pulling every body into the heap (the full bootstrap) plus the LRU
  // self-disabling once bodies!=='none' meant 10k bodies resident forever.
  // Staying slim keeps the LRU evicting; bodies hydrate on open.
  let stayslim = false;
  const mark = await canvasListMark();
  try {
    // Cold start (no local cache): paint from the slim bootstrap first —
    // payload is a fraction of the full one, so the shell is interactive
    // while bodies stream in behind. Selected-node bodies hydrate on
    // demand via hydrateNode (the editor guards on nodeNeedsBody).
    // A cached payload of N≥threshold nodes tells us this is a big
    // workspace even before any network call — refresh it slim, not full,
    // so the reload of a large workspace never re-pulls every body either.
    const localBig = !!local && local.nodes.length >= SLIM_MODE_NODE_THRESHOLD;
    // Reopen: a mirror with an event cursor (refreshOnReopen above).
    const reopen = !!local && hasCursor;
    if (!reopen && (!local || localBig)) {
      try {
        const slim = await fetchBootstrapForBoot("/api/bootstrap?bodies=none");
        await paintThenPersist(slim, () => { answeredOnline(since); setBootstrapped(true); });
        slimLanded = true;
        mirrorFilledThisSession = !local;
        bootServerTime = slim.server_time;
        // Decide from the slim payload's own node count — no extra roundtrip.
        stayslim = slim.nodes.length >= SLIM_MODE_NODE_THRESHOLD;
      } catch (error) {
        // A cached big workspace that cannot reach the server is an offline
        // cold start: the outer catch keeps the cache painted, stays
        // offline and lowers the gate. Treating it as a live slim session
        // flipped online and left "Checking your workspace…" up (GAP-20).
        // A slim read that ran out of time is not retried as the much larger full one: a slow but healthy
        // connection would only wait another deadline for it. It is the same offline start.
        if (localBig || isReadTimeout(error)) throw error;
        // No cache: fall through to the full fetch below.
      }
    }
    if (reopen) {
      // Warm reload of a workspace this device already holds: the cached copy
      // is painted and sync's event deltas bring it current, so the gate needs
      // only sync's membership check — not the full bootstrap, which carries
      // every body and drawing (9.9 MB on the production workspace, about 7 s
      // of 「正在確認工作區資料…」 on every reload, 2026-10-18). Nor, for a
      // large workspace, the slim one (10 MB at 20k notes). The mirror's
      // background refresh runs on idle after the gate is down, the whole
      // bootstrap at most daily (refreshOnReopen).
      answeredOnline(since);
      const checked = await sync();
      startLocalRest();
      // Could not reach the server: the same offline cold start as a failed
      // bootstrap (catch below — cached copy usable, gate lowered). Reached
      // but not confirmed (a refusal, membership churn): stay online behind
      // the gate, which MembershipGate keeps retrying (fail-closed).
      if (serverNotReached(checked)) {
        stoppedForUpdate = !!checked.heldForUpdate && !checked.unreachable;
        throw new Error("boot sync could not run");
      }
      // A large workspace stays slim (its painted copy is): the offline body
      // download starts once the check is through. Started before it, its
      // requests to the mirror worker (one at a time) queued ahead of the
      // check's own and held the gate up for seconds at 20k notes.
      // A small workspace too: a first load that was left before its full download landed stored titles only, and the
      // daily gate (refreshOnReopen) would not fetch the bodies for a day. With nothing missing this is one query.
      void downloadBodiesForOffline();
      const reset = engineResets;
      onIdle(() => { if (reset === engineResets) void refreshOnReopen(localBig).catch(() => null).then(() => downloadDrawingsForOffline()); });
    } else if (stayslim) {
      // ⑤ scale: big workspace — SKIP the full-body fetch entirely. Pulling
      // every body into the heap (and the LRU self-disabling once
      // bodies!=='none') meant 10k bodies stayed resident forever; staying
      // slim keeps the LRU evicting and bodies hydrate on open. Persist the
      // slim payload so a reload re-paints from cache, then sync + canvases.
      answeredOnline(since);
      pruneCanvasMirror(mark, bootServerTime);
      // AWAIT (not fire-and-forget): the first sync runs the cold-start FULL
      // reconcile (first check / replay-refusal revision) which DELETES anything no longer
      // readable from the cached mirror — so the boot doesn't leave revoked
      // rows live. (The pre-reconcile render-suppression display gate is Step D.)
      releaseBootCursor();
      // The offline download follows the boot sync, not runs beside it: its
      // requests to the mirror worker (one at a time) queued ahead of the
      // sync's own and held the first check up. Bodies come from the server's
      // current read set, and one for a row the reconcile removed matches
      // nothing locally.
      await sync();
      void downloadBodiesForOffline();
      onIdle(() => { void downloadDrawingsForOffline(); });
    } else {
      // The full hydration replaces the slim rows (all bodies in memory) and
      // persists the offline cache. When the slim paint landed it must NOT
      // run inline — doing so within the same tick clobbers the slim payload
      // and throws away the latency win the slim mode exists for. Defer it
      // to idle: the shell stays slim and interactive, on-open hydrateNode
      // covers body availability in the meantime, and the heavy payload only
      // lands once the main thread is quiet. When nothing painted (no local
      // cache AND slim failed) we still hydrate inline — there's no usable
      // shell to keep slim, so fetch the bodies now.
      // The offline drawing download follows, in the same idle slot.
      const reset = engineResets;
      if (slimLanded) onIdle(() => { if (reset === engineResets) void hydrateFullBootstrap().catch(() => null).then(() => downloadDrawingsForOffline()); });
      else { bootServerTime = await hydrateFullBootstrap(fetchBootstrapForBoot); mirrorFilledThisSession = !local; }
      pruneCanvasMirror(mark, bootServerTime);
      // AWAIT: complete the cold-start full reconcile during boot (see above).
      releaseBootCursor();
      await sync();
      if (!slimLanded) onIdle(() => { void downloadDrawingsForOffline(); });
    }
  } catch {
    if (getAppState().accessRevoked) return { endedOffline }; // removed, not offline (lib/accessRevoked.ts)
    // Offline cold start: we couldn't reconcile, so lower the gate-first GATE
    // and show the cached mirror. This is the accepted offline-first limit —
    // membership is re-checked (and revoked rows deleted) on reconnect.
    stayOffline(stoppedForUpdate && since === offlineEvents ? "update" : undefined);
    // The store is left as it is: whatever landed (the copy, the slim paint, or a
    // whole bootstrap a refresh() brought while this download hung) stays, and
    // with nothing landed it still holds "no workspace" (noWorkspaceData, the
    // store's initial state).
    // The canvas list survives an offline cold start with the cached nodes:
    // a canvas is one of them (lib/canvasList).
    // Boot finished WITHOUT going online (offline cold start): init never
    // hydrated, so release ownership of the first online flip — the next
    // offline→online transition must do the full refresh to pull the data
    // we couldn't fetch now.
    if (!getAppState().online) endedOffline = true;
  } finally {
    startLocalRest(); // a boot that ended before its check still shows the cached relations
    releaseBootCursor();
    setBootstrapped(true);
  }
  return { endedOffline };
}

/** Tests: resolves once the boot and the sync pass running now have ended
 *  (a pass re-runs itself at most once per latched signal, so it follows
 *  those too). Requests the caller's mocks hold open are not settled here. */
export async function __idleSyncEngineForTests(): Promise<void> {
  await bootInFlight;
  while (syncInFlight) await syncInFlight.catch(() => null);
}

/** Tests: end what a finished test left running, then forget every timer,
 *  latch and memo this module keeps between calls — a boot started by one
 *  test would otherwise reach the next test's mocks. */
/** Tests: a boot's background downloads (onIdle: the full bootstrap after a slim paint, a reopen's refresh) wait for the
 *  next idle slice; one left from an earlier test would run inside the next one (a whole bootstrap with that test's
 *  mocks; #1794, public CI run 44562260993). Counted here so it does not. */
let engineResets = 0;

// Production never empties the engine's timers and chains (the page reloads for a new account); a test starts from nothing.
registerModuleState({ name: "syncEngine", scope: "page", clear: () => __resetSyncEngineForTests() });

export async function __resetSyncEngineForTests(): Promise<void> {
  await __idleSyncEngineForTests();
  engineResets++;
  wholeBootstrapGeneration++;
  forgetWatermark(); // the page's watermark is module state too (lib/data/writePositions.ts)
  syncPassEnded();
  if (membershipSettle) clearTimeout(membershipSettle);
  membershipSettle = null;
  if (syncTimer) clearTimeout(syncTimer);
  syncTimer = null;
  dirHandle = null;
  syncDirty = false;
  syncBehind = false;
  askedMeanwhile = false;
  reconciledRejectionRevision = null;
  mirrorFilledThisSession = false;
  digestPrefetch = null;
  restWaiting.clear();
  hydratedLru.clear();
  releaseBootCursor();
  bootCursorReady = Promise.resolve();
  readAgain.clear();
  later.forgetRounds?.(); // and the syncs a refused read asked for later (serverTruth.ts)
}

/** The browser is back online. Drain the queue while still marked offline,
 *  then go online and sync. Resolves false when the server could not be
 *  reached or membership not confirmed: the workspace is back offline — gated
 *  while the browser is online (only the server is down), not gated when the
 *  browser itself went offline meanwhile — and the caller schedules the next
 *  attempt (the browser will not fire 'online' again when only the server
 *  was down). */
export async function reconnect(): Promise<boolean> {
  // Whether the server is there at all, before anything locks: on a network that never answers (Wi-Fi off with a VPN
  // still up, so the browser says online) each attempt raised the gate, waited out the read deadline and lowered it
  // again, and connectivity.ts tried again 5 s later — 「正在確認工作區資料…」 over the usable copy every ~20 s
  // (2026-12-06, on a tablet). One light read under the read deadline first; not answered: still offline, the same
  // outcome as a pass that could not reach it.
  // Any answer, a refusal included, counts; no network, only a gateway (isServerUnreachable) or no answer in time does not.
  const answers = await readWithDeadline((signal) => api("/api/me", { signal })).then(() => true, (error: unknown) => !isServerUnreachable(error));
  // Up to a whole deadline later: another request may have been told the account was removed (the notice has replaced the app,
  // which is not "offline"), or have brought the page online, and then this old question says nothing about now.
  if (getAppState().accessRevoked) return false;
  if (!answers) return getAppState().online || stayedOffline({ ok: false, unreachable: true });
  // We just left offline mode, where the gate is deliberately lowered so
  // cached work remains usable. Until reconnect sync proves membership is
  // current, that cache may contain rows revoked while we were away.
  setMembershipGated(true);
  // A copy whose worker stopped answering is opened again first, so the queue it holds on disk is part of the drain
  // below (memory-only, the queue reads as empty).
  await reopenStalledLocalCopy();
  // Drain the offline queue BEFORE flipping `online` true. While it drains,
  // online stays false so (audit #1) a fresh ink/edit still QUEUES — appended
  // after the draining writes (pending_writes is ORDER BY id ASC), never
  // direct-sent to race-then-be-overwritten by an older queued write; and
  // (audit #2) component GETs fail → they read the local mirror (which holds
  // the offline strokes) instead of loading stale server state that's about
  // to be overwritten by the drain. flushPendingWrites uses api() directly,
  // not the online flag, so it works here. Only once the server is caught up
  // do we go online and pull deltas.
  await flushPendingWrites();
  // The drain was answered "removed from the workspace" (lib/accessRevoked.ts): the notice has replaced the app; do not flip online or sync.
  if (getAppState().accessRevoked) return false;
  // With the fail-closed display gate already raised, setOnline(true) FIRST:
  // the online-flip rule in connectivity.ts keys off the false→true flip
  // to run a full read-policy-filtered refresh(), and sync() (next) runs the
  // membership reconcile that DELETES anything revoked while we were offline.
  // Flipping online does NOT itself reveal restricted content because Step D
  // suppresses the workspace until sync/reconcile lowers the gate. Gating the
  // flip on sync() is the WRONG lever (it'd also suppress the transition
  // refresh and gives false fail-closed).
  setOnline(true);
  const res = await sync();
  if (res.ok) {
    // Back online: check the drawing copies again (one may have missed a change).
    invalidateDrawingCoverage();
    onIdle(() => { void downloadBodiesForOffline().then(() => downloadDrawingsForOffline()); });
    return true;
  }
  // sync() did NOT confirm. Revert the online flip so writes QUEUE rather than direct-send into a dead server.
  // Removed from the workspace while this ran (lib/accessRevoked.ts): the server answered and refused on purpose, which is
  // not "offline"; forgetWorkspace already lowered the gate and the notice replaces the app. connectivity.ts asks no more.
  if (getAppState().accessRevoked) return false;
  return stayedOffline(res);
}

/** A reconnect that did not confirm. The server could not be reached (boot's rule, serverNotReached): offline, the cached
 *  copy readable and writable (writes queue), the gate down; connectivity.ts asks again after its back-off. Only with a copy
 *  on this device: without one there is nothing to show, and a device that never verified this account stays behind the gate.
 *  The server DID answer but the check did not confirm (a refusal, a membership that kept changing): fail-closed, the gate
 *  stays up while the browser is online. When the browser itself went offline during this sync, wentOffline() already lowered
 *  it (cached work stays usable; membership re-checks on the next reconnect). */
function stayedOffline(res: SyncResult): false {
  const reason = res.heldForUpdate && !res.unreachable && backendReachable() ? "update" : undefined;
  if (serverNotReached(res) && !runsWithoutLocalCopy()) stayOffline(reason);
  else { setMembershipGated(backendReachable()); setOnline(false, reason); }
  return false;
}

/** The browser went offline: flip the indicator at once (P0-4) and LOWER the
 *  membership gate. If we drop network mid-cold-start-reconcile, the reconcile
 *  throws, sync() resolves ok=false, and the gate raised by
 *  maybeReconcileMembership would otherwise stick up ("Updating
 *  permissions…") forever — blocking offline capture. Same accepted
 *  offline-first tradeoff as boot's offline path: membership is re-checked on
 *  reconnect. */
export function wentOffline(): void {
  offlineEvents += 1;
  setOnline(false);
  setMembershipGated(false);
}

/** The server closed the workspace to this account on purpose (lib/accessRevoked.ts): not offline. The shell shows
 *  the notice instead; nothing of the workspace stays on screen, and no sync or retry follows. */
export function holdWorkspaceBack(why: AccessRefusal): void {
  wholeBootstrapGeneration++; // a whole copy still being read must not put the workspace back
  setAccessRevoked(why);
  void dropKeptPdfs();
  setMembershipGated(false);
  setAppState({ data: noWorkspaceData, cachedRelationsPending: false, cachedRelationsUnreadable: false });
}

/** Removed from the workspace (401 membership_removed). Drop the in-memory and on-device copy, and with
 *  it what each module made from the workspace's content (lib/moduleState, scope
 *  "workspace"): emptied first, so what the lines below set is what stays. */
export function forgetWorkspace(): void {
  void clearModuleState("workspace").then((failed) => {
    for (const { name, error } of failed) console.warn("[onden] could not forget what a module held of the workspace", name, error);
  });
  holdWorkspaceBack("removed");
  forgetVerifiedAccount();
  void wipeWorkspaceMirror().catch(() => null);
  // What was typed is kept apart from the copy. (Where this fails, the next start is refused the same way and asks again.)
  if (RECORDS_TYPING) void import("./typingRecord").then((record) => record.forgetTyping()).catch((error) => console.warn("[onden] could not forget what was typed", error));
}
