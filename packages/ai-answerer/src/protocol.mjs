// The pull protocol of docs/self-host/ai-client-on-a-machine.md as one small client.
// Two credentials, never interchangeable (routes/mcpSessions.ts):
//   connection code (the AI's own)  pending, claim
//   session key (minted by claim)   events, finish, status of that session, and that question's tools (routes/mcp.ts)
// Pure: it takes `fetch`, touches no file and logs nothing, so the loop and the tests share it.

/** A reply that was not 2xx. `status` 0 means the network failed before any reply. */
export class ProtocolError extends Error {
  /** @param {number} status @param {string} code */
  constructor(status, code) {
    super(`${status} ${code}`);
    this.name = "ProtocolError";
    this.status = status;
    this.code = code;
  }
}

/** The session key dies with the session at its deadline, so work stops a little earlier to leave time to say "failed". */
export const DEADLINE_MARGIN_MS = 5000;
/** The last progress event number a question sends (the server keeps a bounded log per session). */
export const MAX_PROGRESS_SEQ = 1900;
/** How long to wait after `claim` answered 429 (this AI already runs as many questions as it may). */
export const BUSY_RETRY_MS = 10_000;

/** Whether a session status (GET /api/mcp/sessions/:id) still takes work. @param {string} status */
export const isOpen = (status) => status === "queued" || status === "delivered" || status === "running";

/** How long to wait after a failed `pending` poll: a refused code (401/403) one minute, anything else 15 s (the doc's retry rules).
 * @param {unknown} error */
export const pollRetryMs = (error) => (error instanceof ProtocolError && (error.status === 401 || error.status === 403) ? 60_000 : 15_000);

/** When work on a question must stop: before its deadline by the margin (at most a quarter of what is left).
 * @param {string} deadlineAt @param {number} now @returns {number} epoch ms */
export function stopBy(deadlineAt, now) {
  const deadline = Date.parse(deadlineAt) || Infinity;
  const remaining = deadline - now;
  return deadline - Math.min(DEADLINE_MARGIN_MS, remaining * 0.25);
}

/** An address on the server: the base may carry a path (https://host/onden), so it is joined, not resolved. @param {string} baseUrl @param {string} path */
export const endpoint = (baseUrl, path) => `${baseUrl.replace(/\/+$/, "")}${path}`;

/** @typedef {{ system: string, messages: Array<{ role: string, content: string, jpeg?: string }> }} Rendered */
/** @typedef {{
 *   session: { id: string, deadline_at: string },
 *   note?: { id: string, space_id: string },
 *   agent?: { actor_id: string },
 *   initiator?: { actor_id: string },
 *   rendered: Rendered,
 *   mcp: { path: string, token: string },
 * }} Claim */

/**
 * What this answerer says about itself on every pending poll and claim, so the owner's Settings can show who answers.
 * Informational only, NOT a security control: any program holding the connection code can say anything here.
 * `managed`: this program launches the AI tool itself, locked to Onden's tools (`tool` = which tool, `host` = which computer).
 * `external`: an AI this program cannot launch or watch drives it step by step (`name` = the service the owner named).
 * `provider` is the company behind the AI (the adapter's own for `managed`, `--provider` for `external`).
 * The mode is always sent, even with no name: the server can only tell a managed answerer from an external one by it.
 * @typedef {{ mode: "managed", tool: string, host: string, provider?: string }
 *   | { mode: "external", name?: string, provider?: string }} AnswererReport
 */

/** An Onden tool name as the MCP routes name them. Anything else (`..`, a slash, a query) would change the request path. */
export const TOOL_NAME = /^[A-Za-z][A-Za-z0-9_]*$/;

/** The report as query parameters (a GET poll has no body; one form for both calls). @param {AnswererReport | undefined} report */
function reportQuery(report) {
  if (!report) return "";
  const fields = report.mode === "managed" ? { mode: report.mode, tool: report.tool, host: report.host, provider: report.provider }
    : { mode: report.mode, name: report.name, provider: report.provider };
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(fields)) if (v) params.set(`answerer_${k}`, v.slice(0, 80));
  return params.size ? `&${params}` : "";
}

