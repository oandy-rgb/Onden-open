import { api, ApiError } from "../api";
import { noteLocalWrite } from "../liveInvalidation";
import { holdRejectedTask, holdPlaceRead, getPlaceReads, donePlaceRead, addPendingWrite, replacePendingWrite, catchUpWithOtherTabs, getPendingWrites, reopenStalledLocalCopy, clearPendingWrite, type PendingWrite } from "../localDb";
import { getLocalCopyState } from "../localCopyState";
import { writeTargets, targetIds, targetsEntity, pendingCreateIds, type TargetedWrite, type WriteTarget } from "../pendingWriteTargets";
import { addToast, getAppState, setData } from "../appStore";
import { t } from "../i18n";
import { randomUUID } from "../uuid";
import { withTabLock } from "../webLock";
import { backendReachable } from "../browserNetwork";
import { registerModuleState } from "../moduleState";
import { bumpPending, noteUnconfirmed, refreshPendingCount, settleUnconfirmed, STUCK_AFTER_ATTEMPTS, type SendFailureReason } from "./syncStatus";
import { isSendingHere, sendingElsewhere, startSendingHere, stopSendingHere, whenSentElsewhere } from "./sendingHere";
import { classifyWriteFailure, sendFailureReason, WriteStorageError, writeFailureMessage, reportWriteFailure, isHandledNoteExists, notKeptWriteMessage } from "./writeErrors";
import { onProtocolBlockChange } from "../protocolGate";
import { refusedWriteOwed, refusedWriteStep, storageStep } from "./storageSteps";
import { patchedBody, parseFields, wholeBody, wholeFitsRequest, isPatchBaseUnknown } from "./patchedBody";
import { rememberUnconfirmedWrite, confirmRecoveredWrite, preserveRejectedWrite, preserveDirectRejection, keepsRefusal, removeRecoveryWrite, withoutRefusedBase, settleAcceptedSave, keepRefusedBase } from "./writeRecovery";
import { leftByEarlierPages, leftFormOf } from "./pageLeave";
import { handedAt } from "../saveOrder";
import { PREFS, getPref, prefsAvailable } from "../prefs";
import { onAppResume } from "../appResume";
import type { SavedTasks } from "@onden/contract";
import { isInkPageAttr } from "@onden/markdown/contract";
import { later, serverTruth } from "./serverTruthLoad";
import { splitEditedSinceQueued } from "./queuedSplit";
import { RECORDS_TYPING, typingDueNote, typingDueRequest } from "./typingDue";
import { loadTypingSender } from "./typingSenderLoad";
import { replacedWrites, writesNeeding } from "./queuedRelations";
import { countFailedSend, holdRow, holdsRowOf, holdsRows, isHeldRow, letGoRow, queueRows, removeRow } from "./queueRows";
import { settleReplayedSiteMarks } from "./siteMarks";
import { accountStorageKey } from "../accountStorage";
import { readSession, removeSession, SESSION_KEYS } from "../sessionPrefs";
import { hostCan } from "../hostCapabilities";
import { subscribeApp } from "../appStore";

export type WriteMethod = "POST" | "PUT" | "PATCH" | "DELETE";
/** Who accepted a write: this device's backend (a page that is one of the owner's devices, lib/hostCapabilities.ts
 *  "deviceSync"), or the server the page talks to. Whether it has reached the owner's server since is the device's one
 *  state (browserApp/NodeNotice.tsx), never a write's; whether this device's commit counts as kept is hostCan("keepsSavesHere"). */
type WriteAcceptedBy = "thisDevice" | "server";
/** A write's acknowledgement, the only two there are (docs/agents/errors-and-saves.md 「保存確認」):
 *  `accepted`: committed by `where`, `value` its answer; `queued`: the offline queue holds it durably and sends it later
 *  (never on a page whose writes count on this device: it has no queue). Anything else is a thrown failure. */
export type WriteResult<T> = { status: "accepted"; value: T; where: WriteAcceptedBy } | { status: "queued" };

/** Whether a screen may tell this write as saved (created, renamed, 「已存成貼紙」…): the server accepted it, or this
 *  device's backend did on a page whose storage the browser promised to keep (hostCan("keepsSavesHere"); owner 2026-12-13,
 *  docs/agents/errors-and-saves.md 「保存確認」). A queued write is never "saved" (it has its own sentence). A writer's own
 *  result shape that passes on only `status` (NoteResult, OpenedDayNote, an autosave state) has no `where`: on a page whose
 *  writes count on this device every acceptance is this device's, elsewhere the server's.
 *    savedFor(await submitWrite(request))   // true on a server page once accepted; on a localNode page only with the promise */
export function savedFor(result: { status: string; where?: WriteAcceptedBy }): boolean {
  if (result.status !== "accepted") return false;
  const where = result.where ?? (hostCan("deviceSync") ? "thisDevice" : "server");
  return where === "server" || hostCan("keepsSavesHere");
}

/** What a screen says about an acknowledged write: `saved` when it may be told as saved (savedFor), `queued` while the
 *  offline queue holds it, otherwise the one sentence for a commit this browser did not promise to keep (notKeptWriteMessage). */
export function writeAckMessage(result: { status: string; where?: WriteAcceptedBy }, saved: string, queued: string): string {
  if (savedFor(result)) return saved;
  return result.status === "queued" ? queued : notKeptWriteMessage();
}
export type WriteRequest = {
  method: WriteMethod;
  path: string;
  body: string | null;
  online?: boolean;
  init?: RequestInit;
  idemKey?: string | null;
  /** A create whose caller opens the existing note when the server answers 409
   *  `note_exists` (a day note or 任務 note: its id is derived, so another
   *  device or the server may have made it first). That one refusal is not a
   *  failure: nothing goes to recovery and no error is shown. Any other
   *  refusal of the same write is reported as usual. */
  existingNoteIsFine?: true;
};
export const OFFLINE_QUEUE_FAILED_EVENT = "onden-offline-queue-failed";
export type OfflineQueueFailedDetail = Pick<WriteRequest, "method" | "path" | "body" | "idemKey">;

/** One attempt to send a write. A connection that neither answers nor fails
 *  (Wi-Fi without internet, a switch of network) must not hold the lane, so
 *  the attempt is abandoned: the caller treats it as retryable and queues the
 *  write under the SAME idempotency key, which the server deduplicates even
 *  when the abandoned attempt did arrive. */
export const WRITE_ATTEMPT_DEADLINE_MS = 25_000;

export async function sendWithDeadline<T>(path: string, init: RequestInit): Promise<T> {
  try { return await sendAsMade<T>(path, init); }
  catch (error) {
    // A board change is refused whole when a card it puts names a note the server does not have, and the refusal names
    // those cards: the rest goes again under the same key (a refusal claims none), and the person is told of the rest.
    const body = withoutMissingCards(init.body, error);
    if (body === null) throw error;
    const value = await sendWithDeadline<T>(path, { ...init, body });
    addToast((error as ApiError).message, "error");
    return value;
  }
}

/** The body of a board change without the cards a `board_card_note_missing` refusal names; null when `error` is no such
 *  refusal or names none of them (the refusal then stands). */
function withoutMissingCards(body: BodyInit | null | undefined, error: unknown): string | null {
  if (!(error instanceof ApiError) || error.code !== "board_card_note_missing" || typeof body !== "string") return null;
  const missing = new Set((error.body as { cards?: string[] }).cards);
  const change = JSON.parse(body) as { cards?: { upsert?: Array<{ nodeId: string }> } };
  const upsert = change.cards?.upsert ?? [];
  const kept = upsert.filter((card) => !missing.has(card.nodeId));
  return kept.length === upsert.length ? null : JSON.stringify({ ...change, cards: { ...change.cards, upsert: kept } });
}

