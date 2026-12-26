// The program that answers for a person's own AI tool (packages/ai-answerer), against the real routes:
// pending → claim → ack → tool → finish, with a stand-in executable for the tool. The tool's own safety
// flags are proved in the package's adapter test; here the question is whether the loop and the
// server agree: answered, failed, timed out, cancelled, finish retried, one question at a time.
//
// SAFETY: skips entirely unless DATABASE_URL points at a *_test database.

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { pool } from "../db.js";
import { createToken } from "../services/agentTokens.js";
import { cancel, configureRunner, loadRunner, loadSession, startSession } from "../services/agentSessions.js";
// @ts-expect-error — a plain .mjs program with no declaration file (packages/ai-answerer; same as browserShimsCrypto.test.ts)
import { createAdapters, createClient, runLoop } from "../../../ai-answerer/src/index.mjs";
// @ts-expect-error — plain .mjs, see above
import { writeFakeTool } from "../../../ai-answerer/src/testing/fakeTool.mjs";
// @ts-expect-error — plain .mjs, see above
import { main as answererCli } from "../../../ai-answerer/src/cli.mjs";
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
type World = Awaited<ReturnType<typeof agentWorld>>;
type Adapter = { id: string; label: string; detect: () => Promise<unknown>; run: (input: { system: string; prompt: string; mcpUrl: string; sessionKey: string; deadline: number; signal?: AbortSignal }) => Promise<unknown> };

let tool = "";
let recordFile = "";
let toolDir = "";
afterAll(async () => { if (toolDir) await rm(toolDir, { recursive: true, force: true }); });
beforeAll(async () => {
  const dir = toolDir = await mkdtemp(join(tmpdir(), "answerer-it-"));
  tool = await writeFakeTool(dir);
  recordFile = join(dir, "record.json");
  // As the command line and the desktop app do at start: the tool's self-check runs once, before any question.
  // (A check started by a test whose tool hangs would keep every later question waiting until the check's deadline.)
  expect(await createAdapters({ command: tool, env: toolEnv() })[0]!.detect()).toMatchObject({ ok: true });
});

// HOME: the self-check puts a secret file in the tool's home folder; keep it out of the real one.
const toolEnv = (extra: Record<string, string> = {}) => ({ ...process.env, HOME: toolDir, FAKE_TOOL_RECORD: recordFile, ...extra });
const realAdapter = (extra: Record<string, string> = {}) => createAdapters({ command: tool, env: toolEnv(extra) })[0]!;

async function codeFor(w: World) {
  return (await createToken(w.agent.id, { name: "connection code", access: "write", issuedBy: w.owner.id, allowedTools: null, expiresAt: null, sessionId: null })).plaintext;
}
async function ask(w: World, text: string) {
  const md = `@${w.handle} ${text}`;
  const nodeId = await w.note(md);
  const { session } = await startSession(w.ws, { actor: w.owner, nodeId, target: { blockText: md } });
  return { nodeId, session };
}
/** The app as `fetch`; `intercept` may answer a request itself. */
const appFetch = (intercept?: (url: string, init?: RequestInit) => Response | undefined) =>
  (async (url: string, init?: RequestInit) => intercept?.(url, init) ?? app.request(url, init)) as unknown as typeof fetch;

/** Run the loop until `done()` holds, then stop it. */
async function runUntil(w: World, adapter: Adapter, done: () => Promise<boolean>, opts: { fetch?: typeof fetch; log?: string[]; sleep?: (ms: number) => Promise<unknown> } = {}) {
  const controller = new AbortController();
  const sleep = opts.sleep;
  const client = createClient({ baseUrl: BASE, connectionCode: await codeFor(w), fetch: opts.fetch ?? appFetch(), sleep: async () => {} });
  const loop = runLoop({ client, adapter, baseUrl: BASE, signal: controller.signal, waitSeconds: 1, cancelPollMs: 150, log: (l: string) => opts.log?.push(l), ...(sleep ? { sleep } : {}) });
  const until = Date.now() + 25_000;
  while (!(await done()) && Date.now() < until) await new Promise((r) => setTimeout(r, 100));
  controller.abort();
  await loop;
}
const statusOf = async (id: string) => (await loadSession(id))!.status;
const finished = (id: string) => async () => !["queued", "delivered", "running"].includes(await statusOf(id));

describe.skipIf(!isTestDb)("what the server remembers of an answerer polling", () => {
  const poll = (code: string) => app.request("/api/mcp/sessions/pending?wait=0", { headers: { authorization: `Bearer ${code}` } });

  it("a poll with a working key stamps the role's last-polled time; a refused key stamps nothing", async () => {
    const w = await agentWorld("ans-seen");
    expect((await loadRunner(w.ws, { actorId: w.agent.id }))!.runner_seen_at).toBeNull();
    const refused = await poll("ondt_not_a_real_key");
    expect([401, 403]).toContain(refused.status);
    expect((await loadRunner(w.ws, { actorId: w.agent.id }))!.runner_seen_at).toBeNull();
    expect((await poll(await codeFor(w))).status).toBe(200);
    expect((await loadRunner(w.ws, { actorId: w.agent.id }))!.runner_seen_at).not.toBeNull();
  });
});

