// The one way a device calls its centre (docs/architecture/proposals/own-node-transport-2026-11-22.md §2.1): only the centre's address (the one the owner typed
// when pairing, then kept in the device's `hub` row of sync_peers), no redirect followed, a time limit, the device's credential as a bearer.
//
//   const hubUrl = hubAddress(typed);                                    // refuses what is not a centre's address
//   const res = await callHub(hubUrl, "/api/peer/joined", { method: "POST", credential, json: { cut } });
//
// Not services/safeFetch.ts: that one is for addresses a person pastes into a note (bookmarks, feeds) and refuses private and CGNAT ranges, which is exactly
// where the owner's tailnet puts the centre. This one never takes an address from content: only from the owner's own pairing, and only that one.
import { CodedStatusError } from "../statusError.js";
import { failureCode, log } from "../logger.js";

const DEFAULT_TIMEOUT_MS = 30_000;
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);

class HubUnreachable extends CodedStatusError {}
const bad = () => new HubUnreachable(400, "peer_hub_address", "a server's address is https://name (http only for this computer itself), with no path");

/** A code a centre answers is passed on only when it looks like one of ours. */
const CENTRE_CODE = /^[a-z_]{1,64}$/;
/** The centre's "busy now, ask again shortly" answers, with the status httpError.ts gives each: passed on as they are, so the schedule asks again in a minute
 *  without counting a failure (services/peerSchedule.ts SOON_CODES). */
const CENTRE_BUSY: Readonly<Record<string, number>> = { workspace_busy: 503, rate_limited: 429 };

/** The code of a centre's answer that is not a success (status `status`, JSON `body` or null), for the caller to refuse with. The centre's busy answers (503
 *  `workspace_busy`, 429 `rate_limited`) keep their code; any other 5xx, whatever its body says, is the centre failing for now, never its word on this device, and
 *  reads like no answer (`peer_unreachable`, §2.5 first row: backoff); a 4xx passes the centre's own code on, or `fallback` when it gave none that looks like ours.
 *  The exchange (services/peerJoin.ts hubTransportOf) and the join's calls (centreRefusal) both read an answer through this one.
 *    centreCodeOf(500, { error: "internal" }, "peer_hub_refused")       // "peer_unreachable"
 *    centreCodeOf(503, { error: "workspace_busy" }, "peer_unreachable") // "workspace_busy"
 *    centreCodeOf(403, { error: "peer_revoked" }, "peer_hub_refused")   // "peer_revoked" */
export function centreCodeOf(status: number, body: unknown, fallback: string): string {
  const error = (body as { error?: unknown } | null)?.error;
  if (typeof error === "string" && CENTRE_BUSY[error] === status) return error;
  if (status >= 500) return "peer_unreachable";
  return typeof error === "string" && CENTRE_CODE.test(error) ? error : fallback;
}

/** Whether status `status` is the centre's word about this device: a 4xx, other than the ones that only say "not now" (408, a proxy gave up waiting; 429,
 *  too many requests). A 5xx is the centre, or a proxy in front of it, failing for now.
 *    centreRefused(404) // true    centreRefused(502) // false */
export const centreRefused = (status: number): boolean => status >= 400 && status < 500 && status !== 408 && status !== 429;

/** The words of a request body the centre refused because it does not know them: the keys of its `unrecognized_keys` issues when it answered 400 `bad_request`
 *  for a body its route reads strictly (httpError.ts answers a ZodError with its issues as `detail`). Empty for any other answer, or one that names something
 *  else wrong too: only a refusal of nothing but unknown words says the centre is older than the words (services/peerExchange.ts PEER_EXCHANGE_VERSION).
 *    unknownWordsOf(400, { error: "bad_request", detail: [{ code: "unrecognized_keys", keys: ["duty"], path: [] }] })   // ["duty"] */
export function unknownWordsOf(status: number, body: unknown): string[] {
  const answer = body as { error?: unknown; detail?: unknown } | null;
  if (status !== 400 || answer?.error !== "bad_request" || !Array.isArray(answer.detail) || answer.detail.length === 0) return [];
  const words: string[] = [];
  for (const issue of answer.detail as { code?: unknown; keys?: unknown; path?: unknown }[]) {
    if (issue?.code !== "unrecognized_keys" || !Array.isArray(issue.keys) || (Array.isArray(issue.path) && issue.path.length > 0)) return [];
    for (const key of issue.keys) if (typeof key === "string") words.push(key);
  }
  return words;
}

/** The centre's address as this device keeps it: `https://host[:port]`, or `http://` for this computer itself (a test, a server on the same machine); no
 *  user, path, query or fragment. Anything else is refused (400 `peer_hub_address`).
 *    hubAddress(" https://onden.tail1234.ts.net/ ")   // "https://onden.tail1234.ts.net" */
export function hubAddress(text: string): string {
  let url: URL;
  try { url = new URL(text.trim()); } catch { throw bad(); }
  if (url.username || url.password || url.search || url.hash || (url.pathname !== "/" && url.pathname !== "")) throw bad();
  if (url.protocol !== "https:" && !(url.protocol === "http:" && LOOPBACK_HOSTS.has(url.hostname))) throw bad();
  return url.origin;
}

/** Call `path` (an /api/peer route) on the centre at `hubUrl`. Answers the centre's response, whatever its status, for the caller to read; throws 503
 *  `peer_unreachable` when no answer came (no connection, the time ran out, a redirect: a centre never redirects its peer routes). `timeoutMs` bounds
 *  the whole call, the reading of the answer's body included (a stalled stream ends as an error the reader sees, never as a wait for ever). A caller that reads
 *  an open stream brings its own `signal` instead, and then ends it itself. */
export async function callHub(hubUrl: string, path: string, init: { method: "GET" | "POST" | "PUT"; credential?: string; json?: unknown; body?: BodyInit; headers?: Record<string, string>; timeoutMs?: number; signal?: AbortSignal }): Promise<Response> {
  if (!path.startsWith("/api/peer/")) throw new Error("callHub only calls the centre's /api/peer routes");
  // No connection is kept for the next call. The device applies a bundle without a turn of its event loop (PGlite), longer than
  // the centre keeps an idle connection; a call on one of those, its closing not yet read, fails as if the centre did not answer.
  // (A browser ignores this header and handles its connections itself.) The price: a centre that refuses a large upload before
  // reading it closes at once, and the refusal can read as `peer_unreachable` here; the next exchange's lists give the reason.
  const headers: Record<string, string> = { connection: "close" };
  if (init.credential) headers.authorization = `Bearer ${init.credential}`;
  if (init.headers) Object.assign(headers, init.headers);
  if (init.json !== undefined) headers["content-type"] = "application/json";
  let response: Response;
  try {
    response = await fetch(`${hubAddress(hubUrl)}${path}`, {
      // No cookie: the device is known by its credential. The browser version served at the server's own address would otherwise send the server page's sign-in.
      method: init.method, headers, credentials: "omit", redirect: "manual", signal: init.signal ?? AbortSignal.timeout(init.timeoutMs ?? DEFAULT_TIMEOUT_MS),
      ...(init.json !== undefined ? { body: JSON.stringify(init.json) } : init.body !== undefined ? { body: init.body } : {}),
    });
  } catch (e) {
    log.warn("outbound", "call to the server failed", { reason: failureCode(e) });
    throw new HubUnreachable(503, "peer_unreachable", "the server did not answer");
  }
  if (response.status >= 300 && response.status < 400) throw new HubUnreachable(503, "peer_unreachable", "the server answered with a redirect");
  return response;
}