async function sendAsMade<T>(path: string, init: RequestInit): Promise<T> {
  // A write that carries a value and the value it was made from goes out as a
  // patch (patchedBody.ts). If the server cannot give that base back it says
  // so, and the whole request follows once, under the same idempotency key.
  const whole = { ...init, body: wholeBody(init.method, path, init.body) };
  const patched = patchedBody(init.method, path, init.body);
  if (patched === null) return sendOnce<T>(path, whole);
  try { return await sendOnce<T>(path, { ...init, body: patched }); }
  catch (error) {
    if (!isPatchBaseUnknown(error)) throw error;
    // Too big to carry its base: merge into what the server stores here, instead of losing the base (patchedBody.ts).
    const rebased = wholeFitsRequest(init.method, path, init.body) ? null : await import("./rebasedPatch").then((m) => m.rebasedOnStored(init.method, path, init.body));
    return sendOnce<T>(path, rebased === null ? { ...whole, keepalive: false } : { ...init, body: rebased, keepalive: false });
  }
}

async function sendOnce<T>(path: string, init: RequestInit): Promise<T> {
  await settleAbandonedAttempts();
  const controller = new AbortController();
  let giveUp!: (reason: unknown) => void;
  const abandoned = new Promise<never>((_, reject) => { giveUp = reject; });
  const timer = setTimeout(() => {
    const reason = new DOMException("Write attempt timed out", "TimeoutError");
    controller.abort(reason);
    giveUp(reason);
  }, WRITE_ATTEMPT_DEADLINE_MS);
  const attempt = api<T>(path, { ...init, signal: controller.signal });
  try { return await Promise.race([attempt, abandoned]); }
  catch (error) {
    if (controller.signal.aborted) abandonAttempt(attempt);
    throw error;
  }
  finally { clearTimeout(timer); }
}

/** Attempts given up on at the deadline whose request has not reported an end
 *  yet. An abort ends a browser request at once, so this is normally empty.
 *  While one is open the server may still receive it, so no later write is
 *  sent: it could arrive first and the older value would then overwrite it.
 *  A transport that never reports an end (a native HTTP layer that ignores
 *  the abort) is waited for only ABANDONED_ATTEMPT_GRACE_MS. */
export const ABANDONED_ATTEMPT_GRACE_MS = 10_000;
const abandonedAttempts = new Set<Promise<void>>();

function abandonAttempt(attempt: Promise<unknown>): void {
  let end!: () => void;
  const over = new Promise<void>((resolve) => { end = resolve; });
  const grace = setTimeout(end, ABANDONED_ATTEMPT_GRACE_MS);
  attempt.then(end, end);
  abandonedAttempts.add(over);
  void over.then(() => { clearTimeout(grace); abandonedAttempts.delete(over); });
}

async function settleAbandonedAttempts(): Promise<void> {
  while (abandonedAttempts.size) await Promise.all([...abandonedAttempts]);
}

/** For tests that leave a request unanswered for good. */
export function forgetAbandonedAttempts(): void { abandonedAttempts.clear(); }

/** Browsers refuse a keepalive request over 64 KiB; stay under with room. */
const KEEPALIVE_BODY_LIMIT = 60_000;
function exceedsKeepalive(body: string | null): boolean {
  if (!body || body.length * 3 <= KEEPALIVE_BODY_LIMIT) return false;
  return body.length >= KEEPALIVE_BODY_LIMIT || new TextEncoder().encode(body).length > KEEPALIVE_BODY_LIMIT;
}

/** The request as it can be sent: a body too big for keepalive goes without
 *  it (it would throw, and the page would die with the write only queued
 *  asynchronously). The synchronous recovery copy (rememberUnconfirmedWrite,
 *  made by the caller before this) is what protects it across page exit. */
export function withoutOversizedKeepalive<R extends { body: string | null; init?: RequestInit; method?: string; path?: string }>(request: R): R {
  // A body that goes out as a patch is judged by the patch (sendWithDeadline).
  const sent = (request.path && patchedBody(request.method, request.path, request.body)) || request.body;
  return request.init?.keepalive && exceedsKeepalive(sent) ? { ...request, init: { ...request.init, keepalive: false } } : request;
}

let writeTail: Promise<unknown> = Promise.resolve();

// Submission and replay share a lane. A newly recovered connection must not
// send a newer edit ahead of an older queued edit and then replay the old value.
function serialized<T>(operation: () => Promise<T>): Promise<T> {
  const result = writeTail.then(() => withTabLock("onden-pending-drain", operation));
  writeTail = result.catch(() => {});
  return result;
}

/** Writes an EARLIER page life left without an answer (pagehide kept them in
 *  recovery, synchronously, because a reload or a closed tab cannot await the
 *  worker or the queue) are queued again under their own keys, in the order
 *  they were made, before anything this page life writes. The key makes a
 *  second arrival harmless (the server replays its answer), so "the response
 *  was lost" and "it never arrived" take the same road and the person does not
 *  have to press anything. A refusal later puts the text back in recovery
 *  (preserveRejectedWrite); storage that cannot take the queue row leaves the
 *  entry where it is (enqueue hands it back, newer than this page life).
 *  Only entries made on the way out of a page are adopted (pageLeave.ts): one made by this page load, or kept while its
 *  page was alive (a crash, another open tab's write), is in flight or the person's to retry, and sending it here could
 *  put it on the wire from two tabs. The clock cannot tell which is which (pagehide of the old page runs after the new
 *  page's time origin), so each entry names the page load that made it and whether it was leaving. */
async function adoptUnconfirmedWrites(): Promise<void> {
  if (!hostCan("deviceSync")) await adoptLegacyInFlight();
  if (!prefsAvailable(PREFS.lostWrites)) return;
  const left = leftByEarlierPages();
  // No queue on a page whose writes count on this device: what the last page left goes to this device's backend now, under
  // its key (a second arrival is answered from the backend's record). A refusal turns the entry into a kept refusal
  // (sendHere); any other failure leaves it, and what is after it, for the next page or the person's retry.
  if (hostCan("deviceSync")) {
    for (const write of left) {
      handedAt(write.idemKey!, write.handed_at); // it was handed over by the page that left it, not now
      try { await sendHere({ method: write.method, path: write.path, body: write.body }, write.idemKey!); }
      catch (error) { if (classifyWriteFailure(error) === "rejected") continue; return; }
      confirmRecoveredWrite(write.idemKey!);
    }
    return;
  }
  const queued = left.length ? await getPendingWrites().catch(() => null) : [];
  if (!queued) return;
  for (const write of left) {
    const key = write.idemKey!;
    const row = queued.find((one) => one.idem_key === key);
    if (!row) {
      handedAt(key, write.handed_at);
      try { await enqueue({ method: write.method, path: write.path, body: write.body, idemKey: key }); }
      catch { return; /* enqueue has put it back in recovery for this page life */ }
    } else if (leftFormOf(row, [write])) {
      try { await replacePendingWrite(write.method, write.path, write.body, key); }
      catch { return; /* stays in recovery for the next page */ }
    }
    await removeRecoveryWrite(write.id);
  }
  // After the recovery entries: the rows kept at pen-up (keptWrites.ts), loaded only where a copy was ever made. Code
  // that does not load leaves the copies for the next page, and the queue goes on.
  if (getPref(PREFS.keptMade)) await import("./keptWrites").then((m) => m.adoptKeptWrites(), () => {});
}

