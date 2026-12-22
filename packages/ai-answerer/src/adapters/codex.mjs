// Adapter for the OpenAI Codex CLI (`codex`), already logged in on this computer.
//
// SAFETY (owner rule, 2026-11-15; guard: safety.guard.test.ts):
//   - Starts in a fresh empty working directory (`cwd: work`), removed on exit.
//   - Runs with a fresh private `CODEX_HOME` (0700) containing ONLY a copy of the user's `auth.json` (if present, 0600)
//     plus a generated `config.toml` (0600) — the user's personal `config.toml`, MCP servers, hooks and skills never load.
//   - Locks `sandbox_mode = "read-only"`, `approval_policy = "never"`, `web_search = "disabled"`,
//     `[features] shell_tool = false`, `--sandbox read-only`, `--ephemeral`, `--skip-git-repo-check`.
//   - Connects ONLY to Onden's MCP server (`[mcp_servers.onden]`), at a per-run loopback proxy (mcpProxy.mjs) that adds
//     the per-session key in memory: no file under the run directory, no argument and no environment variable holds it.
//   - Prompt is sent on stdin (`-`), never in CLI arguments; system prompt lives in a 0600 `model_instructions_file`.
//   - Removes the built-in image viewer (`[tools] view_image = false`, Codex's documented key; it reads local image
//     files). Not confirmed on 0.172: the Codex login on the test computer expired during the check. The run is watched
//     either way (`codexUnsafeLine`): any event other than a message, reasoning, a plan, an error or a call to this
//     run's Onden server stops Codex at once and the run answers `unsafe`.
//   - Writes a refreshed login back (`copyAuthJsonIfPresent` + `saveBack`): Codex rotates its refresh token when it
//     renews the access token, so a renewal made only in the throw-away copy used to spend the person's refresh token
//     and log them out of Codex (seen on the test computer, 2026-11-26). Never after an `unsafe` run, and only a login
//     of the same account that can still renew itself: a note's injected text must not log the person into another
//     account.
//   - Approves Onden's MCP tools for this one server (`default_tools_approval_mode = "approve"`): with
//     `approval_policy = "never"` Codex 0.172 refuses every MCP call that needs approval ("MCP tool call requires
//     approval, but approval policy is never"), so before this the adapter could not read a note at all (real tool,
//     2026-11-26).
// Written against Codex CLI's documented `codex exec` + `config.toml` contract. A renamed key is ignored silently, so
// the self-check (selfCheck.mjs) runs on the real tool, for every new version, before it is trusted.
import { randomBytes } from "node:crypto";
import { chmod, mkdir, open, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { defineAdapter } from "./adapter.mjs";
import { withMcpAuthProxy } from "./mcpProxy.mjs";
import { isOndenMcpTool, newOndenServerName, ONDEN_MCP_SERVER_NAME } from "./ondenTools.mjs";
import { childEnvironment, MAX_OUTPUT_BYTES, resolveExecutable, runToEnd, spawnBounded, withIsolatedRunDir } from "./runtime.mjs";

/** The flags that keep Codex CLI harmless; `codexArgs` always includes all of them. */
export const CODEX_SAFETY_FLAGS = Object.freeze({
  nonInteractive: ["exec"],
  jsonOutput: ["--json"],
  nothingKept: ["--ephemeral"],
  readOnlySandbox: ["--sandbox", "read-only"],
  noGitNeeded: ["--skip-git-repo-check"],
  promptFromStdin: ["-"],
});

export function codexArgs() {
  return [
    ...CODEX_SAFETY_FLAGS.nonInteractive,
    ...CODEX_SAFETY_FLAGS.jsonOutput,
    ...CODEX_SAFETY_FLAGS.nothingKept,
    ...CODEX_SAFETY_FLAGS.readOnlySandbox,
    ...CODEX_SAFETY_FLAGS.noGitNeeded,
    ...CODEX_SAFETY_FLAGS.promptFromStdin,
  ];
}

/** Generate the isolated per-session `config.toml`. `mcpUrl` is the run's loopback proxy: the file holds no key.
 * `serverName` is this run's Onden server name.
 * @param {{ mcpUrl: string, instructionsFile: string, serverName?: string }} input
 */
export function codexConfigToml({ mcpUrl, instructionsFile, serverName = ONDEN_MCP_SERVER_NAME }) {
  const q = (/** @type {string} */ s) => JSON.stringify(s);
  return [
    `sandbox_mode = "read-only"`,
    `approval_policy = "never"`,
    `web_search = "disabled"`,
    `model_instructions_file = ${q(instructionsFile)}`,
    ``,
    `[features]`,
    `shell_tool = false`,
    `web_search_request = false`,
    ``,
    `[tools]`,
    `view_image = false`,
    ``,
    `[mcp_servers.${serverName}]`,
    `url = ${q(mcpUrl)}`,
    `required = true`,
    `default_tools_approval_mode = "approve"`,
    ``,
  ].join("\n");
}

/**
 * Read `codex exec --json` JSONL (`spawnBounded`'s `read`): the answer is the last `item.completed` `agent_message`
 * text; a line `codexUnsafeLine` does not let through (not JSON, an event type not listed, an item that is not harmless)
 * stops Codex as `unsafe`. Lines are read and dropped, so an
 * MCP call's result (an attachment's base64) does not count toward the answer limit; only the kept answer does.
 * @param {string} [serverName] this run's Onden server name
 * @returns {import("./runtime.mjs").LineReader}
 */
export function codexStreamReader(serverName = ONDEN_MCP_SERVER_NAME) {
  const unsafe = codexUnsafeLine(serverName);
  let sawAny = false;
  let sawError = false;
  let lastText = "";
  return {
    line(raw) {
      const line = raw.trim();
      if (!line) return null;
      sawAny = true;
      if (unsafe(line)) return "unsafe";
      /** @type {any} */
      const ev = JSON.parse(line); // `unsafe` let it through, so it is a JSON object
      if (ev.type === "error" || ev.type === "turn.failed" || ev.is_error === true) sawError = true;
      if (ev.type === "item.completed" && ev.item?.type === "agent_message") {
        const candidate = typeof ev.item.text === "string"
          ? ev.item.text
          : Array.isArray(ev.item.content)
            ? ev.item.content.map((/** @type {any} */ p) => (typeof p?.text === "string" ? p.text : "")).join("")
            : "";
        if (candidate.trim()) lastText = candidate.trim();
      } else if (typeof ev.result === "string" && ev.result.trim()) {
        lastText = ev.result.trim();
      }
      return lastText.length > MAX_OUTPUT_BYTES ? "too_long" : null;
    },
    finish() {
      if (!sawAny) return { ok: false, reason: "empty" };
      if (sawError && !lastText) return { ok: false, reason: "tool_error" };
      return lastText ? { ok: true, text: lastText } : { ok: false, reason: "empty" };
    },
  };
}

/**
 * Parse a whole `codex exec --json` output the same way `codexStreamReader` reads it line by line.
 * @param {string} stdout @param {string} [serverName]
 * @returns {import("./index.mjs").RunResult}
 */
export function parseCodexOutput(stdout, serverName = ONDEN_MCP_SERVER_NAME) {
  const reader = codexStreamReader(serverName);
  for (const line of stdout.split(/\r?\n/)) {
    const verdict = reader.line(line);
    if (verdict) return { ok: false, reason: verdict };
  }
  return reader.finish(0);
}

/** The `codex exec --json` item types that are not a tool: everything else (a shell command, a file change, a web
 * search, an image view, a call to another MCP server, a type a newer Codex invents) means Codex used something it
 * must not have. */
const CODEX_HARMLESS_ITEMS = new Set(["agent_message", "reasoning", "todo_list", "error"]);

/** The `codex exec --json` event types it reads; any other (one a newer Codex invents, say to report a tool another
 * way) is a format it cannot check. */
const CODEX_EVENTS = new Set(["thread.started", "turn.started", "turn.completed", "turn.failed", "item.started", "item.updated", "item.completed", "error"]);

/** True when a `codex exec --json` line is not one it can vouch for: not a JSON object (the stream has no other
 * lines), an event type not in `CODEX_EVENTS`, an item event without an item, or an item that is not a message or a
 * call to this run's Onden server. The same strictness as `claudeStreamReader`: a format it cannot check is `unsafe`.
 * @param {string} serverName @returns {(line: string) => boolean} */
export function codexUnsafeLine(serverName) {
  return (line) => {
    /** @type {any} */
    let ev;
    try { ev = JSON.parse(line); } catch { return true; }
    if (!ev || typeof ev !== "object" || Array.isArray(ev) || !CODEX_EVENTS.has(ev.type)) return true;
    if (!ev.type.startsWith("item.")) return false;
    const item = ev.item;
    if (!item || typeof item !== "object") return true;
    if (CODEX_HARMLESS_ITEMS.has(item.type)) return false;
    return !(item.type === "mcp_tool_call" && item.server === serverName && isOndenMcpTool(item.tool));
  };
}

/** Write-backs run one at a time in this process (the desktop app runs two answer loops on one adapter): the check
 * that the person's file did not change and the rename that replaces it happen with no other write-back between. */
/** @type {Promise<unknown>} */
let saveBackQueue = Promise.resolve();
/** @template T @param {() => Promise<T>} fn @returns {Promise<T>} */
function oneAtATime(fn) {
  const next = saveBackQueue.then(fn, fn);
  saveBackQueue = next.catch(() => undefined);
  return next;
}

/** Whose Codex login a file holds, and whether it can renew itself; null when it is not a readable login.
 * @param {string} text */
function codexLogin(text) {
  try {
    const tokens = JSON.parse(text)?.tokens;
    const accountId = typeof tokens?.account_id === "string" && tokens.account_id ? tokens.account_id : null;
    return accountId ? { accountId, canRenew: typeof tokens.refresh_token === "string" && tokens.refresh_token !== "" } : null;
  } catch { return null; }
}

/** Copy only `auth.json` from the user's real CODEX_HOME (never their config, hooks or skills): the bytes read once are
 * both the copy and what the person's file is later compared with. `saveBack()` writes the copy back after a run that
 * was not `unsafe` when Codex renewed the login in it, so the person's own Codex keeps a refresh token that works. It
 * writes only a complete login of the same account (`tokens.account_id`) that still has a refresh token, only while
 * the person's file is unchanged, into the real file behind a symbolic link (dotfiles stay linked), through a fresh
 * 0600 temp file beside it that is flushed to disk before the rename.
 * @param {NodeJS.ProcessEnv} env @param {string} isolatedHome
 */
export async function copyAuthJsonIfPresent(env, isolatedHome) {
  const sourceHome = env.CODEX_HOME || join(homedir(), ".codex");
  const src = join(sourceHome, "auth.json");
  const dst = join(isolatedHome, "auth.json");
  /** @type {string | null} */
  let original = null;
  try {
    original = await readFile(src, "utf8");
    await writeFile(dst, original, { mode: 0o600, flag: "wx" });
    await chmod(dst, 0o600);
  } catch { original = null; /* keyring auth or tests without auth.json */ }
  const before = original === null ? null : codexLogin(original);
  return {
    /** @returns {Promise<boolean>} whether the person's file was replaced */
    saveBack: () => oneAtATime(async () => {
      if (original === null || !before) return false;
      try {
        const renewed = await readFile(dst, "utf8");
        if (renewed === original) return false;
        const after = codexLogin(renewed);
        if (!after || after.accountId !== before.accountId || !after.canRenew) return false;
        const real = await realpath(src);
        if ((await readFile(real, "utf8")) !== original) return false;
        const temp = join(dirname(real), `.${basename(real)}.onden-${randomBytes(8).toString("hex")}`);
        const file = await open(temp, "wx", 0o600);
        try {
          await file.writeFile(renewed, "utf8");
          await file.sync();
        } finally {
          await file.close();
        }
        await rename(temp, real).catch(async (error) => { await rm(temp, { force: true }); throw error; });
        return true;
      } catch { return false; /* the person's file is left as it was */ }
    }),
  };
}

/**
 * @param {{ command?: string, env?: NodeJS.ProcessEnv }} [options]
 * @returns {import("./index.mjs").Adapter}
 */
export function createCodexAdapter({ command = "codex", env = process.env } = {}) {
  return defineAdapter({
    id: "codex",
    label: "Codex CLI",
    provider: "OpenAI",
    displayName: command,
    env,
    find: () => resolveExecutable(command, env),
    requireSemver: true,
    async loggedOut(exe) {
      const auth = await runToEnd(exe, ["login", "status"], { env });
      return auth.error === null && auth.code !== 0 && /not logged in|login|sign in|unauthenticated/i.test(`${auth.out}\n${auth.err}`);
    },
    answer: (exe, { system, prompt, jpeg, mcpUrl, sessionKey, deadline, signal, onOutput }) =>
      withIsolatedRunDir(({ work, configDir }) => withMcpAuthProxy(mcpUrl, sessionKey, async (proxyUrl) => {
        const codexHome = join(configDir, "codex-home");
        await mkdir(codexHome, { mode: 0o700 });
        const auth = await copyAuthJsonIfPresent(env, codexHome);
        const serverName = newOndenServerName();
        const instructionsFile = join(configDir, "system.md");
        await writeFile(instructionsFile, system, { mode: 0o600 });
        await chmod(instructionsFile, 0o600);
        const configFile = join(codexHome, "config.toml");
        await writeFile(configFile, codexConfigToml({ mcpUrl: proxyUrl, instructionsFile, serverName }), { mode: 0o600 });
        await chmod(configFile, 0o600);

        const args = codexArgs();
        if (jpeg) {
          const picture = join(configDir, "question.jpg");
          await writeFile(picture, Buffer.from(jpeg, "base64"), { mode: 0o600 });
          // Keep the final `-` as Codex's stdin prompt.  With the two-token
          // form Codex may consume `-` as another image path.
          args.splice(args.length - 1, 0, `--image=${picture}`);
        }
        const result = await spawnBounded({
          exe,
          args,
          cwd: work,
          env: childEnvironment(env, { CODEX_HOME: codexHome }),
          stdin: prompt,
          deadline,
          signal,
          onOutput,
          read: codexStreamReader(serverName),
        });
        // A run that used something it must not have may have written the copy too: it never goes back.
        if (result.ok || result.reason !== "unsafe") await auth.saveBack();
        return result;
      })),
  });
}
