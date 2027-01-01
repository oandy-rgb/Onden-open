// When a device exchanges with its centre by itself (docs/architecture/proposals/own-node-transport-2026-11-22.md §2.4, §2.5; batch 10). Every exchange is the same
// one call as the manual 「現在同步」 (services/peerJoin.ts runHubExchange → services/peerExchange.ts exchangeWithHub, which runs one at a time per workspace); this
// file only decides WHEN, and what the device's screen says of the last one.
//
//   startPeerSchedule()      server.ts on a desktop's backend, browser/peerNode.ts on the browser version: one periodic job (backgroundJobs.ts) that looks every few seconds whether an exchange is due;
//                            and, as the database closes (Onden quits: packages/desktop/src/serverEntry.mjs ends the pool), one exchange, waited for at most
//                            PUSH_BEFORE_CLOSING_MS (dbClose.ts onBeforePoolEnd). Those 3 seconds are inside dbClose's own 5-second limit for all closing work, not
//                            added to it. Exchanges run one at a time: when a scheduled one is still running as Onden closes, the one before closing queues behind it
//                            and may not start within its time (the running one is then the last push). Either way closing stays bounded and loses nothing.
//   scheduleAfter(…)         what an exchange's outcome means for the next one (pure; the `hub` row keeps `next_try_at` and `failures`)
//   hubSyncOf(row)           the screen's view of the `hub` row (services/peerJoin.ts joinScreenState)
//   unsentOf(…)              how many things this device changed that the centre does not hold yet (the same screen; the browser version's save line)
//
// AN EXCHANGE IS DUE (§2.4), unless the last outcome stopped the schedule (below) or the backoff's time has not come:
//   at start          the first look after the backend is up
//   after a write     this database wrote (sync_clock.next_seq moved since the last exchange), and nothing more for WRITE_QUIET_MS, or WRITE_AT_MOST_MS since the first
//                     write that waits. Taking the centre's bundle numbers nothing (the stamp triggers stand aside for a merge, spine/stamps.ts), except the rows
//                     a merge sends again (allocateMergeStamp), which are this node's writes for the centre: those ask for one more exchange, and that one ends it
//   on the clock      PULL_EVERY_MS after the last one (the centre may hold the phone's writes, which a device learns of only by asking)
// The centre never calls a device (§2.1); there is no other trigger. A device that is not joined, or with the switch off, does nothing at all.
//
// WHAT AN OUTCOME MEANS (§2.5; `kindOfOutcome`):
//   done      the next on the clock; the failures count goes back to 0
//   retry     no answer (no connection, time out, a fault), a bundle one end could not take because of a fault in its code (it goes through once that end is
//             updated), or one whose pages did not all arrive: backoff 30 s, 1, 2, 4, 8, 16 minutes, at most 30 minutes, counted in `failures`
//   soon      the other end is busy taking a bundle or joining: again in a minute, not counted
//   wait      something that may come right by itself (the clocks apart, another person in the workspace): asked again on the clock, so it goes on by itself once
//             it holds again (§2.5 "假設恢復成立時自動接著交換")
//   stop      the owner has to act (removed, the server restored, two copies, a gap only a new join closes, versions apart, a bundle that cannot be taken): no
//             exchange runs by itself until one by hand goes through. Any code this file does not know stops too: a new refusal never turns into a loop.

import { startPeriodicJob, type PeriodicJob } from "../backgroundJobs.js";
import { onBeforePoolEnd } from "../dbClose.js";
import { db } from "../dbKysely.js";
import { log } from "../logger.js";
import type { PeerHubSync } from "@onden/markdown/contract";
import type { ExchangeOutcome } from "./peerExchange.js";
import { normalizeHave, unsentRowsOf, type Have } from "../spine/stampedBundle.js";
import { localNodeId } from "../spine/stamps.js";
import { TAKEDOWN_NOT_RECORDED } from "../spine/nodeHooks.js";

