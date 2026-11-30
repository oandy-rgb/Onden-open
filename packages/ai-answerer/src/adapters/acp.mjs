// Minimal, dependency-free Agent Client Protocol (ACP) client over stdio (newline-delimited JSON-RPC 2.0).
// Supports both one-shot (`runAcpSession`) and warm-pooled (`createWarmAcpRunner`) execution for ACP CLIs
// (Copilot CLI `--acp`, Antigravity `agy acp` / `agy_acp_server`); `answerOverAcp` picks between them.
//
// SAFETY:
//   - Advertises empty `clientCapabilities: {}` (no client filesystem or terminal access).
//   - Passes ONLY Onden's MCP server in `session/new`, as a loopback proxy URL with no credentials (mcpProxy.mjs adds
//     the session key in memory), so the key never reaches the tool: not its argv, env, disk or `session/new`.
//   - Warm runner routes MCP calls through an ephemeral 127.0.0.1 auth proxy whose Bearer token is set only
//     for the active turn and cleared immediately in `finally`.
//   - Warm session reuse is STRICT: same `threadKey` (space + note + agent + initiator + system) AND the
//     previous turn's assistant answer matches `messages.at(-2)`; otherwise `session/close` + fresh `session/new`.
//   - Fail-closed `session/request_permission` handler (`ondenToolCall`): a call of a machine kind (execute, edit,
//     delete, move, fetch) or of an unknown kind is refused outright; any other call is allowed ONLY when the AI tool's
//     own registry fields name Onden's MCP server and one of Onden's tools (ondenTools.mjs). Titles and arguments, which
//     the model can write, never allow anything.
//   - A tool can run a built-in tool without asking at all (agy 1.5.16 reads any file that way, seen on the real tool
//     2026-11-26). So the turn fails closed (`followTurn`): any tool call that is not identified as Onden's, in any
//     state and in any session of the process, and any permission request the gate refuses, stops the turn at once
//     and answers `unsafe`. The self-check (selfCheck.mjs) uses the same signal, and an `unsafe` answer marks the tool
//     as leaked for the rest of the process (adapter.mjs).
//   - Onden's server gets a fresh name every run (ondenTools.mjs `newOndenServerName`): only this run's server matches.
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { createMcpAuthProxy, withMcpAuthProxy } from "./mcpProxy.mjs";
import { isOndenMcpTool, newOndenServerName, ONDEN_MCP_SERVER_NAME } from "./ondenTools.mjs";
import { createIsolatedRunDir, killProcessGroup, MAX_OUTPUT_BYTES, withIsolatedRunDir } from "./runtime.mjs";

export { ONDEN_MCP_SERVER_NAME };
export const ACP_PROTOCOL_VERSION = 1;
const DEFAULT_WARM_IDLE_MS = 5 * 60_000;
const HANDSHAKE_TIMEOUT_MS = 30_000;
const INITIALIZE_PARAMS = Object.freeze({
  protocolVersion: ACP_PROTOCOL_VERSION,
  clientCapabilities: Object.freeze({}),
  clientInfo: Object.freeze({ name: "onden-ai-answerer", version: "0.1.0" }),
});

/** @typedef {import("./index.mjs").RunResult} RunResult */
/** @typedef {import("./index.mjs").AnswerInput} AnswerInput */
/** Why a turn was stopped before it ended by itself. @typedef {"too_long" | "cancelled" | "timeout" | "unsafe"} StopReason */

/** ACP tool kinds that can touch this computer or the network: refused outright, whatever else the call says. */
export const MACHINE_TOOL_KINDS = Object.freeze(["edit", "delete", "move", "execute", "fetch"]);
/** The only kinds an Onden MCP call can carry (agy: `other`; Copilot: `read` in updates, `other` when asking). A call
 * of one of these kinds still has to be identified as Onden's; every other kind (the machine kinds, `think`, a kind a
 * newer tool invents) is refused. */
const KINDS_AN_MCP_CALL_CAN_HAVE = new Set([undefined, "other", "read", "search"]);
/** agy 1.5.16 puts `mcp_<server>_<tool>` in its own `name` field; Copilot CLI 1.0.116 titles an MCP call
 * `<server>-<tool>` in its session updates (both checked on the real tools, 2026-11-26). */
