// A stand-in Onden server for the external mode tests (tests only): the pull protocol and the REST tool surface, with
// every request recorded (method, path, Authorization) so a test can see which credential went where.
import { createServer } from "node:http";

export const CONNECTION_CODE = "ondt_CONNECTION_c0de";
export const SESSION_KEY = "ondt_SESSION_KEY_5e55";

/**
 * @param {{ deadlineInMs?: number, noDeadline?: boolean, claimStatus?: number, pendingStatus?: number, finishFailures?: number, ids?: string[], jpeg?: string }} [behaviour]
 */
export async function startFakeServer(behaviour = {}) {
  /** @type {Array<{ method: string, path: string, auth: string, body: any, at: number }>} */
  const requests = [];
  const state = { ...behaviour, status: "running", ids: behaviour.ids ?? ["s1"] };
  const server = createServer((req, res) => {
    let raw = "";
    req.on("data", (d) => { raw += d; });
    req.on("end", () => {
      const url = new URL(req.url ?? "/", "http://x");
      const auth = String(req.headers.authorization ?? "");
      const body = raw ? JSON.parse(raw) : null;
      requests.push({ method: req.method ?? "", path: url.pathname + url.search, auth, body, at: Date.now() });
      const send = (/** @type {number} */ code, /** @type {unknown} */ value) => { res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(value)); };
      const session = auth === `Bearer ${SESSION_KEY}`, code = auth === `Bearer ${CONNECTION_CODE}`;
      const p = url.pathname;
      if (p === "/api/mcp/sessions/pending") {
        if (state.pendingStatus) return send(state.pendingStatus, { error: "unauthorized" });
        if (!code) return send(401, { error: "unauthorized" });
        return send(200, { sessions: state.ids.map((id) => ({ id })) });
      }
      const m = p.match(/^\/api\/mcp\/sessions\/([^/]+)(?:\/(claim|events|finish))?$/);
      if (m && m[2] === "claim") {
        if (!code) return send(401, { error: "unauthorized" });
        if (state.claimStatus) return send(state.claimStatus, { error: "conflict" });
        if (state.jpeg && url.searchParams.get("image") !== "jpeg") return send(409, { error: "image_unsupported" });
        state.ids = [];
        return send(200, {
          session: { id: m[1], deadline_at: state.noDeadline ? null : new Date(Date.now() + (state.deadlineInMs ?? 60_000)).toISOString() },
          rendered: { system: "You answer in the note.", messages: [{ role: "user", content: "What is due Friday?", ...(state.jpeg ? { jpeg: state.jpeg } : {}) }] },
          mcp: { path: "/api/mcp/protocol", token: SESSION_KEY },
        });
      }
      if (m && !session) return send(401, { error: "unauthorized" });
      if (m && m[2] === "events") return send(200, { ok: true });
      if (m && m[2] === "finish") {
        if (state.finishFailures) { state.finishFailures--; return send(503, { error: "unavailable" }); }
        state.status = body.status;
        return send(200, { status: body.status, replayed: false });
      }
      if (m) return send(200, { id: m[1], status: state.status });
      if (p === "/api/mcp/tools") return session ? send(200, { tools: [{ name: "searchNodes", description: "Find notes" }] }) : send(401, { error: "unauthorized" });
      const t = p.match(/^\/api\/mcp\/tools\/([^/]+)$/);
      if (t) {
        if (!session) return send(401, { error: "unauthorized" });
        if (t[1] !== "searchNodes") return send(404, { error: "unknown_tool" });
        return send(200, { ok: true, result: { hits: [{ title: "Friday plan" }], query: body.args.query } });
      }
      send(404, { error: "not_found" });
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", () => r(undefined)));
  const address = /** @type {import("node:net").AddressInfo} */ (server.address());
  return {
    url: `http://127.0.0.1:${address.port}`,
    requests,
    state,
    close: () => new Promise((r) => server.close(() => r(undefined))),
  };
}
