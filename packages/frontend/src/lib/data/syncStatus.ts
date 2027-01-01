// Reactive pending-writes counter — the missing half of the sync story
// (P0-4): the topbar dot said online/offline but never WHAT is waiting.
// Single source of truth for "N edits not yet on the server": queueWrite
// bumps it, the reconnect drain settles it, boot seeds it from the local DB.
// Tiny external store (same pattern as lib/i18n) — no framework.

import { useSyncExternalStore } from "react";
import type { AutosaveStatus } from "./autosave";
import { getOldestPendingWriteAt, type PendingWrite } from "../localDb";
import { targetIds, targetsEntity, writeTargets, type TargetedWrite } from "../pendingWriteTargets";
import { queueRows } from "./queueRows";
import { isSendingHere } from "./sendingHere";
import { refusedWriteOwed } from "./storageSteps";

/** After this many failed sends the head of the queue counts as stuck. */
export const STUCK_AFTER_ATTEMPTS = 8;

/** Why the last attempt to send queued changes failed. The one list of reasons:
 *  the screens only turn it into a sentence (components/SyncStatus). */
export type SendFailureReason = "server" | "connection" | "signin" | "unknown";

/** The queue's head keeps failing, so everything behind it waits too:
 *  `count` writes wait, the oldest since `oldestAt` (epoch ms); `noteId` is the
 *  note the first waiting change belongs to (null when it is not about a note). */
export type StuckWrites = { count: number; oldestAt: number | null; reason: SendFailureReason; noteId: string | null };

/** Sending is failing but not yet "stuck": the queue is still retrying. */
export type SendRetry = { reason: SendFailureReason; attempts: number };

/** The queue as "waiting to sync": every pending row but those this page is sending itself (sendingHere.ts): a save on
 *  its way is not "waiting", so the counter, the stuck notice and "sync pending changes first" leave it out. */
export async function waitingWrites(): Promise<PendingWrite[]> {
  return (await queueRows()).filter((write) => !isSendingHere(write.idem_key) && !refusedWriteOwed(write.idem_key));
}

/** Every write this device has recorded and the server has not yet confirmed, as what each acts on: rows waiting in the
 *  queue AND saves on their way from this page (the row exists from `recordWrite` on). The counter above leaves the
 *  second kind out on purpose ("waiting" is work for a drain); a read's status must not: until the server answers, the
 *  value the screen shows is not yet what the server holds. Kept without bodies; `targets` were decided when the write
 *  was queued (pendingWriteTargets). Keyed by idempotency key, the identity a retry keeps. */
export type UnconfirmedWrite = TargetedWrite & { idemKey: string | null; since: number };
let unconfirmed: readonly UnconfirmedWrite[] = [];
const unconfirmedNow = new Map<string, UnconfirmedWrite>();

function publishUnconfirmed(next: readonly UnconfirmedWrite[]): void {
  if (next.length === unconfirmed.length && next.every((write, i) => write === unconfirmed[i])) return;
  unconfirmed = next;
  emit();
}

/** `since` (ms since epoch) is when this device first knew of the write; it lives with the fact so every reader of the
 *  list counts "how long unconfirmed" from the same moment. A row read back from the queue keeps the time already
 *  noted for its key (queue rows carry no time of their own). */
function summarize(write: Pick<TargetedWrite, "method" | "path" | "body" | "targets">, idemKey: string | null): UnconfirmedWrite {
  const since = (idemKey && unconfirmedNow.get(idemKey)?.since) || Date.now();
  return { idemKey, method: write.method, path: write.path, targets: writeTargets(write), since };
}

/** A write's row is about to exist (or just does): it counts as unconfirmed until `settleUnconfirmed`. */
export function noteUnconfirmed(request: { idemKey: string } & Pick<TargetedWrite, "method" | "path" | "body">): void {
  const entry = summarize(request, request.idemKey);
  unconfirmedNow.set(request.idemKey, entry);
  publishUnconfirmed([...unconfirmed.filter((write) => write.idemKey !== request.idemKey), entry]);
}

/** The server answered the write (accepted or refused: a refusal is the person's to handle, see writeRecovery). */
export function settleUnconfirmed(idemKey: string): void {
  unconfirmedNow.delete(idemKey);
  publishUnconfirmed(unconfirmed.filter((write) => write.idemKey !== idemKey));
}

/** Re-read from the queue's rows (boot, after a drain), keeping the saves this page is still sending: their row may
 *  not have been committed when the rows were read. */
function reseedUnconfirmed(rows: PendingWrite[]): void {
  const fromRows = rows.filter((row) => !refusedWriteOwed(row.idem_key)).map((row) => summarize(row, row.idem_key));
  const keys = new Set(fromRows.map((write) => write.idemKey));
  const onTheirWay = [...unconfirmedNow.values()].filter((write) => write.idemKey !== null && isSendingHere(write.idemKey) && !keys.has(write.idemKey));
  const next = [...fromRows, ...onTheirWay];
  unconfirmedNow.clear();
  for (const write of next) if (write.idemKey) unconfirmedNow.set(write.idemKey, write);
  publishUnconfirmed(next);
}