/** §2.4: how long the device waits after a write for the next one, and the longest a waiting write is held while the owner keeps typing. */
const WRITE_QUIET_MS = 5_000;
const WRITE_AT_MOST_MS = 30_000;
/** §2.4: how often an open device asks the centre what is new. */
const PULL_EVERY_MS = 2 * 60_000;
/** §2.5: a busy other end is asked again after this long. */
const SOON_MS = 60_000;
/** §2.5: the backoff after the n-th failure in a row (n = 1, 2, …): 30 s, then doubling, at most 30 minutes. */
const FIRST_RETRY_MS = 30_000;
const LONGEST_RETRY_MS = 30 * 60_000;
/** How often the job looks whether an exchange is due: the shortest wait above it serves (WRITE_QUIET_MS). One small read of this database each time. */
const LOOK_EVERY_MS = 5_000;

/** The wait after the `failures`-th failure in a row (1 → 30 s, 2 → 1 min, 3 → 2 min, 4 → 4 min, 5 → 8 min, 6 → 16 min, 7 and on → 30 min). Pure.
 *    retryDelayMs(3)   // 120_000 */
function retryDelayMs(failures: number): number {
  const n = Math.max(1, Math.floor(failures));
  return Math.min(LONGEST_RETRY_MS, FIRST_RETRY_MS * 2 ** Math.min(n - 1, 16));
}

type OutcomeKind = "done" | "retry" | "soon" | "wait" | "stop";

/** Refusals the other end gives while it is busy (§2.5): `peer_busy` (it is taking another bundle in segments), a join running on either end, its workspace lock
 *  taken too long (`workspace_busy`), too many requests (`rate_limited`). */
const SOON_CODES = new Set(["peer_busy", "merge_not_open", "bundle_sender_joining", "join_in_progress", "workspace_busy", "rate_limited"]);
/** What the `hub` row keeps for a `stamp_clock_ahead` the centre answered to a push: the writes ahead are the ones this device sent. The same code from taking
 *  the centre's bundle stays as it is (those writes are the centre's). Only picks a sentence, never shown.
 *    keptRefusalCode({ step: "push", code: "stamp_clock_ahead" })   // "stamp_clock_ahead_own" */
export const OWN_STAMPS_AHEAD = "stamp_clock_ahead_own";
export const keptRefusalCode = ({ step, code }: { step: string; code: string }): string => (step === "push" && code === "stamp_clock_ahead" ? OWN_STAMPS_AHEAD : code);

/** Refusals that may end by themselves: the clocks apart (the owner sets the time right), the workspace's assumptions (another person leaves, a space comes back
 *  in reach, an upgrade carries a table; services/peerExchange.ts assertOwnNodeTransport), the switch off on the centre. */
const OWNER_WAIT_CODES = ["peer_assumption_members", "peer_assumption_scope", "peer_assumption_tables", "peer_transport_off"];
const WAIT_CODES = new Set(["peer_clock_apart", "stamp_clock_ahead", OWN_STAMPS_AHEAD, ...OWNER_WAIT_CODES]);
/** No answer: the network's, never the centre's word. And a takedown the centre could not store just now (spine/nodeHooks.ts): nothing of it was
 *  taken, so the same bundle is offered again. */
const RETRY_CODES = new Set(["peer_unreachable", TAKEDOWN_NOT_RECORDED]);
/** A bundle one end could not take because of a fault in that end's code (spine/receivedDerivation.ts `deriving`; services/stuckBundle.ts keeps on which notes):
 *  the same bundle fails until that end runs a version without the fault, so it is offered again with the backoff of no answer, never stopped for good. */
const AFTER_A_FIX_CODES = new Set(["bundle_derivation_failed"]);
/** The centre refused a word of the version it had said it reads (services/peerExchange.ts PEER_EXCHANGE_VERSION): the device forgot that version and the next
 *  exchange leaves the word out. Counted with the backoff like no answer, so a centre that keeps saying a version it does not read is not asked again and again. */