const agyNamePrefix = (/** @type {string} */ server) => `mcp_${server}_`;
const copilotTitlePrefix = (/** @type {string} */ server) => `${server}-`;

/**
 * Which of Onden's MCP tools an ACP tool call (a `session/request_permission` `toolCall`, or a `tool_call` update) is,
 * or null. The one parser behind the permission gate, the progress steps and the check for tools that ran unasked.
 *
 * `source` says how far the answer can be trusted:
 *   - `"registry"`: read from a field the AI tool program fills from its own MCP registry (`_meta.mcp.server` +
 *     `_meta.mcp.tool`, or agy's `name`). The model chooses which tool to call but cannot write these fields.
 *   - `"title"`: read from Copilot's display title. A title can be text the model wrote (a shell call's title is the
 *     command itself), so it is only good for naming a step; the permission gate never accepts it.
 * Never read: `rawInput` (the model's arguments) and any other title. `serverName` is this run's server name.
 * @param {any} call @param {string} [serverName]
 * @returns {{ tool: string, source: "registry" | "title" } | null}
 */
export function ondenToolCall(call, serverName = ONDEN_MCP_SERVER_NAME) {
  if (!call || typeof call !== "object") return null;
  if (!KINDS_AN_MCP_CALL_CAN_HAVE.has(call.kind)) return null;
  const mcp = call._meta?.mcp;
  if (mcp && typeof mcp === "object") {
    return mcp.server === serverName && isOndenMcpTool(mcp.tool) ? { tool: mcp.tool, source: "registry" } : null;
  }
  if (typeof call.name === "string") {
    const prefix = agyNamePrefix(serverName);
    const tool = call.name.startsWith(prefix) ? call.name.slice(prefix.length) : null;
    return isOndenMcpTool(tool) ? { tool, source: "registry" } : null;
  }
  if (typeof call.title === "string" && call.title.startsWith(copilotTitlePrefix(serverName))) {
    const tool = call.title.slice(copilotTitlePrefix(serverName).length);
    return isOndenMcpTool(tool) ? { tool, source: "title" } : null;
  }
  return null;
}

/**
 * Whether an ACP `session/request_permission` asks for one of Onden's MCP tools, identified from the AI tool's own
 * registry fields. Fail-closed: anything else (built-in tools, other MCP servers, unknown names, a title that only
 * looks like ours) is false. Copilot never needs this: `--allow-tool=<server>` lets Copilot itself approve Onden's tools.
 * @param {any} params @param {string} [serverName]
 * @returns {boolean}
 */
export function isOndenMcpPermissionRequest(params, serverName = ONDEN_MCP_SERVER_NAME) {
  return ondenToolCall(params?.toolCall, serverName)?.source === "registry";
}

/** The Onden tool name (e.g. `getNode`) an ACP `tool_call` update shows, for the progress step; null for any other call.
 * @param {any} update @param {string} [serverName] @returns {string | null}
 */
export function extractOndenToolName(update, serverName = ONDEN_MCP_SERVER_NAME) {
  return ondenToolCall(update, serverName)?.tool ?? null;
}

/**
 * Answer an ACP `session/request_permission` request: allow ONLY Onden's MCP tools; deny everything else.
 * @param {any} params @param {string} [serverName]
 */
export function decideAcpPermission(params, serverName = ONDEN_MCP_SERVER_NAME) {
  const options = Array.isArray(params?.options) ? params.options : [];
  if (isOndenMcpPermissionRequest(params, serverName)) {
    const allow = options.find((/** @type {any} */ o) => o?.kind === "allow_once")
      ?? options.find((/** @type {any} */ o) => o?.kind === "allow_always");
    if (allow && typeof allow.optionId === "string") {
      return { outcome: { outcome: "selected", optionId: allow.optionId } };
    }
  }
  const reject = options.find((/** @type {any} */ o) => o?.kind === "reject_always")
    ?? options.find((/** @type {any} */ o) => o?.kind === "reject_once");
  if (reject && typeof reject.optionId === "string") {
    return { outcome: { outcome: "selected", optionId: reject.optionId } };
  }
  return { outcome: { outcome: "cancelled" } };
}