describe.skipIf(!isTestDb)("an answerer busy with one question still counts as connected", () => {
  it("claim, progress, status check and result each refresh the time; a call with a key that is not valid does not", async () => {
    const w = await agentWorld("ans-busy");
    const { session } = await ask(w, "長時間的問題");
    const code = await codeFor(w);
    const seenAgo = async () => Date.now() - new Date((await loadRunner(w.ws, { actorId: w.agent.id }))!.runner_seen_at ?? 0).getTime();
    const makeOld = () => pool.query("UPDATE agent_runners SET runner_seen_at = now() - interval '10 minutes' WHERE actor_id = $1", [w.agent.id]);
    const call = (path: string, token: string, body?: unknown) => app.request(`/api/mcp/sessions/${path}`, {
      method: body === undefined ? "GET" : "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body),
    });

    await makeOld();
    const claimed = await call(`${session.id}/claim`, code, {});
    expect(claimed.status).toBe(200);
    expect(await seenAgo()).toBeLessThan(60_000);
    const key = (await claimed.json()).mcp.token as string;

    await makeOld();
    await call(`${session.id}/events`, key, { seq: 0, kind: "ack" });
    expect(await seenAgo()).toBeLessThan(60_000);

    await makeOld();
    await call(session.id, key);
    expect(await seenAgo()).toBeLessThan(60_000);

    await makeOld(); // negative control: a key that is not valid is nobody's activity
    await call(session.id, "ondt_not_a_real_key");
    await call(`${session.id}/events`, "ondt_not_a_real_key", { seq: 1, kind: "ack" });
    expect(await seenAgo()).toBeGreaterThan(9 * 60_000);

    await makeOld();
    await call(`${session.id}/finish`, key, { status: "completed", result_markdown: "好" });
    expect(await seenAgo()).toBeLessThan(60_000);
  });
});