const CENTRE_OLDER_CODES = new Set(["peer_centre_older"]);
/** This device could not keep its copy before offering a turn code (the browser version: its storage full, or failing for a moment; browser/peerNode.ts): nothing was
 *  sent. Space may come free without the owner doing anything here, so it is asked again with the backoff of no answer, never stopped for good. */
const COPY_NOT_KEPT_CODES = new Set(["peer_copy_not_kept"]);

/** Pages of a bundle did not all arrive, in either direction: a push in several requests whose first ones the centre dropped (it restarted between two;
 *  spine/pushRequests.ts), or a pulled bundle with a page missing. Nothing was taken and the next exchange sends the whole again. */
const PAGES_LOST_CODES = new Set(["bundle_page_missing"]);

/** Whether a refusal stands until the owner does something: every refusal that stops the schedule, a workspace a device may not take part of
 *  (another person in it, rows its owner does not read) and the switch off on the centre. Not so for a busy or unreachable centre, or clocks apart
 *  (those are set right without a decision about this device).
 *    lastsUntilTheOwnerActs("peer_revoked")   // true */
export function lastsUntilTheOwnerActs(code: string): boolean {
  return OWNER_WAIT_CODES.includes(code) || kindOfOutcome({ done: false, code }) === "stop";
}

/** What an exchange's outcome means for the next (see the top). `null`: a fault that is no refusal (thrown), counted like no answer. Pure.
 *    kindOfOutcome({ done: false, step: "push", code: "peer_revoked" })   // "stop" */
function kindOfOutcome(outcome: Pick<ExchangeOutcome, "done"> & { code?: string } | null): OutcomeKind {
  if (outcome === null) return "retry";
  if (outcome.done) return "done";
  const code = outcome.code ?? "";
  if (RETRY_CODES.has(code) || AFTER_A_FIX_CODES.has(code) || CENTRE_OLDER_CODES.has(code) || COPY_NOT_KEPT_CODES.has(code) || PAGES_LOST_CODES.has(code)) return "retry";
  if (SOON_CODES.has(code)) return "soon";
  if (WAIT_CODES.has(code)) return "wait";
  return "stop";
}

/** The `hub` row's schedule after an outcome: when the next exchange is due by itself (null: not until one by hand goes through) and the failures in a row. Pure.
 *    scheduleAfter({ done: false, step: "have", code: "peer_unreachable" }, 2, now)   // { nextTryAt: new Date(now + 120_000), failures: 3 } */
export function scheduleAfter(outcome: Parameters<typeof kindOfOutcome>[0], failures: number, nowMs: number): { nextTryAt: Date | null; failures: number } {
  switch (kindOfOutcome(outcome)) {
    case "done": return { nextTryAt: new Date(nowMs + PULL_EVERY_MS), failures: 0 };
    case "retry": return { nextTryAt: new Date(nowMs + retryDelayMs(failures + 1)), failures: failures + 1 };
    case "soon": return { nextTryAt: new Date(nowMs + SOON_MS), failures };
    case "wait": return { nextTryAt: new Date(nowMs + PULL_EVERY_MS), failures };
    case "stop": return { nextTryAt: null, failures };
  }
}

/** The columns of the `hub` row the schedule and the screen read. */
export type HubScheduleRow = {
  joined_from: string | null; last_success_at: Date | null; last_attempt_at: Date | null; last_refusal_code: string | null; last_refusal_at: Date | null;
  next_try_at: Date | null; failures: number;
};

/** The screen's view of the `hub` row (§5.1; @onden/markdown/contract PeerHubSync says each standing). Pure.
 *    hubSyncOf(row)   // { standing: "retrying", lastSyncAt: "2026-12-06T13:40:00.000Z", refusal: "peer_unreachable", nextTryAt: "…" } */
