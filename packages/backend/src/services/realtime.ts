// Realtime hub — blind-tick fan-out for the SSE stream (/api/events/stream).
//
// SECURITY MODEL (pinned, see the SSE route): the channel is a read-side
// DELIVERY HINT, never a third rail. No message here may be the only place a
// fact exists, and no message carries content: a tick is exactly
//
//   { kind: "changed", latest: <highest committed domain_event id> }
//   { kind: "effects" }                       (an outbox row changed status)
//
// — no target ids, no titles, no event types. Leak surface is zero BY
// CONSTRUCTION: clients react to a tick by refetching the existing
// read-policy-filtered endpoints (/api/sync?since, /api/events, /api/inbox…),
// so the read policy stays implemented in exactly one place. `latest` is safe
// to share: domain_events.id is a workspace-global bigserial whose high-water
// mark is already returned by /api/sync to every authenticated caller.
//
// One tick names ids: { kind: "rows", table, op, ids | all } — which rows of a
// synced table a committed statement touched, heard from the database itself
// (migration 257's trigger → NOTIFY onden_rows → services/rowsChanged.ts). It
// is the only tick that names anything, so the SSE route filters its ids by the
// read policy per connection (routes/events.ts) before a page sees them.
//
// SCOPE: the blind ticks come from this process (afterCommit); row ticks come
// from the database, so every process that listens hears every writer.
//
// Producers must notify AFTER commit (spine/txHooks.afterCommit), never
// inside the transaction. Bursts coalesce: at most one flush per ~250ms,
// carrying the highest event id seen in the window.
import { log } from "../logger.js";
import { startTicker } from "../ticker.js";

/** How a statement changed rows of a synced table. */
export type RowOp = "insert" | "update" | "delete";

export type RealtimeTick =
  | { kind: "changed"; latest: number }
  | { kind: "effects" }
  // A permission change bumped the workspace membership epoch. Blind like the
  // others: the epoch is safe to share (it carries no content — just "the read
  // set may have moved"); the client reacts by reconciling membership against the
  // read-policy-filtered endpoints. Lets the client RAISE its fail-closed gate at
  // commit time instead of waiting for the next poll to notice the epoch.
  | { kind: "membership_changed"; epoch: number }
  // Rows of a synced table changed (services/rowsChanged.ts, from the database's own notification): which table, how, and the ids its
  // trigger names, or `all` when there were too many to name. Unlike the ticks above it names ids, so the SSE route passes on only the
  // ones the person may read (routes/events.ts); in this process it is the whole change.
  | { kind: "rows"; table: string; op: RowOp; ids: string[] }
  | { kind: "rows"; table: string; op: RowOp; all: true };

type Listener = (tick: RealtimeTick) => void;

const COALESCE_MS = 250;

const listeners = new Set<Listener>();
let pendingLatest: number | null = null;
let pendingEffects = false;
let pendingMembershipEpoch: number | null = null;
let flushTimer: NodeJS.Timeout | null = null;

function flush(): void {
  flushTimer = null;
  const ticks: RealtimeTick[] = [];
  if (pendingLatest !== null) {
    ticks.push({ kind: "changed", latest: pendingLatest });
    pendingLatest = null;
  }
  if (pendingEffects) {
    ticks.push({ kind: "effects" });
    pendingEffects = false;
  }
  if (pendingMembershipEpoch !== null) {
    ticks.push({ kind: "membership_changed", epoch: pendingMembershipEpoch });
    pendingMembershipEpoch = null;
  }
  for (const tick of ticks) {
    for (const listener of [...listeners]) {
      try { listener(tick); } catch (e) { log.error("realtime", "listener failed", { err: e }); }
    }
  }
}

function scheduleFlush(): void {
  if (flushTimer) return; // a flush is already pending — the burst coalesces into it
  flushTimer = setTimeout(flush, COALESCE_MS);
  // Never hold the process open for a pending tick (tests, graceful shutdown).
  flushTimer.unref?.();
}

/** A domain event committed. Coalesces; the flushed tick carries the highest id. */
export function notifyChanged(latestEventId: string | number): void {
  const id = Number(latestEventId);
  if (!Number.isFinite(id) || id <= 0) return;
  pendingLatest = Math.max(pendingLatest ?? 0, id);
  scheduleFlush();
}

/** An outbox row changed status (enqueued / approved / done / dead / retry). */
export function notifyEffects(): void {
  pendingEffects = true;
  scheduleFlush();
}

/** A permission change bumped the membership epoch. Coalesces to the highest. */
export function notifyMembershipChanged(epoch: number): void {
  const e = Number(epoch);
  if (!Number.isFinite(e)) return;
  pendingMembershipEpoch = Math.max(pendingMembershipEpoch ?? 0, e);
  scheduleFlush();
}

// Row changes go out on their own short window: a screen waits for them (a task list after a save), so they do not wait for the
// 250 ms of the blind ticks; the window only folds the statements of one commit, which arrive together.
const ROWS_COALESCE_MS = 15;
// More ids than this for one table and operation in a window become `all`.
const ROWS_MAX_IDS = 1_000;
const pendingRows = new Map<string, { table: string; op: RowOp; ids: Set<string> | "all" }>();
let rowsTimer: NodeJS.Timeout | null = null;

function flushRows(): void {
  rowsTimer = null;
  const ticks: RealtimeTick[] = [...pendingRows.values()].map(({ table, op, ids }) =>
    ids === "all" ? { kind: "rows", table, op, all: true } : { kind: "rows", table, op, ids: [...ids] });
  pendingRows.clear();
  for (const tick of ticks) {
    for (const listener of [...listeners]) {
      try { listener(tick); } catch (e) { log.error("realtime", "listener failed", { err: e }); }
    }
  }
}

/** A committed statement changed rows of a synced table (services/rowsChanged.ts). Folds the changes of a short window per table and
 *  operation. Cost to keep in mind: each open stream filters each folded change with one readPolicy query (routes/events.ts), so a large
 *  import while many people are connected costs (changes × connections) queries; fine for one person, worth batching if that grows. */
export function notifyRows(change: { kind: string; op: RowOp; ids: string[] } | { kind: string; op: RowOp; all: true }): void {
  const key = `${change.kind}\u0000${change.op}`;
  const pending = pendingRows.get(key) ?? { table: change.kind, op: change.op, ids: new Set<string>() };
  if ("all" in change || pending.ids === "all") pending.ids = "all";
  else {
    for (const id of change.ids) pending.ids.add(id);
    if (pending.ids.size > ROWS_MAX_IDS) pending.ids = "all";
  }
  pendingRows.set(key, pending);
  if (rowsTimer) return;
  rowsTimer = setTimeout(flushRows, ROWS_COALESCE_MS);
  rowsTimer.unref?.();
}

/** Subscribe to flushed ticks. Returns the unsubscribe function. */
export function subscribeRealtime(listener: Listener): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/**
 * `subscribeRealtime` plus a heartbeat every `heartbeatMs`, for a held-open stream: the client tells a half-open
 * connection from a quiet one by the heartbeat. Returns one stop function for both.
 */
export function subscribeRealtimeWithHeartbeat(
  listener: Listener, onHeartbeat: () => void, heartbeatMs: number,
): () => void {
  const unsubscribe = subscribeRealtime(listener);
  const stopHeartbeat = startTicker(heartbeatMs, onHeartbeat);
  return () => { unsubscribe(); stopHeartbeat(); };
}
