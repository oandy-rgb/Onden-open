import { Hono } from "hono";
import { z } from "zod";
import { AI_NAME_MAX } from "@onden/markdown";
import type { ActorCtx } from "../types.js";
import { ActorGoneError, requireActor } from "../spine/actor.js";
import { actorStillCurrent } from "../spine/currentActor.js";
import { toolOnError } from "../httpError.js";
import { checkRateLimit } from "../services/agentTools/index.js";
import { subscribeRealtime } from "../services/realtime.js";
import {
  AgentSessionError, appendEvent, claimSession, finish, loadSession, pendingSessions,
} from "../services/agentSessions.js";
import { recordAnswererReport, touchRunnerSeen, type AnswererReport } from "../services/aiRoles.js";
import { parseBody, parseQuery, uuidParam } from "./params.js";
import { parseCount } from "../services/paging.js";

// The runner's side of an agent session (proposal §3.3; the runner always
// PULLS). Under /api/mcp because a bearer token reaches nothing else
// (index.ts). Two kinds of token, never interchangeable:
//   resident token (the agent's own)  GET /pending, POST /:id/claim (both may carry the answerer's report: AnswererReportQuery)
//   session token (minted by claim)   POST /:id/events, POST /:id/finish, GET /:id
// Every handler is a thin call into services/agentSessions.ts; errors are the
// AgentSessionError codes (httpError.ts), rate limits the shared 429.

const router = new Hono<{ Variables: { actor: ActorCtx | null } }>();
router.onError(toolOnError);

const MAX_WAIT_SECONDS = 25;
/** Metered per agent, apart from the tool calls' own 60/min (agentTools/rateLimit.ts). */
const PULL_PER_MINUTE = 60;
const EVENTS_PER_MINUTE = 240;

/** Resolve on the next committed-event tick, the timeout or the client leaving. */
function nextTick(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const done = () => { clearTimeout(timer); unsubscribe(); signal.removeEventListener("abort", done); resolve(); };
    const unsubscribe = subscribeRealtime((tick) => { if (tick.kind === "changed") done(); });
    const timer = setTimeout(done, ms);
    signal.addEventListener("abort", done);
  });
}

const ReportText = z.string().trim().min(1).max(AI_NAME_MAX).optional().catch(undefined);
/** How the answerer says it runs (services/aiRoles.ts AnswererReport: informational, not a security control), from the
 *  optional `answerer_*` query parameters of a poll or a claim. Anything malformed is no report: it never fails a request. */
const AnswererReportQuery = z.object({
  answerer_mode: z.enum(["managed", "external"]).optional().catch(undefined),
  answerer_tool: ReportText, answerer_host: ReportText, answerer_name: ReportText,
}).transform((query): AnswererReport | null =>
  query.answerer_mode === "managed" ? { mode: "managed", tool: query.answerer_tool ?? null, host: query.answerer_host ?? null }
  : query.answerer_mode === "external" ? { mode: "external", name: query.answerer_name ?? null }
  : null);

// GET /api/mcp/sessions/pending?wait=25 — the sessions this runner can take.
// Long poll: with none and wait > 0 it holds until a domain event commits (a
// new session's AGENT_SESSION_STARTED is one) and looks again, up to `wait`
// seconds, so a mention reaches the runner in about a second. A token revoked or run out while it waited is a 401 like at its
// start: the identity is asked again once, before the answer (waking on a tick only reads the queue, never the token).
router.get("/pending", async (c) => {
  const actor = requireActor(c.get("actor"));
  await checkRateLimit(`agent:pull:${actor.id}`, PULL_PER_MINUTE);
  await recordAnswererReport(actor.id, parseQuery(c, AnswererReportQuery)); // "the runner is online" is computed from this
  const wait = parseCount(c.req.query("wait"), { fallback: 0, min: 0, max: MAX_WAIT_SECONDS });
  if (wait === null) return c.json({ error: `wait must be 0–${MAX_WAIT_SECONDS}` }, 400);
  const until = Date.now() + wait * 1000;
  let sessions = await pendingSessions(actor);
  while (sessions.length === 0 && Date.now() < until && !c.req.raw.signal.aborted) {
    await nextTick(until - Date.now(), c.req.raw.signal);
    sessions = await pendingSessions(actor);
  }
  // A client that already left gets no answer to ask about.
  if (!c.req.raw.signal.aborted && !(await actorStillCurrent(actor))) throw new ActorGoneError();
  return c.json({ sessions });
});

// POST /api/mcp/sessions/:id/claim — atomic take (409 when held by another or no longer open).
router.post("/:id/claim", async (c) => {
  const actor = requireActor(c.get("actor"));
  await checkRateLimit(`agent:pull:${actor.id}`, PULL_PER_MINUTE);
  const report = parseQuery(c, AnswererReportQuery);
  await recordAnswererReport(actor.id, report);
  return c.json(await claimSession(uuidParam(c, "id"), { actor, acceptsImage: c.req.query("image") === "jpeg", answeredByMode: report?.mode ?? null }));
});

/** The session of a session token's URL: its agent, its token. */
async function ownSession(actor: ActorCtx, id: string) {
  const session = await loadSession(id);
  if (!session || session.agent_actor_id !== actor.id) throw new AgentSessionError("not_found", "session not found", 404);
  return session;
}

// GET /api/mcp/sessions/:id — the status, so a runner can notice a cancel without writing a log line.
router.get("/:id", async (c) => {
  const actor = requireActor(c.get("actor"));
  const s = await ownSession(actor, c.req.param("id"));
  await touchRunnerSeen(actor.id); // the answerer asks every few seconds while it works: this is what keeps a long answer "connected"
  return c.json({ id: s.id, status: s.status, fail_code: s.fail_code, deadline_at: s.deadline_at });
});

const EventBody = z.object({
  seq: z.number().int(),
  kind: z.enum(["ack", "thought", "action", "message", "error", "result"]),
  text: z.string().max(20_000).optional(),
  tool: z.string().max(200).optional(),
  target_id: z.string().max(200).optional(),
  replaces: z.boolean().optional(), // a `message` that starts over: the text sent before it is not part of the answer
});

// POST /api/mcp/sessions/:id/events — progress line; kind "ack" starts the run.
router.post("/:id/events", async (c) => {
  const actor = requireActor(c.get("actor"));
  await checkRateLimit(`agent:events:${actor.id}`, EVENTS_PER_MINUTE);
  await touchRunnerSeen(actor.id);
  const body = await parseBody(c, EventBody);
  return c.json(await appendEvent(c.req.param("id"), { actor, seq: body.seq, kind: body.kind, text: body.text, tool: body.tool, targetId: body.target_id, replaces: body.replaces }));
});

const FinishBody = z.discriminatedUnion("status", [
  z.object({ status: z.literal("completed"), result_markdown: z.string() }),
  z.object({ status: z.literal("failed"), fail_code: z.string().max(60).optional() }),
]);

// POST /api/mcp/sessions/:id/finish — the final answer (the server writes the reply) or the failure.
router.post("/:id/finish", async (c) => {
  const actor = requireActor(c.get("actor"));
  await touchRunnerSeen(actor.id);
  const body = await parseBody(c, FinishBody);
  const { session, replayed } = await finish(c.req.param("id"), body.status === "completed"
    ? { actor, status: "completed", markdown: body.result_markdown }
    : { actor, status: "failed", failCode: body.fail_code });
  return c.json({ status: session.status, fail_code: session.fail_code, reply_event_id: session.reply_event_id, replayed });
});

export default router;