export function hubSyncOf(row: HubScheduleRow): Omit<PeerHubSync, "stuckOn" | "unsent" | "waitUntil"> {
  const lastSyncAt = row.last_success_at?.toISOString() ?? null;
  const nextTryAt = row.next_try_at?.toISOString() ?? null;
  const refusedLast = row.last_refusal_at !== null && row.last_refusal_code !== null && (row.last_success_at === null || row.last_refusal_at > row.last_success_at);
  if (!refusedLast) return { standing: lastSyncAt ? "synced" : "never", lastSyncAt, refusal: null, nextTryAt };
  const kind = kindOfOutcome({ done: false, code: row.last_refusal_code! });
  const standing = kind === "retry" ? "retrying" : kind === "stop" ? "stopped" : "waiting";
  return { standing, lastSyncAt, refusal: row.last_refusal_code, nextTryAt };
}

/** Whether an exchange is due by itself now (see the top), from the `hub` row and what the schedule saw of this database's writes. Pure.
 *    exchangeDue(row, { seq: 41, seqAtLastExchange: 40, firstWriteAt, lastWriteAt }, Date.now()) */
function exchangeDue(row: HubScheduleRow, writes: WriteWatch, nowMs: number, started: boolean): boolean {
  if (row.joined_from === null) return false;
  const { standing } = hubSyncOf(row);
  if (standing === "stopped") return false;
  // the start is a trigger of its own, whatever the last run's backoff said
  if (!started) return true;
  if (row.next_try_at !== null && row.next_try_at.getTime() <= nowMs) return true;
  // while the last one failed or was refused, a write waits for the backoff's time: it would meet the same answer
  if (standing !== "synced" && standing !== "never") return false;
  return writesWaiting(writes, nowMs);
}

/** What the schedule saw of this database's own writes: `seq` its write counter now, `seqAtLastExchange` the counter an exchange left; the times the counter was
 *  first and last seen to move since then. */
type WriteWatch = { seq: number | null; seqAtLastExchange: number | null; firstWriteAt: number | null; lastWriteAt: number | null };

/** A write waits and its time has come: quiet for WRITE_QUIET_MS, or waiting WRITE_AT_MOST_MS. Pure. */
function writesWaiting(w: WriteWatch, nowMs: number): boolean {
  if (w.seq === null || w.seqAtLastExchange === null || w.seq <= w.seqAtLastExchange || w.firstWriteAt === null || w.lastWriteAt === null) return false;
  return nowMs - w.lastWriteAt >= WRITE_QUIET_MS || nowMs - w.firstWriteAt >= WRITE_AT_MOST_MS;
}

/** The schedule's view of a write after a look: the counter `seq` read now, at `nowMs`. Pure. */
function watchAfterLook(w: WriteWatch, seq: number | null, nowMs: number): WriteWatch {
  if (seq === null) return w;
  if (w.seqAtLastExchange === null) return { seq, seqAtLastExchange: seq, firstWriteAt: null, lastWriteAt: null };
  if (seq <= w.seqAtLastExchange) return { ...w, seq };
  const moved = w.seq === null || seq > w.seq;
  return { seq, seqAtLastExchange: w.seqAtLastExchange, firstWriteAt: w.firstWriteAt ?? nowMs, lastWriteAt: moved ? nowMs : w.lastWriteAt };
}

/** The schedule's view after an exchange that started when the counter was `seqAtStart`: every write before it was offered. Pure. */
const watchAfterExchange = (seqAtStart: number | null): WriteWatch => ({ seq: seqAtStart, seqAtLastExchange: seqAtStart, firstWriteAt: null, lastWriteAt: null });

// ── The job ─────────────────────────────────────────────────────────────────────────────────────────────────────────

/** How the schedule reaches the rest of the device (services/peerJoin.ts gives the real ones; a test gives its own). `exchange` is one exchange, null when this
 *  device has not joined; `noteFault` keeps a fault that was thrown on the `hub` row like a refusal (`retry`); `readRow` the `hub` row (null: not paired);
 *  `writeCounter` this database's write counter (sync_clock.next_seq; null before its first write). */