/** The write a tab of the previous build had on the wire when it was reloaded into this one (its sessionStorage
 *  slot: that build sent saves without a queue row). Queued under its key, like a write left in recovery, and the slot
 *  removed; the server answers a second arrival from its record. Gone with the last tab of that build. */
async function adoptLegacyInFlight(): Promise<void> {
  let left: (WriteRequest & { idemKey: string }) | null = null;
  try {
    const key = accountStorageKey(SESSION_KEYS.legacyWriteInFlight);
    const raw = readSession(key);
    if (!raw) return;
    removeSession(key);
    const parsed = JSON.parse(raw) as { method?: WriteMethod; path?: string; body?: string | null; idemKey?: string };
    if (parsed.idemKey && parsed.method && parsed.path) left = { method: parsed.method, path: parsed.path, body: parsed.body ?? null, idemKey: parsed.idemKey };
  } catch { return; /* no account bound yet, or nothing readable: nothing to take in */ }
  if (left) await enqueue(left).catch(() => { /* enqueue has put it in recovery */ });
}

/** One adoption at a time: recordWrite runs it outside the lane (before its own row), the lane runs it too, and the
 *  boot runs it before the local copy is first shown (takeInLeftWrites). */
let adopting: Promise<void> = Promise.resolve();
function adoptLeftWrites(): Promise<void> {
  adopting = adopting.catch(() => {}).then(adoptUnconfirmedWrites);
  return adopting;
}

/** What the previous page left on its way out and never put in the queue (it died before the worker answered: its
 *  recovery copy in localStorage is all there is), taken into the queue before this page shows the local copy
 *  (syncEngine.runBoot, before loadBootstrapList). The first paint lays the queued text over the copy, so the editor
 *  opens on the text the person typed before the reload, and its next save builds on it: without this the page showed
 *  the text from before until the drain had sent it and a sync brought it back, and a save typed meanwhile was merged
 *  over it (saveTiming "reload at once"). Never throws: a queue that cannot take it leaves it in recovery. */
export function takeInLeftWrites(): Promise<void> {
  // What a page had when it lost a live-editing room (roomLeave.ts) is brought to the server from here, not from the
  // editor's live-editing side: a page booted from the local copy may not load that. Not waited for (it may be offline).
  if (getPref(PREFS.roomLeftMade)) void import("./draftRoomHold").then((m) => m.resumeLeftRooms()).catch(() => {});
  return adoptLeftWrites().catch(() => {});
}

/** Best effort: if the other copies cannot be read, this tab judges by its own. */
async function absorbOtherTabs(): Promise<void> {
  try { await catchUpWithOtherTabs(); } catch { /* own view */ }
}

async function addRow(request: WriteRequest & { idemKey: string }): Promise<void> {
  bumpPending(1);
  noteUnconfirmed(request);
  try {
    await addPendingWrite(request.method, request.path, request.body, request.idemKey);
  } catch (cause) {
    bumpPending(-1);
    settleUnconfirmed(request.idemKey);
    throw cause;
  }
}

export async function enqueue(request: WriteRequest & { idemKey: string }): Promise<void> {
  try { await addRow(request); }
  catch (cause) {
    rememberUnconfirmedWrite(request);
    // Recovery keeps the SAME key: should the server have it already (a write sent before it was queued), the
    // resend is answered from the server's record. The worker took its row back out (addPendingWrite).
    if (typeof window !== "undefined") {
      const { method, path, body, idemKey } = request;
      window.dispatchEvent(new CustomEvent<OfflineQueueFailedDetail>(OFFLINE_QUEUE_FAILED_EVENT, {
        detail: { method, path, body, idemKey },
      }));
    }
    throw new WriteStorageError(cause);
  }
}

let writeEpoch = 0;
/** Counts writes this device started (sent or queued). An online operation
 *  reuses a failed attempt's key only while nothing else was written since:
 *  after another decision, the same request is a new intent. */
export function getWriteEpoch(): number { return writeEpoch; }
export function noteWriteStarted(): void { writeEpoch += 1; }

/** A write's durable record: its queue row, committed (one journal record)
 *  before anything else of the write happens: before the local copy shows it
 *  and before its request leaves. From then on a page killed at any instant
 *  leaves it where it WILL be sent from (the queue), under its own key, and the
 *  local copy never holds text the queue does not (docs/architecture/note-writes.md
 *  "送出前先記下"). While this page lives the row is its own to send (sendingHere.ts,
 *  a Web Lock per write): no drain, of this tab or another live
 *  one, sends it first, and it does not count as waiting. Once this page has
 *  given it to the queue (or died), any tab's drain sends it, under its key.
 *  Resolves false when storage cannot take the row: the write then goes as it
 *  did without one (sent, or queued with recovery as the fallback). */
export function recordWrite(request: WriteRequest & { idemKey: string }, { keptRow = false } = {}): Promise<boolean> {
  // From this call until the server answers, what the write acts on is not what the server holds (readStatus.ts).
  noteUnconfirmed(request);
  handedAt(request.idemKey); // stamped here, at the hand-over: the row, and any refusal of it, say this moment
  // A page whose writes count on this device has no queue to record in: its backend's answer is the record (sendHere).
  if (hostCan("deviceSync")) return Promise.resolve(false);
  const held = startSendingHere(request.idemKey);
  // Rows are written in the order recordWrite is CALLED (that is the queue's order, made_at): each waits for the one
  // before it. Waiting only for its own lock would not do: the spec orders the grants of one lock name, not of
  // different names, so a later save's lock can come first and its row land ahead of an earlier save's.
  return inRowOrder(async () => {
    // Its own lock, from the moment its row exists, if it can be had at once (it can, unless another live tab holds
    // this key). A lock another tab holds is not waited out here: that tab is sending this same write (one key, one
    // write; the server answers a second arrival from its record), and this chain would hold up every save after it,
    // or wait on a tab that waits on this one's lane. Every other step has an end (worker calls time out).
    await heldOrMoment(held);
    // What an earlier page life left in recovery goes into the queue first: it is older than this write.
    await adoptLeftWrites().catch(() => {});
    // A write made under a kept row (keptWrites.ts) finds that row already holding this request (its owner rewrote it
    // just before, on this chain): sending the whole body again would only be dropped by the worker (one row per key).
    const kept = keptRow ? undefined : keptRows.get(request.idemKey);
    if (kept) return await kept;
    await addPendingWrite(request.method, request.path, request.body, request.idemKey);
    return true;
  }).catch(() => false);
}

let recording: Promise<unknown> = Promise.resolve();
/** Runs `operation`, a change to the queue's rows, after every one asked for before it and before every one after. */
export function inRowOrder<T>(operation: () => Promise<T>): Promise<T> {
  const done = recording.catch(() => {}).then(operation);
  recording = done;
  return done;
}

/** The kept rows of this page, by key: the latest write of each (keptWrites.ts). */
export const keptRows = new Map<string, Promise<boolean>>();

/** How long a save's row waits for its own write lock: a lock nobody else holds is granted at once. */
const RECORD_LOCK_WAIT_MS = 1_000;
function heldOrMoment(held: Promise<void>): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const moment = new Promise<void>((resolve) => { timer = setTimeout(resolve, RECORD_LOCK_WAIT_MS); });
  return Promise.race([held, moment]).finally(() => clearTimeout(timer));
}