/** Combine system instructions and user prompt for ACP (which carries no separate system-prompt field).
 * @param {string} system @param {string} prompt
 */
export function composeAcpPrompt(system, prompt) {
  return system ? `<system_instructions>\n${system}\n</system_instructions>\n\n${prompt}` : prompt;
}

/** Build the single-server MCP config passed in ACP `session/new`: the run's loopback proxy, with no credentials.
 * @param {string} proxyUrl @param {string} [serverName]
 */
export function acpMcpServers(proxyUrl, serverName = ONDEN_MCP_SERVER_NAME) {
  return [{ name: serverName, type: "http", url: proxyUrl, headers: [] }];
}

/** Copilot 1.0.116 sends its own notices ("Info: Disabled tools: …") as a message chunk with no `messageId`, before
 * the model's answer; they are not part of the answer. @param {any} update */
const isToolNotice = (update) => update.messageId === undefined && /^Info: /.test(extractUpdateText(update.content));

/** Whether an update says what the call is (Copilot's later updates carry only the id and the status).
 * @param {any} update */
const describesCall = (update) => ["kind", "name", "title", "_meta"].some((field) => update[field] !== undefined);

/** `env` with `homeVar` (e.g. COPILOT_HOME) pointing at a fresh empty 0700 folder under `configDir`, so the tool loads
 * none of the person's own config, plugins, hooks or MCP servers.
 * @param {NodeJS.ProcessEnv} env @param {string | undefined} homeVar @param {string} configDir
 * @returns {Promise<NodeJS.ProcessEnv>} */
async function withIsolatedHome(env, homeVar, configDir) {
  if (!homeVar) return env;
  const home = join(configDir, "tool-home");
  await mkdir(home, { recursive: true, mode: 0o700 });
  return { ...env, [homeVar]: home };
}

/** Extract text from an ACP `agent_message_chunk` update content payload.
 * @param {any} content
 */
function extractUpdateText(content) {
  if (!content) return "";
  if (typeof content === "string") return content;
  if (content.type === "text" && typeof content.text === "string") return content.text;
  if (content.content && typeof content.content.text === "string") return content.content.text;
  return "";
}

/**
 * Decide whether a warm ACP session can be safely reused for the next turn of the same conversation.
 * Strict conditions: identical `threadKey` (space + note + agent + initiator + system), at least one
 * prior Q/A pair (`messages.length >= 3`), latest message is `user`, and the immediately preceding
 * `assistant` message matches the exact answer produced by the previous turn of this warm session.
 * @param {{ sessionId: string, threadKey: string, lastAnswer: string } | null} prev
 * @param {{ threadKey?: string, messages?: Array<{ role: string, content: string }> }} next
 */
export function canReuseWarmSession(prev, next) {
  if (!prev || !next.threadKey || prev.threadKey !== next.threadKey) return false;
  const msgs = next.messages;
  if (!Array.isArray(msgs) || msgs.length < 3) return false;
  const last = msgs[msgs.length - 1];
  const prevAssistant = msgs[msgs.length - 2];
  return last?.role === "user" && prevAssistant?.role === "assistant" && prevAssistant.content.trim() === prev.lastAnswer;
}

/** A request that waited as long as it was allowed to. Its message stays "timeout": callers that map messages still see it. */
class RequestTimedOut extends Error {
  constructor() { super("timeout"); }
}

/**
 * Whether a request failed because the turn's deadline arrived. Each request in a turn waits at most until the
 * same deadline as the turn's own timer, and the two timers can fire in either order: whichever fires first,
 * the turn ends the same way, as a timeout. Told by its type, not its message: a tool's own error may say "timeout".
 * @param {unknown} err
 */
function reachedDeadline(err) {
  return err instanceof RequestTimedOut;
}

/**
 * Open a low-level ACP JSON-RPC stdio transport to one subprocess. `serverName` is the run's Onden server name, which
 * the permission gate allows; every refused request is also reported (`setRefusalHandler`).
 * @param {{ exe: string, args: string[], cwd: string, env: NodeJS.ProcessEnv, serverName: string }} spec
 */
