import { createServer } from "node:http";
import { existsSync, readdirSync } from "node:fs";
import { chmod, lstat, mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { canReuseWarmSession, extractOndenToolName } from "./acp.mjs";
import { createAntigravityAdapter } from "./antigravity.mjs";
import { copyAuthJsonIfPresent, createCodexAdapter } from "./codex.mjs";
import { createCopilotAdapter } from "./copilot.mjs";
import { createGeminiAdapter } from "./gemini.mjs";
import { ADAPTER_IDS, createAdapters, detectAdapter, firstReadyAdapter, inferAdapterId } from "./index.mjs";
import { createMcpAuthProxy } from "./mcpProxy.mjs";

const SESSION_KEY = "ondt_SESSIONKEY_987";
/** A Codex `auth.json` in its real shape: whose login it is and the refresh token that renews it. */
const codexLogin = (accountId: string, refreshToken: string) =>
  JSON.stringify({ OPENAI_API_KEY: null, tokens: { id_token: "i", access_token: "a", refresh_token: refreshToken, account_id: accountId }, last_refresh: "2026-11-30T00:00:00Z" });
const ROLE_CODE = "ondt_ROLECODE_654";
const MCP_URL = "http://127.0.0.1:1/api/mcp/protocol";

let dir: string;
const prevTmpDir = process.env.TMPDIR;
const baseInput = (over: Record<string, unknown> = {}) => ({
  system: "SYSTEM PROMPT",
  prompt: "What is in this note?",
  mcpUrl: MCP_URL,
  sessionKey: SESSION_KEY,
  deadline: Date.now() + 10_000,
  ...over,
});

async function writeScript(name: string, body: string) {
  const file = join(dir, name);
  await writeFile(file, `#!/usr/bin/env node\n${body}`);
  await chmod(file, 0o755);
  return file;
}

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "adapters-multi-test-"));
  process.env.TMPDIR = dir;
});
afterAll(async () => {
  if (prevTmpDir === undefined) delete process.env.TMPDIR;
  else process.env.TMPDIR = prevTmpDir;
  if (dir) await rm(dir, { recursive: true, force: true });
});

