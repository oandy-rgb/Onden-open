// Adapter for the GitHub Copilot CLI (`copilot`), already logged in on this computer.
//
// SAFETY (owner rule, 2026-11-15; guard: safety.guard.test.ts):
//   - Starts in a fresh empty working directory (acp.mjs `answerOverAcp`), removed on exit.
//   - Denies every built-in permission kind with `--deny-tool=<kind>` (shell, write, read, url, memory: the kinds
//     `copilot help permissions` lists in 1.0.116; deny rules win over every allow) and drops the default access to
//     the system temp directory (`--disallow-temp-dir`), where every run directory lives.
//     Checked on the real tool (1.0.116, 2026-11-26): the flags this file used before (`--deny-tool=view`, `glob`,
//     `grep`, `edit`, `create`, `task`, `web_fetch`, `powershell`) are not permission kinds and were ignored; Copilot
//     read a file next to its working directory without asking. With these flags the same read is refused.
//   - Shows the model only Onden's tools (`--available-tools=<server>`; checked on 1.0.116: every built-in tool is then
//     listed as disabled and the model cannot call one), and lets Copilot itself approve them (`--allow-tool=<server>`):
//     its permission requests name only the bare tool, so our ACP gate could not tell Onden's tools from another
//     server's and refuses every request Copilot sends. `<server>` is a fresh name every run (ondenTools.mjs).
//   - Runs with its own empty config folder (`COPILOT_HOME` under the run directory): none of the person's settings,
//     MCP servers, plugins, hooks, agents, skills or instructions load. Login still works: Copilot 1.0.116 keeps the
//     account in the system keyring, not in that folder (checked 2026-11-26).
//   - Disables built-in MCP servers (`--disable-builtin-mcps`), custom instructions (`--no-custom-instructions`),
//     and self-update (`--no-auto-update`).
//   - Communicates via ACP (`--acp`, JSON-RPC 2.0 over stdio): advertises zero client capabilities, passes
//     ONLY Onden's MCP server, as a loopback proxy with no credentials (the key stays in memory), and fail-closed
//     rejects any `session/request_permission` that does not target Onden's MCP server.
//   - `detect()` closes stdin and requires a semver version so bootstrapper shims (e.g. VS Code's interactive
//     `/usr/bin/copilot` installer prompt) never hang or falsely report installed.
import { defineAdapter } from "./adapter.mjs";
import { answerOverAcp, createWarmAcpRunner } from "./acp.mjs";
import { childEnvironment, resolveExecutable } from "./runtime.mjs";

/** Copilot's permission kinds for its built-in tools (`copilot help permissions`, 1.0.116), all denied. */
export const COPILOT_DENIED_TOOLS = Object.freeze(["shell", "write", "read", "url", "memory"]);

/** The flags that keep Copilot CLI harmless; `copilotArgs` always includes all of them. */
export const COPILOT_SAFETY_FLAGS = Object.freeze({
  acpMode: ["--acp"],
  noBuiltInTools: COPILOT_DENIED_TOOLS.map((t) => `--deny-tool=${t}`),
  noTempDir: ["--disallow-temp-dir"],
  onlyOurMcpTools: (/** @type {string} */ server) => [`--available-tools=${server}`],
  ourMcpToolsWithoutAsking: (/** @type {string} */ server) => [`--allow-tool=${server}`],
  noBuiltInMcps: ["--disable-builtin-mcps"],
  noCustomInstructions: ["--no-custom-instructions"],
  noAutoUpdate: ["--no-auto-update"],
});

/** @param {string} serverName this run's Onden server name */
export function copilotArgs(serverName) {
  return [
    ...COPILOT_SAFETY_FLAGS.acpMode,
    ...COPILOT_SAFETY_FLAGS.noBuiltInTools,
    ...COPILOT_SAFETY_FLAGS.noTempDir,
    ...COPILOT_SAFETY_FLAGS.onlyOurMcpTools(serverName),
    ...COPILOT_SAFETY_FLAGS.ourMcpToolsWithoutAsking(serverName),
    ...COPILOT_SAFETY_FLAGS.noBuiltInMcps,
    ...COPILOT_SAFETY_FLAGS.noCustomInstructions,
    ...COPILOT_SAFETY_FLAGS.noAutoUpdate,
  ];
}

/**
 * @param {{ command?: string, env?: NodeJS.ProcessEnv }} [options]
 * @returns {import("./index.mjs").Adapter}
 */
export function createCopilotAdapter({ command = "copilot", env = process.env } = {}) {
  const warm = createWarmAcpRunner();
  return defineAdapter({
    id: "copilot",
    label: "GitHub Copilot CLI",
    provider: "GitHub",
    displayName: command,
    env,
    find: () => resolveExecutable(command, env),
    // Bootstrapper shims exit 0 without printing a semver version when stdin is closed: require an actual version.
    requireSemver: true,
    answer: (exe, input) => answerOverAcp(warm, { exe, argsFor: copilotArgs, env: childEnvironment(env), homeVar: "COPILOT_HOME" }, input),
    dispose: () => warm.dispose(),
  });
}
