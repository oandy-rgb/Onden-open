// Who answers for an AI role (migration 319): the answerer program's report on its polls and claims, the owner's own name
// for an external service, and the mode kept on each claimed session. Informational only: nothing here allows or refuses
// anything, so the tests check what is stored and shown, and that a malformed report never fails a poll.
//
// SAFETY: skips entirely unless DATABASE_URL points at a *_test database.
import { afterAll, describe, expect, it, vi } from "vitest";
import { pool, q } from "../db.js";
import { addCredential } from "../services/aiCredentials.js";
import { createToken } from "../services/agentTokens.js";
import { startSession } from "../services/agentSessions.js";
import { patchRole, roleRuntimes } from "../services/aiRoles.js";
import { AuthorityError } from "../spine/authority.js";
// @ts-expect-error — a plain .mjs program with no declaration file (packages/ai-answerer; same as aiAnswerer.integration.test.ts)
import { createClient } from "../../../ai-answerer/src/index.mjs";
import { agentWorld } from "./helpers/agentSessionFixture.js";
import { persistActor } from "./helpers/persistActor.js";

const isTestDb = /_test\b/.test(process.env.DATABASE_URL ?? "");

vi.mock("../auth.js", () => ({
  auth: {
    handler: vi.fn(async () => new Response("noop", { status: 200 })),
    api: { getSession: vi.fn(async () => null) },
    $context: Promise.resolve({ runMigrations: async () => {} }),
  },
}));
const { app } = await import("../app.js");
afterAll(async () => { delete process.env.ONDEN_SECRET_KEY; await pool.end(); });

type World = Awaited<ReturnType<typeof agentWorld>>;
const BASE = "http://onden.test";
const appFetch = (async (url: string, init?: RequestInit) => app.request(url, init)) as unknown as typeof fetch;
const roleOf = async (w: World) => (await roleRuntimes(w.ws, { actor: w.owner })).find((r) => r.actor_id === w.agent.id)!;
const codeFor = async (w: World) => (await createToken(w.agent.id, { name: "connection code", access: "write", issuedBy: w.owner.id, allowedTools: null, expiresAt: null, sessionId: null })).plaintext;
const clientFor = async (w: World, report?: unknown) => createClient({ baseUrl: BASE, connectionCode: await codeFor(w), fetch: appFetch, report });
const events = async (targetId: string) =>
  (await q<{ n: number }>(`SELECT count(*)::int AS n FROM domain_events WHERE event_type = 'AI_ROLE_SERVICE_NAMED' AND target_id = $1`, [targetId])).rows[0]!.n;