export type ScheduleDeps = {
  on(): boolean;
  readRow(): Promise<HubScheduleRow | null>;
  writeCounter(): Promise<number | null>;
  exchange(): Promise<ExchangeOutcome | null>;
  noteFault(): Promise<void>;
  now(): number;
};

/** One look of the schedule; `state` is what it carries between looks. */
async function lookOnce(deps: ScheduleDeps, state: { started: boolean; writes: WriteWatch; looking: boolean }): Promise<void> {
  // the job's timer does not wait for a pass: a look that starts while the last one (its exchange) still runs would read the row before that exchange noted its
  // outcome, exchange again and count one failure twice
  if (state.looking) return;
  state.looking = true;
  try { await lookAndExchange(deps, state); } finally { state.looking = false; }
}

async function lookAndExchange(deps: ScheduleDeps, state: { started: boolean; writes: WriteWatch }): Promise<void> {
  if (!deps.on()) return;
  const row = await deps.readRow();
  if (!row || row.joined_from === null) return;
  const now = deps.now();
  state.writes = watchAfterLook(state.writes, await deps.writeCounter(), now);
  if (!exchangeDue(row, state.writes, now, state.started)) return;
  state.started = true;
  const seqAtStart = state.writes.seq;
  try {
    await deps.exchange();
  } catch (err) {
    log.warn("peer", "a scheduled exchange with the server failed", { err });
    await deps.noteFault().catch((e: unknown) => log.warn("peer", "the failure of an exchange was not noted", { err: e }));
  }
  state.writes = watchAfterExchange(seqAtStart);
}

/** §2.4: how long Onden waits, as it closes, for the one exchange before closing. */
const PUSH_BEFORE_CLOSING_MS = 3_000;

/** The schedule this process runs (null until startPeerSchedule), and the exchange before closing: owed until the database starts closing, then the one that runs. */
let schedule: { job: PeriodicJob; deps: ScheduleDeps } | null = null;
let beforeClosing: "owed" | { running: Promise<void>; until: number } | "done" = "owed";

/** Start the schedule (server.ts on a desktop's backend, browser/peerNode.ts on the browser version). It costs one small read of the `hub` row every LOOK_EVERY_MS while the switch is on and the device joined,
 *  and nothing at all otherwise. Starting it again while it runs changes nothing (backgroundJobs.ts keeps one job per name).
 *    startPeerSchedule(hubScheduleDeps) */
export function startPeerSchedule(deps: ScheduleDeps): void {
  const state = { started: false, looking: false, writes: { seq: null, seqAtLastExchange: null, firstWriteAt: null, lastWriteAt: null } as WriteWatch };
  // `ownSteps`: the deps run each database step through the host themselves (services/peerJoin.ts hubScheduleDeps), so a pass waiting for the centre does not
  // hold the browser worker's one queue
  const job = startPeriodicJob({ name: "peer-exchange", everyMs: LOOK_EVERY_MS, runFirstAfterMs: 0, ownSteps: true }, async () => { await lookOnce(deps, state); });
  if (schedule?.job !== job) schedule = { job, deps };
  beforeClosing = "owed";
}

/** As the database closes (§2.4 "關掉之前"): the schedule stops, and one exchange runs, waited for at most PUSH_BEFORE_CLOSING_MS. Not pushed in time is not lost: the
 *  writes are in this database and the next start's first exchange sends them; past its time the exchange is left, and ending the pool under it loses nothing (its
 *  writes each commit in their own transaction, and the turn code it offered was kept before it was sent: services/peerExchange.ts). A device that is not joined,
 *  whose schedule stopped, or with the switch off, does nothing. Never throws. */
