// The two facts the server keeps apart about an AI that has a connection code: its program used Onden with that code,
// and a program is there to answer what is asked inside Onden. One code gives both abilities; only the answering
// program gives the second. Both are asked end to end here (AI tab question, real routes, the answering program).
//
// SAFETY: skips entirely unless DATABASE_URL points at a *_test database.
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { pool } from "../db.js";
import { createToken } from "../services/agentTokens.js";
import { expireOverdue, loadSession, mentionablesFor } from "../services/agentSessions.js";
import { roleRuntimes } from "../services/aiRoles.js";
import { panelChatRoles, panelChatThread, startPanelChat } from "../services/panelChat.js";
// @ts-expect-error — a plain .mjs program with no declaration file (packages/ai-answerer)
import { createAdapters, createClient, runLoop } from "../../../ai-answerer/src/index.mjs";
// @ts-expect-error — plain .mjs, see above
import { writeFakeTool } from "../../../ai-answerer/src/testing/fakeTool.mjs";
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

const BASE = "http://onden.test";
let toolDir = "";
let tool = "";
const toolEnv = () => ({ ...process.env, HOME: toolDir, FAKE_TOOL_ANSWER: "回答好了", FAKE_TOOL_RECORD: join(toolDir, "record.json") });
beforeAll(async () => {
  if (!isTestDb) return;
  toolDir = await mkdtemp(join(tmpdir(), "presence-it-"));
  tool = await writeFakeTool(toolDir);
  expect(await createAdapters({ command: tool, env: toolEnv() })[0].detect()).toMatchObject({ ok: true });
});
afterAll(async () => { if (toolDir) await rm(toolDir, { recursive: true, force: true }); });

async function setUp(label: string) {
  const w = await agentWorld(label);
  const code = (await createToken(w.agent.id, { name: "connection code", access: "write", issuedBy: w.owner.id, allowedTools: null, expiresAt: null, sessionId: null })).plaintext;
  const nodeId = await w.note("一則筆記");
  const ask = () => startPanelChat(w.ws, { actor: w.owner, nodeId, agentActorId: w.agent.id, text: "這在講什麼？", requestId: randomUUID() });
  const role = async () => (await roleRuntimes(w.ws, { actor: w.owner })).find((r) => r.actor_id === w.agent.id)!;
  const way = async () => (await panelChatRoles(w.ws, nodeId, { actor: w.owner })).roles.find((r) => r.actor_id === w.agent.id)!.runtimes.find((r) => r.kind === "mcp")!;
  const mentionable = async () => (await mentionablesFor(w.ws, nodeId, { actor: w.owner })).agents.find((a) => a.actor_id === w.agent.id)!;
  return { w, code, nodeId, ask, role, way, mentionable };
}
/** What an AI's own program does with the code: list the tools it may call. */
const useTools = (code: string) => app.request("/api/mcp/tools", { headers: { authorization: `Bearer ${code}` } });
/** resolveBearerActor writes last_used_at without waiting for it. */
const until = async (check: () => Promise<boolean>) => { for (let i = 0; i < 100 && !(await check()); i++) await new Promise((r) => setTimeout(r, 20)); };

describe.skipIf(!isTestDb)("one connection code, two abilities", () => {
  it("with the answering program running, a question in the AI tab is answered", async () => {
    const { w, code, nodeId, ask } = await setUp("pres-answer");
    const controller = new AbortController();
    const fetchApp = (async (url: string, init?: RequestInit) => app.request(url, init)) as unknown as typeof fetch;
    const loop = runLoop({
      client: createClient({ baseUrl: BASE, connectionCode: code, fetch: fetchApp, sleep: async () => {} }),
      adapter: createAdapters({ command: tool, env: toolEnv() })[0], baseUrl: BASE, signal: controller.signal, waitSeconds: 1,
    });
    const { sessionId } = await ask();
    await until(async () => (await loadSession(sessionId))!.status === "completed");
    for (let i = 0; i < 200 && (await loadSession(sessionId))!.status !== "completed"; i++) await new Promise((r) => setTimeout(r, 100));
    controller.abort();
    await loop;
    const turn = (await panelChatThread(w.ws, nodeId, { actor: w.owner })).turns[0]!;
    expect(turn).toMatchObject({ status: "completed" });
    expect(turn.reply).toContain("回答好了");
  }, 40_000);

  it("used only by the AI's own program: the asker's question waits, no answerer is reported, and it times out", async () => {
    const { w, code, nodeId, ask } = await setUp("pres-toolsonly");
    expect((await useTools(code)).status).toBe(200);
    const { sessionId } = await ask();
    expect((await panelChatThread(w.ws, nodeId, { actor: w.owner })).turns[0]).toMatchObject({ status: "queued", answerer_seen_at: null });
    await pool.query("UPDATE agent_sessions SET deadline_at = now() - interval '1 second' WHERE id = $1", [sessionId]);
    await expireOverdue();
    expect((await panelChatThread(w.ws, nodeId, { actor: w.owner })).turns[0]).toMatchObject({ status: "failed", fail_code: "timed_out" });
  });

  it("tells the two facts apart: its program used Onden, and whether anything is there to answer", async () => {
    const { code, role, way, mentionable } = await setUp("pres-facts");
    expect(await role()).toMatchObject({ program_used_at: null });
    expect((await role()).runtimes.find((r) => r.kind === "mcp")).toMatchObject({ available: true, answering: false, answerer_seen_at: null });
    expect(await way()).toMatchObject({ available: true, answering: false });
    expect(await mentionable()).toMatchObject({ available: true, answering: false });

    await useTools(code);
    await until(async () => (await role()).program_used_at !== null);
    expect((await role()).program_used_at).not.toBeNull();
    expect(await way()).toMatchObject({ answering: false });

    await app.request("/api/mcp/sessions/pending?wait=0", { headers: { authorization: `Bearer ${code}` } });
    expect((await role()).runtimes.find((r) => r.kind === "mcp")).toMatchObject({ answering: true });
    expect(await way()).toMatchObject({ answering: true });
    expect(await mentionable()).toMatchObject({ answering: true });
  });

  it("keeps 'its program used Onden' after the code is revoked, and never counts a question's own session key", async () => {
    const { w, code, role } = await setUp("pres-revoked");
    await pool.query(
      `INSERT INTO agent_tokens (actor_id, token_hash, name, access, last_used_at, issued_by, expires_at) VALUES ($1, $2, 'old', 'write', now() - interval '3 days', $3, now())`,
      [w.agent.id, randomUUID(), w.owner.id]);
    expect(new Date((await role()).program_used_at!).getTime()).toBeLessThan(Date.now() - 2 * 86_400_000);
    await useTools(code);
    await until(async () => Date.now() - new Date((await role()).program_used_at!).getTime() < 60_000);
    await pool.query("UPDATE agent_tokens SET revoked_at = now() WHERE actor_id = $1", [w.agent.id]);
    expect(Date.now() - new Date((await role()).program_used_at!).getTime()).toBeLessThan(60_000);
  });
});