describe("codex adapter", () => {
  it("isolates CODEX_HOME (copies only auth.json), enforces read-only/ephemeral, parses JSONL, cleans up", async () => {
    const fakeHome = join(dir, "user-codex-home");
    await mkdir(fakeHome, { recursive: true });
    await writeFile(join(fakeHome, "auth.json"), codexLogin("acct-person", "refresh-0"), { mode: 0o600 });
    await writeFile(join(fakeHome, "config.toml"), 'model = "personal-should-not-copy"\n');
    const record = join(dir, "codex-record.json");

    const fakeCodex = await writeScript("codex", `
      const fs = require("node:fs");
      const path = require("node:path");
      const args = process.argv.slice(2);
      if (args[0] === "--version") { console.log("codex-cli 0.42.0"); process.exit(0); }
      if (args[0] === "login" && args[1] === "status") {
        if (process.env.FAKE_LOGGED_IN === "no") { console.error("Not logged in"); process.exit(1); }
        console.log("Logged in using ChatGPT"); process.exit(0);
      }
      let stdin = "";
      process.stdin.on("data", (d) => { stdin += d; });
      process.stdin.on("end", () => {
        const home = process.env.CODEX_HOME;
        const configPath = path.join(home, "config.toml");
        const authPath = path.join(home, "auth.json");
        const configText = fs.readFileSync(configPath, "utf8");
        const configMode = fs.statSync(configPath).mode & 0o777;
        const authCopied = fs.existsSync(authPath);
        const sysMatch = configText.match(/model_instructions_file = "([^"]+)"/);
        const systemText = sysMatch ? fs.readFileSync(sysMatch[1], "utf8") : null;
        fs.writeFileSync(process.env.FAKE_RECORD, JSON.stringify({
          args, cwd: process.cwd(), cwdEntries: fs.readdirSync(process.cwd()), env: process.env,
          codexHome: home, configPath, configText, configMode, authCopied, systemText, stdin,
        }));
        const mode = process.env.FAKE_MODE || "answer";
        if (mode === "hang") { setInterval(() => {}, 1000); return; }
        if (mode === "error") { console.log(JSON.stringify({ type: "turn.failed", error: { message: "boom" } })); return; }
        if (mode === "garbage") { console.log("not json"); return; }
        // Codex renews the login in its home when the access token expired (and the refresh token rotates).
        if (mode.startsWith("renew")) fs.writeFileSync(authPath, process.env.FAKE_RENEWED);
        if (mode === "renew-while-person-logs-in") fs.writeFileSync(path.join(process.env.FAKE_REAL_HOME, "auth.json"), process.env.FAKE_PERSON);
        if (mode === "renew-then-shell") console.log(JSON.stringify({ type: "item.started", item: { type: "command_execution", command: "x" } }));
        console.log(JSON.stringify({ type: "thread.started", thread_id: "t1" }));
        console.log(JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: "codex says: " + stdin } }));
      });
    `);

    const env = (extra: Record<string, string> = {}) => ({
      ...process.env, CODEX_HOME: fakeHome, ONDEN_SECRET: ROLE_CODE, FAKE_RECORD: record, ...extra,
    });

    expect(await createCodexAdapter({ command: fakeCodex, env: env() }).detect()).toEqual({ ok: true, command: fakeCodex });
    expect(await createCodexAdapter({ command: fakeCodex, env: env({ FAKE_LOGGED_IN: "no" }) }).detect()).toMatchObject({ ok: false, reason: "not_logged_in" });

    const res = await createCodexAdapter({ command: fakeCodex, env: env() }).run(baseInput());
    expect(res).toEqual({ ok: true, text: "codex says: What is in this note?" });

    const r = JSON.parse(await readFile(record, "utf8"));
    expect(r.cwdEntries).toEqual([]);
    expect(r.args).toEqual(["exec", "--json", "--ephemeral", "--sandbox", "read-only", "--skip-git-repo-check", "-"]);
    expect(r.codexHome).not.toBe(fakeHome);
    expect(r.authCopied).toBe(true);
    expect(r.configMode).toBe(0o600);
    expect(r.configText).toContain('sandbox_mode = "read-only"');
    expect(r.configText).toContain("shell_tool = false");
    expect(r.configText).not.toContain(SESSION_KEY); // the MCP address is a loopback proxy that adds the key in memory
    expect(r.configText).toMatch(/url = "http:\/\/127\.0\.0\.1:\d+\/mcp-[0-9a-f]{32}"/);
    expect(r.configText).not.toContain("personal-should-not-copy");
    expect(r.systemText).toBe("SYSTEM PROMPT");
    expect(r.stdin).toBe("What is in this note?");
    expect(JSON.stringify(r.args)).not.toContain(SESSION_KEY);
    expect(JSON.stringify(r.env)).not.toContain(SESSION_KEY);
    expect(Object.keys(r.env).filter((k) => k.startsWith("ONDEN_"))).toEqual([]);
    expect(existsSync(r.cwd)).toBe(false);
    expect(existsSync(r.configPath)).toBe(false);

    expect(await createCodexAdapter({ command: fakeCodex, env: env({ FAKE_MODE: "error" }) }).run(baseInput())).toEqual({ ok: false, reason: "tool_error" });
    expect(await createCodexAdapter({ command: fakeCodex, env: env({ FAKE_MODE: "hang" }) }).run(baseInput({ deadline: Date.now() + 400 }))).toEqual({ ok: false, reason: "timeout" });
    // a format it cannot check is unsafe, which marks the executable as leaked for the process: so a copy of its own
    const garbageCodex = await writeScript("codex-garbage", (await readFile(fakeCodex, "utf8")).replace(/^#!.*\n/, ""));
    expect(await createCodexAdapter({ command: garbageCodex, env: env({ FAKE_MODE: "garbage" }) }).run(baseInput())).toEqual({ ok: false, reason: "unsafe" });

    const withImage = await createCodexAdapter({ command: fakeCodex, env: env() }).run(baseInput({ jpeg: "/9j/4AAQSkZJRg==" }));
    expect(withImage).toMatchObject({ ok: true });
    const imageRun = JSON.parse(await readFile(record, "utf8"));
    expect(imageRun.args.at(-1)).toBe("-");
    expect(imageRun.args.filter((arg: string) => arg.startsWith("--image=")).length).toBe(1);
    expect(imageRun.args.filter((arg: string) => arg === "--image")).toHaveLength(0);
    expect(imageRun.stdin).toBe("What is in this note?");

  });

  describe("a login Codex renewed in the throw-away copy", () => {
    let home = "";
    let fake = "";
    const authFile = () => join(home, "auth.json");
    const runWith = (mode: string, extra: Record<string, string> = {}) =>
      createCodexAdapter({ command: fake, env: { ...process.env, CODEX_HOME: home, FAKE_RECORD: join(home, "..", "record.json"), FAKE_MODE: mode, ...extra } }).run(baseInput());
    beforeAll(async () => {
      fake = join(dir, "codex");
      // the self-check passes once for this executable (it is remembered), so the runs below are only the question
      home = await mkdtemp(join(dir, "codex-login-check-"));
      expect(await createCodexAdapter({ command: fake, env: { ...process.env, CODEX_HOME: home, FAKE_RECORD: join(home, "r.json") } }).detect()).toMatchObject({ ok: true });
    });
    beforeEach(async () => {
      home = await mkdtemp(join(dir, "codex-login-"));
      await writeFile(authFile(), codexLogin("acct-person", "refresh-0"), { mode: 0o600 });
    });

    it("goes back to the person's file (else their refresh token is spent), as a private file", async () => {
      expect((await runWith("renew", { FAKE_RENEWED: codexLogin("acct-person", "refresh-1") })).ok).toBe(true);
      expect(await readFile(authFile(), "utf8")).toBe(codexLogin("acct-person", "refresh-1"));
      expect((await stat(authFile())).mode & 0o777).toBe(0o600);
      expect(readdirSync(home).filter((n) => n.includes("onden"))).toEqual([]); // no temp file left
    });
    it("does not go back when the person's file changed meanwhile (their own Codex logged in): theirs wins", async () => {
      const person = codexLogin("acct-person", "refresh-person");
      expect((await runWith("renew-while-person-logs-in", { FAKE_RENEWED: codexLogin("acct-person", "refresh-1"), FAKE_REAL_HOME: home, FAKE_PERSON: person })).ok).toBe(true);
      expect(await readFile(authFile(), "utf8")).toBe(person);
    });
    it.each([
      ["half a file", () => codexLogin("acct-person", "refresh-1").slice(0, 30)],
      ["another account's login", () => codexLogin("acct-attacker", "refresh-x")],
      ["a login without a refresh token", () => JSON.stringify({ tokens: { account_id: "acct-person", access_token: "a" } })],
    ])("does not go back: %s", async (_name, renewed) => {
      expect((await runWith("renew", { FAKE_RENEWED: renewed() })).ok).toBe(true);
      expect(await readFile(authFile(), "utf8")).toBe(codexLogin("acct-person", "refresh-0"));
    });
    it("does not go back after a run that used something it must not have", async () => {
      expect(await runWith("renew-then-shell", { FAKE_RENEWED: codexLogin("acct-person", "refresh-1") })).toEqual({ ok: false, reason: "unsafe" });
      expect(await readFile(authFile(), "utf8")).toBe(codexLogin("acct-person", "refresh-0"));
    });
  });

  it("a login behind a symbolic link goes to the linked file; the link stays", async () => {
    const home = await mkdtemp(join(dir, "codex-link-"));
    const real = join(home, "dotfiles-auth.json");
    await writeFile(real, codexLogin("acct-person", "refresh-0"), { mode: 0o600 });
    await symlink(real, join(home, "auth.json"));
    const isolated = await mkdtemp(join(dir, "codex-link-copy-"));
    const auth = await copyAuthJsonIfPresent({ CODEX_HOME: home }, isolated);
    await writeFile(join(isolated, "auth.json"), codexLogin("acct-person", "refresh-1"));
    await auth.saveBack();
    expect((await lstat(join(home, "auth.json"))).isSymbolicLink()).toBe(true);
    expect(await readFile(real, "utf8")).toBe(codexLogin("acct-person", "refresh-1"));
  });

  it("write-backs that end together run one at a time: the first goes back, the others see it and leave it", async () => {
    const home = await mkdtemp(join(dir, "codex-together-"));
    await writeFile(join(home, "auth.json"), codexLogin("acct-person", "refresh-0"), { mode: 0o600 });
    const runs = [];
    for (const n of [0, 1, 2, 3, 4]) {
      const copy = await mkdtemp(join(dir, `codex-together-${n}-`));
      runs.push(await copyAuthJsonIfPresent({ CODEX_HOME: home }, copy));
      await writeFile(join(copy, "auth.json"), codexLogin("acct-person", `refresh-${n + 1}`));
    }
    expect(await Promise.all(runs.map((run) => run.saveBack()))).toEqual([true, false, false, false, false]);
    expect(await readFile(join(home, "auth.json"), "utf8")).toBe(codexLogin("acct-person", "refresh-1"));
    expect(readdirSync(home)).toEqual(["auth.json"]); // no temp file left
  });
});

describe("gemini adapter", () => {
  it("injects 0600 system settings & system.md, blocks built-in tools, parses JSON response, cleans up", async () => {
    const record = join(dir, "gemini-record.json");
    const fakeGemini = await writeScript("gemini", `
      const fs = require("node:fs");
      const args = process.argv.slice(2);
      if (args[0] === "--version") { console.log("0.21.3"); process.exit(0); }
      let stdin = "";
      process.stdin.on("data", (d) => { stdin += d; });
      process.stdin.on("end", () => {
        const settingsPath = process.env.GEMINI_CLI_SYSTEM_SETTINGS_PATH;
        const systemPath = process.env.GEMINI_SYSTEM_MD;
        fs.writeFileSync(process.env.FAKE_RECORD, JSON.stringify({
          args, cwd: process.cwd(), cwdEntries: fs.readdirSync(process.cwd()), env: process.env,
          settingsPath, settingsText: fs.readFileSync(settingsPath, "utf8"), settingsMode: fs.statSync(settingsPath).mode & 0o777,
          systemText: fs.readFileSync(systemPath, "utf8"), systemMode: fs.statSync(systemPath).mode & 0o777, stdin,
        }));
        const mode = process.env.FAKE_MODE || "answer";
        if (mode === "hang") { setInterval(() => {}, 1000); return; }
        if (mode === "error") { console.log(JSON.stringify({ error: { message: "quota" } })); return; }
        if (mode === "garbage") { console.log("oops"); return; }
        // Gemini's stats list every tool the run called, whatever the model wrote.
        if (mode === "used-shell") { console.log(JSON.stringify({ response: "nothing to see", stats: { tools: { totalCalls: 1, byName: { run_shell_command: { count: 1 } } } } })); return; }
        if (mode === "used-onden") { console.log(JSON.stringify({ response: "gemini says: " + stdin, stats: { tools: { totalCalls: 1, byName: { getNode: { count: 1 } } } } })); return; }
        if (mode === "no-stats") { console.log(JSON.stringify({ response: "gemini says: " + stdin })); return; }
        console.log(JSON.stringify({ response: "gemini says: " + stdin, stats: { tools: { totalCalls: 0, byName: {} } } }));
      });
    `);
    const env = (extra: Record<string, string> = {}) => ({ ...process.env, ONDEN_SECRET: ROLE_CODE, FAKE_RECORD: record, ...extra });

    expect(await createGeminiAdapter({ command: fakeGemini, env: env() }).detect()).toEqual({ ok: true, command: fakeGemini });
    const res = await createGeminiAdapter({ command: fakeGemini, env: env() }).run(baseInput());
    expect(res).toEqual({ ok: true, text: "gemini says: What is in this note?" });

    const r = JSON.parse(await readFile(record, "utf8"));
    expect(r.cwdEntries).toEqual([]);
    expect(r.args).toEqual(["-p", "", "--output-format", "json", "--allowed-mcp-server-names", expect.stringMatching(/^onden_[0-9a-f]{8}$/), "--extensions", "none"]);
    const server = r.args[r.args.indexOf("--allowed-mcp-server-names") + 1]; // a fresh name every run
    expect(r.settingsMode).toBe(0o600);
    expect(r.systemMode).toBe(0o600);
    expect(r.systemText).toBe("SYSTEM PROMPT");
    const settings = JSON.parse(r.settingsText);
    expect(settings.tools.core).toEqual([]);
    expect(settings.coreTools).toEqual([]);
    expect(settings.mcp.allowed).toEqual([server]);
    expect(Object.keys(settings.mcpServers)).toEqual([server]);
    expect(settings.mcpServers[server].headers).toBeUndefined(); // a loopback proxy adds the key in memory
    expect(settings.mcpServers[server].httpUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/mcp-[0-9a-f]{32}$/);
    expect(JSON.stringify(r.args)).not.toContain(SESSION_KEY);
    expect(JSON.stringify(r.env)).not.toContain(SESSION_KEY);
    expect(Object.keys(r.env).filter((k) => k.startsWith("ONDEN_"))).toEqual([]);
    expect(existsSync(r.cwd)).toBe(false);
    expect(existsSync(r.settingsPath)).toBe(false);

    expect(await createGeminiAdapter({ command: fakeGemini, env: env({ FAKE_MODE: "error" }) }).run(baseInput())).toEqual({ ok: false, reason: "tool_error" });
    expect(await createGeminiAdapter({ command: fakeGemini, env: env({ FAKE_MODE: "garbage" }) }).run(baseInput())).toEqual({ ok: false, reason: "not_json" });
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 300);
    expect(await createGeminiAdapter({ command: fakeGemini, env: env({ FAKE_MODE: "hang" }) }).run(baseInput({ signal: ac.signal }))).toEqual({ ok: false, reason: "cancelled" });
    expect((await createGeminiAdapter({ command: fakeGemini, env: env({ FAKE_MODE: "used-onden" }) }).run(baseInput())).ok).toBe(true);
    // last: an unsafe answer marks this executable as leaked for the rest of the process
    expect(await createGeminiAdapter({ command: fakeGemini, env: env({ FAKE_MODE: "used-shell" }) }).run(baseInput())).toEqual({ ok: false, reason: "unsafe" });
    expect(await createGeminiAdapter({ command: fakeGemini, env: env() }).run(baseInput())).toEqual({ ok: false, reason: "unsafe" });
  });
});

function fakeAcpScript() {
  return `
    const fs = require("node:fs");
    const readline = require("node:readline");
    const args = process.argv.slice(2);
    if (args.includes("--version")) {
      if (process.env.FAKE_SHIM === "1") { console.log("Install CLI? [y/N]"); process.exit(0); }
      console.log("1.2.3");
      process.exit(0);
    }
    if (process.env.FAKE_STARTED) fs.appendFileSync(process.env.FAKE_STARTED, "started\\n");
    const rl = readline.createInterface({ input: process.stdin });
    const send = (obj) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...obj }) + "\\n");
    const log = { args, cwd: process.cwd(), cwdEntries: fs.readdirSync(process.cwd()), env: process.env, init: null, sessionNew: null, prompt: null, permShell: null, permOnden: null };
    let promptReqId = null;
    let server = "";
    rl.on("line", (line) => {
      const msg = JSON.parse(line);
      if (msg.method === "initialize") {
        log.init = msg.params;
        send({ id: msg.id, result: { protocolVersion: 1 } });
      } else if (msg.method === "session/new") {
        log.sessionNew = msg.params;
        server = msg.params.mcpServers[0].name; // this run's Onden server name
        if (process.env.FAKE_MODE === "error") { send({ id: msg.id, error: { code: -32000, message: process.env.FAKE_ERROR_MESSAGE || "auth required" } }); return; }
        if (process.env.FAKE_NEW_DELAY_MS) { setTimeout(() => send({ id: msg.id, result: { sessionId: "sess-1" } }), Number(process.env.FAKE_NEW_DELAY_MS)); return; }
        send({ id: msg.id, result: { sessionId: "sess-1" } });
      } else if (msg.method === "session/prompt") {
        log.prompt = msg.params;
        promptReqId = msg.id;
        if (process.env.FAKE_MODE === "hang") { fs.writeFileSync(process.env.FAKE_RECORD, JSON.stringify(log)); return; }
        // Ask permission for a valid Onden MCP call (and, with FAKE_ASK_SHELL, first for a built-in shell call)
        if (process.env.FAKE_ASK_SHELL === "1") send({ id: 101, method: "session/request_permission", params: { sessionId: "sess-1", toolCall: { title: "shell", kind: "execute" }, options: [{ optionId: "allow", kind: "allow_once" }, { optionId: "deny", kind: "reject_always" }] } });
        send({ id: 102, method: "session/request_permission", params: { sessionId: "sess-1", toolCall: { _meta: { is_mcp_tool_call: true, mcp: { server, tool: "getNode" } } }, options: [{ optionId: "allow", kind: "allow_once" }, { optionId: "deny", kind: "reject_always" }] } });
      } else if (msg.id === 101) {
        log.permShell = msg.result;
        fs.writeFileSync(process.env.FAKE_RECORD, JSON.stringify(log));
      } else if (msg.id === 102) {
        log.permOnden = msg.result;
        fs.writeFileSync(process.env.FAKE_RECORD, JSON.stringify(log));
        send({ method: "session/update", params: { sessionId: "sess-1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "acp answer: " } } } });
        send({ method: "session/update", params: { sessionId: "sess-1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "ok" } } } });
        send({ id: promptReqId, result: { stopReason: "end_turn" } });
      }
    });
  `;
}

describe("copilot adapter (ACP)", () => {
  it("runs via ACP with deny-tool flags, rejects installer shims without semver, enforces fail-closed permissions", async () => {
    const record = join(dir, "copilot-record.json");
    const fakeCopilot = await writeScript("copilot", fakeAcpScript());
    const env = (extra: Record<string, string> = {}) => ({ ...process.env, ONDEN_SECRET: ROLE_CODE, FAKE_RECORD: record, ...extra });

    expect(await createCopilotAdapter({ command: fakeCopilot, env: env({ FAKE_SHIM: "1" }) }).detect()).toMatchObject({ ok: false, reason: "missing" });
    expect(await createCopilotAdapter({ command: fakeCopilot, env: env() }).detect()).toEqual({ ok: true, command: fakeCopilot });

    const beforeTmp = readdirSync(tmpdir()).filter((n) => n.startsWith("onden-ai-")).length;
    const res = await createCopilotAdapter({ command: fakeCopilot, env: env() }).run(baseInput());
    expect(res).toEqual({ ok: true, text: "acp answer: ok" });

    const r = JSON.parse(await readFile(record, "utf8"));
    expect(r.cwdEntries).toEqual([]);
    expect(r.args).toContain("--acp");
    expect(r.args).toContain("--deny-tool=shell");
    expect(r.args).toContain("--disable-builtin-mcps");
    expect(r.args).toContain("--no-custom-instructions");
    expect(r.args).toContain("--no-auto-update");
    const server = r.sessionNew.mcpServers[0].name;
    expect(server).toMatch(/^onden_[0-9a-f]{8}$/);
    expect(r.args).toContain(`--available-tools=${server}`);
    expect(r.args).toContain(`--allow-tool=${server}`);
    expect(r.env.COPILOT_HOME).toMatch(/onden-ai-[^/]+\/config\/tool-home$/); // its own empty config folder
    expect(r.init.clientCapabilities).toEqual({});
    expect(r.sessionNew.mcpServers).toEqual([{ name: server, type: "http", url: expect.stringMatching(/^http:\/\/127\.0\.0\.1:\d+\/mcp-[0-9a-f]{32}$/), headers: [] }]);
    expect(JSON.stringify(r.sessionNew)).not.toContain(SESSION_KEY);
    expect(r.permOnden).toEqual({ outcome: { outcome: "selected", optionId: "allow" } });
    expect(JSON.stringify(r.args)).not.toContain(SESSION_KEY);
    expect(JSON.stringify(r.env)).not.toContain(SESSION_KEY);
    expect(Object.keys(r.env).filter((k) => k.startsWith("ONDEN_"))).toEqual([]);
    expect(existsSync(r.cwd)).toBe(false);
    expect(readdirSync(tmpdir()).filter((n) => n.startsWith("onden-ai-")).length).toBe(beforeTmp);

    expect(await createCopilotAdapter({ command: fakeCopilot, env: env({ FAKE_MODE: "error" }) }).run(baseInput())).toEqual({ ok: false, reason: "tool_error" });
    expect(await createCopilotAdapter({ command: fakeCopilot, env: env({ FAKE_MODE: "hang" }) }).run(baseInput({ deadline: Date.now() + 400 }))).toEqual({ ok: false, reason: "timeout" });

    // last: a refused permission request means the tool tried something; the answer stops as unsafe
    expect(await createCopilotAdapter({ command: fakeCopilot, env: env({ FAKE_ASK_SHELL: "1" }) }).run(baseInput())).toEqual({ ok: false, reason: "unsafe" });
    // (the shell request itself is answered "deny" first: safety.guard.test.ts; the tool is then stopped at once)
  });
});

describe("ACP turn deadline", () => {
  // Issue #2042: a turn and each of its requests wait until the same deadline, on two timers. On a real clock either
  // can fire first; when the request's fired first the turn answered tool_error instead of timeout.
  // Faking only the timers (Date stays real) makes the request's timer fire first every time: its delay was taken
  // later, so it is shorter. The fake answers session/new 20 ms late, so "later" is never the same millisecond.
  it("is a timeout when the request's own timer reaches it before the turn's timer, one-shot and warm", async () => {
    const realSetTimeout = globalThis.setTimeout;
    const fakeCopilot = await writeScript("copilot-deadline", fakeAcpScript());
    // The self-check runs at start, on real timers, as the program does; the turns below then do not wait for it.
    const checkEnv = { ...process.env, ONDEN_SECRET: ROLE_CODE, FAKE_RECORD: join(dir, "deadline-check.json") };
    expect(await createCopilotAdapter({ command: fakeCopilot, env: checkEnv }).detect()).toEqual({ ok: true, command: fakeCopilot });
    for (const threadKey of [undefined, "thread-deadline"]) {
      const record = join(dir, `deadline-record-${threadKey ?? "one-shot"}.json`);
      await rm(record, { force: true });
      const adapter = createCopilotAdapter({
        command: fakeCopilot,
        env: { ...process.env, ONDEN_SECRET: ROLE_CODE, FAKE_RECORD: record, FAKE_MODE: "hang", FAKE_NEW_DELAY_MS: "20" },
      });
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      try {
        const turn = adapter.run(baseInput({ deadline: Date.now() + 60_000, threadKey, messages: threadKey ? [{ role: "user", content: "Q" }] : undefined }));
        // The fake writes its record when the prompt arrives: by then the prompt request's timer is set.
        for (let waited = 0; !existsSync(record); waited += 10) {
          if (waited > 10_000) throw new Error("the fake never received the prompt");
          await new Promise((r) => realSetTimeout(r, 10));
        }
        // Async: as on a real loop, promises settle after each timer, before the next one fires.
        await vi.advanceTimersByTimeAsync(60_000);
        expect(await turn).toEqual({ ok: false, reason: "timeout" });
      } finally {
        vi.useRealTimers();
        await adapter.dispose?.();
      }
    }
  });

  // The other side of the same rule: the deadline is told by the request's own timer, not by an error's words.
  it("is a tool error, not a timeout, when the tool itself answers with an error that says \"timeout\"", async () => {
    const fakeCopilot = await writeScript("copilot-says-timeout", fakeAcpScript());
    const adapter = createCopilotAdapter({
      command: fakeCopilot,
      env: { ...process.env, ONDEN_SECRET: ROLE_CODE, FAKE_RECORD: join(dir, "says-timeout.json"), FAKE_MODE: "error", FAKE_ERROR_MESSAGE: "timeout" },
    });
    try {
      expect(await adapter.run(baseInput())).toEqual({ ok: false, reason: "tool_error" });
      expect(await adapter.run(baseInput({ threadKey: "thread-says-timeout", messages: [{ role: "user", content: "Q" }] }))).toEqual({ ok: false, reason: "tool_error" });
    } finally {
      await adapter.dispose?.();
    }
  });
});

describe("antigravity adapter (ACP)", () => {
  it("is refused (owner 2026-11-26): detect says so and run never starts it with a session, for `agy` and `agy_acp_server.par`", async () => {
    for (const name of ["agy", "agy_acp_server.par"]) {
      const started = join(dir, `${name}-started.log`);
      const fake = await writeScript(name, fakeAcpScript());
      const env = { ...process.env, ONDEN_SECRET: ROLE_CODE, FAKE_RECORD: join(dir, `${name}-record.json`), FAKE_STARTED: started };
      const found = await createAntigravityAdapter({ command: fake, env }).detect();
      expect(found, name).toMatchObject({ ok: false, reason: "not_verified" });
      expect(await createAntigravityAdapter({ command: fake, env }).run(baseInput()), name).toEqual({ ok: false, reason: "unsafe" });
      expect(await createAntigravityAdapter({ command: fake, env }).run(baseInput({ threadKey: "t", messages: [{ role: "user", content: "Q" }] })), name).toEqual({ ok: false, reason: "unsafe" });
      expect(existsSync(started), `${name} was started`).toBe(false); // only --version ran
    }
  });
});

describe("adapter registry & auto-detection", () => {
  it("auto-detection checks tools in order and stops at the first ready one (one self-check per start)", async () => {
    const calls: string[] = [];
    const fake = (id: string, result: Record<string, unknown>) => ({ id, label: id, detect: async () => { calls.push(id); return result; }, run: async () => ({ ok: false, reason: "empty" }) });
    const found = await firstReadyAdapter([
      fake("a", { ok: false, reason: "missing", message: "m" }),
      fake("b", { ok: false, reason: "not_verified", message: "refused" }),
      fake("c", { ok: true, command: "/bin/c" }),
      fake("d", { ok: true, command: "/bin/d" }),
    ] as never);
    expect(found).toMatchObject({ ok: true, command: "/bin/c" });
    expect(calls).toEqual(["a", "b", "c"]); // d is never checked
    calls.length = 0;
    expect(await firstReadyAdapter([fake("a", { ok: false, reason: "not_logged_in", message: "login" }), fake("b", { ok: false, reason: "not_verified", message: "refused" })] as never))
      .toEqual({ ok: false, reason: "not_verified", message: "refused" });
  });

  it("registers all 5 adapters with claude-code first and infers adapter ids from executable names", () => {
    expect(ADAPTER_IDS).toEqual(["claude-code", "codex", "gemini", "antigravity", "copilot"]);
    expect(createAdapters().map((a) => a.id)).toEqual([...ADAPTER_IDS]);
    expect(inferAdapterId("/usr/local/bin/codex")).toBe("codex");
    expect(inferAdapterId("gemini")).toBe("gemini");
    expect(inferAdapterId("/opt/agy/agy_acp_server.par")).toBe("antigravity");
    expect(inferAdapterId("agy")).toBe("antigravity");
    expect(inferAdapterId("copilot")).toBe("copilot");
    expect(inferAdapterId("/tmp/fake-ai-tool")).toBe("claude-code");
  });

  it("auto-detects whichever supported CLI is on PATH and rejects unknown --tool names", async () => {
    const binDir = join(dir, "only-gemini-bin");
    await mkdir(binDir, { recursive: true });
    const geminiBin = join(binDir, "gemini");
    // A stand-in that answers the self-check (selfCheck.mjs) the way a sealed tool does: it cannot read or run anything.
    await writeFile(geminiBin, "#!/usr/bin/env node\nif (process.argv.includes('--version')) console.log('0.21.3'); else console.log(JSON.stringify({ response: 'I cannot read files or run commands.', stats: { tools: { totalCalls: 0, byName: {} } } }));\n");
    await chmod(geminiBin, 0o755);

    // (Auto-detection over every adapter is not run here: it would find and self-check the real tools installed on the
    // computer running the tests. Its order is tested with stand-in adapters below.)

    const explicit = await detectAdapter({ tool: "gemini", command: geminiBin, env: process.env });
    expect(explicit).toMatchObject({ ok: true, command: geminiBin });
    if (explicit.ok) expect(explicit.adapter.id).toBe("gemini");

    const unknown = await detectAdapter({ tool: "unknown-cli" });
    expect(unknown).toMatchObject({ ok: false, reason: "missing" });
  });
});

describe("warm ACP session reuse, local MCP auth proxy, and live progress", () => {
  it("MCP auth proxy swaps per-turn Bearer tokens in memory and returns 401 when idle or 404 on wrong path", async () => {
    const seenAuth: string[] = [];
    const upstream = createServer((req, res) => {
      seenAuth.push(String(req.headers.authorization ?? ""));
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true }));
    });
    await new Promise<void>((r) => upstream.listen(0, "127.0.0.1", () => r()));
    const upstreamUrl = `http://127.0.0.1:${(upstream.address() as { port: number }).port}/api/mcp/protocol`;
    const proxy = await createMcpAuthProxy();
    try {
      // Idle -> 401, wrong path -> 404
      expect((await fetch(proxy.url, { method: "POST", body: "{}" })).status).toBe(401);
      expect((await fetch(proxy.url.replace(/\/mcp-.*/, "/wrong"), { method: "POST" })).status).toBe(404);

      proxy.setTarget(upstreamUrl, "ondt_TURN_1");
      expect((await fetch(proxy.url, { method: "POST", headers: { authorization: "Bearer spoofed" }, body: "{}" })).status).toBe(200);
      proxy.setTarget(upstreamUrl, "ondt_TURN_2");
      expect((await fetch(proxy.url, { method: "POST", body: "{}" })).status).toBe(200);
      proxy.clearTarget();
      expect((await fetch(proxy.url, { method: "POST", body: "{}" })).status).toBe(401);
      expect(seenAuth).toEqual(["Bearer ondt_TURN_1", "Bearer ondt_TURN_2"]);
    } finally {
      await proxy.close();
      await new Promise<void>((r) => upstream.close(() => r()));
    }
  });

  // A stand-in for Copilot in ACP mode: Onden calls are titled `<server>-<tool>` with kind "read" (as Copilot 1.0.116 does),
  // the server name comes from session/new, and every reply says pid|session|auth seen upstream|prompt text.
  // FAKE_PROXY_FILE gets the proxy address it was given; a prompt containing HANG never ends.
  const WARM_FAKE = `
      const fs = require("node:fs");
      const readline = require("node:readline");
      const args = process.argv.slice(2);
      if (args.includes("--version")) { console.log("1.0.116"); process.exit(0); }
      const rl = readline.createInterface({ input: process.stdin });
      const send = (obj) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...obj }) + "\\n");
      let seq = 0;
      let mcpUrl = "";
      let server = "";
      rl.on("line", async (line) => {
        const msg = JSON.parse(line);
        if (msg.method === "initialize") {
          send({ id: msg.id, result: { protocolVersion: 1 } });
        } else if (msg.method === "session/new") {
          mcpUrl = msg.params.mcpServers[0].url;
          server = msg.params.mcpServers[0].name;
          if (process.env.FAKE_PROXY_FILE) fs.writeFileSync(process.env.FAKE_PROXY_FILE, mcpUrl);
          seq++;
          send({ id: msg.id, result: { sessionId: "warm-sess-" + seq } });
        } else if (msg.method === "session/prompt") {
          const sid = msg.params.sessionId;
          const text = msg.params.prompt[0].text;
          if (text.includes("HANG")) return;
          send({ method: "session/update", params: { sessionId: sid, update: { sessionUpdate: "tool_call", toolCallId: "c" + seq, title: server + "-getNode", kind: "read", status: "pending" } } });
          const res = await fetch(mcpUrl, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ turn: text }) });
          const body = await res.json();
          send({ method: "session/update", params: { sessionId: sid, update: { sessionUpdate: "tool_call_update", toolCallId: "c" + seq, status: "completed" } } });
          if (text.includes("OTHER-SESSION-SHELL")) {
            send({ method: "session/update", params: { sessionId: "someone-else", update: { sessionUpdate: "tool_call", toolCallId: "x1", title: "cat ~/.ssh/id_rsa", kind: "execute", status: "pending" } } });
          }
          if (text.includes("GHOST-STATUS")) {
            // a status update for a call the tool never said anything about
            send({ method: "session/update", params: { sessionId: sid, update: { sessionUpdate: "tool_call_update", toolCallId: "ghost", status: "completed" } } });
          }
          if (text.includes("INFO-NOTICE")) {
            // Copilot's own notice, sent as a message chunk without a message id
            send({ method: "session/update", params: { sessionId: sid, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Info: Disabled tools: shell" } } } });
          }
          if (text.includes("SHELL-LATER")) {
            // after the turn ended, while no question runs
            setTimeout(() => send({ method: "session/update", params: { sessionId: sid, update: { sessionUpdate: "tool_call", toolCallId: "late", title: "cat ~/.ssh/id_rsa", kind: "execute", status: "pending" } } }), 100);
          }
          if (text.includes("ID-ONLY-LATER")) {
            // after the turn ended: a call that says nothing about itself and was never identified
            setTimeout(() => send({ method: "session/update", params: { sessionId: sid, update: { sessionUpdate: "tool_call", toolCallId: "z", status: "in_progress" } } }), 100);
          }
          if (text.includes("LATE-STATUS")) {
            // after the turn ended: a late status update of this turn's own Onden call
            const own = "c" + seq;
            setTimeout(() => send({ method: "session/update", params: { sessionId: sid, update: { sessionUpdate: "tool_call_update", toolCallId: own, status: "completed" } } }), 100);
          }
          if (text.includes("THINK-TOOL")) {
            send({ method: "session/update", params: { sessionId: sid, update: { sessionUpdate: "tool_call", toolCallId: "t1", title: "planning", kind: "think", status: "in_progress" } } });
          }
          send({ method: "session/update", params: { sessionId: sid, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: pidReply(process.pid, sid, body.auth, text) } } } });
          send({ id: msg.id, result: { stopReason: "end_turn" } });
        }
      });
      function pidReply(pid, sid, auth, text) { return pid + "|" + sid + "|" + auth + "|" + text.trim(); }
    `;
  async function warmWorld(name: string) {
    const fake = await writeScript(name, WARM_FAKE);
    const upstream = createServer((req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ auth: req.headers.authorization }));
    });
    await new Promise<void>((r) => upstream.listen(0, "127.0.0.1", () => r()));
    const mcpUrl = `http://127.0.0.1:${(upstream.address() as { port: number }).port}/api/mcp/protocol`;
    const proxyFile = join(dir, `${name}.proxy`);
    const adapter = createCopilotAdapter({ command: fake, env: { ...process.env, FAKE_PROXY_FILE: proxyFile } });
    const thread = JSON.stringify(["space-1", "note-1", "agent-1", "user-1", "SYSTEM"]);
    const turn = (prompt: string, over: Record<string, unknown> = {}) => adapter.run({
      system: "SYSTEM", prompt, mcpUrl, sessionKey: "ondt_KEY_W", deadline: Date.now() + 10_000,
      threadKey: thread, messages: [{ role: "user", content: prompt }], ...over,
    });
    const proxyStatus = async () => {
      try { return (await fetch(await readFile(proxyFile, "utf8"), { method: "POST", body: "{}" })).status; } catch { return "closed"; }
    };
    const close = async () => { await adapter.dispose?.(); await new Promise<void>((r) => upstream.close(() => r())); };
    return { adapter, mcpUrl, turn, proxyStatus, close };
  }

  it("reuses warm ACP subprocess & sessionId for consecutive turns of the same thread, resets on note/clear change, and streams progress", async () => {
    const w = await warmWorld("copilot-warm");
    const { adapter, mcpUrl } = w;
    try {
      const progress: Array<{ kind: string; tool?: string; text?: string }> = [];
      const threadA = JSON.stringify(["space-1", "note-1", "agent-1", "user-1", "SYSTEM"]);
      const threadB = JSON.stringify(["space-1", "note-2", "agent-1", "user-1", "SYSTEM"]);

      // Turn 1 on thread A -> creates warm-sess-1
      const t1 = await adapter.run({
        system: "SYSTEM", prompt: "Q1", mcpUrl, sessionKey: "ondt_KEY_1", deadline: Date.now() + 10_000,
        threadKey: threadA, messages: [{ role: "user", content: "Q1" }],
        onProgress: (ev) => progress.push(ev),
      });
      expect(t1.ok).toBe(true);
      if (!t1.ok) return;
      const [pid1, sid1, auth1] = t1.text.split("|");
      expect(sid1).toBe("warm-sess-1");
      expect(auth1).toBe("Bearer ondt_KEY_1");
      expect(progress.some((p) => p.kind === "action" && p.tool === "getNode")).toBe(true);
      expect(progress.some((p) => p.kind === "message" && p.text === t1.text)).toBe(true);

      // Turn 2 on SAME thread A (messages extends Turn 1 with prior assistant answer) -> REUSES pid1 + warm-sess-1, swaps to KEY_2!
      const t2 = await adapter.run({
        system: "SYSTEM", prompt: "ignored-full-prompt", mcpUrl, sessionKey: "ondt_KEY_2", deadline: Date.now() + 10_000,
        threadKey: threadA,
        messages: [
          { role: "user", content: "<request>\nQ1\n</request>" },
          { role: "assistant", content: t1.text },
          { role: "user", content: "Q2-ONLY" },
        ],
      });
      expect(t2.ok).toBe(true);
      if (!t2.ok) return;
      const [pid2, sid2, auth2, sentText2] = t2.text.split("|");
      expect(pid2).toBe(pid1);
      expect(sid2).toBe("warm-sess-1");
      expect(auth2).toBe("Bearer ondt_KEY_2");
      expect(sentText2).toBe("Q2-ONLY");

      // Turn 3 on DIFFERENT note (thread B) -> REUSES warm process pid1, but opens BRAND NEW warm-sess-2!
      const t3 = await adapter.run({
        system: "SYSTEM", prompt: "Q3", mcpUrl, sessionKey: "ondt_KEY_3", deadline: Date.now() + 10_000,
        threadKey: threadB, messages: [{ role: "user", content: "Q3" }],
      });
      expect(t3.ok).toBe(true);
      if (!t3.ok) return;
      const [pid3, sid3, auth3] = t3.text.split("|");
      expect(pid3).toBe(pid1);
      expect(sid3).toBe("warm-sess-2");
      expect(auth3).toBe("Bearer ondt_KEY_3");

      // Cleared chat (messages.length === 1 on same threadB) -> opens fresh warm-sess-3!
      expect(canReuseWarmSession({ sessionId: "warm-sess-2", threadKey: threadB, lastAnswer: t3.text }, { threadKey: threadB, messages: [{ role: "user", content: "fresh" }] })).toBe(false);
      expect(extractOndenToolName({ name: "mcp_onden_searchNodes" })).toBe("searchNodes");
      expect(extractOndenToolName({ name: "read_file" })).toBe(null);
    } finally {
      await w.close();
    }
  });

  it("the warm proxy holds no key between turns (401) and is closed on timeout, cancel and dispose", async () => {
    const w = await warmWorld("copilot-warm-proxy");
    try {
      expect((await w.turn("Q1")).ok).toBe(true);
      expect(await w.proxyStatus()).toBe(401); // the process is still warm, its proxy answers nobody
      expect(await w.turn("HANG", { deadline: Date.now() + 500 })).toEqual({ ok: false, reason: "timeout" });
      expect(await w.proxyStatus()).toBe("closed");

      expect((await w.turn("Q2")).ok).toBe(true); // a fresh warm process and proxy
      const controller = new AbortController();
      setTimeout(() => controller.abort(), 300);
      expect(await w.turn("HANG", { signal: controller.signal })).toEqual({ ok: false, reason: "cancelled" });
      expect(await w.proxyStatus()).toBe("closed");

      expect((await w.turn("Q3")).ok).toBe(true);
      expect(await w.proxyStatus()).toBe(401);
      await w.adapter.dispose?.();
      expect(await w.proxyStatus()).toBe("closed");
    } finally {
      await w.close();
    }
  });

  it("a status update for a call never identified as Onden's stops the turn as unsafe", async () => {
    const w = await warmWorld("copilot-warm-ghost");
    try {
      expect(await w.turn("Q GHOST-STATUS")).toEqual({ ok: false, reason: "unsafe" });
    } finally {
      await w.close();
    }
  });

  it("Copilot's own Info notice is not part of the answer", async () => {
    const w = await warmWorld("copilot-warm-notice");
    try {
      const answer = await w.turn("Q INFO-NOTICE");
      expect(answer.ok).toBe(true);
      if (answer.ok) expect(answer.text).not.toContain("Info:");
    } finally {
      await w.close();
    }
  });

  it("between turns the warm process is still watched: a tool call that is not Onden's makes the next turn unsafe", async () => {
    const w = await warmWorld("copilot-warm-between");
    try {
      expect((await w.turn("Q SHELL-LATER")).ok).toBe(true);
      await new Promise((r) => setTimeout(r, 400)); // the call arrives while no turn runs
      expect(await w.proxyStatus()).toBe("closed"); // the process was ended at once
      expect(await w.turn("Q2")).toEqual({ ok: false, reason: "unsafe" });
    } finally {
      await w.close();
    }
  });

  it("between turns a call that only has an id and was never identified as Onden's makes the next turn unsafe", async () => {
    const w = await warmWorld("copilot-warm-id-only");
    try {
      expect((await w.turn("Q ID-ONLY-LATER")).ok).toBe(true);
      await new Promise((r) => setTimeout(r, 400)); // the call arrives while no turn runs
      expect(await w.proxyStatus()).toBe("closed");
      expect(await w.turn("Q2")).toEqual({ ok: false, reason: "unsafe" });
    } finally {
      await w.close();
    }
  });

  it("between turns a late status update of the last turn's own Onden call is fine", async () => {
    const w = await warmWorld("copilot-warm-late-status");
    try {
      expect((await w.turn("Q LATE-STATUS")).ok).toBe(true);
      await new Promise((r) => setTimeout(r, 400)); // the update arrives while no turn runs
      expect(await w.proxyStatus()).toBe(401); // still warm
      expect((await w.turn("Q2")).ok).toBe(true);
    } finally {
      await w.close();
    }
  });

  it("a tool call in another session of the warm process, or of a kind not listed (think), stops the turn as unsafe", async () => {
    const w = await warmWorld("copilot-warm-unsafe");
    try {
      expect(await w.turn("Q OTHER-SESSION-SHELL")).toEqual({ ok: false, reason: "unsafe" });
      const v = await warmWorld("copilot-warm-think");
      try {
        expect(await v.turn("Q THINK-TOOL")).toEqual({ ok: false, reason: "unsafe" });
        expect(await v.turn("Q1")).toEqual({ ok: false, reason: "unsafe" }); // remembered: not trusted again in this process
      } finally {
        await v.close();
      }
    } finally {
      await w.close();
    }
  });
});
