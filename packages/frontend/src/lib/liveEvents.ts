import { getApiBase } from "./api";
import { onAppResume } from "./appResume";
import { deviceId } from "./deviceId";
import { registerModuleState } from "./moduleState";
import { onPageHide } from "./pageHide";

// The live stream — subscribe to the backend's blind-tick SSE stream
// (GET /api/events/stream) through ONE shared EventSource for the whole tab.
//
// A tick is a delivery HINT, never a fact: the channel carries only
//   { kind: "changed", latest: <event id> }   a domain event committed
//   { kind: "effects" }                       an outbox row changed status
//   { kind: "membership_changed", epoch }     a permission change
//   { kind: "rows", table, op, ids | all }    rows of a synced table changed; the ids are
//                                             only notes this person may read (the server filters)
// — no titles, no event types. Consumers react by refetching the
// existing read-policy-filtered endpoints, so nothing new can leak here and
// reconnect recovery is a plain refetch (nothing is lost with the socket).
//
// Ticks: "changed" (a domain event committed, with its id), "effects" (an
// outbox row changed status), "membership_changed" (a permission change, with
// the new epoch). WHO refreshes WHAT on each — and the stream reopening, the
// tab becoming visible, the echo of this tab's own writes — is decided in
// lib/liveInvalidation.ts, the only subscriber of this stream.
//
// ONLY WHILE SHOWN: an HTTP/1.1 server gives a browser six connections per address, shared by all its tabs, and
// an open stream holds one for as long as it lives: a sixth tab with its own stream would never load. So a hidden page lets its stream go and opens it again when shown. Hidden is one more outage (below), and
// the reopened stream makes its subscribers catch up.
//
// DEGRADATION: when the EventSource is down (SSE unsupported, proxy buffering,
// server restart) registrations keep a slow fallback poll (~60s,
// liveInvalidation `pollMs`); reconnects use exponential backoff (1s → 30s
// cap) and reset on success.

/** How a statement changed rows of a synced table (the server's services/rowsChanged.ts). */
type RowOp = "insert" | "update" | "delete";

export type LiveTick =
  | { kind: "changed"; latest: number }
  | { kind: "effects" }
  | { kind: "membership_changed"; epoch: number }
  // Rows of a synced table changed: the ids are only notes this person may read (filtered by the server), or `all`.
  | { kind: "rows"; table: string; op: RowOp; ids: string[] }
  | { kind: "rows"; table: string; op: RowOp; all: true };

type TickListener = (tick: LiveTick) => void;
type ConnListener = (connected: boolean) => void;

const RECONNECT_BASE_MS = 1_000;
const RECONNECT_MAX_MS = 30_000;
// The server sends a `data:` heartbeat every 25 s (EventSource can't see `:`
// comments). No frame at all for this long ⇒ the connection is half-open (a
// phone that changed network): drop it and reconnect.
const SILENCE_LIMIT_MS = 60_000;
const WATCHDOG_MS = 15_000;

const tickListeners = new Set<TickListener>();
const connListeners = new Set<ConnListener>();
let source: EventSource | null = null;
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
let backoffMs = RECONNECT_BASE_MS;
let connected = false;
let lastFrameAt = 0;
let stopVisibility: (() => void) | null = null;
let watchdog: ReturnType<typeof setInterval> | null = null;

function stopWatchdog(): void {
  if (watchdog) { clearInterval(watchdog); watchdog = null; }
}

function dropSilentStream(es: EventSource): void {
  es.close();
  if (source === es) source = null;
  stopWatchdog();
  setConnected(false);
  scheduleReconnect();
}

function setConnected(next: boolean): void {
  if (connected === next) return;
  connected = next;
  for (const l of [...connListeners]) {
    try { l(next); } catch { /* listener error — isolate */ }
  }
}

/** Is the shared stream currently open? (Consumers use this to choose the
 *  slow-fallback poll cadence vs their original one.) */
export function isLiveConnected(): boolean {
  return connected;
}

