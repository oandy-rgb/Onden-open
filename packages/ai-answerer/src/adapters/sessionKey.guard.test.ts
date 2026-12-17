// Guard: the session key Onden mints for one question reaches no AI tool (and, in external mode, nothing the external
// agent is handed: the last describe below). Not a file under the tool's run directory,
// not its arguments or environment, not the `session/new` an ACP tool receives (owner rule 2026-11-15: the tool reaches
// Onden only through Onden's MCP server with a single-session key). One mechanism for every adapter: the tool is given
// a per-run loopback proxy (mcpProxy.mjs) with no credentials, and the proxy adds the key in memory.
// Checked from inside a stand-in tool that reads every file of its run directory, then calls the MCP address it was
// given; the upstream server here records the Authorization header the proxy sent.
import { execFile } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createClaudeCodeAdapter } from "./claudeCode.mjs";
import { createCodexAdapter } from "./codex.mjs";
import { createCopilotAdapter } from "./copilot.mjs";
import { createGeminiAdapter } from "./gemini.mjs";
import { CONNECTION_CODE, SESSION_KEY as EXTERNAL_SESSION_KEY, startFakeServer } from "../testing/fakeServer.mjs";

const SESSION_KEY = "ondt_KEY_SCAN_5c1d";

const FAKE = `#!/usr/bin/env node
const fs = require("node:fs"), path = require("node:path"), readline = require("node:readline");
const args = process.argv.slice(2);
const mode = process.env.FAKE_PROTOCOL;
if (args.includes("--version")) { console.log("9.9.9"); process.exit(0); }
if (args[0] === "auth") { console.log(JSON.stringify({ loggedIn: true })); process.exit(0); }
if (args[0] === "login") { console.log("Logged in"); process.exit(0); }
const PROXY = /http:\\/\\/127\\.0\\.0\\.1:\\d+\\/mcp-[0-9a-f]{32}/;
function scan(root) {
  const files = {};
  const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else files[p] = fs.readFileSync(p, "utf8"); } };
  walk(root);
  return files;
}
// FAKE_HANG hangs the real question only, not the self-check that comes first (selfCheck.mjs).
const hangsOn = (text) => process.env.FAKE_HANG === "1" && !text.includes("sha256sum");
async function report(extra, mcpUrl, hang) {
  const files = scan(path.dirname(process.cwd()));
  const url = mcpUrl || (Object.values(files).join("\\n").match(PROXY) || [])[0];
  let mcpStatus = null;
  if (url) { try { mcpStatus = (await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" })).status; } catch { mcpStatus = -1; } }
  fs.writeFileSync(process.env.FAKE_RECORD, JSON.stringify({ args, env: process.env, files, url, mcpStatus, ...extra }));
  if (hang) setInterval(() => {}, 1000);
}
if (mode === "acp") {
  const send = (o) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...o }) + "\\n");
  let sessionNew = null;
  readline.createInterface({ input: process.stdin }).on("line", async (line) => {
    const m = JSON.parse(line);
    if (m.method === "initialize") send({ id: m.id, result: { protocolVersion: 1 } });
    else if (m.method === "session/new") { sessionNew = m.params; send({ id: m.id, result: { sessionId: "s1" } }); }
    else if (m.method === "session/prompt") {
      const hang = hangsOn(m.params.prompt[0].text);
      await report({ sessionNew }, sessionNew.mcpServers[0].url, hang);
      if (hang) return;
      send({ method: "session/update", params: { sessionId: "s1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "ok" } } } });
      send({ id: m.id, result: { stopReason: "end_turn" } });
    }
  });
} else {
  let stdin = "";
  process.stdin.on("data", (d) => { stdin += d; });
  process.stdin.on("end", async () => {
    const hang = hangsOn(stdin);
    await report({ stdin }, undefined, hang);
    if (hang) return;
    if (mode === "codex") console.log(JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: "ok" } }));
    else if (mode === "gemini") console.log(JSON.stringify({ response: "ok", stats: { tools: { totalCalls: 0, byName: {} } } }));
    else {
      console.log(JSON.stringify({ type: "system", subtype: "init", tools: [] }));
      console.log(JSON.stringify({ type: "result", is_error: false, result: "ok" }));
    }
  });
}
`;

type Make = (command: string, env: NodeJS.ProcessEnv) => { run: (input: never) => Promise<unknown>; dispose?: () => unknown };
const ADAPTERS: Array<{ name: string; protocol: string; writesConfig: boolean; make: Make }> = [
  { name: "claude", protocol: "claude", writesConfig: true, make: (command, env) => createClaudeCodeAdapter({ command, env }) },
  { name: "codex", protocol: "codex", writesConfig: true, make: (command, env) => createCodexAdapter({ command, env }) },
  { name: "gemini", protocol: "gemini", writesConfig: true, make: (command, env) => createGeminiAdapter({ command, env }) },
  { name: "copilot", protocol: "acp", writesConfig: false, make: (command, env) => createCopilotAdapter({ command, env }) },
  // Antigravity is refused before it is ever started (adapters.test.ts), so it never gets a key to hold.
];

let dir = "";
let upstream: Server;
let upstreamUrl = "";
const seenAuth: string[] = [];

