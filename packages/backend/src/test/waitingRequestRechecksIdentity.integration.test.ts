// A request that waits must still be the person it started as when it answers (#3105). The long poll of an AI's runner
// (/api/mcp/sessions/pending?wait=…) held a token that was revoked or ran out while it waited, and the next question
// still came back to it with the question's first words. The held-open event stream is the other response that outlives
// its request check: it has to end when its identity does. Real Postgres, the assembled app, real bearer tokens.
//
// SAFETY: skips entirely unless DATABASE_URL points at a *_test database.

import { afterAll, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import { pool, q } from "../db.js";
import { createToken, resolveBearerActor, revokeToken } from "../services/agentTokens.js";
import { startSession } from "../services/agentSessions.js";
import { apiOnError } from "../httpError.js";
import eventsRouter from "../routes/events.js";
import { mutate } from "../spine/mutate.js";
import { getWorkspaceId } from "../db.js";
import type { ActorCtx } from "../types.js";
import { agentWorld } from "./helpers/agentSessionFixture.js";

const isTestDb = /_test\b/.test(process.env.DATABASE_URL ?? "");

vi.mock("../auth.js", () => ({
  auth: {
    handler: vi.fn(async () => new Response("noop", { status: 200 })),
    api: { getSession: vi.fn(async () => null) },
    $context: Promise.resolve({ runMigrations: async () => {} }),
  },
}));
const { app } = await import("../app.js");

afterAll(async () => { await pool.end(); });

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const poll = (bearer: string, wait = 10) =>
  Promise.resolve(app.request(`/api/mcp/sessions/pending?wait=${wait}`, { headers: { authorization: `Bearer ${bearer}` } }));

/** The agent's resident token as the runner holds it, and the means to end it while a poll waits. */
async function runner(label: string) {
  const w = await agentWorld(label);
  const token = await createToken(w.agent.id, { name: "resident", access: "write", issuedBy: w.owner.id, allowedTools: null, expiresAt: null, sessionId: null });
  const ask = async (text: string) => {
    const markdown = `@${w.handle} ${text}`;
    return startSession(w.ws, { actor: w.owner, nodeId: await w.note(markdown), target: { blockText: markdown } });
  };
  return { w, token, ask };
}

describe.skipIf(!isTestDb)("a long poll that waits rechecks who it is before it answers", () => {
  it("a token revoked while it waited: the next question is a 401 and carries no preview", async () => {
    const { w, token, ask } = await runner("revoked");
    const waiting = poll(token.plaintext);
    await sleep(300);
    expect(await revokeToken(w.agent.id, token.id)).toBe(true);
    await ask("機密的問題");
    const answer = await waiting;
    expect(answer.status).toBe(401);
    const text = await answer.text();
    expect(text).not.toContain("prompt_preview");
    expect(text).not.toContain("機密的問題");
    expect(JSON.parse(text)).toEqual({ error: "unauthorized" });
  });

  it("a token that ran out while it waited: 401 as well", async () => {
    const { w, token, ask } = await runner("expired");
    const waiting = poll(token.plaintext);
    await sleep(300);
    await q(`UPDATE agent_tokens SET expires_at = now() - interval '1 second' WHERE id = $1`, [token.id]);
    await ask("過期後的問題");
    const answer = await waiting;
    expect(answer.status).toBe(401);
    expect(await answer.text()).not.toContain("prompt_preview");
    expect(w.ws).toBeTruthy();
  });

  it("a token revoked during a wait nobody asked anything in: the empty answer is a 401 too", async () => {
    const { w, token } = await runner("quiet");
    const waiting = poll(token.plaintext, 2);
    await sleep(300);
    await revokeToken(w.agent.id, token.id);
    expect((await waiting).status).toBe(401);
  });

  it("a token still valid: the question comes back with its preview", async () => {
    const { token, ask } = await runner("valid");
    const waiting = poll(token.plaintext);
    await sleep(300);
    const { session } = await ask("正常的問題");
    const answer = await waiting;
    expect(answer.status).toBe(200);
    const sessions = ((await answer.json()) as { sessions: Array<{ id: string; prompt_preview: string }> }).sessions;
    expect(sessions.map((s) => s.id)).toEqual([session.id]);
    expect(sessions[0]!.prompt_preview).toBe("正常的問題");
  });

  it("waking is not checking: a wait through many unrelated commits asks about the token only when it answers", async () => {
    const { w, token } = await runner("cost");
    const identityReads = () => spy.mock.calls.filter(([text]) => /LEFT JOIN agent_tokens t ON/.test(String((text as { text?: string })?.text ?? text))).length;
    const spy = vi.spyOn(pool, "query");
    const waiting = poll(token.plaintext, 3);
    await sleep(200);
    const startReads = identityReads(); // the request's own start
    const ws = await getWorkspaceId();
    for (let n = 0; n < 8; n++) {
      await mutate({ actor: w.owner, workspaceId: ws, authority: { kind: "open", why: "wake the waiting poll in a test" },
        event: { type: "WAKE_TEST_PING", targetType: "workspace", targetId: ws, payload: { n } }, apply: async () => {} });
      await sleep(30);
    }
    const duringWait = identityReads() - startReads;
    expect((await waiting).status).toBe(200);
    const atAnswer = identityReads() - startReads - duringWait;
    spy.mockRestore();
    expect(duringWait).toBe(0);
    expect(atAnswer).toBe(1);
  }, 15_000);
});

describe.skipIf(!isTestDb)("a poll whose client already left", () => {
  it("asks nothing about the token: there is no answer to protect", async () => {
    const { token } = await runner("aborted");
    const identityReads = () => spy.mock.calls.filter(([text]) => /LEFT JOIN agent_tokens t ON/.test(String((text as { text?: string })?.text ?? text))).length;
    const spy = vi.spyOn(pool, "query");
    const controller = new AbortController();
    const waiting = Promise.resolve(app.request("/api/mcp/sessions/pending?wait=5", { headers: { authorization: `Bearer ${token.plaintext}` }, signal: controller.signal })).catch(() => null);
    await sleep(300);
    const atStart = identityReads();
    controller.abort();
    await waiting;
    await sleep(200);
    const after = identityReads() - atStart;
    spy.mockRestore();
    expect(after).toBe(0);
  });
});

describe.skipIf(!isTestDb)("a held-open event stream ends when its identity does", () => {
  /** The stream of a bearer actor (the router harness gives it the actor the way the app's middleware would). */
  async function openStream(actor: ActorCtx) {
    const harness = new Hono<{ Variables: { actor: ActorCtx | null } }>();
    harness.onError(apiOnError);
    harness.use("*", async (c, next) => { c.set("actor", actor); await next(); });
    harness.route("/api/events", eventsRouter);
    const res = await harness.request("/api/events/stream");
    const reader = res.body!.getReader();
    return { res, reader };
  }
  const ended = async (reader: ReadableStreamDefaultReader<Uint8Array>, within: number) => {
    const deadline = Date.now() + within;
    while (Date.now() < deadline) {
      const next = await Promise.race([reader.read(), sleep(250).then(() => "waiting" as const)]);
      if (next !== "waiting" && next.done) return true;
    }
    return false;
  };

  it("revoking the token closes the stream within a few seconds", async () => {
    const { w, token } = await runner("sse-revoked");
    const actor = (await resolveBearerActor(token.plaintext))!;
    const { reader } = await openStream(actor);
    await sleep(200);
    await revokeToken(w.agent.id, token.id);
    expect(await ended(reader, 8_000)).toBe(true);
  }, 15_000);

  it("a token still valid keeps its stream open", async () => {
    const { token } = await runner("sse-valid");
    const actor = (await resolveBearerActor(token.plaintext))!;
    const { reader } = await openStream(actor);
    expect(await ended(reader, 6_500)).toBe(false);
    await reader.cancel();
  }, 15_000);
});