describe.skipIf(!isTestDb)("the answerer's report about itself (Settings › AI's one line)", () => {
  it("a managed answerer's poll shows its tool and computer; nothing reported shows nothing", async () => {
    const w = await agentWorld("rep-managed");
    expect((await roleOf(w)).answerer).toBeNull();
    await (await clientFor(w)).pending(0); // an answerer that says nothing (an older one, a hand-written script)
    expect((await roleOf(w)).answerer).toBeNull();
    await (await clientFor(w, { mode: "managed", tool: "Tool X", host: "laptop" })).pending(0);
    expect((await roleOf(w)).answerer).toEqual({ mode: "managed", tool: "Tool X", host: "laptop" });
  });

  it("an external answerer's claim records its service and the session's mode; the report switches at once", async () => {
    const w = await agentWorld("rep-external");
    await (await clientFor(w, { mode: "managed", tool: "Tool X", host: "laptop" })).pending(0);
    const md = `@${w.handle} 誰來回答？`;
    const nodeId = await w.note(md);
    const { session } = await startSession(w.ws, { actor: w.owner, nodeId, target: { blockText: md } });
    const claim = await (await clientFor(w, { mode: "external", name: "Muse" })).claim(session.id);
    expect(claim.session.id).toBe(session.id);
    expect((await roleOf(w)).answerer).toEqual({ mode: "external", service_name: "Muse" });
    const stored = await q<{ answered_by_mode: string | null }>(`SELECT answered_by_mode FROM agent_sessions WHERE id = $1`, [session.id]);
    expect(stored.rows[0]!.answered_by_mode).toBe("external");
  });

  it("the owner's own service name wins over the reported one, is recorded, and clears back; others are refused", async () => {
    const w = await agentWorld("rep-name");
    await (await clientFor(w, { mode: "external", name: "Muse" })).pending(0);
    await patchRole(w.ws, w.agent.id, { externalServiceName: "  我的助手 " }, { actor: w.owner });
    expect(await roleOf(w)).toMatchObject({ answerer: { mode: "external", service_name: "我的助手" }, external_service_name: "我的助手" });
    expect(await events(w.agent.id)).toBe(1);
    const member = await persistActor(w.ws, { id: "", name: `Member ${w.stamp}`, role: "editor", type: "human" });
    await expect(patchRole(w.ws, w.agent.id, { externalServiceName: "x" }, { actor: member })).rejects.toBeInstanceOf(AuthorityError);
    await patchRole(w.ws, w.agent.id, { externalServiceName: "" }, { actor: w.owner });
    expect(await roleOf(w)).toMatchObject({ answerer: { mode: "external", service_name: "Muse" }, external_service_name: null });
    expect(await events(w.agent.id)).toBe(2);
  });

  it("what the answerer does after the claim (ack, status, events, finish) never clears the line", async () => {
    const w = await agentWorld("rep-kept");
    const md = `@${w.handle} 誰來回答？`;
    const nodeId = await w.note(md);
    const { session } = await startSession(w.ws, { actor: w.owner, nodeId, target: { blockText: md } });
    const client = await clientFor(w, { mode: "managed", tool: "Tool X", host: "laptop" });
    const line = { mode: "managed", tool: "Tool X", host: "laptop" };
    const claim = await client.claim(session.id);
    const key = claim.mcp.token;
    expect((await roleOf(w)).answerer).toEqual(line);
    await client.event(session.id, key, { seq: 0, kind: "ack" });
    expect((await roleOf(w)).answerer).toEqual(line);
    await client.status(session.id, key);
    await client.event(session.id, key, { seq: 1, kind: "thought", text: "thinking" });
    expect((await roleOf(w)).answerer).toEqual(line);
    await client.finish(session.id, key, { status: "completed", result_markdown: "答案" });
    expect((await roleOf(w)).answerer).toEqual(line);
  });

  it("a poll without a report clears the last one: another program now answers", async () => {
    const w = await agentWorld("rep-cleared");
    await (await clientFor(w, { mode: "managed", tool: "Tool X", host: "laptop" })).pending(0);
    expect((await roleOf(w)).answerer).toEqual({ mode: "managed", tool: "Tool X", host: "laptop" });
    await (await clientFor(w)).pending(0); // the same code handed to a program that says nothing
    expect((await roleOf(w)).answerer).toBeNull();
  });

  it("a role switched to the api runtime shows no answerer line, whatever was reported before", async () => {
    const w = await agentWorld("rep-api");
    await (await clientFor(w, { mode: "managed", tool: "Tool X", host: "laptop" })).pending(0);
    expect((await roleOf(w)).answerer).not.toBeNull();
    // fixture as in aiRoleSettings ("an API role shows suggest as locked"): the switch itself is tested there
    process.env.ONDEN_SECRET_KEY = "ab".repeat(32);
    const credential = await addCredential(w.ws, { label: "test key", apiKey: "sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789WXYZ", baseUrl: "http://127.0.0.1:9", protocol: "v1_messages" }, { actor: w.owner });
    await q(`UPDATE agent_runners SET default_runtime = 'api', api_credential_id = $2, api_model = 'test-model', api_cap_choice = 'unlimited' WHERE actor_id = $1`,
      [w.agent.id, credential.id]);
    expect((await roleOf(w)).answerer).toBeNull();
  });

  it("a malformed report never fails a poll: an unknown mode is no report, an over-long name is left out", async () => {
    const w = await agentWorld("rep-bad");
    const code = await codeFor(w);
    const poll = (query: string) => app.request(`${BASE}/api/mcp/sessions/pending?wait=0&${query}`, { headers: { authorization: `Bearer ${code}` } });
    expect((await poll("answerer_mode=bogus&answerer_tool=x")).status).toBe(200);
    expect((await roleOf(w)).answerer).toBeNull();
    expect((await poll(`answerer_mode=managed&answerer_tool=${"t".repeat(81)}&answerer_host=pc`)).status).toBe(200);
    expect((await roleOf(w)).answerer).toEqual({ mode: "managed", tool: null, host: "pc" });
  });
});
