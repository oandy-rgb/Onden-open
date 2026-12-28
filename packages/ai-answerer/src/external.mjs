// External mode: an AI this program cannot launch or watch (an AI service on someone else's servers that runs this command
// line on its own schedule) answers one question, step by step:
//   external next     long-poll once, claim the first question it can, print it as JSON ({ "id": null } when none waits)
//   external tools    the Onden tools this question may use
//   external call     call one of them
//   external finish   Markdown on stdin → completed; empty → failed
//   external fail     give up → failed
//
// NOT WATCHED. In managed mode (loop.mjs) this program starts the AI tool itself with no tool but Onden's and stops it at
// the first other tool it reports (README). Here the AI runs elsewhere with whatever else its service lets it do: Onden
// sees only the calls that come through these commands. What this mode does keep:
//   - the question's session key goes from `claim` into the state file and from there into request headers only: never
//     into this program's output, its arguments or its environment (sessionKey.guard.test.ts);
//   - after the answer-before time every command refuses to work on the question and reports it failed instead;
//   - one question at a time, and the claim, ack and hand-back are the managed loop's own (protocol.mjs);
//   - the server and the state file are the owner's settings, not the agent's: they come from the environment the owner
//     installed (ONDEN_SERVER_URL, ONDEN_AI_STATE_FILE), `--server`/`--state-file` are refused, and a state file keeps
//     talking to the server it first used. Otherwise an agent that writes its own command line could send the role's
//     long-lived connection code anywhere (`next --server https://elsewhere`). Changing servers means deleting the state
//     file. An agent that also controls the environment could still choose them: this stops a command line, not a shell;
//   - the retry rules of the doc: a refused code waits a minute, a network failure 15 s, a busy AI 10 s, and a `next`
//     inside that wait answers { "id": null } without asking the server;
//   - a `finish` the network could not carry keeps the question (run it again before the deadline), and `next` asks
//     whether a held question still stands before printing it again;
//   - a picture the person attached is a 0600 file beside the state file, there only while its question is held. `next`
//     prints its path, not its bytes (megabytes of base64 would fill the agent's context). Whether the agent can open a
//     picture is unknown here, so the instructions ask it to say so when it cannot.
//
// Why a state file and not a resident helper: each step is a separate command the external agent's schedule starts,
// maybe in a fresh shell, so a helper would need its own service, socket and lifetime. The file is 0600 in this
// program's config folder (the owner accepted this, 2026-12-10). An agent with a shell as the same user could read it:
// the guarantee is that the key never passes through what the agent is handed, not that the agent could not look.
import { mkdir, open, readFile, rename, rm, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { assertPrivateFile } from "./keyFile.mjs";
import { assemblePrompt } from "./prompt.mjs";
import { BUSY_RETRY_MS, createClient, handBack, isOpen, MAX_PROGRESS_SEQ, pollRetryMs, ProtocolError, stopBy, takeQuestion, TOOL_NAME } from "./protocol.mjs";

export const EXTERNAL_COMMANDS = ["next", "tools", "call", "finish", "fail"];
/** Options only the owner sets (in the environment), never the agent (in the arguments). */
const OWNER_ONLY_OPTIONS = ["server", "state-file"];
/** A lock older than this is left over from a command that died (a `next` waits at most 25 s, a call far less). */
const STALE_LOCK_MS = 120_000;

/** What `next` printed, kept so a second `next` can print the same question again.
 * @typedef {{ id: string, answer_before: string, instructions: string, question: string, image?: string }} Shown */
/** @typedef {{ id: string, key: string, answerBefore: number, seq: number, shown: Shown }} Held */
/** @typedef {{ version: 1, server: string, question: Held | null, notBefore: number }} State */

/** @param {NodeJS.ProcessEnv} env */
export const defaultStatePath = (env) => join(env.XDG_CONFIG_HOME || join(homedir(), ".config"), "onden", "external-answerer.json");

/** @param {string} path @returns {Promise<State | null>} */
async function readState(path) {
  if (!(await assertPrivateFile(path, "外部模式的狀態檔"))) return null;
  try {
    const state = JSON.parse(await readFile(path, "utf8"));
    if (state?.version === 1) return state;
  } catch { /* fall through */ }
  throw new Error(`外部模式的狀態檔讀不懂，請刪除後再試：${path}`);
}

/** Written to a fresh 0600 file, then renamed over the old one: a crash leaves either version, never half of one.
 * @param {string} path @param {string | Buffer} data */
async function writePrivate(path, data) {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const temp = `${path}.${process.pid}.tmp`;
  await rm(temp, { force: true });
  const file = await open(temp, "wx", 0o600);
  try { await file.writeFile(data); await file.sync(); } finally { await file.close(); }
  await rename(temp, path);
}

/** Where the held question's picture is, while it has one. @param {string} statePath */
const picturePath = (statePath) => `${statePath}.question.jpg`;

/** Also deletes a picture the held question (if any) does not have: the last one's. @param {string} path @param {State} state */
async function writeState(path, state) {
  if (!state.question?.shown.image) await rm(picturePath(path), { force: true });
  await writePrivate(path, JSON.stringify(state));
}

/** One external command at a time per state file: two overlapping schedule runs must not both claim.
 * @template T @param {string} path @param {() => Promise<T>} job @returns {Promise<T | "locked">} */
async function withLock(path, job) {
  const lock = `${path}.lock`;
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  for (let attempt = 0; ; attempt++) {
    try {
      await (await open(lock, "wx", 0o600)).close();
      break;
    } catch (error) {
      if (/** @type {NodeJS.ErrnoException} */ (error).code !== "EEXIST" || attempt > 0) return "locked";
      const age = Date.now() - (await stat(lock).then((s) => s.mtimeMs, () => Date.now()));
      if (age < STALE_LOCK_MS) return "locked";
      await rm(lock, { force: true });
    }
  }
  try { return await job(); } finally { await rm(lock, { force: true }); }
}

/**
 * @param {{
 *   command: string, positional: string[], options: Record<string, string>, env: NodeJS.ProcessEnv,
 *   out: (line: string) => void, err: (line: string) => void,
 *   readStdin: () => Promise<string>, fetch?: typeof fetch, now?: () => number, sleep?: (ms: number) => Promise<unknown>,
 *   server: () => { ok: true, baseUrl: string } | { ok: false, message: string },
 *   connectionCode: () => Promise<string>,
 * }} io
 * @returns {Promise<number>} the exit code: 0 done (including "nothing waits"), 1 refused or failed, 2 try again later
 */
export async function runExternal({ command, positional, options, env, out, err, readStdin, fetch: doFetch, now = Date.now, sleep, server, connectionCode }) {
  if (!EXTERNAL_COMMANDS.includes(command)) { err(`不認得的外部模式指令：${command || "（沒有）"}`); return 1; }
  const print = (/** @type {object} */ value) => out(JSON.stringify(value));
  /** @param {string} error @param {string} message @param {number} [code] */
  const refuse = (error, message, code = 1) => { print({ ok: false, error, message }); return code; };
  if (OWNER_ONLY_OPTIONS.some((name) => name in options)) {
    return refuse("set_by_owner", "外部模式的伺服器與狀態檔由擁有者在安裝時用環境變數設定（ONDEN_SERVER_URL、ONDEN_AI_STATE_FILE），不接受 --server、--state-file。");
  }
  const statePath = env.ONDEN_AI_STATE_FILE || defaultStatePath(env);

  try {
    const result = await withLock(statePath, async () => {
      const state = await readState(statePath);
      if (command === "next") return next(state);
      if (!state?.question) return refuse("no_question", "現在沒有領著的問題；先執行 external next。");
      return work(state, state.question);
    });
    return result === "locked" ? refuse("busy", "另一個外部模式指令正在執行，稍後再試。", 2) : result;
  } catch (error) {
    err(error instanceof Error ? error.message : "外部模式出錯");
    return 1;
  }

  /** @param {string} baseUrl @param {string} code */
  function clientFor(baseUrl, code) {
    const name = options.name || env.ONDEN_AI_SERVICE_NAME || undefined;
    const provider = options.provider || env.ONDEN_AI_SERVICE_PROVIDER || undefined;
    return createClient({ baseUrl, connectionCode: code, fetch: doFetch, sleep, report: { mode: "external", name, provider } });
  }

  /** The question is over for this program: report a failure if it is still ours to report, forget the key.
   * @param {State} state @param {Held} held @param {string} failCode */
  async function release(state, held, failCode) {
    await handBack(clientFor(state.server, ""), held.id, held.key, { status: "failed", fail_code: failCode });
    await writeState(statePath, { ...state, question: null });
  }

  /** Does the server still hold this question open for us? A server that cannot be reached counts as yes: the question stands.
   * @param {Held} held @param {string} server */
  async function stillOpen(held, server) {
    try { return isOpen((await clientFor(server, "").status(held.id, held.key)).status); } catch (error) {
      return !(error instanceof ProtocolError && [401, 404, 409].includes(error.status));
    }
  }

  /** @param {State | null} saved */
  async function next(saved) {
    const address = server();
    if (!address.ok) { err(address.message); return 1; }
    /** @type {State} */
    let state = saved ?? { version: 1, server: address.baseUrl, question: null, notBefore: 0 };
    if (state.server !== address.baseUrl) {
      return refuse("other_server", `這個狀態檔只對它第一次用的伺服器工作；要換伺服器，請擁有者刪除狀態檔：${statePath}`);
    }
    if (state.question) {
      const held = state.question;
      if (now() < held.answerBefore && (await stillOpen(held, state.server))) { print({ ...held.shown, resumed: true }); return 0; }
      if (now() >= held.answerBefore) await release(state, held, "timed_out");
      state = { ...state, question: null };
    }
    if (state.notBefore > now()) { print({ id: null, retry_after_seconds: Math.ceil((state.notBefore - now()) / 1000) }); return 2; }

    const client = clientFor(address.baseUrl, await connectionCode());
    const wait = Math.min(25, Math.max(0, Number.parseInt(options.wait ?? "25", 10) || 0));
    let ids;
    try { ids = await client.pending(wait); } catch (error) {
      const delay = pollRetryMs(error);
      await writeState(statePath, { ...state, notBefore: now() + delay });
      const refused = error instanceof ProtocolError && (error.status === 401 || error.status === 403);
      print({ id: null, retry_after_seconds: delay / 1000, reason: refused ? "code_refused" : "unreachable",
        message: refused ? "連線碼被拒絕（可能已撤銷或換過）。" : "連不上伺服器。" });
      return 2;
    }
    for (const id of ids) {
      const taken = await takeQuestion(client, id, true);
      if (taken.kind === "busy") {
        await writeState(statePath, { ...state, notBefore: now() + BUSY_RETRY_MS });
        print({ id: null, retry_after_seconds: BUSY_RETRY_MS / 1000, reason: "busy" });
        return 2;
      }
      if (taken.kind === "not_started") await handBack(client, taken.claim.session.id, taken.claim.mcp.token, { status: "failed", fail_code: "agent_error" });
      if (taken.kind !== "started") continue;
      const { claim } = taken;
      const answerBefore = stopBy(claim.session.deadline_at, now());
      // Without a deadline there is no answer-before time to keep: hand it back now rather than hold it with no end.
      if (!Number.isFinite(answerBefore)) {
        await handBack(client, claim.session.id, claim.mcp.token, { status: "failed", fail_code: "agent_error" });
        continue;
      }
      const { system, prompt } = assemblePrompt(claim.rendered);
      /** @type {Shown} */
      const shown = { id: claim.session.id, answer_before: new Date(answerBefore).toISOString(), instructions: system, question: prompt };
      const jpeg = claim.rendered.messages.at(-1)?.jpeg;
      if (jpeg) {
        shown.image = picturePath(statePath);
        shown.instructions = `${system}\n\nThe person attached a picture to this question: ${shown.image} (JPEG). Open it before you answer. If you cannot open or see pictures, say so in the answer; do not guess what it shows.`.trim();
        await writePrivate(shown.image, Buffer.from(jpeg, "base64"));
      }
      await writeState(statePath, { ...state, notBefore: 0, question: { id: claim.session.id, key: claim.mcp.token, answerBefore, seq: 1, shown } });
      print(shown);
      return 0;
    }
    await writeState(statePath, { ...state, notBefore: 0 });
    print({ id: null });
    return 0;
  }

  /** tools, call, finish, fail: the held question's own work, through its session key. @param {State} state @param {Held} held */
  async function work(state, held) {
    if (now() >= held.answerBefore) {
      await release(state, held, "timed_out");
      return refuse("deadline_passed", "已經超過回答期限；這個問題已回報失敗。");
    }
    const client = clientFor(state.server, "");
    if (command === "fail") {
      await release(state, held, "agent_error");
      print({ ok: true, status: "failed" });
      return 0;
    }
    if (command === "finish") {
      const markdown = await readStdin();
      const handed = await handBack(client, held.id, held.key, markdown.trim()
        ? { status: "completed", result_markdown: markdown }
        : { status: "failed", fail_code: "agent_error" });
      // Still held when the server may yet take it (no network, busy): the same `finish` can be run again until the deadline.
      if (!handed.ok && handed.again) return refuse("not_sent", "結果暫時交不出去；問題還留著，期限前可以再執行一次 finish。", 2);
      await writeState(statePath, { ...state, question: null });
      if (!handed.ok) return refuse("not_sent", "伺服器拒收了結果；這個問題會在期限後標成失敗。");
      print(handed.sent.status === "completed" ? { ok: true, status: "completed" }
        : { ok: true, status: "failed", ...(markdown.trim() ? { reason: handed.sent.fail_code } : {}) });
      return 0;
    }

    if (command === "call") {
      if (!positional[0]) return refuse("no_tool", "請指定工具名稱：external call <工具> '<JSON 參數>'。");
      if (!TOOL_NAME.test(positional[0])) return refuse("bad_tool", "工具名稱只能是英文字母開頭的字母、數字與底線（用 external tools 看有哪些）。");
    }
    // tools and call: first make sure the person has not cancelled it meanwhile.
    try {
      const { status } = await client.status(held.id, held.key);
      if (!isOpen(status)) throw new ProtocolError(409, "closed");
    } catch (error) {
      if (error instanceof ProtocolError && [401, 404, 409].includes(error.status)) {
        await writeState(statePath, { ...state, question: null });
        return refuse("question_over", "這個問題已被取消或已結束。");
      }
      return refuse("unreachable", "連不上伺服器，稍後再試。", 2);
    }
    if (command === "tools") { print({ ok: true, tools: await client.tools(held.key) }); return 0; }

    const tool = positional[0];
    let args;
    try { args = JSON.parse(positional[1] ?? ((await readStdin()).trim() || "{}")); } catch {
      return refuse("bad_args", "參數不是正確的 JSON。");
    }
    if (held.seq <= MAX_PROGRESS_SEQ) {
      await client.event(held.id, held.key, { seq: held.seq, kind: "action", tool }).catch(() => {});
      await writeState(statePath, { ...state, question: { ...held, seq: held.seq + 1 } });
    }
    try {
      print({ ok: true, result: await client.callTool(held.key, tool, args) });
      return 0;
    } catch (error) {
      if (!(error instanceof ProtocolError)) throw error;
      if (error.status === 429) return refuse("rate_limited", "工具呼叫太頻繁，稍後再試。", 2);
      if (error.status === 0 || error.status >= 500) return refuse("unreachable", "連不上伺服器，稍後再試。", 2);
      return refuse(error.code, "工具拒絕了這次呼叫。");
    }
  }
}