let pendingCount = 0;
/** The waiting writes of the last re-count: what `useNoteWaiting` answers from. */
let waitingRows: readonly PendingWrite[] = [];
let stuck: StuckWrites | null = null;
let stuckReason: SendFailureReason = "unknown";
let retrying: SendRetry | null = null;
let headAttempts = 0;
const listeners = new Set<() => void>();

function emit() {
  for (const l of listeners) l();
}

/** Why the latest send failed (this page's memory only); null once sending
 *  works again, or the device is offline (that has its own line). */
function noteSendFailure(reason: SendFailureReason | null): void {
  if (reason) stuckReason = reason;
  retrying = reason ? { reason, attempts: headAttempts } : null;
}

async function stuckFrom(writes: PendingWrite[]): Promise<StuckWrites | null> {
  headAttempts = writes[0]?.attempts ?? 0;
  if (retrying && retrying.attempts !== headAttempts) retrying = { ...retrying, attempts: headAttempts };
  if (!writes[0] || writes[0].attempts < STUCK_AFTER_ATTEMPTS) return null;
  // SQLite's datetime('now'): UTC without a zone.
  const queuedAt = await getOldestPendingWriteAt().catch(() => null);
  const oldestAt = queuedAt ? Date.parse(`${queuedAt.replace(" ", "T")}Z`) : NaN;
  return { count: writes.length, oldestAt: Number.isFinite(oldestAt) ? oldestAt : null, reason: stuckReason, noteId: targetIds(writes[0], "node")[0] ?? null };
}

function setStuck(next: StuckWrites | null): void {
  const same = stuck === next || (stuck && next && stuck.count === next.count && stuck.oldestAt === next.oldestAt && stuck.reason === next.reason && stuck.noteId === next.noteId);
  if (same) return;
  stuck = next;
  emit();
}

export function bumpPending(delta: number): void {
  pendingCount = Math.max(0, pendingCount + delta);
  emit();
}

export function setPending(n: number): void {
  pendingCount = Math.max(0, n);
  emit();
}

/** Re-count from the local DB (boot, and after a drain — the drain may stop
 *  mid-list on the first failure, so a recount beats arithmetic). A drain says
 *  how it ended: `sendFailure` is why it could not send, null when it did (or
 *  the device is offline); boot passes nothing and leaves what is known. */
export async function refreshPendingCount(sendFailure?: SendFailureReason | null): Promise<void> {
  if (sendFailure !== undefined) noteSendFailure(sendFailure);
  try {
    const rows = await queueRows();
    const writes = rows.filter((write) => !isSendingHere(write.idem_key) && !refusedWriteOwed(write.idem_key));
    reseedUnconfirmed(rows);
    waitingRows = writes;
    setPending(writes.length);
    const next = await stuckFrom(writes);
    if (writes.length === 0) retrying = null;
    setStuck(next);
    emit(); // the retry line follows the attempt count
  } catch {
    /* local DB unavailable (SSR/embeds) — leave the counter alone */
  }
}

export function getPendingCount(): number {
  return pendingCount;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Outside React: called whenever the pending count, stuck state or unconfirmed list changes. Returns the unsubscribe. */
export const onPendingWritesChange = subscribe;

export function usePendingWrites(): number {
  return useSyncExternalStore(subscribe, getPendingCount, () => 0);
}

export function getPendingStuck(): StuckWrites | null {
  return stuck;
}

export function usePendingStuck(): StuckWrites | null {
  return useSyncExternalStore(subscribe, getPendingStuck, () => null);
}

export function usePendingRetry(): SendRetry | null {
  return useSyncExternalStore(subscribe, () => retrying, () => null);
}

/** The queue still holds a write on this note itself. A draft forgets that on a reload; the queue does not. */
export function useNoteWaiting(noteId: string | undefined): boolean {
  return useSyncExternalStore(subscribe, () => noteId !== undefined && waitingRows.some((write) => targetsEntity(write, "node", noteId)), () => false);
}

/** The status of an autosave to show, `path` being where its writer sends: "queued" says how the save ended, so it
 *  holds only while a write to `path` is still unconfirmed, and then there is nothing to say. */
export function useShownSaveStatus(status: AutosaveStatus, path: string): AutosaveStatus {
  const waiting = useSyncExternalStore(subscribe, () => unconfirmed.some((write) => write.path === path), () => false);
  return status === "queued" && !waiting ? "idle" : status;
}

/** A write on the note, or on a part of it, is recorded here and the server has not confirmed it. */
export function hasUnconfirmedWrite(noteId: string): boolean {
  return unconfirmed.some((write) => targetIds(write, "node").includes(noteId));
}

/** The writes recorded here and not yet confirmed by the server (see `UnconfirmedWrite`). */
export function usePendingWriteList(): readonly UnconfirmedWrite[] {
  return useSyncExternalStore(subscribe, () => unconfirmed, () => unconfirmed);
}