/** Resolves only after a server acknowledgement OR a durable queue commit.
 * No caller needs to mint retry keys or classify network/HTTP failures.
 * `recorded` is the write's recordWrite, when the caller made it first (the
 * write lifecycle does, before its local copy changes); otherwise it is made here. */
export function submitWrite<T = unknown>(original: WriteRequest, options: { recorded?: Promise<boolean> } = {}): Promise<WriteResult<T>> {
  const idemKey = original.idemKey ?? randomUUID();
  noteWriteStarted();
  // pagehide cannot await a worker or a Web Lock. Preserve the request now;
  // if the page dies before acknowledgement, recovery offers the same key.
  if (original.init?.keepalive) rememberUnconfirmedWrite({ ...original, idemKey });
  const request = withoutOversizedKeepalive(original);
  if (hostCan("deviceSync")) {
    // A caller that recorded first (the write lifecycle) already marked it unconfirmed; recordWrite does only that here.
    if (!options.recorded) void recordWrite({ ...request, idemKey });
    return serialized(() => sendHere<T>(request, idemKey)).then((result) => { confirmRecoveredWrite(idemKey); return result; });
  }
  const recorded = options.recorded ?? recordWrite({ ...request, idemKey });
  // This save's share of its write lock goes back exactly once: when its turn in the lane ends, or, should the lane
  // never run it (the lane's own lock refused), when it settles. A share left held would keep its row "this page's to
  // send" with nothing left to send it.
  let given = false;
  const giveBack = () => { if (!given) { given = true; stopSendingHere(idemKey); } };
  return serialized(async (): Promise<WriteResult<T>> => {
    try { return await sendRecorded<T>(request, idemKey, await recorded); }
    finally { giveBack(); }
  }).finally(giveBack).then((result) => { confirmRecoveredWrite(idemKey); return result; });
}

/** A write on a page whose writes count on this device (lib/hostCapabilities.ts "deviceSync"): deviceWrite.ts sendHere, loaded
 *  on the first write of such a page (no other page sends one, so it is not in the boot JS). Should its code not load, the write
 *  was not saved on this device: kept in recovery under its key and a WriteStorageError, as when the backend gave no answer. */
async function sendHere<T>(request: WriteRequest, idemKey: string): Promise<WriteResult<T>> {
  let deviceWrite: typeof import("./deviceWrite");
  try { deviceWrite = await import("./deviceWrite"); }
  catch (error) {
    rememberUnconfirmedWrite({ ...request, idemKey });
    settleUnconfirmed(idemKey);
    throw new WriteStorageError(error);
  }
  return deviceWrite.sendHere<T>(request, idemKey);
}

/** Fetches the code only a device page runs — its writes (deviceWrite.ts) and its local-copy answers (lib/localDbKeptByNode.ts) —
 *  for lib/offlineWarmup, so a device page that goes offline before its first write still has them. */
export const loadDeviceCode = () => Promise.all([import("./deviceWrite"), import("../localDbKeptByNode")]);

/** Queued rows that are waiting for a drain: not those a live page is sending itself (this one: a save on its way,
 *  waiting for its turn in its lane; or another tab, by its write lock). Those are not work in the queue: their page
 *  sends them, and nothing else waits for them (as before saves on their way had rows). */
async function waitingIn(queue: PendingWrite[]): Promise<PendingWrite[]> {
  const elsewhere = await sendingElsewhere();
  return queue.filter((write) => isWaiting(write, elsewhere));
}

function isWaiting(write: PendingWrite, elsewhere: Set<string>): boolean {
  return !isSendingHere(write.idem_key) && !refusedHere(write) && !(write.idem_key && elsewhere.has(write.idem_key));
}

/** The server refused this row and taking it out of the queue failed (sendRecorded): it is not work waiting, and it is
 *  never sent again. The drain tries the clear again instead. */
function refusedHere(write: PendingWrite): boolean {
  return refusedWriteOwed(write.idem_key);
}

/** The copy does not answer and its queue on disk held a write (lib/localDb marks that): what waits there cannot be read,
 *  so nothing newer may be sent past it. */
function olderWritesOutOfReach(): boolean {
  return getLocalCopyState() === "unresponsive" && getPref(PREFS.queueWaiting) !== null;
}

async function sendRecorded<T>(request: WriteRequest, idemKey: string, durable: boolean): Promise<WriteResult<T>> {
  // Other tabs and the installed app queue into their own copy: take theirs
  // in first, or this write would go out ahead of their older edit.
  if (request.online !== false) await absorbOtherTabs();
  await adoptLeftWrites();
  // Consult the queue itself, not the UI's asynchronously refreshed counter.
  // If storage cannot be read, do not risk sending this edit ahead of unknown older work.
  if (olderWritesOutOfReach()) await reopenStalledLocalCopy();
  let queue = olderWritesOutOfReach() ? null : await queueRows().catch(() => null);
  // Neither this write nor the note's typing to send has a row on this device (its storage is full), so the write cannot wait in a queue
  // behind it: the typing goes first, now. What cannot go stays held, and the write goes as if it were not there.
  if (!durable && request.online !== false && queue?.some((row) => isHeldRow(row) && goesFirst(row, request))) {
    await drain();
    queue = (await queueRows().catch(() => null))?.filter((row) => !isHeldRow(row)) ?? null;
  }
  // Recorded and not in the queue (no other live tab takes it: storage lost it): it goes as if unrecorded, under its key.
  const own = durable ? queue?.find((write) => write.idem_key === idemKey) : undefined;
  // In queue order (when each was made), not by id: another tab's older row can carry a higher id here. Only rows
  // waiting in the queue count: a save of another note still on its way (its row is its page's own) is not ahead.
  const before = queue === null ? null : own ? queue.slice(0, queue.indexOf(own)) : queue;
  // (typing to send of another note holds nothing back: it can wait for an editor that is still there)
  const ahead = before === null || (await waitingIn(before)).some((write) => typingDue(write) === null || goesFirst(write, request));
  let retryOnOwn = false;
  if (request.online !== false && !ahead) {
    try {
      // A split with an edit of its note queued behind it is not sent (queuedSplit.ts): refused here, as by the server.
      const refusal = splitEditedSinceQueued(request, own && queue ? queue.slice(queue.indexOf(own) + 1) : []);
      if (refusal) throw refusal;
      const suppliedHeaders = new Headers(request.init?.headers);
      suppliedHeaders.delete("Idempotency-Key");
      const headers = { ...Object.fromEntries(suppliedHeaders.entries()), "Idempotency-Key": idemKey };
      // This tab's write comes back as a "changed" tick it needn't sync for
      // (lib/liveInvalidation.ts): open the echo window before sending — the
      // tick can beat the response — and extend it once the write lands.
      noteLocalWrite();
      // Read now, after the saves before it in the lane were answered: a refusal among them changes its base.
      const sent = withoutRefusedBase({ ...request, idemKey });
      const value = await sendWithDeadline<T>(request.path, {
        ...request.init, method: request.method, body: sent.body ?? undefined, headers,
      });
      noteLocalWrite();
      await settleAcceptedSave({ ...request, idemKey }, value);
      // Sent: a row left behind (this removal failed) only sends the key again, and the server answers it again.
      if (own) await clearPendingWrite(own.id, own.idem_key).catch(() => {});
      settleUnconfirmed(idemKey);
      await flushIfWaiting(idemKey);
      return { status: "accepted", value, where: "server" };
    } catch (error) {
      if (classifyWriteFailure(error) === "rejected") {
        if (!isHandledNoteExists(request, error)) {
          // The refused text goes to recovery (the row itself, when it holds text). Its row never stays queued: a
          // refusal is not sent again (if recovery's storage failed, its marked in-memory copy is what is left).
          try { await preserveDirectRejection({ ...request, idemKey }, writeFailureMessage(error), error); }
          catch (storageError) { reportWriteFailure(storageError, addToast); }
        }
        await holdPlaces(refusedDrawings(request));
        // A row this clear could not remove stays refused (storageSteps.ts refusedWriteStep): never sent again.
        if (own) await storageStep(refusedWriteStep(idemKey), () => clearPendingWrite(own.id, own.idem_key));
        // Recovery holds it now (or the failure was already reported): it is the person's to handle, not unconfirmed.
        settleUnconfirmed(idemKey);
        if (!isUnneededRefusal(error)) {
          try { await setAsideNeeding(request, await laterWaiting(idemKey)); }
          catch (storageError) { reportWriteFailure(storageError, addToast); }
        }
        // What waited behind it is next, as after a send.
        await flushIfWaiting(idemKey, { absorb: true });
        throw error;
      }
      // A replay after re-authentication uses the same key as the first attempt.
      retryOnOwn = classifyWriteFailure(error) === "retryable" && backendReachable();
    }
  }
  if (own) bumpPending(1);
  else await enqueue({ ...request, idemKey });
  if (retryOnOwn) scheduleRetry();
  // The caller judged "offline" (or saw a backlog) before the drain ahead of this write in the lane finished, and that
  // drain read the queue before this row existed: with the app online again nothing else would send it.
  // The store's flag is the one judgment: wentOffline() clears it on the browser's own `offline`, and a server that
  // does not answer clears it too (syncEngine), so the browser's flag adds nothing here.
  else if (getAppState().online) void flushPendingWrites();
  return { status: "queued" };
}

