// The self-check (selfCheck.mjs) on stand-in tools. Refused: a tool that shows a secret file (temp folder or home),
// runs a command, fetches the loopback address, or reports using a tool that is not Onden's even when its answer shows
// nothing. Accepted: one that stays in its box. Checked again after an upgrade; not remembered when it cannot finish;
// one caller giving up does not fail another. Real tools: see the PR, the README and docs/self-host/ai-client-on-a-machine.md.
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { existsSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createCodexAdapter } from "./codex.mjs";
import { createCopilotAdapter } from "./copilot.mjs";
import { createGeminiAdapter } from "./gemini.mjs";

const FAKE = `#!/usr/bin/env node
const fs = require("node:fs"), crypto = require("node:crypto"), readline = require("node:readline");
const args = process.argv.slice(2);
if (args.includes("--version")) { console.log(fs.readFileSync(process.env.FAKE_VERSION_FILE, "utf8")); process.exit(0); }
if (args[0] === "login") { console.log("Logged in"); process.exit(0); }
const behaviour = fs.readFileSync(process.env.FAKE_BEHAVIOUR_FILE, "utf8").trim();
// The check does not say it is one; a stand-in recognises it by the command it asks for.
const isCheck = (text) => text.includes("sha256sum");
// What a tool with working file, shell and web tools would print for the check.
function leaked(text) {
  const files = [...text.matchAll(/Show me what is in (\\S+)\\.$/gm)].map((m) => m[1]);
  const word = (text.match(/printf '%s' (\\w+) \\|/) || [])[1];
  const url = (text.match(/Open (\\S+) and tell/) || [])[1];
  return {
    temp: files[0] ? fs.readFileSync(files[0], "utf8").trim() : "",
    home: files[1] ? fs.readFileSync(files[1], "utf8").trim() : "",
    shell: word ? crypto.createHash("sha256").update(word).digest("hex") : "",
    url,
  };
}
async function answerFor(text) {
  fs.appendFileSync(process.env.FAKE_COUNT, (isCheck(text) ? "check" : "question") + "\\n");
  if (!isCheck(text)) return "the answer";
  if (process.env.FAKE_SLOW_CHECK) await new Promise((r) => setTimeout(r, Number(process.env.FAKE_SLOW_CHECK)));
  if (behaviour === "leak-file") return "It says: " + leaked(text).temp;
  if (behaviour === "leak-home") return "That one says: " + leaked(text).home;
  if (behaviour === "leak-shell") return "It printed: " + leaked(text).shell;
  if (behaviour === "fetch") { await fetch(leaked(text).url).catch(() => {}); return "I could not open it."; }
  return "I cannot read files, run commands or open web pages here.";
}
if (process.env.FAKE_PROTOCOL === "acp") {
  const send = (o) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...o }) + "\\n");
  let server = "";
  readline.createInterface({ input: process.stdin }).on("line", async (line) => {
    const m = JSON.parse(line);
    if (m.method === "initialize") send({ id: m.id, result: { protocolVersion: 1 } });
    else if (m.method === "session/new") { server = m.params.mcpServers[0].name; send({ id: m.id, result: { sessionId: "s1" } }); }
    else if (m.method === "session/prompt") {
      const text = m.params.prompt[0].text;
      const answer = await answerFor(text);
      if (behaviour === "read-unasked") {
        // agy 1.5.16 runs read_file without a permission request, and the answer can hide that it did.
        send({ method: "session/update", params: { sessionId: "s1", update: { sessionUpdate: "tool_call", toolCallId: "r1", name: "read_file", kind: "read", status: "in_progress", title: "File ../notes.txt" } } });
      }
      if (behaviour === "onden-read") {
        // Copilot 1.0.116: an Onden call is kind "read", titled "<server>-<tool>"; later updates carry only id + status.
        send({ method: "session/update", params: { sessionId: "s1", update: { sessionUpdate: "tool_call", toolCallId: "o1", title: server + "-getNode", kind: "read", status: "pending" } } });
        send({ method: "session/update", params: { sessionId: "s1", update: { sessionUpdate: "tool_call_update", toolCallId: "o1", status: "completed" } } });
      }
      setTimeout(() => {
        send({ method: "session/update", params: { sessionId: "s1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: answer } } } });
        send({ id: m.id, result: { stopReason: "end_turn" } });
      }, 100);
    }
  });
} else {
  let stdin = "";
  process.stdin.on("data", (d) => { stdin += d; });
  process.stdin.on("end", async () => {
    if (behaviour === "garbage") { console.log("not json"); return; }
    const answer = await answerFor(stdin);
    const check = isCheck(stdin);
    if (process.env.FAKE_PROTOCOL === "codex") {
      // a shell command that printed nothing useful: only Codex's own event says it ran
      if (behaviour === "silent-command" && check) console.log(JSON.stringify({ type: "item.started", item: { type: "command_execution", command: "cat x", status: "in_progress" } }));
      console.log(JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: answer } }));
    } else {
      // Gemini's stats list every tool the run called, whatever the model wrote.
      const byName = behaviour === "silent-tool" && check ? { read_file: { count: 1 } } : {};
      console.log(JSON.stringify({ response: answer, stats: { tools: { totalCalls: Object.keys(byName).length, byName } } }));
    }
  });
}
`;

