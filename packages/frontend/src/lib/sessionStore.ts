// Who is signed in, as the app reads it at boot and keeps up to date: GET
// /api/auth/get-session and POST /api/auth/sign-out, over plain fetch.
//
// better-auth's client does the same and about 14 KiB gzip more, which every
// first load paid for; only the sign-in form needs the rest of it (authActions,
// loaded on use). What this keeps the same as that client, because LoginGate
// depends on it:
//   - `isPending` only while there is no session yet to show;
//   - a 401 drops the session; any other failure (another status, no answer)
//     keeps the last one and reports `error`, which is "cannot reach the server";
//   - an unchanged answer keeps the same `data` object;
//   - it checks again when the person comes back to the tab (at most every
//     FOCUS_REFETCH_MIN_MS) or the network returns, and when another tab
//     signs out.
// The server does not set `session.deferSessionRefresh`, so there is no second
// POST get-session to make.

import { onAppResume } from "./appResume";
import { authBaseUrl } from "./authUrl";
import { isBrowserOnline } from "./browserNetwork";
import { registerModuleState } from "./moduleState";

type SessionData = {
  user: { id: string; name: string; email: string; createdAt?: string; image?: string | null };
  session: Record<string, unknown>;
};
/** An answered refusal carries its `status`; a request that never got an answer is the thrown error. */
type SessionError = Error & { status?: number; code?: string };
type AuthAnswer<T> = { data: T | null; error: SessionError | null };
type SessionState = {
  data: SessionData | null;
  error: SessionError | null;
  isPending: boolean;
  refetch: () => Promise<void>;
};

/** The sign-in check (GET get-session, LoginGate) gives up after this long, like the boot's other reads
 *  (lib/api readWithDeadline). On a Wi-Fi with no way out a request is neither answered nor failed until the
 *  connection times out (minutes on a tablet, #2361), and the page waited on 「Loading…」 for all of it; a check that
 *  fails is "cannot reach the server", and LoginGate opens the account this device last verified, offline. Only that
 *  read: signing in, out or up keeps waiting for its answer. */
const SESSION_CHECK_DEADLINE_MS = 15_000;
/** Coming back to the tab again within this long does not ask again. */
const FOCUS_REFETCH_MIN_MS = 5_000;
/** Other tabs of this origin hear a sign-out here. */
const CHANNEL = "onden-session";

async function authRequest<T>(path: string, init: RequestInit): Promise<AuthAnswer<T>> {
  const response = await fetch(`${authBaseUrl()}/api/auth/${path}`, { ...init, credentials: "include" });
  const text = await response.text();
  if (!response.ok) {
    let body: object = {};
    try { body = JSON.parse(text) ?? {}; } catch { /* a proxy's error page: the status says enough */ }
    return { data: null, error: Object.assign(new Error(response.statusText), body, { status: response.status }) };
  }
  // Text that is not JSON (a captive portal's page) throws: no answer from the server.
  return { data: text ? JSON.parse(text) as T : null, error: null };
}

/** One check, with the deadline. Rejects when there is no answer. */
export async function getSession(signal?: AbortSignal): Promise<AuthAnswer<SessionData>> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new DOMException("Session check timed out", "TimeoutError")), SESSION_CHECK_DEADLINE_MS);
  const giveUp = () => controller.abort(signal?.reason);
  signal?.addEventListener("abort", giveUp, { once: true });
  try {
    const answer = await authRequest<SessionData>("get-session", { method: "GET", signal: controller.signal });
    return answer.data && !answer.data.user ? { data: null, error: null } : answer;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", giveUp);
  }
}

const listeners = new Set<() => void>();
let flight: AbortController | null = null;
let state: SessionState = { data: null, error: null, isPending: true, refetch: refetchSession };

function publish(next: Partial<SessionState>): void {
  state = { ...state, ...next };
  for (const listener of [...listeners]) listener();
}

/** Ask again now; a check still in flight is dropped for this one. Never rejects. */
export async function refetchSession(): Promise<void> {
  flight?.abort();
  const mine = (flight = new AbortController());
  publish({ isPending: state.data === null, error: null });
  let answer: AuthAnswer<SessionData>;
  try { answer = await getSession(mine.signal); }
  catch (error) { answer = { data: null, error: error as SessionError }; }
  if (flight !== mine) return;
  flight = null;
  if (answer.error) {
    publish({ data: answer.error.status === 401 ? null : state.data, error: answer.error, isPending: false });
  } else {
    const same = JSON.stringify(state.data) === JSON.stringify(answer.data);
    publish({ data: same ? state.data : answer.data, error: null, isPending: false });
  }
}

/** Ends the session on the server. Rejects when there is no answer. */
export async function signOut(): Promise<AuthAnswer<unknown>> {
  const answer = await authRequest<unknown>("sign-out", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
  if (!answer.error) {
    if (typeof BroadcastChannel !== "undefined") {
      const channel = new BroadcastChannel(CHANNEL);
      channel.postMessage("signout");
      channel.close();
    }
    void refetchSession();
  }
  return answer;
}

let stop: (() => void) | null = null;

function start(): () => void {
  let askedOnResumeAt = -Infinity;
  const first = setTimeout(() => { void refetchSession(); }, 0);
  const offResume = onAppResume(() => {
    if (!isBrowserOnline() || Date.now() - askedOnResumeAt < FOCUS_REFETCH_MIN_MS) return;
    askedOnResumeAt = Date.now();
    void refetchSession();
  });
  const channel = typeof BroadcastChannel === "undefined" ? null : new BroadcastChannel(CHANNEL);
  if (channel) channel.onmessage = () => { signOutListeners.forEach((told) => told()); void refetchSession(); };
  return () => { clearTimeout(first); offResume(); channel?.close(); };
}

const signOutListeners = new Set<() => void>();
/** Hears that another tab of this origin signed out, while this page watches its session. Kept as long as the page lives. */
export function onSignOutElsewhere(listener: () => void): void { signOutListeners.add(listener); }

/** For useSyncExternalStore. The first listener starts the check and the watching; the last one to leave stops it. */
export function subscribeSession(listener: () => void): () => void {
  listeners.add(listener);
  stop ??= start();
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) { stop?.(); stop = null; }
  };
}

export const sessionSnapshot = (): SessionState => state;

// The page keeps it as long as it lives; a test starts with nothing known.
registerModuleState({
  name: "sessionStore", scope: "page",
  clear: () => { flight?.abort(); flight = null; stop?.(); stop = null; listeners.clear(); state = { data: null, error: null, isPending: true, refetch: refetchSession }; },
});