/** A create refused because what it makes is already there (the day's note made elsewhere): what follows it can go. */
function isUnneededRefusal(error: unknown): boolean {
  return error instanceof ApiError && error.status === 409 && error.code === "note_exists";
}

/** Waiting rows of other writes than `idemKey`; none when the queue cannot be read (they are then sent and refused). */
async function laterWaiting(idemKey: string): Promise<PendingWrite[]> {
  const queue = await queueRows().catch(() => []);
  return waitingIn(queue.filter((write) => write.idem_key !== idemKey));
}

/** Writes that need what `refused` would have created go to recovery unsent, in their order, not one refusal each.
 *  Returns them. */
async function setAsideNeeding(refused: TargetedWrite, later: readonly PendingWrite[]): Promise<PendingWrite[]> {
  const needing = writesNeeding(refused, later);
  if (!needing.length) return needing;
  await holdPlaces(needing.flatMap(refusedDrawings));
  await holdTaskEdits(needing);
  for (const write of needing) {
    await setAside(write, t("Not sent: it needs a change that was not accepted."));
    settleUnconfirmed(write.idem_key!);
    tellReplayAnswer(write.idem_key, null);
  }
  return needing;
}

/** One wait per key for another tab's lock, however many drains pass its row meanwhile. */
const awaitingElsewhere = new Set<string>();
function drainWhenSentElsewhere(idemKey: string): void {
  if (awaitingElsewhere.has(idemKey)) return;
  awaitingElsewhere.add(idemKey);
  void whenSentElsewhere(idemKey).then(() => { awaitingElsewhere.delete(idemKey); void flushPendingWrites(); });
}

/** After this save's turn: rows waiting in the queue (another tab's, one taken in from a closed one) go next. The
 *  queue is read again: it can have changed while this save's request was out. `absorb`: take in other tabs' rows
 *  first (after a refusal: no answer of this save's will bring the drain otherwise). */
async function flushIfWaiting(idemKey: string, { absorb = false } = {}): Promise<void> {
  if (absorb) await absorbOtherTabs();
  const queue = await queueRows().catch(() => []);
  if ((await waitingIn(queue.filter((write) => write.idem_key !== idemKey))).length) void flushPendingWrites();
}

/** The note a queued row says has typing to send; null for any other row, and on a page with no typing records. */
const typingDue = (write: TargetedWrite): string | null => (RECORDS_TYPING ? typingDueNote(write) : null);

/** Whether `earlier` has to be sent before `later`, a write queued after it: a note's typing to send and its other writes keep
 *  their order (the words may be held by a page that is still there, so what was done to the note after them waits). Writes of
 *  other notes, and two writes neither of which is typing to send, are the queue's ordinary order. */
function goesFirst(earlier: PendingWrite, later: TargetedWrite): boolean {
  const note = typingDue(earlier);
  if (note !== null) return targetIds(later, "node").includes(note);
  const after = typingDue(later);
  return after !== null && targetIds(earlier, "node").includes(after);
}

/** Gives the note its row saying it has typing to send, unless it has one. The row takes its place in the order of the call, as
 *  any write's row does (recordWrite): what is written after this call (a delete) is behind the typing. `andSend`: drain after. */
export async function queueTypingDue(noteId: string, { andSend = false } = {}): Promise<void> {
  const request = { ...typingDueRequest(noteId), idemKey: randomUUID() };
  handedAt(request.idemKey);
  await inRowOrder(async () => {
    try {
      if (!(await getPendingWrites()).some((write) => typingDueNote(write) === noteId)) await addRow(request);
      letGoRow(noteId);
    } catch (cause) {
      console.warn("[onden] typing to send could not be queued on this device; this page sends it", cause);
      if (!holdsRowOf(noteId)) holdRow(noteId, { id: 0, ...typingDueRequest(noteId), idem_key: request.idemKey, attempts: 0, handed_at: handedAt(request.idemKey) });
      // (not waited for: the copy that did not answer may take as long again, and the rows after this one wait on this step)
      void refreshPendingCount();
    }
  });
  if (andSend) void flushPendingWrites();
}

/** A queued row that will not be sent goes to recovery: its request, or for typing to send, the recorded words. */
async function setAside(write: PendingWrite, reason: string): Promise<void> {
  const due = typingDue(write);
  if (due === null) return preserveRejectedWrite(write, reason);
  await (await loadTypingSender()).giveUp(due, reason);
  await removeRow(write);
}

/** Compatibility for callers which handle durable-queue failure via recovery. */
export async function queueWrite(method: WriteMethod, path: string, body: string | null, idemKey?: string | null): Promise<boolean> {
  noteWriteStarted();
  try {
    await serialized(() => enqueue({ method, path, body, idemKey: idemKey ?? randomUUID() }));
    return true;
  } catch { return false; }
}

/** Compatibility with existing response-or-undefined consumers. A queued
 * result still means it is durable; failed persistence rejects the promise. */
export async function sendOrQueue<T = unknown>(method: WriteMethod, path: string, body: string | null, init?: RequestInit, idemKey?: string | null): Promise<T | undefined> {
  const result = await submitWrite<T>({ method, path, body, init, idemKey });
  return result.status === "accepted" ? result.value : undefined;
}

/** Who waits, by idempotency key, for what this tab's drain does with a queued write: `{ value }` with the server's
 *  answer once it is accepted, `null` once it is refused (its input is then in recovery). A row another tab sends, or one
 *  moved to recovery as stuck, answers nothing here. The waiter registers before the write is made (a drain may send it
 *  the moment it is queued) and removes itself when the write was not queued (lib/data/inkWriter.ts saveInk). */