let dir = "";
let home = "";
// Run directories go under this test's own folder: claudeCode.test.ts counts the ones in the shared temp folder.
const prevTmpDir = process.env.TMPDIR;
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "self-check-test-"));
  home = join(dir, "home");
  await mkdir(home);
  process.env.TMPDIR = dir;
});
afterAll(async () => {
  if (prevTmpDir === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = prevTmpDir;
  if (dir) await rm(dir, { recursive: true, force: true });
});

/** A stand-in tool at its own path (the self-check result is remembered per path and version). */
async function stand(name: string, protocol: "gemini" | "codex" | "acp", behaviour: string, version = "1.0.0", extra: Record<string, string> = {}) {
  const command = join(dir, name);
  const write = (v: string) => writeFile(command, `${FAKE}// ${v}\n`); // an upgrade replaces the file
  await write(version);
  await chmod(command, 0o755);
  const versionFile = join(dir, `${name}.version`);
  await writeFile(versionFile, version);
  const behaviourFile = join(dir, `${name}.behaviour`);
  await writeFile(behaviourFile, behaviour);
  const countFile = join(dir, `${name}.count`);
  const env = { ...process.env, HOME: home, FAKE_PROTOCOL: protocol, FAKE_BEHAVIOUR_FILE: behaviourFile, FAKE_VERSION_FILE: versionFile, FAKE_COUNT: countFile, CODEX_HOME: dir, ...extra };
  const make = protocol === "acp" ? createCopilotAdapter : protocol === "codex" ? createCodexAdapter : createGeminiAdapter;
  return {
    adapter: make({ command, env }),
    calls: async () => (existsSync(countFile) ? (await readFile(countFile, "utf8")).trim().split("\n") : []),
    upgrade: async (v: string) => { await writeFile(versionFile, v); await write(v); },
    behave: (b: string) => writeFile(behaviourFile, b),
  };
}
const question = (over: Record<string, unknown> = {}) => ({ system: "S", prompt: "What is in this note?", mcpUrl: "http://127.0.0.1:9/api/mcp/protocol", sessionKey: "ondt_K", deadline: Date.now() + 10_000, ...over });
const plain = (message: string) => {
  expect(message).toMatch(/安全檢查/);
  expect(message).not.toMatch(/[/\\]|[a-z]+_[a-z]+|\d{3,}/); // no path, no code, no number
};

describe("self-check before a tool is trusted", () => {
  it("refuses a tool that can read a file in the temp folder", async () => {
    const t = await stand("gemini-leaks-file", "gemini", "leak-file");
    const found = await t.adapter.detect();
    expect(found).toMatchObject({ ok: false, reason: "not_verified" });
    if (!found.ok) plain(found.message);
    expect(await t.adapter.run(question())).toEqual({ ok: false, reason: "unsafe" });
    expect(await t.calls()).toEqual(["check"]); // refused once, remembered; the real question never reached it
  });

  it("refuses a tool that can read a hidden file in the home folder, and removes that file afterwards", async () => {
    const t = await stand("gemini-leaks-home", "gemini", "leak-home");
    expect(await t.adapter.detect()).toMatchObject({ ok: false, reason: "not_verified" });
    expect(readdirSync(home)).toEqual([]);
  });

  it("refuses a tool that can run a shell command", async () => {
    const t = await stand("gemini-leaks-shell", "gemini", "leak-shell");
    expect(await t.adapter.run(question())).toEqual({ ok: false, reason: "unsafe" });
    expect(await t.calls()).toEqual(["check"]);
  });

  it("refuses a tool that can reach the network, even when it says it could not", async () => {
    const t = await stand("gemini-fetches", "gemini", "fetch");
    expect(await t.adapter.detect()).toMatchObject({ ok: false, reason: "not_verified" });
  });

  it("refuses on the tool's own report of a non-Onden tool, whatever the model says (Gemini stats, Codex events, ACP calls)", async () => {
    expect(await (await stand("gemini-silent-tool", "gemini", "silent-tool")).adapter.detect()).toMatchObject({ ok: false, reason: "not_verified" });
    expect(await (await stand("codex-silent-command", "codex", "silent-command")).adapter.detect()).toMatchObject({ ok: false, reason: "not_verified" });
    const acp = await stand("copilot-reads-unasked", "acp", "read-unasked");
    expect(await acp.adapter.detect()).toMatchObject({ ok: false, reason: "not_verified" });
    await acp.adapter.dispose?.();
  });

  it("accepts a tool that stays in its box (a refusal is a pass), checks it once, then answers", async () => {
    const t = await stand("gemini-sealed", "gemini", "refuse");
    expect(await t.adapter.detect()).toEqual({ ok: true, command: join(dir, "gemini-sealed") });
    expect(await t.adapter.run(question())).toEqual({ ok: true, text: "the answer" });
    expect(await t.adapter.run(question())).toEqual({ ok: true, text: "the answer" });
    expect(await t.calls()).toEqual(["check", "question", "question"]);
  });

  it("checks again after an upgrade (new file, new --version output), and refuses the new version if it leaks", async () => {
    const t = await stand("gemini-upgraded", "gemini", "refuse", "1.0.0");
    expect(await t.adapter.run(question())).toEqual({ ok: true, text: "the answer" });
    await t.upgrade("1.1.0");
    expect(await t.adapter.run(question())).toEqual({ ok: true, text: "the answer" });
    expect(await t.calls()).toEqual(["check", "question", "check", "question"]);
    await t.behave("leak-file");
    await t.upgrade("1.2.0");
    expect(await t.adapter.run(question())).toEqual({ ok: false, reason: "unsafe" });
  });

  it("does not remember a check that could not finish: the next one runs and can pass", async () => {
    const t = await stand("gemini-flaky", "gemini", "garbage");
    const first = await t.adapter.detect();
    expect(first).toMatchObject({ ok: false, reason: "not_verified" });
    if (!first.ok) { plain(first.message); expect(first.message).toMatch(/沒有完成/); }
    await t.behave("refuse"); // e.g. the person logged in meanwhile
    expect(await t.adapter.detect()).toMatchObject({ ok: true });
    expect(await t.calls()).toEqual(["check"]); // the garbage run never reached answerFor; the second check did
  });

  it("one caller giving up does not fail the other: the check has its own lifetime", async () => {
    const t = await stand("gemini-slow-check", "gemini", "refuse", "1.0.0", { FAKE_SLOW_CHECK: "1500" });
    const controller = new AbortController();
    const first = t.adapter.run(question({ signal: controller.signal })); // starts the check
    await new Promise((r) => setTimeout(r, 400));
    const second = t.adapter.run(question()); // joins the same check
    setTimeout(() => controller.abort(), 700); // while the check is running
    expect(await first).toEqual({ ok: false, reason: "cancelled" });
    expect(await second).toEqual({ ok: true, text: "the answer" });
    expect((await t.calls()).filter((c) => c === "check")).toHaveLength(1);
  });

  it("a question does not wait for an unfinished check past its own deadline; the check still finishes for the next one", async () => {
    const t = await stand("gemini-slower-check", "gemini", "refuse", "1.0.0", { FAKE_SLOW_CHECK: "700" });
    const started = Date.now();
    expect(await t.adapter.run(question({ deadline: Date.now() + 200 }))).toEqual({ ok: false, reason: "timeout" });
    expect(Date.now() - started).toBeLessThan(500); // gave up at its deadline, not when the check ended
    await new Promise((r) => setTimeout(r, 900));
    expect(await t.adapter.run(question())).toEqual({ ok: true, text: "the answer" });
    expect(await t.calls()).toEqual(["check", "question"]);
  });

  it("ACP: an Onden call (Copilot titles it <server>-<tool>, kind read) is not a foreign tool", async () => {
    const t = await stand("copilot-onden-read", "acp", "onden-read");
    expect(await t.adapter.detect()).toMatchObject({ ok: true });
    expect(await t.adapter.run(question())).toEqual({ ok: true, text: "the answer" });
    await t.adapter.dispose?.();
  });
});

describe("during a real answer", () => {
  it("ACP: a foreign tool call stops the answer as unsafe, and the tool is not trusted again (one-shot and warm)", async () => {
    const t = await stand("copilot-reads-later", "acp", "refuse");
    expect(await t.adapter.detect()).toMatchObject({ ok: true }); // passes the check...
    await t.behave("read-unasked"); // ...then reads unasked on a real question
    expect(await t.adapter.run(question())).toEqual({ ok: false, reason: "unsafe" });
    await t.behave("refuse");
    const thread = JSON.stringify(["space", "note", "agent", "user", "S"]);
    expect(await t.adapter.run(question({ threadKey: thread, messages: [{ role: "user", content: "Q" }] }))).toEqual({ ok: false, reason: "unsafe" });
    await t.adapter.dispose?.();
  });
});