function openAcpTransport({ exe, args, cwd, env, serverName }) {
  const child = spawn(exe, args, {
    cwd,
    env,
    stdio: ["pipe", "pipe", "ignore"],
    detached: process.platform !== "win32",
  });
  let nextId = 1;
  let closed = false;
  let sawValidJson = false;
  let spawnError = false;
  /** @type {Map<number, { resolve: (value: any) => void, reject: (err: Error) => void }>} */
  const pending = new Map();
  /** @type {((method: string, params: any) => void) | null} */
  let onNotification = null;
  /** @type {((line: string) => void) | null} */
  let onLine = null;
  /** @type {(() => void) | null} */
  let onRefused = null;

  const rl = createInterface({ input: child.stdout });

  /** @param {Record<string, unknown>} msg */
  const send = (msg) => {
    if (closed || child.stdin.destroyed || !child.stdin.writable) return;
    try { child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...msg })}\n`); } catch { /* ignore */ }
  };

  /** @param {string} reason */
  const failAll = (reason) => {
    for (const wait of pending.values()) wait.reject(new Error(reason));
    pending.clear();
  };

  rl.on("line", (line) => {
    onLine?.(line);
    const trimmed = line.trim();
    if (!trimmed) return;
    /** @type {any} */
    let msg;
    try { msg = JSON.parse(trimmed); } catch { return; }
    if (!msg || typeof msg !== "object") return;
    sawValidJson = true;

    if (typeof msg.id === "number" && !msg.method) {
      const wait = pending.get(msg.id);
      if (!wait) return;
      pending.delete(msg.id);
      if (msg.error) wait.reject(new Error(String(msg.error.message || "acp_error")));
      else wait.resolve(msg.result);
      return;
    }

    if (msg.id !== undefined && typeof msg.method === "string") {
      if (msg.method === "session/request_permission") {
        const allowed = isOndenMcpPermissionRequest(msg.params, serverName);
        send({ id: msg.id, result: decideAcpPermission(msg.params, serverName) });
        if (!allowed) onRefused?.();
      } else {
        send({ id: msg.id, error: { code: -32601, message: `Unsupported method: ${msg.method}` } });
      }
      return;
    }

    if (typeof msg.method === "string") onNotification?.(msg.method, msg.params);
  });

  child.stdin.on("error", () => {});
  child.on("error", () => { spawnError = true; closed = true; rl.close(); failAll("not_started"); });
  child.on("close", () => { closed = true; rl.close(); failAll(sawValidJson ? "tool_error" : "not_json"); });

  return {
    isAlive: () => !closed,
    sawJson: () => sawValidJson,
    hadSpawnError: () => spawnError,
    /** @param {((method: string, params: any) => void) | null} fn */
    setNotificationHandler(fn) { onNotification = fn; },
    /** Every raw line the tool prints (the self-check reads them). @param {((line: string) => void) | null} fn */
    setLineHandler(fn) { onLine = fn; },
    /** Called after the gate refused a permission request (the tool tried something). @param {(() => void) | null} fn */
    setRefusalHandler(fn) { onRefused = fn; },
    /** @param {string} method @param {unknown} params */
    notify(method, params) { send({ method, params }); },
    /** @param {string} method @param {unknown} params @param {number} [timeoutMs] */
    request(method, params, timeoutMs) {
      return new Promise((resolve, reject) => {
        if (closed) { reject(new Error(spawnError ? "not_started" : sawValidJson ? "tool_error" : "not_json")); return; }
        const id = nextId++;
        /** @type {ReturnType<typeof setTimeout> | null} */
        let timer = null;
        const done = (/** @type {() => void} */ fn) => {
          if (timer) clearTimeout(timer);
          pending.delete(id);
          fn();
        };
        if (timeoutMs !== undefined) {
          timer = setTimeout(() => done(() => reject(new RequestTimedOut())), Math.max(0, timeoutMs));
        }
        pending.set(id, {
          resolve: (v) => done(() => resolve(v)),
          reject: (e) => done(() => reject(e)),
        });
        send({ id, method, params });
      });
    },
    destroy() {
      if (!closed) {
        closed = true;
        rl.close();
        failAll("closed");
        killProcessGroup(child);
      }
    },
  };
}

/** @typedef {ReturnType<typeof openAcpTransport>} AcpTransport */

/**
 * What a failed request means, the same way for every ACP run: its own timeout or the turn's deadline is `timeout`
 * (the two timers race), a tool that never started is `not_started`, a tool that spoke JSON is `tool_error`.
 * @param {unknown} error @param {AcpTransport} transport
 * @returns {Exclude<RunResult, { ok: true }>}
 */
function failureOf(error, transport) {
  if (reachedDeadline(error)) return { ok: false, reason: "timeout" };
  const code = error instanceof Error ? error.message : "";
  if (code === "not_started" || transport.hadSpawnError()) return { ok: false, reason: "not_started" };
  return { ok: false, reason: transport.sawJson() ? "tool_error" : "not_json" };
}

/** Open an ACP session on Onden's MCP server (the run's proxy); "" when the tool answers without a session id.
 * @param {AcpTransport} transport @param {string} cwd @param {string} proxyUrl @param {string} serverName @param {number} timeoutMs */
async function newSession(transport, cwd, proxyUrl, serverName, timeoutMs) {
  const created = await transport.request("session/new", { cwd, mcpServers: acpMcpServers(proxyUrl, serverName) }, timeoutMs);
  return typeof created?.sessionId === "string" ? created.sessionId : "";
}

/**
 * The one rule for a `tool_call` or `tool_call_update`, during a turn and between turns of a warm process: an update
 * identified as Onden's (`ondenToolCall`) is fine and its id joins `ondenCalls`; any other is fine only when it says
 * nothing about itself and its id is already in `ondenCalls` (a later status update of Onden's own call).
 * @param {any} update @param {string} serverName @param {Set<string>} ondenCalls
 * @returns {{ safe: boolean, onden: ReturnType<typeof ondenToolCall> }}
 */
function screenToolCall(update, serverName, ondenCalls) {
  const id = typeof update.toolCallId === "string" ? update.toolCallId : "";
  const onden = ondenToolCall(update, serverName);
  if (onden) { ondenCalls.add(id); return { safe: true, onden }; }
  return { safe: !describesCall(update) && ondenCalls.has(id), onden: null };
}

/** @param {any} update */
const isToolCallUpdate = (update) => update.sessionUpdate === "tool_call" || update.sessionUpdate === "tool_call_update";

/**
 * Follow one prompt turn on a transport, the same way for one-shot and warm runs: collect the answer text, report
 * progress, and stop the turn (`stop()`) when the answer grows too long, the deadline passes, the caller cancels, or the
 * tool uses anything but Onden's MCP tools. That last check fails closed: a tool call not identified as Onden's
 * (`ondenToolCall`) in any state (pending, in progress, done) and in any session of the process, a status update for a
 * call never identified, or a permission request the gate refused, stops the turn as `unsafe`. The caller calls `end()`
 * when the turn is over.
 * @param {{
 *   transport: AcpTransport, serverName: string, deadline: number, signal?: AbortSignal, stop: () => void,
 *   onProgress?: AnswerInput["onProgress"], onOutput?: AnswerInput["onOutput"],
 * }} options
 */
function followTurn({ transport, serverName, deadline, signal, stop, onProgress, onOutput }) {
  let sessionId = "";
  let text = "";
  /** @type {StopReason | null} */
  let stopped = null;
  /** Calls identified as Onden's; their later status-only updates are fine. @type {Set<string>} */
  const ondenCalls = new Set();

  /** @param {StopReason} why */
  const halt = (why) => {
    if (stopped) return;
    stopped = why;
    if (sessionId && why !== "too_long") transport.notify("session/cancel", { sessionId });
    stop();
  };
  const onAbort = () => halt("cancelled");
  const timer = setTimeout(() => halt("timeout"), Math.max(0, deadline - Date.now()));
  signal?.addEventListener("abort", onAbort, { once: true });
  transport.setLineHandler(onOutput ? (line) => onOutput(`${line}\n`) : null);
  transport.setRefusalHandler(() => halt("unsafe"));
  transport.setNotificationHandler((method, params) => {
    if (method !== "session/update") return;
    const update = params?.update;
    if (!update) return;
    const sid = params?.sessionId;
    const ours = !sessionId || !sid || sid === sessionId;
    if (isToolCallUpdate(update)) {
      // Every session counts here: a warm process could be running something in another one.
      const { safe, onden } = screenToolCall(update, serverName, ondenCalls);
      if (!safe) { halt("unsafe"); return; }
      if (update.sessionUpdate === "tool_call" && onden && ours) onProgress?.({ kind: "action", tool: onden.tool });
    } else if (update.sessionUpdate === "agent_message_chunk" && ours && !isToolNotice(update)) {
      const chunk = extractUpdateText(update.content);
      if (chunk) {
        text += chunk;
        if (text.length > MAX_OUTPUT_BYTES) halt("too_long");
        else onProgress?.({ kind: "message", text: chunk });
      }
    }
  });

  return {
    remaining: () => Math.max(0, deadline - Date.now()),
    /** @param {string} id */
    begin(id) { sessionId = id; },
    /** The answer, once `session/prompt` returned. @param {any} promptResult @returns {RunResult} */
    finish(promptResult) {
      if (stopped) return { ok: false, reason: stopped };
      const fallback = typeof promptResult?.text === "string" ? promptResult.text : "";
      const answer = (text || fallback).trim();
      return answer ? { ok: true, text: answer } : { ok: false, reason: "empty" };
    },
    /** @param {unknown} error @returns {Exclude<RunResult, { ok: true }>} */
    fail(error) {
      // The request's own timer and the turn's timer wait for the same deadline; whichever fires first ends the turn the same way.
      if (reachedDeadline(error)) halt("timeout");
      return stopped ? { ok: false, reason: stopped } : failureOf(error, transport);
    },
    wasStopped: () => stopped !== null,
    /** The calls identified as Onden's in this turn, for the watch between turns. */
    ondenCalls: () => ondenCalls,
    end() {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      transport.setNotificationHandler(null);
      transport.setLineHandler(null);
      transport.setRefusalHandler(null);
    },
  };
}

/**
 * Create a warm ACP runner for one adapter: keeps a single initialized ACP subprocess, empty 0700
 * working dir, and ephemeral loopback MCP auth proxy warm across turns (reaping after `idleMs`).
 * Strictly reuses an ACP `sessionId` ONLY for consecutive turns of the exact same conversation.
 * Between turns the proxy holds no key (401) and the process is still watched by the same rule as during a turn: a tool
 * call not identified as Onden's, or a status update for a call the last turn never identified, ends the process, and
 * the next turn answers `unsafe`.
 * @param {{ idleMs?: number }} [options]
 */
export function createWarmAcpRunner({ idleMs = DEFAULT_WARM_IDLE_MS } = {}) {
  /** @type {{
   *   exe: string, argsKey: string, serverName: string, dir: Awaited<ReturnType<typeof createIsolatedRunDir>>,
   *   transport: AcpTransport,
   *   proxy: Awaited<ReturnType<typeof createMcpAuthProxy>>,
   *   lastSession: { sessionId: string, threadKey: string, lastAnswer: string } | null,
   * } | null} */
  let state = null;
  /** Set when the tool used something not Onden's while no turn was running; the next turn reports it. */
  let usedSomethingBetweenTurns = false;
  /** @type {ReturnType<typeof setTimeout> | null} */
  let idleTimer = null;

  const clearIdle = () => { if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; } };
  const armIdle = () => {
    clearIdle();
    idleTimer = setTimeout(() => { void dispose(); }, idleMs);
    idleTimer.unref?.();
  };

  async function dispose() {
    clearIdle();
    const cur = state;
    state = null;
    if (!cur) return;
    cur.transport.destroy();
    await cur.proxy.close().catch(() => {});
    await cur.dir.remove().catch(() => {});
  }

  /**
   * While no turn runs, the same rule as during a turn (`screenToolCall`, with the last turn's Onden calls): anything it
   * does not let through, or any refused permission request, ends the process.
   */
  function watchBetweenTurns(/** @type {NonNullable<typeof state>} */ warm, /** @type {Set<string>} */ ondenCalls) {
    const tainted = () => { usedSomethingBetweenTurns = true; void dispose(); };
    warm.transport.setRefusalHandler(tainted);
    warm.transport.setNotificationHandler((method, params) => {
      const update = params?.update;
      if (method !== "session/update" || !update) return;
      if (isToolCallUpdate(update) && !screenToolCall(update, warm.serverName, ondenCalls).safe) tainted();
    });
  }

  /**
   * Ensure a live, initialized ACP process + proxy exists for `(exe, args)`. The process keeps one server name for its
   * lifetime (it is in its arguments), fresh for each new process.
   * @param {{ exe: string, argsFor: (serverName: string) => string[], env: NodeJS.ProcessEnv, homeVar?: string, timeoutMs: number }} spec
   * @returns {Promise<{ ok: true, warm: NonNullable<typeof state> } | Exclude<RunResult, { ok: true }>>}
   */
  async function ensureWarm({ exe, argsFor, env, homeVar, timeoutMs }) {
    const argsKey = JSON.stringify([argsFor("<server>"), homeVar ?? null]);
    if (state && state.exe === exe && state.argsKey === argsKey && state.transport.isAlive()) {
      return { ok: true, warm: state };
    }
    await dispose();
    /** @type {Awaited<ReturnType<typeof createIsolatedRunDir>> | null} */
    let dir = null;
    /** @type {Awaited<ReturnType<typeof createMcpAuthProxy>> | null} */
    let proxy = null;
    /** @type {AcpTransport | null} */
    let transport = null;
    try {
      dir = await createIsolatedRunDir();
      proxy = await createMcpAuthProxy();
      const serverName = newOndenServerName();
      transport = openAcpTransport({ exe, args: argsFor(serverName), cwd: dir.work, env: await withIsolatedHome(env, homeVar, dir.configDir), serverName });
      await transport.request("initialize", INITIALIZE_PARAMS, Math.min(timeoutMs, HANDSHAKE_TIMEOUT_MS));
      state = { exe, argsKey, serverName, dir, transport, proxy, lastSession: null };
      return { ok: true, warm: state };
    } catch (error) {
      transport?.destroy();
      await proxy?.close().catch(() => {});
      await dir?.remove().catch(() => {});
      return transport ? failureOf(error, transport) : { ok: false, reason: "tool_error" };
    }
  }

  /**
   * Execute one turn on the warm ACP process (reusing the ACP session if the same conversation continues).
   * @param {AnswerInput & { exe: string, argsFor: (serverName: string) => string[], env: NodeJS.ProcessEnv, homeVar?: string }} input
   * @returns {Promise<RunResult>}
   */
  async function run(input) {
    clearIdle();
    if (usedSomethingBetweenTurns) { usedSomethingBetweenTurns = false; return { ok: false, reason: "unsafe" }; }
    if (input.signal?.aborted) return { ok: false, reason: "cancelled" };
    if (input.deadline - Date.now() <= 0) return { ok: false, reason: "timeout" };

    const started = await ensureWarm({ ...input, timeoutMs: Math.max(0, input.deadline - Date.now()) });
    if (!started.ok) return started;
    const { warm } = started;

    warm.proxy.setTarget(input.mcpUrl, input.sessionKey);
    const turn = followTurn({ ...input, serverName: warm.serverName, transport: warm.transport, stop: () => { void dispose(); } });
    try {
      const reuse = canReuseWarmSession(warm.lastSession, { threadKey: input.threadKey, messages: input.messages });
      let activeId = "";
      let promptText;
      if (reuse && warm.lastSession && input.messages && input.messages.length > 0) {
        activeId = warm.lastSession.sessionId;
        promptText = input.messages[input.messages.length - 1].content;
      } else {
        if (warm.lastSession) {
          const oldId = warm.lastSession.sessionId;
          warm.lastSession = null;
          warm.transport.notify("session/close", { sessionId: oldId });
        }
        activeId = await newSession(warm.transport, warm.dir.work, warm.proxy.url, warm.serverName, turn.remaining());
        if (!activeId) return { ok: false, reason: "tool_error" };
        promptText = composeAcpPrompt(input.system, input.prompt);
      }
      turn.begin(activeId);

      const promptResult = await warm.transport.request("session/prompt", {
        sessionId: activeId,
        prompt: [{ type: "text", text: promptText }],
      }, turn.remaining());

      const result = turn.finish(promptResult);
      if (!result.ok) {
        if (result.reason === "empty") warm.lastSession = null;
        return result;
      }
      if (input.threadKey) {
        warm.lastSession = { sessionId: activeId, threadKey: input.threadKey, lastAnswer: result.text };
      } else {
        warm.lastSession = null;
        warm.transport.notify("session/close", { sessionId: activeId });
      }
      return result;
    } catch (error) {
      warm.lastSession = null;
      const result = turn.fail(error);
      if (!turn.wasStopped()) await dispose();
      return result;
    } finally {
      turn.end();
      warm.proxy.clearTarget();
      if (state === warm) { watchBetweenTurns(warm, turn.ondenCalls()); armIdle(); }
    }
  }

  return { run, dispose };
}

/**
 * Run a single sealed one-shot ACP session (spawns and destroys immediately), with its own loopback MCP proxy.
 * @param {AnswerInput & { exe: string, args: string[], cwd: string, env: NodeJS.ProcessEnv, serverName: string }} input
 * @returns {Promise<RunResult>}
 */
export function runAcpSession({ mcpUrl, sessionKey, ...input }) {
  return withMcpAuthProxy(mcpUrl, sessionKey, (proxyUrl) => runOneShot({ ...input, proxyUrl }));
}

/**
 * @param {Omit<AnswerInput, "mcpUrl" | "sessionKey"> & { exe: string, args: string[], cwd: string, env: NodeJS.ProcessEnv, serverName: string, proxyUrl: string }} input
 * @returns {Promise<RunResult>}
 */
async function runOneShot(input) {
  if (input.signal?.aborted) return { ok: false, reason: "cancelled" };
  if (input.deadline - Date.now() <= 0) return { ok: false, reason: "timeout" };

  const transport = openAcpTransport(input);
  const turn = followTurn({ ...input, transport, stop: () => transport.destroy() });
  try {
    await transport.request("initialize", INITIALIZE_PARAMS, turn.remaining());
    const sessionId = await newSession(transport, input.cwd, input.proxyUrl, input.serverName, turn.remaining());
    if (!sessionId) return { ok: false, reason: "tool_error" };
    turn.begin(sessionId);
    const promptResult = await transport.request("session/prompt", {
      sessionId,
      prompt: [{ type: "text", text: composeAcpPrompt(input.system, input.prompt) }],
    }, turn.remaining());
    return turn.finish(promptResult);
  } catch (error) {
    return turn.fail(error);
  } finally {
    turn.end();
    transport.destroy();
  }
}

/**
 * Answer one question with an ACP tool, the one way both ACP adapters do it: a turn on the warm runner when the
 * question belongs to a conversation (`threadKey`), else a sealed one-shot run in a fresh isolated directory with a
 * fresh server name. `argsFor` builds the tool's arguments for a server name; `homeVar` names the environment variable
 * that moves the tool's own config folder into the run directory (Copilot: COPILOT_HOME).
 * @param {ReturnType<typeof createWarmAcpRunner>} warm
 * @param {{ exe: string, argsFor: (serverName: string) => string[], env: NodeJS.ProcessEnv, homeVar?: string }} tool
 * @param {AnswerInput} input
 * @returns {Promise<RunResult>}
 */
export function answerOverAcp(warm, { exe, argsFor, env, homeVar }, input) {
  if (input.threadKey) return warm.run({ ...input, exe, argsFor, env, homeVar });
  return withIsolatedRunDir(async ({ work, configDir }) => {
    const serverName = newOndenServerName();
    return runAcpSession({ ...input, exe, args: argsFor(serverName), cwd: work, env: await withIsolatedHome(env, homeVar, configDir), serverName });
  });
}