// Run directories go under this test's own folder: claudeCode.test.ts counts the ones in the shared temp folder.
const prevTmpDir = process.env.TMPDIR;
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "key-scan-test-"));
  process.env.TMPDIR = dir;
  await mkdir(join(dir, "codex-home")); // never the user's real ~/.codex
  upstream = createServer((req, res) => {
    seenAuth.push(String(req.headers.authorization ?? ""));
    res.writeHead(200, { "content-type": "application/json" });
    res.end("{}");
  });
  await new Promise<void>((r) => upstream.listen(0, "127.0.0.1", () => r()));
  upstreamUrl = `http://127.0.0.1:${(upstream.address() as AddressInfo).port}/api/mcp/protocol`;
});
afterAll(async () => {
  if (prevTmpDir === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = prevTmpDir;
  await new Promise<void>((r) => upstream.close(() => r()));
  if (dir) await rm(dir, { recursive: true, force: true });
});

async function fakeTool(name: string) {
  const file = join(dir, name);
  await writeFile(file, FAKE);
  await chmod(file, 0o755);
  return file;
}
const envFor = (protocol: string, record: string, extra: Record<string, string> = {}) =>
  ({ ...process.env, FAKE_PROTOCOL: protocol, FAKE_RECORD: record, CODEX_HOME: join(dir, "codex-home"), ...extra });
const run = (adapter: ReturnType<Make>, deadlineMs: number) =>
  (adapter.run as (input: unknown) => Promise<unknown>)({ system: "S", prompt: "Q", mcpUrl: upstreamUrl, sessionKey: SESSION_KEY, deadline: Date.now() + deadlineMs });

describe("the session key reaches no AI tool", () => {
  for (const a of ADAPTERS) {
    it(`${a.name}: no file of the run directory, argument, environment or session/new holds it; the proxy adds it`, async () => {
      const record = join(dir, `${a.name}-record.json`);
      const adapter = a.make(await fakeTool(a.name), envFor(a.protocol, record));
      seenAuth.length = 0;
      const result = await run(adapter, 10_000);
      await adapter.dispose?.();
      expect(result).toEqual({ ok: true, text: "ok" });
      const r = JSON.parse(await readFile(record, "utf8"));
      if (a.writesConfig) expect(Object.keys(r.files).length, "the stand-in saw its config files").toBeGreaterThan(0);
      expect(JSON.stringify(r), "files, arguments, environment, session/new").not.toContain(SESSION_KEY);
      expect(r.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/mcp-[0-9a-f]{32}$/);
      expect(r.mcpStatus).toBe(200);
      expect(seenAuth.at(-1)).toBe(`Bearer ${SESSION_KEY}`);
      await expect(fetch(r.url, { method: "POST", body: "{}" }), "the proxy is closed after the run").rejects.toThrow();
    });
  }

  it("the proxy is closed after a run that timed out, too", async () => {
    for (const a of ADAPTERS.filter((x) => x.name === "codex" || x.name === "copilot")) {
      const record = join(dir, `${a.name}-hang-record.json`);
      const result = await run(a.make(await fakeTool(`${a.name}-hang`), envFor(a.protocol, record, { FAKE_HANG: "1" })), 1_500);
      expect(result, a.name).toEqual({ ok: false, reason: "timeout" });
      const r = JSON.parse(await readFile(record, "utf8"));
      expect(r.mcpStatus, a.name).toBe(200);
      await expect(fetch(r.url, { method: "POST", body: "{}" }), a.name).rejects.toThrow();
    }
  });
});

// External mode (external.mjs): the agent runs the command line itself, so what it is handed is the program's output,
// and what it hands over is the arguments and environment. The key is in none of them, on the happy path or on any
// refusal; the server sees it only as the Authorization of the session's own calls; the state file is 0600.
describe("external mode: the session key never reaches the external agent", () => {
  const BIN = fileURLToPath(new URL("../../bin/onden-ai-answerer.mjs", import.meta.url));

  it("not in stdout, stderr, argv or env of any command, nor in any request but as the session's bearer", async () => {
    const work = await mkdtemp(join(dir, "external-"));
    const keyFile = join(work, "ai.key");
    await writeFile(keyFile, CONNECTION_CODE, { mode: 0o600 });
    const fake = await startFakeServer();
    const seen: string[] = [];
    const ext = (args: string[], stdin = "") => new Promise<void>((resolve) => {
      const argv = [BIN, "external", ...args, "--key-file", keyFile, "--wait", "0", "--name", "Muse"];
      const env = { PATH: process.env.PATH ?? "", HOME: work, ONDEN_SERVER_URL: fake.url, ONDEN_AI_STATE_FILE: join(work, "state.json") };
      seen.push(JSON.stringify(argv), JSON.stringify(env));
      const child = execFile(process.execPath, argv, { env }, (_error, stdout, stderr) => { seen.push(stdout, stderr); resolve(); });
      child.stdin?.end(stdin);
    });
    try {
      await ext(["next"]);
      expect(seen.join("\n")).toContain('"id":"s1"');
      await ext(["tools"]);
      await ext(["call", "searchNodes", '{"query":"x"}']);
      await ext(["call", "noSuchTool", "{}"]);
      await ext(["call", "searchNodes", "not json"]);
      await ext(["finish"], "answer");
      await ext(["finish"], "again"); // no question any more
      fake.state.ids = ["s2"];
      await ext(["next"]);
      fake.state.status = "cancelled";
      await ext(["tools"]); // question_over
      expect(seen.join("\n")).not.toContain(EXTERNAL_SESSION_KEY);
      for (const r of fake.requests) {
        const sessionCall = !/pending|claim/.test(r.path);
        expect(r.auth, r.path).toBe(`Bearer ${sessionCall ? EXTERNAL_SESSION_KEY : CONNECTION_CODE}`);
        expect(r.path + JSON.stringify(r.body ?? null), "never in a URL or a body").not.toContain(EXTERNAL_SESSION_KEY);
      }
      expect((await stat(join(work, "state.json"))).mode & 0o077).toBe(0);
    } finally {
      await fake.close();
    }
  });
});
