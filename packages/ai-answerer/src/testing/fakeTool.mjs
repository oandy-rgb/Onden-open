// A stand-in for the AI command-line tool, for tests: an executable that records how it was started
// (arguments, environment, working directory and what was in it, the MCP config file and its mode, stdin)
// into $FAKE_TOOL_RECORD and then behaves as $FAKE_TOOL_MODE says. Not used by the program itself.
import { chmod, writeFile } from "node:fs/promises";
import { join } from "node:path";

const SCRIPT = `#!/usr/bin/env node
const fs = require("node:fs");
const args = process.argv.slice(2);
if (args[0] === "--version") { console.log("0.0.0-fake"); process.exit(0); }
if (args[0] === "auth") { console.log(JSON.stringify({ loggedIn: process.env.FAKE_TOOL_LOGGED_IN !== "no" })); process.exit(0); }
let stdin = "";
process.stdin.on("data", (d) => { stdin += d; });
process.stdin.on("end", () => {
  const i = args.indexOf("--mcp-config");
  const configFile = i >= 0 ? args[i + 1] : null;
  let configText = null, configMode = null;
  try { configText = fs.readFileSync(configFile, "utf8"); configMode = fs.statSync(configFile).mode & 0o777; } catch {}
  fs.writeFileSync(process.env.FAKE_TOOL_RECORD, JSON.stringify({
    args, cwd: process.cwd(), cwdEntries: fs.readdirSync(process.cwd()), env: process.env, configFile, configText, configMode, stdin,
  }));
  const mode = process.env.FAKE_TOOL_MODE || "answer";
  if (mode === "hang") { setInterval(() => {}, 1000); return; }
  const send = (event) => console.log(JSON.stringify(event));
  if (mode === "garbage") { console.log("not json"); return; }
  if (mode === "silent") return;
  // The stream-json start event lists the tools the run has: only this run's Onden tools (from --allowedTools).
  const a = args.indexOf("--allowedTools");
  const server = a >= 0 ? args[a + 1] : "mcp__none";
  if (mode === "offers-bash") send({ type: "system", subtype: "init", tools: ["Bash"] });
  else if (mode === "no-init") { /* no start event */ }
  else if (mode === "init-without-tools") send({ type: "system", subtype: "init" });
  else send({ type: "system", subtype: "init", tools: [server + "__getNode"] });
  if (mode === "error") { send({ type: "result", is_error: true, result: "Not logged in" }); return; }
  if (mode === "garbage-after-init") console.log("not json");
  // Text as it is written, the way Claude Code does it: stream_event lines only with --include-partial-messages, then a
  // wait before the answer is finished. "stream-refused" shows text first and then uses a tool that is not Onden's.
  if (mode === "stream" || mode === "stream-refused") {
    const partial = args.includes("--include-partial-messages");
    const stream = (event) => { if (partial) send({ type: "stream_event", event, parent_tool_use_id: null }); };
    const say = (text) => stream({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text } });
    const start = () => { stream({ type: "message_start", message: {} }); stream({ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }); };
    const use = (name) => {
      const block = { type: "tool_use", id: "t1", name, input: {} };
      stream({ type: "content_block_start", index: 1, content_block: block });
      send({ type: "assistant", message: { content: [block] } });
    };
    start(); say("Let me read the note.");
    setTimeout(() => {
      if (mode === "stream-refused") { use("Bash"); return; }
      use(server + "__getNode");
      setTimeout(() => {
        start(); say("Friday: ");
        setTimeout(() => {
          say("the report.");
          send({ type: "assistant", message: { content: [{ type: "text", text: "Friday: the report." }] } });
          send({ type: "result", is_error: false, result: "Friday: the report." });
        }, 1500);
      }, 500);
    }, 600);
    return;
  }
  // A tool result as large as a 5 MB attachment in base64: read and dropped, not part of the answer.
  if (mode === "big-tool-result") {
    send({ type: "assistant", message: { content: [{ type: "tool_use", id: "t1", name: server + "__getAttachment", input: {} }] } });
    send({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "t1", content: [{ type: "image", source: { type: "base64", data: "A".repeat(7000000) } }] }] } });
  }
  if (mode === "long-answer") { send({ type: "result", is_error: false, result: "x".repeat(5000001) }); return; }
  send({ type: "result", is_error: false, result: process.env.FAKE_TOOL_ANSWER || ("answer: " + stdin.split("\\n").pop()) });
});
`;

/** Writes the executable into `dir` and returns its path. @param {string} dir */
export async function writeFakeTool(dir) {
  const file = join(dir, "fake-ai-tool");
  await writeFile(file, SCRIPT);
  await chmod(file, 0o755);
  return file;
}
