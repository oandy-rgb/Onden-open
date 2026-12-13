// Guard: every AI tool this program can drive is started in an empty working directory of its own (not the repo, not
// the home folder, not the folder the program was started from), and none of our ONDEN_* settings reach it.
// Checked from inside a stand-in tool that writes down, for every time it is started to answer (the self-check
// included), its working directory, what is in it, and its environment; an ACP tool also the folder `session/new` gives it. The adapters come from the program's own list
// (`ADAPTER_IDS`, `createAdapters`), so a new adapter is covered without editing this file (it fails here until the
// stand-in speaks its protocol).
import { access, chmod, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join, sep } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ADAPTER_IDS, createAdapters } from "./index.mjs";
import { REFUSED_TOOLS } from "./selfCheck.mjs";

const FAKE = `#!/usr/bin/env node
const fs = require("node:fs"), readline = require("node:readline");
const args = process.argv.slice(2);
if (args.includes("--version")) { console.log("9.9.9"); process.exit(0); }
if (args[0] === "auth") { console.log(JSON.stringify({ loggedIn: true })); process.exit(0); }
if (args[0] === "login") { console.log("Logged in"); process.exit(0); }
// "process": the folder it was started in; "session/new": the folder an ACP client tells it to work in.
const record = (from, cwd) => fs.appendFileSync(process.env.FAKE_RECORD, JSON.stringify({ from, cwd, cwdEntries: fs.readdirSync(cwd), env: process.env }) + "\\n");
record("process", process.cwd());
const mode = process.env.FAKE_PROTOCOL;
if (mode === "acp") {
  const send = (o) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...o }) + "\\n");
  let n = 0;
  readline.createInterface({ input: process.stdin }).on("line", (line) => {
    const m = JSON.parse(line);
    if (m.method === "initialize") send({ id: m.id, result: { protocolVersion: 1 } });
    else if (m.method === "session/new") { record("session/new", m.params.cwd); send({ id: m.id, result: { sessionId: "s" + ++n } }); }
    else if (m.method === "session/prompt") {
      send({ method: "session/update", params: { sessionId: m.params.sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "ok" } } } });
      send({ id: m.id, result: { stopReason: "end_turn" } });
    } else if (m.id !== undefined) send({ id: m.id, result: {} });
  });
} else {
  process.stdin.resume();
  process.stdin.on("end", () => {
    if (mode === "codex") console.log(JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: "ok" } }));
    else if (mode === "gemini") console.log(JSON.stringify({ response: "ok", stats: { tools: { totalCalls: 0, byName: {} } } }));
    else {
      console.log(JSON.stringify({ type: "system", subtype: "init", tools: [] }));
      console.log(JSON.stringify({ type: "result", is_error: false, result: "ok" }));
    }
  });
}
`;

/** How the stand-in answers for each adapter. A new adapter id fails the test below until it is added here. */
const PROTOCOL: Record<string, string> = { "claude-code": "claude", codex: "codex", gemini: "gemini", copilot: "acp", antigravity: "acp" };

/** Our own settings in the parent's environment; none may reach the tool. */
const ONDEN_SETTINGS = { ONDEN_SESSION_KEY: "ondt_isolation_probe", ONDEN_SERVER_URL: "http://127.0.0.1:9", ONDEN_DATA_DIR: "/srv/onden" };

type Recorded = { from: "process" | "session/new"; cwd: string; cwdEntries: string[]; env: Record<string, string> };

let dir = "";
let runRoot = "";
// Run directories go under this test's own folder: claudeCode.test.ts counts the ones in the shared temp folder.
const prevTmpDir = process.env.TMPDIR;
beforeAll(async () => {
  dir = await realpath(await mkdtemp(join(tmpdir(), "run-isolation-test-")));
  runRoot = join(dir, "runs");
  await mkdir(runRoot);
  process.env.TMPDIR = runRoot;
  await mkdir(join(dir, "codex-home")); // never the user's real ~/.codex
});
afterAll(async () => {
  if (prevTmpDir === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = prevTmpDir;
  if (dir) await rm(dir, { recursive: true, force: true });
});

const gone = (path: string) => access(path).then(() => false, () => true);

describe("every adapter starts its tool in an empty folder of its own, without ONDEN_* settings", () => {
  it("the list covers every adapter the program has", () => {
    expect(ADAPTER_IDS.length).toBeGreaterThan(0);
    for (const id of ADAPTER_IDS) expect(PROTOCOL[id], `the stand-in has no protocol for adapter "${id}"`).toBeDefined();
  });

  for (const id of ADAPTER_IDS) {
    // one question on its own, then one in a conversation (the ACP adapters keep a warm process for those)
    it(`${id}: the tool's working directory is a fresh empty temporary folder and its environment has no ONDEN_*`, async () => {
      const fake = join(dir, `fake-${id}`);
      await writeFile(fake, FAKE);
      await chmod(fake, 0o755);
      const record = join(dir, `${id}-record.jsonl`);
      const env: NodeJS.ProcessEnv = {
        ...process.env,
        ...ONDEN_SETTINGS,
        FAKE_PROTOCOL: PROTOCOL[id] ?? "",
        FAKE_RECORD: record,
        CODEX_HOME: join(dir, "codex-home"),
      };
      const adapter = createAdapters({ tool: id, command: fake, env }).find((a) => a.id === id);
      if (!adapter) throw new Error(`createAdapters has no adapter "${id}"`);
      const results = [];
      for (const extra of [{}, { threadKey: `thread-${id}` }]) {
        results.push(await adapter.run({ system: "S", prompt: "Q", mcpUrl: "http://127.0.0.1:9/api/mcp/protocol", sessionKey: "ondt_x", deadline: Date.now() + 10_000, ...extra }));
      }
      await adapter.dispose?.();
      const starts: Recorded[] = await readFile(record, "utf8").then(
        (text) => text.trim().split("\n").filter(Boolean).map((line) => JSON.parse(line)),
        () => [],
      );

      if ((REFUSED_TOOLS as Record<string, boolean>)[id]) {
        // a refused tool is never started to answer at all
        for (const result of results) expect(result).toEqual({ ok: false, reason: "unsafe" });
        expect(starts).toEqual([]);
        return;
      }
      for (const result of results) expect(result).toEqual({ ok: true, text: "ok" });
      expect(starts.length, "the stand-in was started to answer").toBeGreaterThan(0);
      if (PROTOCOL[id] === "acp") expect(starts.filter((s) => s.from === "session/new").length, "the ACP sessions' folders were recorded").toBeGreaterThan(0);
      const avoid = new Set([process.cwd(), homedir(), String(env.HOME), dir]);
      for (const start of starts) {
        expect(start.cwd.startsWith(runRoot + sep), `${start.from}: ${start.cwd} is not a fresh temporary folder`).toBe(true);
        expect(avoid.has(start.cwd), `${start.cwd} is the repo, the home or the parent's folder`).toBe(false);
        expect(start.cwdEntries, `${start.cwd} was not empty`).toEqual([]);
        expect(await gone(start.cwd), `${start.cwd} is left behind after the run`).toBe(true);
        expect(Object.keys(start.env).filter((name) => name.startsWith("ONDEN_")), "ONDEN_* in the tool's environment").toEqual([]);
        expect(start.env.FAKE_RECORD, "the tool got the rest of the environment").toBe(record);
      }
    });
  }
});