/**
 * `connectionCode` may be a function, asked before each use: a signed-in secret renews (signIn.mjs).
 * @param {{ baseUrl: string, connectionCode: string | (() => Promise<string>), report?: AnswererReport, fetch?: typeof fetch, sleep?: (ms: number) => Promise<unknown> }} options
 */
export function createClient({ baseUrl, connectionCode, report, fetch: doFetch = fetch, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  const reported = reportQuery(report);
  const code = async () => (typeof connectionCode === "function" ? connectionCode() : connectionCode);

  /** @param {string} path @param {string} bearer @param {{ method?: string, json?: unknown, signal?: AbortSignal }} [init] */
  async function call(path, bearer, init = {}) {
    let response;
    try {
      response = await doFetch(endpoint(baseUrl, path), {
        method: init.method ?? (init.json === undefined ? "GET" : "POST"),
        headers: { authorization: `Bearer ${bearer}`, ...(init.json === undefined ? {} : { "content-type": "application/json" }) },
        body: init.json === undefined ? undefined : JSON.stringify(init.json),
        signal: init.signal,
      });
    } catch (error) {
      if (init.signal?.aborted) throw error;
      throw new ProtocolError(0, "network");
    }
    const text = await response.text();
    /** @type {any} */
    let body = null;
    try { body = text ? JSON.parse(text) : null; } catch { /* not JSON: the status still tells */ }
    if (!response.ok) throw new ProtocolError(response.status, typeof body?.error === "string" ? body.error : "http_error");
    return body;
  }

  return {
    /** Long poll: the ids of queued sessions, or [] after `wait` seconds. @param {number} wait @param {AbortSignal} [signal] */
    async pending(wait, signal) {
      const body = await call(`/api/mcp/sessions/pending?wait=${wait}${reported}`, await code(), { signal });
      return /** @type {string[]} */ ((body?.sessions ?? []).map((/** @type {{ id: string }} */ s) => s.id));
    },
    /** Take one. 409 = someone else holds it or it is closed. @param {string} id @param {boolean} [image] ask for the note's picture as a JPEG @returns {Promise<Claim>} */
    claim: async (id, image) => {
      const query = [image ? "image=jpeg" : "", reported.slice(1)].filter(Boolean).join("&");
      return call(`/api/mcp/sessions/${encodeURIComponent(id)}/claim${query && `?${query}`}`, await code(), { method: "POST", json: {} });
    },
    /** @param {string} id @param {string} sessionKey @param {{ seq: number, kind: "ack" | "thought" | "action" | "message", text?: string, tool?: string, replaces?: boolean }} event */
    event: (id, sessionKey, event) => call(`/api/mcp/sessions/${encodeURIComponent(id)}/events`, sessionKey, { json: event }),
    /** @param {string} id @param {string} sessionKey @param {AbortSignal} [signal] @returns {Promise<{ status: string }>} */
    status: (id, sessionKey, signal) => call(`/api/mcp/sessions/${encodeURIComponent(id)}`, sessionKey, { signal }),
    /** The tools this question's session key may call (REST form of MCP tools/list). @param {string} sessionKey
     *  @returns {Promise<Array<{ name: string, description: string }>>} */
    async tools(sessionKey) {
      const body = await call("/api/mcp/tools", sessionKey);
      return body?.tools ?? [];
    },
    /** Call one Onden tool with this question's session key (POST /api/mcp/tools/:toolName).
     *  @param {string} sessionKey @param {string} tool @param {unknown} args @returns {Promise<unknown>} */
    async callTool(sessionKey, tool, args) {
      if (!TOOL_NAME.test(tool)) throw new ProtocolError(400, "bad_tool");
      const body = await call(`/api/mcp/tools/${encodeURIComponent(tool)}`, sessionKey, { json: { args } });
      return body?.result;
    },
    /**
     * Hand the result back; retried up to 3 times on network failure or 5xx.
     * Sending the same result again is harmless (the server answers `replayed`).
     * @param {string} id @param {string} sessionKey
     * @param {{ status: "completed", result_markdown: string } | { status: "failed", fail_code?: string }} result
     */
    async finish(id, sessionKey, result) {
      let last;
      for (let attempt = 1; attempt <= 3; attempt++) {
        try {
          return await call(`/api/mcp/sessions/${encodeURIComponent(id)}/finish`, sessionKey, { json: result });
        } catch (error) {
          last = error;
          const retryable = error instanceof ProtocolError && (error.status === 0 || error.status >= 500);
          if (!retryable || attempt === 3) break;
          await sleep(1000 * attempt);
        }
      }
      throw last;
    },
  };
}

/** @typedef {ReturnType<typeof createClient>} Client */
/** @typedef {{ status: "completed", result_markdown: string } | { status: "failed", fail_code?: string }} Outcome */

/**
 * Take one queued question and say it started (the `ack` event, seq 0). The one claim mechanism of the managed loop and
 * external mode.
 *   started      claimed and acknowledged: the caller owes exactly one `handBack`
 *   taken        someone else holds it or it is closed (409/404): skip it
 *   busy         this AI already runs as many as it may (429): wait BUSY_RETRY_MS
 *   not_claimed  any other refusal or failure of the claim
 *   over         claimed, but the server ended it before the ack (401/404/409): nothing to send
 *   not_started  claimed, but the ack failed otherwise: the caller sends a failure
 * @param {Client} client @param {string} id @param {boolean} [image] this answerer can read the note's picture
 * @returns {Promise<{ kind: "started", claim: Claim } | { kind: "not_started", claim: Claim } | { kind: "over", code: string }
 *   | { kind: "taken" } | { kind: "busy" } | { kind: "not_claimed", code: string }>}
 */
export async function takeQuestion(client, id, image) {
  let claim;
  try {
    claim = await client.claim(id, image);
  } catch (error) {
    if (error instanceof ProtocolError && error.status === 429) return { kind: "busy" };
    if (error instanceof ProtocolError && error.code !== "image_unsupported" && (error.status === 409 || error.status === 404)) return { kind: "taken" };
    return { kind: "not_claimed", code: error instanceof ProtocolError ? error.code : "unknown" };
  }
  try {
    await client.event(claim.session.id, claim.mcp.token, { seq: 0, kind: "ack" });
  } catch (error) {
    const code = error instanceof ProtocolError ? error.code : "unknown";
    if (error instanceof ProtocolError && [401, 404, 409].includes(error.status)) return { kind: "over", code };
    return { kind: "not_started", claim };
  }
  return { kind: "started", claim };
}

/**
 * Send a claimed question's one outcome. An answer the server refuses as such (too long, empty) is sent again as a
 * failure, so the question never waits for its deadline.
 * @param {Client} client @param {string} id @param {string} sessionKey @param {Outcome} outcome
 * A failed hand-back says whether the server may still take it later (`again`: no network, 429, a 5xx) or has refused for good.
 * @returns {Promise<{ ok: true, sent: Outcome } | { ok: false, code: string, again: boolean }>}
 */
export async function handBack(client, id, sessionKey, outcome) {
  try {
    await client.finish(id, sessionKey, outcome);
    return { ok: true, sent: outcome };
  } catch (error) {
    const refused = error instanceof ProtocolError && error.status >= 400 && error.status < 500 && ![401, 404, 409].includes(error.status);
    if (outcome.status === "completed" && refused) {
      return handBack(client, id, sessionKey, { status: "failed", fail_code: error.code === "reply_too_long" ? "reply_too_long" : "reply_rejected" });
    }
    const again = !(error instanceof ProtocolError) || error.status === 0 || error.status === 429 || error.status >= 500;
    return { ok: false, code: error instanceof ProtocolError ? error.code : "unknown", again };
  }
}