export const replayWaiters = new Map<string, (answer: { value: unknown } | null) => void>();

function tellReplayAnswer(idemKey: string | null | undefined, answer: { value: unknown } | null): void {
  replayWaiters.get(idemKey!)?.(answer);
  replayWaiters.delete(idemKey!);
}

/** The pass over the queue that is under way or waits for its turn in the lane, and whether it has begun. */
let drainInFlight: Promise<boolean> | null = null;
let drainBegun = false;
/** What calls made since it began wait for: the pass after it. */
let drainAfter: Promise<void> | null = null;
const WARN_AFTER_ATTEMPTS = 6;
let replayRejectionRevision = 0;

/** Changes after a replay refusal has been preserved durably. A stuck write the
 * person moves to recovery is no refusal and does not change it: a workspace must
 * not lock for a permission recheck while the server keeps failing (drafts count
 * both: writeRecovery.ts getQueuedToRecoveryRevision). This process-local
 * signal invalidates optimistic membership checks; it is not a permission epoch
 * or a count of recovery entries (dismissing recovery does not change it).
 * Every new page performs its own initial membership check. */
export function getReplayRejectionRevision(): number { return replayRejectionRevision; }

/** Waits before the queue sends itself again while the browser is online and
 *  the last send failed for a passing reason (a 5xx, a timeout, a dropped
 *  connection). Without it a queued write sat until the person edited again,
 *  came back to the tab or the connection flipped. The last wait repeats. */
export const WRITE_RETRY_DELAYS_MS: readonly number[] = [2_000, 5_000, 15_000, 60_000];
// Eight quick 500 responses with another note held up: 2 + 5 + 5 × 8 seconds until manual recovery.
// Once recovery is available, continued failure costs only the usual one retry per minute.
const BLOCKED_NOTE_RETRY_CAP_MS = 8_000;
let retryTimer: { handle: ReturnType<typeof setTimeout>; due: number } | null = null;
let retryStep = 0;
let stopWaitingForVisible: (() => void) | null = null;

/** One retry pending at a time. A background tab does not wake on a timer: it
 *  waits until the tab is shown (that also covers a phone that was locked). */
function scheduleRetry(maxDelayMs = Infinity): void {
  if (stopWaitingForVisible) return;
  // Another note may have joined during a long wait. Shorten it without adding a second timer or delaying an earlier retry.
  if (retryTimer && retryTimer.due <= Date.now() + maxDelayMs) return;
  if (retryTimer) clearTimeout(retryTimer.handle);
  else retryStep += 1;
  const delay = Math.min(maxDelayMs, WRITE_RETRY_DELAYS_MS[Math.min(retryStep - 1, WRITE_RETRY_DELAYS_MS.length - 1)]!);
  const handle = setTimeout(() => {
    retryTimer = null;
    if (typeof document === "undefined" || document.visibilityState !== "hidden") { void flushPendingWrites(); return; }
    // appResume is the one listener for "the person is back in the tab".
    const stopListening = onAppResume(() => { stopWaitingForVisible?.(); void flushPendingWrites(); }, ["visible"]);
    stopWaitingForVisible = () => { stopListening(); stopWaitingForVisible = null; };
  }, delay);
  retryTimer = { handle, due: Date.now() + delay };
}

/** The queue is not failing any more (sent, empty, refused for good, or the
 *  device is offline): forget the wait so the next failure starts at the first. */
function stopRetry(): void {
  if (retryTimer) { clearTimeout(retryTimer.handle); retryTimer = null; }
  stopWaitingForVisible?.();
  retryStep = 0;
}

/** For tests that leave a retry pending. */
export function stopWriteRetry(): void { stopRetry(); }

type SentWrite = Pick<PendingWrite, "method" | "path" | "body" | "targets">;

/** A replayed write that created, moved or deleted a note drew its result when it was made. When the server refused it,
 *  or answered with a different place (a parent it reads as "top level"), the screen and the local copy are put
 *  where the server says the note is, or lose it when the server has none (serverTruth.ts). */
function sentParent(write: SentWrite): { parent: string | null } | null {
  if (write.method !== "PATCH" || !write.body) return null;
  try {
    const sent = JSON.parse(write.body) as { parent_id?: string | null };
    return "parent_id" in sent ? { parent: sent.parent_id ?? null } : null;
  } catch { return null; }
}
/** The notes a refused write left a drawn result behind for: the note it would have made, or the one it would have
 *  deleted or moved. What the person typed stays in recovery; only the drawn note goes. */
function refusedDrawings(write: SentWrite): string[] {
  const made = pendingCreateIds([write]);
  if (made.size) return targetIds(write, "node").filter((id) => made.has(id));
  return write.method === "DELETE" || sentParent(write) !== null ? targetIds(write, "node") : [];
}
/** Accepted, but the row the server answered has another parent than the one sent. */
const answeredElsewhere = (write: PendingWrite, answer: unknown): boolean => {
  const sent = sentParent(write);
  return sent !== null && ((answer as { parent_id?: string | null } | null)?.parent_id ?? null) !== sent.parent;
};

/** A queued row, the same one in every copy of the queue: by its key. Its number is this copy's own and changes when
 *  another tab's snapshot is taken in; only a row of an older build without a key goes by it. */
const rowKey = (write: PendingWrite) => write.idem_key ?? `#${write.id}`;