function parseTick(raw: string): LiveTick | null {
  try {
    const parsed = JSON.parse(raw) as { kind?: unknown; latest?: unknown; epoch?: unknown };
    if (parsed?.kind === "changed" && typeof parsed.latest === "number") {
      return { kind: "changed", latest: parsed.latest };
    }
    if (parsed?.kind === "effects") return { kind: "effects" };
    if (parsed?.kind === "membership_changed" && typeof parsed.epoch === "number") {
      return { kind: "membership_changed", epoch: parsed.epoch };
    }
    if (parsed?.kind === "rows") return parseRows(parsed as Record<string, unknown>);
  } catch { /* not a tick — ignore */ }
  return null;
}

function parseRows(parsed: Record<string, unknown>): LiveTick | null {
  const { table, op, ids, all } = parsed;
  if (typeof table !== "string" || (op !== "insert" && op !== "update" && op !== "delete")) return null;
  if (all === true) return { kind: "rows", table, op, all: true };
  if (Array.isArray(ids) && ids.every((id) => typeof id === "string")) return { kind: "rows", table, op, ids: ids as string[] };
  return null;
}

function connect(): void {
  if (source || typeof EventSource === "undefined" || document.visibilityState === "hidden") return;
  let es: EventSource;
  try {
    // withCredentials: the stream is auth-gated by the same session cookie as
    // every other /api route.
    // `device`: an EventSource sends no headers, and Settings › My devices counts this browser's tabs as one row (backend services/myDevices.ts)
    es = new EventSource(`${getApiBase()}/api/events/stream?device=${deviceId()}`, { withCredentials: true });
  } catch {
    scheduleReconnect();
    return;
  }
  source = es;
  lastFrameAt = Date.now();
  stopWatchdog();
  watchdog = setInterval(() => {
    if (source === es && Date.now() - lastFrameAt > SILENCE_LIMIT_MS) dropSilentStream(es);
  }, WATCHDOG_MS);
  es.onopen = () => {
    lastFrameAt = Date.now();
    backoffMs = RECONNECT_BASE_MS; // healthy again — reset the backoff ladder
    setConnected(true);
  };
  es.onmessage = (ev: MessageEvent<string>) => {
    lastFrameAt = Date.now(); // heartbeats count: they parse to no tick
    const tick = parseTick(ev.data);
    if (!tick) return;
    for (const l of [...tickListeners]) {
      try { l(tick); } catch { /* listener error — isolate */ }
    }
  };
  es.onerror = () => {
    // EventSource has its own retry, but it gives no backoff control and goes
    // permanently dead on some failures (e.g. 401 during a re-auth window) —
    // own the reconnect loop instead.
    dropSilentStream(es);
  };
}

function scheduleReconnect(): void {
  if (reconnectTimer || tickListeners.size === 0) return;
  const delay = backoffMs;
  backoffMs = Math.min(backoffMs * 2, RECONNECT_MAX_MS);
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    if (tickListeners.size > 0) connect();
  }, delay);
}

/** Close the stream and forget any pending reconnect; who listens stays. */
function release(): void {
  if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
  stopWatchdog();
  source?.close();
  source = null;
  backoffMs = RECONNECT_BASE_MS;
  setConnected(false);
}

function followVisibility(): void {
  if (stopVisibility) return;
  const undo = [onPageHide(release), onAppResume(connect, ["visible"])];
  stopVisibility = () => { for (const f of undo) f(); };
}

function teardown(): void {
  stopVisibility?.();
  stopVisibility = null;
  release();
}

/** Subscribe to ticks on the shared stream (open while there is a subscriber
 *  and the page is shown). Returns the unsubscribe function. */
export function subscribeLiveTicks(onTick: TickListener, onConnection?: ConnListener): () => void {
  tickListeners.add(onTick);
  if (onConnection) {
    connListeners.add(onConnection);
    onConnection(connected);
  }
  followVisibility();
  connect();
  return () => {
    tickListeners.delete(onTick);
    if (onConnection) connListeners.delete(onConnection);
    if (tickListeners.size === 0) teardown();
  };
}

/** Tests only: drop all listeners and close the shared stream. */
export function _resetLiveEventsForTests(): void {
  tickListeners.clear();
  connListeners.clear();
  teardown();
}
registerModuleState({ name: "liveEvents", scope: "page", clear: _resetLiveEventsForTests });
