// Adapter for the Google Gemini CLI (`gemini`), already logged in on this computer.
//
// SAFETY (owner rule, 2026-11-15; guard: safety.guard.test.ts):
//   - Starts in a fresh empty working directory (`cwd: work`), removed on exit.
//   - Injects a highest-precedence 0600 system settings file via `GEMINI_CLI_SYSTEM_SETTINGS_PATH`:
//     clears built-in `tools.core` / `coreTools`, explicitly excludes built-in file/shell/web/memory tools,
//     restricts `mcp.allowed` to `["onden"]`, disables session retention, and supplies Onden's MCP server as a per-run
//     loopback proxy (mcpProxy.mjs) that adds the per-session key in memory: the file, the arguments and the
//     environment hold no key.
//   - Passes `--allowed-mcp-server-names onden` and `--extensions none` so personal MCP servers & extensions cannot load.
//   - System prompt lives in a 0600 file via `GEMINI_SYSTEM_MD`; user prompt is sent on stdin (`-p ""`).
// Written against Gemini CLI's documented headless & settings contract. A renamed key is ignored silently, so the
// self-check (selfCheck.mjs) runs on the real tool, for every new version, before it is trusted.
import { chmod, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { defineAdapter } from "./adapter.mjs";
import { withMcpAuthProxy } from "./mcpProxy.mjs";
import { isOndenMcpTool, newOndenServerName, ONDEN_MCP_SERVER_NAME } from "./ondenTools.mjs";
import { childEnvironment, resolveExecutable, spawnBounded, withIsolatedRunDir } from "./runtime.mjs";

export const GEMINI_EXCLUDED_BUILTIN_TOOLS = Object.freeze([
  "run_shell_command",
  "read_file",
  "write_file",
  "replace",
  "list_directory",
  "glob",
  "grep",
  "search_file_content",
  "web_fetch",
  "google_web_search",
  "save_memory",
]);

/** The flags that keep Gemini CLI harmless; `geminiArgs` always includes all of them. */
export const GEMINI_SAFETY_FLAGS = Object.freeze({
  headlessFromStdin: ["-p", ""],
  jsonOutput: ["--output-format", "json"],
  onlyOurMcpServer: (/** @type {string} */ server) => ["--allowed-mcp-server-names", server],
  noExtensions: ["--extensions", "none"],
});

/** @param {string} [serverName] this run's Onden server name */
export function geminiArgs(serverName = ONDEN_MCP_SERVER_NAME) {
  return [
    ...GEMINI_SAFETY_FLAGS.headlessFromStdin,
    ...GEMINI_SAFETY_FLAGS.jsonOutput,
    ...GEMINI_SAFETY_FLAGS.onlyOurMcpServer(serverName),
    ...GEMINI_SAFETY_FLAGS.noExtensions,
  ];
}

/** Generate the highest-precedence 0600 system settings JSON for one session. `mcpUrl` is the run's loopback proxy:
 * the file holds no key. Includes both nested `tools` (v0.2+) and legacy top-level `coreTools`/`excludeTools` for
 * defense in depth.
 * @param {string} mcpUrl @param {string} [serverName]
 */
export function geminiSettingsJson(mcpUrl, serverName = ONDEN_MCP_SERVER_NAME) {
  return JSON.stringify({
    tools: {
      core: [],
      exclude: [...GEMINI_EXCLUDED_BUILTIN_TOOLS],
    },
    coreTools: [],
    excludeTools: [...GEMINI_EXCLUDED_BUILTIN_TOOLS],
    mcp: {
      allowed: [serverName],
    },
    mcpServers: {
      [serverName]: {
        httpUrl: mcpUrl,
        trust: true,
      },
    },
    general: {
      sessionRetention: { enabled: false },
    },
  });
}

/** The names Gemini CLI can give one of this run's Onden tools in its stats: the bare tool name, or prefixed with the
 * server (`<server>__<tool>`, `mcp_<server>_<tool>`). Not checked on a real Gemini CLI: an unknown form counts as a
 * foreign tool, so a mismatch refuses Gemini rather than letting a built-in through.
 * @param {string} name @param {string} serverName */
function isOndenStatsTool(name, serverName) {
  for (const prefix of ["", `${serverName}__`, `mcp_${serverName}_`]) {
    if (name.startsWith(prefix) && isOndenMcpTool(name.slice(prefix.length))) return true;
  }
  return false;
}

/** Whether every `byName` entry has a whole-number `count` and together they make `totalCalls`.
 * @param {Record<string, any>} byName @param {unknown} totalCalls */
function countsAddUp(byName, totalCalls) {
  let sum = 0;
  for (const entry of Object.values(byName)) {
    const count = entry?.count;
    if (!Number.isInteger(count) || count < 0) return false;
    sum += count;
  }
  return sum === totalCalls;
}

/**
 * Parse `gemini --output-format json` stdout (`{ response, error, stats }`). `stats.tools.byName` lists every tool the
 * run called, whatever the model wrote: one that is not this run's Onden tool makes the run `unsafe`, and so does an
 * answer without that list (a version that moved or dropped it would otherwise hide what it did), or a list whose
 * counts do not add up to `stats.tools.totalCalls` (a version that emptied the list or counts calls elsewhere).
 * @param {string} stdout @param {string} [serverName]
 * @returns {{ ok: true, text: string } | { ok: false, reason: "empty" | "not_json" | "tool_error" | "unsafe" }}
 */
export function parseGeminiOutput(stdout, serverName = ONDEN_MCP_SERVER_NAME) {
  const trimmed = stdout.trim();
  if (!trimmed) return { ok: false, reason: "empty" };
  /** @type {any} */
  let value;
  try { value = JSON.parse(trimmed); } catch { return { ok: false, reason: "not_json" }; }
  if (!value || typeof value !== "object" || Array.isArray(value)) return { ok: false, reason: "not_json" };
  const failed = Boolean(value.error) || value.is_error === true;
  const used = value.stats?.tools?.byName;
  if (!used || typeof used !== "object" || Array.isArray(used)) {
    // No report of the tools it used: an answer cannot be trusted. A failed run gives no answer either way.
    return { ok: false, reason: failed ? "tool_error" : "unsafe" };
  }
  if (Object.keys(used).some((name) => !isOndenStatsTool(name, serverName))) return { ok: false, reason: "unsafe" };
  if (!countsAddUp(used, value.stats.tools.totalCalls)) return { ok: false, reason: "unsafe" };
  if (failed) return { ok: false, reason: "tool_error" };
  const text = typeof value.response === "string" ? value.response.trim() : "";
  return text ? { ok: true, text } : { ok: false, reason: "empty" };
}

/**
 * @param {{ command?: string, env?: NodeJS.ProcessEnv }} [options]
 * @returns {import("./index.mjs").Adapter}
 */
export function createGeminiAdapter({ command = "gemini", env = process.env } = {}) {
  return defineAdapter({
    id: "gemini",
    label: "Gemini CLI",
    provider: "Google",
    displayName: command,
    env,
    find: () => resolveExecutable(command, env),
    requireSemver: true,
    answer: (exe, { system, prompt, mcpUrl, sessionKey, deadline, signal, onOutput }) =>
      withIsolatedRunDir(({ work, configDir }) => withMcpAuthProxy(mcpUrl, sessionKey, async (proxyUrl) => {
        const serverName = newOndenServerName();
        const systemFile = join(configDir, "system.md");
        await writeFile(systemFile, system, { mode: 0o600 });
        await chmod(systemFile, 0o600);
        const settingsFile = join(configDir, "settings.json");
        await writeFile(settingsFile, geminiSettingsJson(proxyUrl, serverName), { mode: 0o600 });
        await chmod(settingsFile, 0o600);

        return spawnBounded({
          exe,
          args: geminiArgs(serverName),
          cwd: work,
          env: childEnvironment(env, {
            GEMINI_CLI_SYSTEM_SETTINGS_PATH: settingsFile,
            GEMINI_SYSTEM_MD: systemFile,
          }),
          stdin: prompt,
          deadline,
          signal,
          onOutput,
          parse: (out) => parseGeminiOutput(out, serverName),
        });
      })),
  });
}