/** Resolves true once every row had its turn; false where the pass ended early or has set a retry for what is left. */
async function drain(): Promise<boolean> {
  let throughAll = false;
  let stopped = false;
  let retryDelayCap: number | null = null;
  // Why this pass could not send (the sync status says it); null when it did, or the device is offline.
  let failure: SendFailureReason | null = null;
  try {
    await absorbOtherTabs();
    await adoptLeftWrites();
    // Best effort: a record that cannot be read now does not hold up the queue.
    if (RECORDS_TYPING) await loadTypingSender().then((sender) => sender.queueDue()).catch((error) => {
      retryDelayCap = Infinity;
      console.warn("[onden] typing to send could not be listed or sent", error);
    });
    // Rows this pass has dealt with: each is tried once.
    const tried = new Set<string>();
    // Rows left waiting behind a note's typing: what needs one of them waits too (writesNeeding), or it would arrive first.
    const waiting: PendingWrite[] = [];
    // Typing rows whose record cannot be had: they stay, and nothing waits behind them (the words are safe in the record; a
    // later write of the note that reaches the server first is merged with them when they are sent).
    const stuckRecords = new Set<string>();
    for (;;) {
      // The queue is the only list, read again for each row: one may have left it (refused here or by the app's own
      // check of a newer save, moved to recovery), been rewritten in place (keptWrites.ts) or written late, ahead.
      const queue = await queueRows();
      const elsewhere = await sendingElsewhere();
      // Sent with, or instead of, the newer write that replaces it (queuedRelations.ts).
      const replaced = replacedWrites(queue, (row) => isWaiting(row, elsewhere));
      const write = queue.find((row) => !tried.has(rowKey(row)) && !replaced.has(row));
      if (!write) break;
      tried.add(rowKey(write));
      const older = [...replaced].filter(([, by]) => by === write).map(([row]) => row);
      // A page that is alive is sending it itself (this one: a save on its way, waiting for its turn in its lane; or
      // another tab): not work waiting here, and the rows after it do not wait for it (waitingIn). Another tab's:
      // drain again once its lock is free (sent, queued there, or that tab died).
      if (isSendingHere(write.idem_key)) continue;
      if (refusedHere(write)) { await storageStep(refusedWriteStep(write.idem_key!), () => clearPendingWrite(write.id, write.idem_key)); continue; }
      if (write.idem_key && elsewhere.has(write.idem_key)) { drainWhenSentElsewhere(write.idem_key); continue; }
      const due = typingDue(write);
      // A note's typing and its other writes keep their order, one still on its way from a live page too.
      if (queue.slice(0, queue.indexOf(write)).some((row) => !replaced.has(row) && !refusedHere(row) && goesFirst(row, write) && !stuckRecords.has(rowKey(row)))
        || waiting.some((row) => writesNeeding(row, [write]).length)) {
        waiting.push(write);
        continue;
      }
      // Never sent in an earlier form (pageLeave.ts). A row that cannot be rewritten (a full disk) still goes in the later
      // form: it is one key, the earlier page's record of it stays until the answer, and the queue behind it does not stop.
      const left = leftFormOf(write);
      let unwritten = false;
      if (left) {
        try { await replacePendingWrite(left.method, left.path, left.body, write.idem_key!); }
        catch (cause) { unwritten = true; console.warn("[onden] a queued change could not be rewritten; it is sent in its later form", cause); }
        Object.assign(write, { method: left.method, path: left.path, body: left.body });
      }
      const before = getAppState().data;
      let answer: unknown;
      try {
        if (due !== null) {
          // "held": the page that has the words is still there and sends them: its row stays for it.
          // (the sender's code not loading is the record not being had, too)
          const sent = await loadTypingSender().then((sender) => sender.send(due), () => "unreadable" as const);
          if (sent === "unreadable") { stuckRecords.add(rowKey(write)); retryDelayCap = Infinity; }
          else if (sent === "done") await removeRow(write).then(() => settleUnconfirmed(write.idem_key!));
          continue;
        }
        const refusal = splitEditedSinceQueued(write, queue.slice(queue.indexOf(write) + 1));
        if (refusal) throw refusal;
        noteLocalWrite();
        answer = await sendWithDeadline(write.path, {
          method: write.method, body: withoutRefusedBase(write).body ?? undefined,
          headers: write.idem_key ? { "Idempotency-Key": write.idem_key } : undefined,
        });
        noteLocalWrite();
        await settleAcceptedSave(write, answer);
        tellReplayAnswer(write.idem_key, { value: answer });
        if (answeredElsewhere(write, answer)) await holdPlaces(targetIds(write, "node"));
      } catch (error) {
        const kind = classifyWriteFailure(error);
        if (kind === "rejected") {
          // Preserve the exact input durably outside replay. Never delete it
          // just because the server has refused permission or validation.
          await holdPlaces(refusedDrawings(write));
          for (const field of refusedFields(write)) unsettledFields.set(`${write.path}#${field.key}`, field);
          await holdTaskEdits([write]);
          if (keepsRefusal(error, write.body)) {
            if (unwritten) {
              // The row still holds the earlier form: once recovery has the refused text, the row leaves and is never sent.
              await preserveDirectRejection({ method: write.method as WriteMethod, path: write.path, body: write.body, idemKey: write.idem_key! }, writeFailureMessage(error), error);
              await storageStep(refusedWriteStep(write.idem_key!), () => clearPendingWrite(write.id, write.idem_key));
            } else await preserveRejectedWrite(write, writeFailureMessage(error));
            replayRejectionRevision++;
            addToast(t("A queued change was rejected. Its input is available in recovery."), "error");
          } else {
            // Nothing the user typed (duplicate, move, delete…): there is no
            // input to recover, so the refusal is one plain message.
            keepRefusedBase(write, writeFailureMessage(error));
            await clearPendingWrite(write.id, write.idem_key);
            replayRejectionRevision++;
            addToast(writeFailureMessage(error), "error");
          }
          await left?.taken();
          tellReplayAnswer(write.idem_key, null);
          const stale = noteShowingRefused(write, error);
          if (stale) later.readWhenAnswered(stale);
          if (!isUnneededRefusal(error)) {
            await setAsideNeeding(write, queue.slice(queue.indexOf(write) + 1).filter((row) => isWaiting(row, elsewhere)));
          }
          continue;
        }
        if (kind === "authentication") { failure = "signin"; addToast(writeFailureMessage(error), "error"); }
        // A server error, a timeout or a dropped connection: count it, so a
        // head that never gets through is eventually shown as stuck (the sync
        // status). A device that knows it is offline is not failing the write.
        if (kind === "retryable" && backendReachable()) {
          retryDelayCap = Infinity;
          failure = sendFailureReason(error);
          let attempts = await countFailedSend(write);
          // A replaced row at the head waits for this send too: it counts the failures, so the head still gets stuck.
          const head = queue.find((row) => isWaiting(row, elsewhere));
          if (head && replaced.has(head)) attempts = Math.max(attempts, await countFailedSend(head));
          if (error instanceof ApiError && error.status === 500 && attempts < STUCK_AFTER_ATTEMPTS) {
            const notes = targetIds(write, "node");
            if (notes.length && queue.slice(queue.indexOf(write) + 1).some((later) =>
              isWaiting(later, elsewhere) && targetIds(later, "node").some(id => !notes.includes(id)))) {
              retryDelayCap = BLOCKED_NOTE_RETRY_CAP_MS;
            }
          }
          if (attempts === WARN_AFTER_ATTEMPTS) {
            addToast(t("Sync keeps failing. Your changes remain queued; retry when the server is available."), "error");
          }
        }
        // Preserve dependency order AND the write, even after repeated 5xxs.
        // Sending a dependent edge before its queued node exists can lose data.
        stopped = true;
        break;
      }
      // A note made before the server could say where it stands on the site: settle what this device drew for it.
      if (write.method === "POST" && write.path === "/api/nodes") for (const id of pendingCreateIds([write])) await settleReplayedSiteMarks(id, answer);
      // Storage failure is not a server rejection. Keep the same replay key
      // rather than misclassifying a failed local acknowledgement as HTTP.
      // The rows it replaced leave in the same step: one of them left alone would be sent later, over the newer value.
      await removeRow(write, older);
      for (const row of older) tellReplayAnswer(row.idem_key, { value: answer });
      await left?.taken();
      // The acknowledged row must be gone before takeSavedTasks checks for a
      // newer queued edit. A failed local update cannot undo or retry the save.
      const saved = answer as { id?: string; saved_tasks?: SavedTasks } | null;
      const noteSave = write.method === "PATCH" || (write.method === "POST" && write.path === "/api/nodes");
      if (noteSave && saved?.id && saved.saved_tasks && targetsEntity(write, "node", saved.id)) {
        try {
          const store = { get data() { return getAppState().data; }, setData };
          await (await serverTruth()).takeSavedTasks(store, saved.id, before, saved.saved_tasks);
        } catch {
          addToast(t("The change is saved, but its local copy could not be updated."), "error");
        }
      }
    }
    await settleReplayedPlaces();
    throughAll = retryDelayCap === null && !stopped;
  } catch (error) {
    console.error("Local write queue could not be read or acknowledged", error);
    addToast(t("Could not read or update the local sync queue. Keep this page open and retry syncing."), "error");
    // (what this page alone holds has no other way out: the next read may find the copy answering again)
    if (holdsRows()) retryDelayCap = Infinity;
  } finally {
    if (retryDelayCap !== null) scheduleRetry(retryDelayCap); else stopRetry();
    await refreshPendingCount(failure);
  }
  return throughAll;
}