describe.skipIf(!isTestDb)("ai answering program against the backend", () => {
  it("answers: the reply lands in the note, the tool got the question and a session key that works against the MCP endpoint", async () => {
    const w = await agentWorld("ans-ok");
    const { nodeId, session } = await ask(w, "這則筆記在講什麼？");
    let mcpInitialize: Response | undefined;
    const adapter = realAdapter({ FAKE_TOOL_ANSWER: "這是答案" });
    const probing: Adapter = { ...adapter, run: async (input) => {
      mcpInitialize = await app.request(input.mcpUrl, {
        method: "POST", headers: { authorization: `Bearer ${input.sessionKey}`, "content-type": "application/json", accept: "application/json, text/event-stream" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "t", version: "0" } } }),
      });
      return adapter.run(input);
    } };
    await runUntil(w, probing, finished(session.id));
    expect(await loadSession(session.id)).toMatchObject({ status: "completed" });
    expect(await w.body(nodeId)).toContain("這是答案");
    expect(mcpInitialize?.status).toBe(200);
    const record = JSON.parse(await (await import("node:fs/promises")).readFile(recordFile, "utf8"));
    expect(record.stdin).toContain("這則筆記在講什麼？");
  });

  it("fails the session (agent_error) when the tool reports an error, and keeps going", async () => {
    const w = await agentWorld("ans-fail");
    const { session } = await ask(w, "會失敗");
    await runUntil(w, realAdapter({ FAKE_TOOL_MODE: "error" }), finished(session.id));
    expect(await loadSession(session.id)).toMatchObject({ status: "failed", fail_code: "agent_error" });
  });

  it("kills a tool that runs past the session deadline and fails the session", async () => {
    const w = await agentWorld("ans-late");
    await configureRunner(w.ws, w.agent.id, { handle: w.handle, timeoutSeconds: 5 }, { actor: w.owner });
    const { session } = await ask(w, "太慢");
    const log: string[] = [];
    await runUntil(w, realAdapter({ FAKE_TOOL_MODE: "hang" }), finished(session.id), { log });
    expect(await loadSession(session.id)).toMatchObject({ status: "failed", fail_code: "agent_error" });
    expect(log.join("\n")).toContain("timeout");
  }, 30_000);

  it("stops the tool when the person cancels", async () => {
    const w = await agentWorld("ans-cancel");
    const { session } = await ask(w, "取消我");
    const adapter = realAdapter({ FAKE_TOOL_MODE: "hang" });
    const results: unknown[] = [];
    const watching: Adapter = { ...adapter, run: async (input) => {
      const result = await adapter.run(input);
      results.push(result);
      return result;
    } };
    let cancelled = false;
    await runUntil(w, watching, async () => {
      if (!cancelled && (await statusOf(session.id)) === "running") { cancelled = true; await cancel(session.id, { actor: w.owner }); }
      return results.length > 0;
    });
    expect(results).toEqual([{ ok: false, reason: "cancelled" }]);
    expect(await statusOf(session.id)).toBe("cancelled");
  });

  it("retries finish after a lost response and still completes exactly once", async () => {
    const w = await agentWorld("ans-retry");
    const { nodeId, session } = await ask(w, "重送");
    let finishCalls = 0;
    const flaky = appFetch((url) => {
      if (url.endsWith("/finish") && ++finishCalls <= 2) return new Response("{}", { status: 503 });
      return undefined;
    });
    await runUntil(w, realAdapter({ FAKE_TOOL_ANSWER: "只寫一次" }), finished(session.id), { fetch: flaky });
    expect(finishCalls).toBe(3);
    expect(await statusOf(session.id)).toBe("completed");
    const body = await w.body(nodeId);
    expect(body.split("只寫一次")).toHaveLength(2);
  });

  it("takes one question at a time: the second waits until the first is answered", async () => {
    const w = await agentWorld("ans-serial");
    const first = await ask(w, "第一個");
    const second = await ask(w, "第二個");
    let release = () => {};
    const gate = new Promise<void>((r) => { release = r; });
    const order: string[] = [];
    const adapter = realAdapter();
    const gated: Adapter = { ...adapter, run: async (input) => {
      order.push(input.prompt.includes("第一個") ? "first" : "second");
      if (order.length === 1) await gate;
      return adapter.run(input);
    } };
    let probed = false;
    await runUntil(w, gated, async () => {
      if (order.length === 1 && !probed) {
        probed = true;
        await new Promise((r) => setTimeout(r, 600)); // long enough for a second claim if the loop were parallel
        expect(order).toEqual(["first"]);
        expect(await statusOf(second.session.id)).toBe("queued");
        release();
      }
      return (await statusOf(first.session.id)) === "completed" && (await statusOf(second.session.id)) === "completed";
    });
    expect(order).toEqual(["first", "second"]);
  });

  it("waits a minute when the connection code is refused, and never spins", async () => {
    const w = await agentWorld("ans-401");
    const waits: number[] = [];
    const controller = new AbortController();
    const client = createClient({ baseUrl: BASE, connectionCode: "ondt_wrong", fetch: appFetch() });
    await runLoop({
      client, adapter: realAdapter(), baseUrl: BASE, signal: controller.signal, waitSeconds: 1,
      sleep: async (ms: number) => { waits.push(ms); if (waits.length >= 2) controller.abort(); },
    });
    expect(waits).toEqual([60_000, 60_000]);
    void w;
  });

  it("external mode: next → tools → call → finish against the real routes, the session key only in the program's state", async () => {
    const w = await agentWorld("ans-external");
    const { nodeId, session } = await ask(w, "外部模式的問題");
    const keyFile = join(toolDir, "external.key");
    const { writeFile } = await import("node:fs/promises");
    await writeFile(keyFile, await codeFor(w), { mode: 0o600 });
    const printed: string[] = [];
    const ext = async (args: string[], stdin = "") => {
      const lines: string[] = [];
      const code = await answererCli(["external", ...args, "--key-file", keyFile, "--wait", "1", "--name", "Muse"],
        { ONDEN_SERVER_URL: "http://127.0.0.1", ONDEN_AI_STATE_FILE: join(toolDir, "external-state.json") }, {
        out: (l: string) => lines.push(l), err: (l: string) => lines.push(l), readStdin: async () => stdin, fetch: appFetch(), sleep: async () => {},
      });
      printed.push(...lines);
      return { code, json: JSON.parse(lines.join("\n")) };
    };
    const next = await ext(["next"]);
    expect(next).toMatchObject({ code: 0, json: { id: session.id } });
    expect(next.json.question).toContain("外部模式的問題");
    expect(await statusOf(session.id)).toBe("running");
    const tools = await ext(["tools"]);
    expect(tools.json.tools.map((t: { name: string }) => t.name)).toContain("getNode");
    const call = await ext(["call", "getNode", JSON.stringify({ id: nodeId })]);
    expect(call).toMatchObject({ code: 0, json: { ok: true, result: { id: nodeId } } });
    expect(await ext(["finish"], "外部的答案")).toMatchObject({ code: 0, json: { ok: true, status: "completed" } });
    expect(await statusOf(session.id)).toBe("completed");
    expect(await w.body(nodeId)).toContain("外部的答案");
    expect(printed.join("\n")).not.toMatch(/ondt_[A-Za-z0-9_-]{8,}/);
  });
});