async function exchangeBeforeClosing(): Promise<void> {
  const deps = schedule?.deps;
  schedule?.job.stop();
  if (beforeClosing === "owed") {
    beforeClosing = "done";
    if (!deps?.on()) return;
    const row = await deps.readRow().catch(() => null);
    if (!row || row.joined_from === null || hubSyncOf(row).standing === "stopped") return;
    const running = deps.exchange().then(() => undefined, (err: unknown) => { log.warn("peer", "the exchange before closing failed", { err }); });
    beforeClosing = { running, until: Date.now() + PUSH_BEFORE_CLOSING_MS };
    void running.then(() => { beforeClosing = "done"; });
  }
  const current = beforeClosing;
  if (typeof current !== "object") return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<void>((resolve) => { timer = setTimeout(resolve, Math.max(0, current.until - Date.now())); });
  await Promise.race([current.running, late]);
  clearTimeout(timer);
  if (typeof beforeClosing === "object") log.info("peer", "the exchange before closing took longer than it may; the next start sends what is left", {});
}

// Closing the database (dbClose.ts): the exchange before closing, while a schedule runs in this process (a desktop's backend). Its one job is owed
// until closing starts it: work closing starts, not work left running (`startedByClosing`).
onBeforePoolEnd("peer-exchange-before-closing", {
  startedByClosing: true,
  pending: () => {
    if (schedule === null || beforeClosing === "done") return 0;
    return beforeClosing === "owed" || beforeClosing.until > Date.now() ? 1 : 0;
  },
  drain: exchangeBeforeClosing,
});

/** What the device keeps of how far its centre holds its own writes (the `hub` row's `last_peer_have`, written at each exchange that went through:
 *  services/peerJoin.ts): a Have of this device's own origin only. Pure.
 *    heldOfOwn({ content_nodes: 42, spaces: 7 }, own)   // { content_nodes: { [own]: 42 }, spaces: { [own]: 7 } } */
export function heldOfOwn(centreHolds: Readonly<Record<string, number>>, own: string): Record<string, Record<string, number>> {
  return Object.fromEntries(Object.entries(centreHolds).map(([label, n]) => [label, { [own]: n }]));
}

/**
 * How many things this device changed that its centre does not hold yet (@onden/markdown/contract PeerHubSync `unsent`): the rows (a note, a tag on a note, a
 * space, a setting…) with a write of this device's own origin past what the centre held of that label after the last exchange that went through (`heldHave`, the
 * `hub` row's `last_peer_have`; null before the first: the centre is known to hold none). A row is counted once however often it changed. The same rule as the
 * bundle's own "changed rows" (spine/stampedBundle.ts readBundlePages), for one origin, so what is counted here is what the next push sends.
 *    await unsentOf(workspaceId, row.last_peer_have)   // 3
 */
export async function unsentOf(workspaceId: string, heldHave: unknown): Promise<number> {
  const own = await localNodeId().catch(() => null);
  if (own === null) return 0;
  let held: Have = {};
  try { held = heldHave === null || heldHave === undefined ? {} : normalizeHave(heldHave); }
  catch { held = {}; } // a kept value this version cannot read counts as nothing held: every change made here is then said to be unsent, never fewer
  return unsentRowsOf(workspaceId, own, held);
}

/** How many positions of this node's own earlier versions (note_version_positions) lie past `held`, the number the centre holds of this node's history.
 *  `unsentOf` counts rows only: a version can be here, its note sent, and the version not yet held (its drawing's chunks still on their way).
 *    await versionsPast(workspaceId, centreHas[HISTORY_LABEL]?.[own] ?? 0)   // 0 */
export async function versionsPast(workspaceId: string, held: number): Promise<number> {
  const own = await localNodeId();
  const row = await db.selectFrom("note_version_positions").select((eb) => eb.fn.countAll<string>().as("n"))
    .where("workspace_id", "=", workspaceId).where("origin", "=", own).where("seq", ">", String(held)).executeTakeFirst();
  return Number(row?.n ?? 0);
}

/** This database's write counter (sync_clock.next_seq of `workspaceId`), null before its first write. */
export async function writeCounterOf(workspaceId: string): Promise<number | null> {
  const row = await db.selectFrom("sync_clock").select("next_seq").where("workspace_id", "=", workspaceId).executeTakeFirst();
  return row ? Number(row.next_seq) : null;
}