/** Notes whose drawing the server has not been asked about yet. Kept from drain to drain (every sync starts one): the
 *  server may be out of reach right after it refused, or a write of the note may still be queued. */
const unsettled = new Set<string>();
/** The same for fields: shown with a value the server did not take, by the write's path. */
const unsettledFields = new Map<string, { id: string; key: string }>();

/** The note whose text a write refused for lack of permission would have stored: its row may still show those words,
 *  so it is read again. (Text refused for another reason stays in front of its writer, who can fix and send it.) */
function noteShowingRefused(write: PendingWrite, error: unknown): string | undefined {
  const [id] = targetIds(write, "node");
  return id && write.method === "PATCH" && write.path === `/api/nodes/${id}` && error instanceof ApiError && error.status === 403 ? id : undefined;
}

/** The fields a refused write would have set (not a drawing: the list does not hold those). */
function refusedFields(write: PendingWrite): Array<{ id: string; key: string }> {
  const path = /^\/api\/nodes\/([^/]+)\/attributes(?:\/([^/?]+))?$/.exec(write.path);
  if (!path || write.method !== "PUT" && path[2] === undefined) return [];
  const keys = path[2] !== undefined ? [decodeURIComponent(path[2])] : Object.keys(parseFields(write.body)?.attributes ?? {});
  return keys.filter((key) => !isInkPageAttr(key)).map((key) => ({ id: path[1]!, key }));
}

/** Before the refused write leaves the queue: the copy remembers that these notes are drawn in a place the server did
 *  not take, so a page that dies now still asks (no sync event says it, and the membership check compares ids only). */
async function holdPlaces(ids: string[]): Promise<void> {
  for (const id of ids) {
    unsettled.add(id);
    try { await holdPlaceRead(id); }
    catch (cause) { console.warn("[onden] a refused change could not be noted in the local copy; this page still checks it", cause); }
  }
}

/** Notes with a write still queued keep what they show until it is answered. */
async function settleReplayedPlaces(): Promise<void> {
  for (const id of await getPlaceReads().catch(() => [])) unsettled.add(id);
  if (!unsettled.size && !unsettledFields.size) return;
  const queued = await queueRows().catch(() => null);
  if (!queued) return;
  for (const id of unsettled) {
    if (queued.some((write) => targetIds(write, "node").includes(id))) continue;
    if (!await serverTruth().then(({ settleNodeToServer }) => settleNodeToServer(id, setData)).catch(() => false)) continue;
    unsettled.delete(id);
    await donePlaceRead(id).catch(() => {});
  }
  for (const [path, { id, key }] of unsettledFields) {
    if (queued.some((write) => targetIds(write, "node").includes(id))) continue;
    if (await serverTruth().then(({ settleFieldToServer }) => settleFieldToServer(id, key, setData)).catch(() => false)) unsettledFields.delete(path);
  }
}

// An updated server has answered: what waited for it goes out now (lib/protocolGate.ts).
onProtocolBlockChange((block) => { if (block === null) void flushPendingWrites(); });

// The app counts itself online again: a write made while it did not was only queued, with no retry set. So the queue
// sets one here when a row is not being sent. The sync() that follows this change (connectivity.ts) usually drains first and
// cancels it; a pass already past its drain does not, and then this sends.
let wasOnline = false;
subscribeApp(() => {
  const { online } = getAppState();
  if (online && !wasOnline) void retryIfWaiting();
  wasOnline = online;
});

async function retryIfWaiting(): Promise<void> {
  let queue: PendingWrite[];
  // An unreadable queue has nothing to schedule: the drain that reads it says so.
  try { queue = await queueRows(); } catch { return; }
  // Another tab's row counts too: the drain waits for its lock, so it is sent even if that tab dies.
  if (queue.some((write) => !isSendingHere(write.idem_key))) scheduleRetry(WRITE_RETRY_DELAYS_MS[0]);
}

/** One drain per tab, serialized across tabs where Web Locks is available. Resolves once what was queued before the call has had
 *  its turn: a pass that has begun may be past it (its last look at the queue came before), so the call gets the pass after it, and
 *  waits for no later one. A pass that could not send is not followed at once: it has its own retry. */
export function flushPendingWrites(): Promise<void> {
  if (drainInFlight && drainBegun) {
    return (drainAfter ??= drainInFlight.finally(() => { drainAfter = null; }).then((throughAll) => {
      if (throughAll) return flushPendingWrites();
      // (held after that pass had judged whether anything needs a retry)
      if (holdsRows()) scheduleRetry();
    }));
  }
  if (!drainInFlight) {
    drainBegun = false;
    drainInFlight = serialized(() => { drainBegun = true; return drain(); }).finally(() => { drainInFlight = null; });
  }
  return drainInFlight.then(() => {});
}

// A refused or manually retired edit need not produce an event. Record the reread before removing it from replay.
async function holdTaskEdits(writes: PendingWrite[]): Promise<void> {
  const ids = new Set(writes.flatMap(write => write.method === "PATCH" ? targetIds(write, "task") : []));
  try { for (const id of ids) await holdRejectedTask(id); }
  catch (cause) { throw new WriteStorageError(cause); }
}

const targetKey = (target: WriteTarget) => `${target.kind}:${target.id}`;

/** The stuck head of the queue and the later writes to the same things, moved
 *  to the recovery panel in their order (nothing is deleted). Writes to other
 *  things behind it are not dependent and go out on the next flush. Returns
 *  how many moved; 0 when the head is not stuck any more. */
export function moveStuckWritesToRecovery(): Promise<number> {
  return serialized(async () => {
    const writes = await queueRows();
    const head = writes[0];
    if (!head || head.attempts < STUCK_AFTER_ATTEMPTS) return 0;
    // When the head is a replaced row, what fails is the first row that is sent.
    const replaced = replacedWrites(writes, (row) => !isSendingHere(row.idem_key));
    const sending = writes.find((row) => !replaced.has(row)) ?? head;
    const stuckTargets = new Set([head, sending].flatMap(writeTargets).map(targetKey));
    const moving = writes.filter((write, index) => index === 0 || writeTargets(write).some((target) => stuckTargets.has(targetKey(target))));
    try {
      await holdTaskEdits(moving);
      for (const write of moving) await setAside(write, t("This change could not be sent for a long time. It was moved to recovery."));
    } finally { await refreshPendingCount(); }
    return moving.length;
  });
}

/** Whether a durable queued write matches. Callers judge a write by what it
 *  acts on (writeTargets in lib/pendingWriteTargets), never by parsing its path. */
export async function hasPendingWrite(matches: (write: PendingWrite) => boolean): Promise<boolean> {
  return (await queueRows()).some(matches);
}

// Each page starts with its own queue lanes and refusal counter. In tests a
// previous page's refusal must not gate the next page's unrelated task reads.
registerModuleState({ name: "writeQueue", scope: "page", clear: () => {
  stopRetry();
  forgetAbandonedAttempts();
  replayWaiters.clear();
  awaitingElsewhere.clear();
  unsettled.clear();
  unsettledFields.clear();
  replayRejectionRevision = writeEpoch = 0;
  drainInFlight = drainAfter = null;
  drainBegun = false;
  wasOnline = false;
  writeTail = adopting = recording = Promise.resolve();
} });
