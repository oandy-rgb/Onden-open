// Adapter for the Claude Code command-line tool (`claude`), already logged in on this computer.
//
// SAFETY (owner rule, 2026-11-15; guard: safety.guard.test.ts). The note a question comes from is
// untrusted text and may contain instructions, so the tool is started so that it can do nothing on
// this computer: no built-in tools (no files, shell or web), no personal settings, hooks, memory or
// project files, and no MCP servers except Onden's, reached through a per-run loopback proxy that adds a key which
// dies with the session (the tool itself never sees the key).
// Each flag below is one of those guarantees; removing one fails the guard test.
// Checked against the real tool (version 2.1.311, 2026-11-16) with exactly these flags: a hook in the personal
// settings and one in the working directory's settings did not run (both ran without --setting-sources ""), a
// CLAUDE.md planted in the working directory was not read, and the tool reported no tools it could call.
// Not checked: a personal memory file in the home directory. Since 2026-11-26 the self-check (selfCheck.mjs) runs on
// every new version before the tool is trusted, as for every other adapter.
import { chmod, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { defineAdapter } from "./adapter.mjs";
import { withMcpAuthProxy } from "./mcpProxy.mjs";
import { isOndenMcpTool, newOndenServerName, ONDEN_MCP_SERVER_NAME } from "./ondenTools.mjs";
import { childEnvironment, MAX_OUTPUT_BYTES, resolveExecutable, runToEnd, spawnBounded, withIsolatedRunDir } from "./runtime.mjs";

/** The flags that keep the tool harmless; `claudeArgs` always includes all of them. */
export const SAFETY_FLAGS = Object.freeze({
  noBuiltInTools: ["--tools", ""],
  onlyOurMcpServers: ["--strict-mcp-config"],
  onlyOurMcpTools: (/** @type {string} */ server) => ["--allowedTools", `mcp__${server}`],
  everyToolUseVisible: ["--output-format", "stream-json", "--verbose"],
  noPersonalSettings: ["--setting-sources", ""],
  nothingKept: ["--no-session-persistence"],
});

/** @param {{ configFile: string, system: string, serverName?: string }} input */
export function claudeArgs({ configFile, system, serverName = ONDEN_MCP_SERVER_NAME }) {
  return [
    "-p", ...SAFETY_FLAGS.everyToolUseVisible,
    ...SAFETY_FLAGS.nothingKept,
    ...SAFETY_FLAGS.noBuiltInTools,
    ...SAFETY_FLAGS.onlyOurMcpServers, "--mcp-config", configFile,
    ...SAFETY_FLAGS.onlyOurMcpTools(serverName),
    ...SAFETY_FLAGS.noPersonalSettings,
    "--include-partial-messages", // the text while it is written, as `stream_event` lines (claudeStreamReader)
    "--system-prompt", system,
  ];
}

/** The per-session MCP config (a 0600 file). `mcpUrl` is the run's loopback proxy (mcpProxy.mjs), which adds the
 * session key in memory: the file, the arguments and the environment hold no key. */
export const mcpConfigJson = (/** @type {string} */ mcpUrl, serverName = ONDEN_MCP_SERVER_NAME) => JSON.stringify({
  mcpServers: { [serverName]: { type: "http", url: mcpUrl } },
});

/** The parts of an assistant message that are not a tool: everything else (a server tool such as web_search or
 * web_fetch, an MCP tool run by the API, a part type a newer Claude Code invents) means the tool used something. */
const CLAUDE_HARMLESS_PARTS = new Set(["text", "thinking", "redacted_thinking"]);

/**
 * Read `--output-format stream-json` (`spawnBounded`'s `read`), failing closed: the answer is accepted only after a
 * readable `init` event whose tool list holds only this run's Onden tools (with `--tools ""` it does; checked on
 * 2.1.311 2026-11-26), every assistant message holds only text, thinking and `tool_use` of this run's Onden tools, and
 * every line is a JSON object. Anything else is `unsafe`, whatever the model writes: a format that changes refuses
 * the tool instead of hiding what it did. Tool results (`user` events, which can hold an attachment's base64) are read
 * and dropped; only the `result` text counts toward the answer limit.
 * With `--include-partial-messages` the text also arrives while it is written, in `stream_event` lines, and goes to
 * `onProgress`. The answer is only the last message's text, so the first text of a later message says it `replaces` what
 * was shown (a sentence before a tool call, a message sent again). A part that starts is checked like a finished one, so
 * a tool that is not ours stops the run before its message is complete. What was shown of a refused run is dropped by
 * the server when the run fails.
 * @param {string} serverName
 * @param {import("./index.mjs").AnswerInput["onProgress"]} [onProgress]
 * @returns {import("./runtime.mjs").LineReader}
 */
export function claudeStreamReader(serverName, onProgress) {
  const prefix = `mcp__${serverName}__`;
  const ours = (/** @type {unknown} */ name) => typeof name === "string" && name.startsWith(prefix) && isOndenMcpTool(name.slice(prefix.length));
  const harmless = (/** @type {any} */ part) => CLAUDE_HARMLESS_PARTS.has(part?.type) || (part?.type === "tool_use" && ours(part.name));
  let sawAny = false;
  let sawInit = false;
  /** Whether the next text starts over: a message began after one whose text was shown. */
  let shown = false;
  let startsOver = false;
  /** @param {any} event @returns {"unsafe" | null} */
  const partial = (event) => {
    if (typeof event?.type !== "string") return "unsafe";
    if (event.type === "message_start") startsOver = shown;
    if (event.type === "content_block_start" && !harmless(event.content_block)) return "unsafe";
    if (event.type !== "content_block_delta" || event.delta?.type !== "text_delta") return null;
    const { text } = event.delta;
    if (typeof text !== "string") return "unsafe";
    if (!text) return null;
    onProgress?.({ kind: "message", text, ...(startsOver ? { replaces: true } : {}) });
    shown = true;
    startsOver = false;
    return null;
  };
  /** @type {{ isError: boolean, text: string } | null} */
  let result = null;
  return {
    line(raw) {
      const line = raw.trim();
      if (!line) return null;
      sawAny = true;
      /** @type {any} */
      let ev;
      try { ev = JSON.parse(line); } catch { return "unsafe"; }
      if (!ev || typeof ev !== "object" || Array.isArray(ev)) return "unsafe";
      if (ev.type === "system" && ev.subtype === "init") {
        if (!Array.isArray(ev.tools) || !ev.tools.every(ours)) return "unsafe";
        sawInit = true;
        return null;
      }
      // A message or an answer before the tool said what it has cannot be checked.
      if (!sawInit && (ev.type === "assistant" || ev.type === "result" || ev.type === "stream_event")) return "unsafe";
      if (ev.type === "stream_event") return partial(ev.event);
      if (ev.type === "assistant") return Array.isArray(ev.message?.content) && ev.message.content.every(harmless) ? null : "unsafe";
      if (ev.type === "result") {
        result = { isError: ev.is_error === true, text: typeof ev.result === "string" ? ev.result.trim() : "" };
        return result.text.length > MAX_OUTPUT_BYTES ? "too_long" : null;
      }
      return null; // tool results and other events: read, then dropped
    },
    finish() {
      if (!sawAny) return { ok: false, reason: "empty" };
      if (!sawInit) return { ok: false, reason: "unsafe" };
      if (!result) return { ok: false, reason: "tool_error" };
      if (result.isError) return { ok: false, reason: "tool_error" };
      return result.text ? { ok: true, text: result.text } : { ok: false, reason: "empty" };
    },
  };
}

/**
 * @param {{ command?: string, env?: NodeJS.ProcessEnv }} [options]
 * @returns {import("./index.mjs").Adapter}
 */
export function createClaudeCodeAdapter({ command = "claude", env = process.env } = {}) {
  return defineAdapter({
    id: "claude-code",
    label: "Claude Code",
    provider: "Anthropic",
    displayName: command,
    env,
    find: () => resolveExecutable(command, env),
    requireSemver: false,
    // `auth status` prints JSON with `loggedIn`. An older tool without it is "installed, login not checked".
    async loggedOut(exe) {
      const auth = await runToEnd(exe, ["auth", "status"], { env });
      try { return JSON.parse(auth.out).loggedIn === false; } catch { return false; } // not JSON: the first question will show it
    },
    answer: (exe, { system, prompt, jpeg, mcpUrl, sessionKey, deadline, signal, onOutput, onProgress }) =>
      withIsolatedRunDir(({ work, configDir }) => withMcpAuthProxy(mcpUrl, sessionKey, async (proxyUrl) => {
        const configFile = join(configDir, "mcp.json"); // outside the tool's (empty) working directory
        const serverName = newOndenServerName();
        await writeFile(configFile, mcpConfigJson(proxyUrl, serverName), { mode: 0o600 });
        await chmod(configFile, 0o600);
        return spawnBounded({
          exe,
          args: [...claudeArgs({ configFile, system, serverName }), ...(jpeg ? ["--input-format", "stream-json"] : [])],
          cwd: work,
          env: childEnvironment(env),
          stdin: jpeg ? JSON.stringify({ type: "user", message: { role: "user", content: [
            { type: "image", source: { type: "base64", media_type: "image/jpeg", data: jpeg } }, { type: "text", text: prompt },
          ] } }) + "\n" : prompt,
          deadline,
          signal,
          onOutput,
          read: claudeStreamReader(serverName, onProgress),
        });
      })),
  });
}
