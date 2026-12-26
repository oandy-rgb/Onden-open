// The loop: wait for a question, take it, run the AI tool once, hand the answer back. One question at a
// time. It never spins: every failure path sleeps first (account refused: 1 min, network or server: 15 s).
import { hostname } from "node:os";
import { BUSY_RETRY_MS, DEADLINE_MARGIN_MS, endpoint, handBack, isOpen, MAX_PROGRESS_SEQ, pollRetryMs, ProtocolError, stopBy, takeQuestion } from "./protocol.mjs";
import { assemblePrompt } from "./prompt.mjs";

export const MAX_RUN_MS = 10 * 60_000;
export { DEADLINE_MARGIN_MS };
const PROGRESS_FLUSH_MS = 300;

/** Build a strict conversation key (space + note + agent + initiator + system) for warm session reuse.
 * @param {import("./protocol.mjs").Claim} claim @param {string} system @returns {string | undefined}
 */
function threadKeyFor(claim, system) {
  if (!claim.note?.space_id || !claim.note?.id) return undefined;
  return JSON.stringify([claim.note.space_id, claim.note.id, claim.agent?.actor_id ?? "", claim.initiator?.actor_id ?? "", system]);
}

/** @param {number} ms @param {AbortSignal} [signal] */
export const sleepUnlessStopped = (ms, signal) => new Promise((resolve) => {
  if (signal?.aborted) return resolve(undefined);
  const done = () => { clearTimeout(timer); signal?.removeEventListener("abort", done); resolve(undefined); };
  const timer = setTimeout(done, ms);
  signal?.addEventListener("abort", done);
});

/** What a managed answerer reports about itself (protocol.mjs AnswererReport): which tool, whose, on which computer.
 * @param {{ label: string, provider?: string }} adapter @returns {import("./protocol.mjs").AnswererReport} */
export const managedReport = (adapter) => ({ mode: "managed", tool: adapter.label, host: hostname(), provider: adapter.provider });

/** What the loop is doing, for a caller that shows it (the desktop app): the CLI only logs. @typedef {"waiting" | "answering" | "refused" | "unreachable"} LoopState */

/**
 * `adapter` is this loop's own: it may hold a warm process with this loop's session key, and the loop disposes it when it ends. Two loops never share one.
 * @param {{
 *   client: ReturnType<typeof import("./protocol.mjs").createClient>,
 *   adapter: import("./adapters/index.mjs").Adapter,
 *   baseUrl: string,
 *   log?: (line: string) => void,
 *   signal?: AbortSignal,
 *   sleep?: (ms: number, signal?: AbortSignal) => Promise<unknown>,
 *   waitSeconds?: number,
 *   cancelPollMs?: number,
 *   now?: () => number,
 *   onState?: (state: LoopState) => void,
 *   onRefusedStreak?: () => void,
 * }} options
 */
export async function runLoop({ client, adapter, baseUrl, log = () => {}, signal, sleep = sleepUnlessStopped, waitSeconds = 25, cancelPollMs = 3000, now = Date.now, onState = () => {}, onRefusedStreak = () => {} }) {
  const stopped = () => signal?.aborted === true;

  /** @param {string} id */
  async function answer(id) {
    const taken = await takeQuestion(client, id, ["codex", "claude-code"].includes(adapter.id));
    if (taken.kind === "busy") { log("同時進行的問題已達上限，稍後再領"); await sleep(BUSY_RETRY_MS, signal); return; }
    if (taken.kind === "taken") { log("這個問題已被別人領走或已結束，略過"); return; }
    if (taken.kind === "not_claimed") { log(taken.code === "image_unsupported" ? "這個回答程式不支援圖片，請更新程式或改用能讀圖的模型" : `領取失敗（${taken.code}）`); return; }
    if (taken.kind === "over") { log(`無法開始這個問題（${taken.code}）`); return; }
    const { claim } = taken;
    const { id: sessionId, deadline_at } = claim.session;
    const key = claim.mcp.token;
    const deadline = Math.min(stopBy(deadline_at, now()), now() + MAX_RUN_MS);

    /** The one outcome a claimed question ends with. Every way out of here sends exactly one: the default is a failure,
     *  and only "the server already ended it" (cancelled, deadline passed) sends nothing. @type {import("./protocol.mjs").Outcome | null} */
    let outcome = { status: "failed", fail_code: "agent_error" };
    const cancel = new AbortController();
    const onStop = () => cancel.abort();
    /** @type {Promise<void>} */
    let watching = Promise.resolve();
    try {
      if (taken.kind === "not_started") { log("無法開始這個問題"); return; }

      // Stop the tool when the person cancels (or the server ended the session some other way).
      watching = (async () => {
        while (!cancel.signal.aborted && !stopped()) {
          await sleep(cancelPollMs, cancel.signal);
          if (cancel.signal.aborted) return;
          try {
            const { status } = await client.status(sessionId, key, cancel.signal);
            if (!isOpen(status)) { cancel.abort(); return; }
          } catch (error) {
            // A dead session key (401/404) means the session is over; a network hiccup means look again.
            if (error instanceof ProtocolError && (error.status === 401 || error.status === 404)) { cancel.abort(); return; }
          }
        }
      })();
      signal?.addEventListener("abort", onStop);

      log("問題已領取，交給 AI 工具");
      onState("answering");
      const { system, prompt } = assemblePrompt(claim.rendered);
      const mcpUrl = endpoint(baseUrl, claim.mcp.path);

      // Stream tool steps and throttled text deltas back to Onden's progress log (best-effort: never fails a turn).
      let seq = 1;
      let pendingText = "";
      let pendingReplaces = false;
      let progressChain = Promise.resolve();
      /** @type {ReturnType<typeof setTimeout> | null} */
      let flushTimer = null;
      const pushEvent = (/** @type {import("./adapters/index.mjs").ProgressEvent} */ ev) => {
        if (cancel.signal.aborted || seq > MAX_PROGRESS_SEQ) return;
        const mySeq = seq++;
        progressChain = progressChain
          .then(() => client.event(sessionId, key, { seq: mySeq, ...ev }))
          .catch(() => {});
      };
      const flushText = () => {
        if (flushTimer) { clearTimeout(flushTimer); flushTimer = null; }
        if (!pendingText) return;
        const chunk = pendingText;
        pendingText = "";
        pushEvent({ kind: "message", text: chunk, ...(pendingReplaces ? { replaces: true } : {}) });
        pendingReplaces = false;
      };
      /** @param {import("./adapters/index.mjs").ProgressEvent} ev */
      const onProgress = (ev) => {
        if (ev.kind === "action" && ev.tool) {
          flushText();
          pushEvent({ kind: "action", tool: ev.tool });
        } else if (ev.kind === "message" && ev.text) {
          if (ev.replaces) { pendingText = ""; pendingReplaces = true; } // what was not sent yet is replaced too
          pendingText += ev.text;
          if (!flushTimer) flushTimer = setTimeout(flushText, PROGRESS_FLUSH_MS);
        }
      };

      let result;
      try {
        result = await adapter.run({
          system,
          prompt,
          mcpUrl,
          sessionKey: key,
          deadline,
          signal: cancel.signal,
          threadKey: threadKeyFor(claim, system),
          messages: claim.rendered.messages,
          jpeg: claim.rendered.messages.at(-1)?.jpeg,
          onProgress,
        });
        if (!result.ok) pendingText = ""; // no more of an answer that will not be given
      } finally {
        flushText();
        await progressChain;
      }
      if (result.ok) outcome = { status: "completed", result_markdown: result.text };
      else if (result.reason === "cancelled") {
        // Stopped because the person cancelled (the server has already ended it) or because this program is shutting down (it has not).
        outcome = stopped() ? { status: "failed", fail_code: "stopped" } : null;
        log(stopped() ? "程式結束，這個問題標成失敗" : "問題已取消，已停止 AI 工具");
      } else log(`沒有答案（${result.reason}）`);
    } catch (error) {
      log(`處理問題時出錯（${error instanceof Error ? error.name : "未知"}）`);
    } finally {
      cancel.abort();
      signal?.removeEventListener("abort", onStop);
      await watching;
      onState("waiting");
      if (outcome) await settle(sessionId, key, outcome);
    }
  }

  /** @param {string} sessionId @param {string} key @param {import("./protocol.mjs").Outcome} outcome */
  async function settle(sessionId, key, outcome) {
    const handed = await handBack(client, sessionId, key, outcome);
    if (!handed.ok) log(`交回結果失敗（${handed.code}）；問題會在期限後標成失敗`);
    else if (handed.sent.status === "completed") log("已回答");
    else if (outcome.status === "completed") log(`答案被伺服器拒絕，改回報失敗（${handed.sent.fail_code}）`);
  }

  /** True from the first refused poll until a poll gets through: the person is told once per streak, not every minute. */
  let refusedStreak = false;
  try {
    while (!stopped()) {
      const started = now();
      let ids;
      try {
        onState("waiting");
        ids = await client.pending(waitSeconds, signal);
      } catch (error) {
        if (stopped()) break;
        const wait = pollRetryMs(error);
        if (error instanceof ProtocolError && (error.status === 401 || error.status === 403)) {
          onState("refused");
          if (!refusedStreak) { refusedStreak = true; try { onRefusedStreak(); } catch { /* telling the person must not stop the loop */ } }
          log("連線碼被拒絕（可能已撤銷或換過）；一分鐘後再試");
        } else {
          onState("unreachable"); log("連不上伺服器；15 秒後再試");
        }
        await sleep(wait, signal);
        continue;
      }
      refusedStreak = false;
      for (const id of ids) { if (stopped()) break; await answer(id); }
      // A server that answers "nothing" at once (module off) must not become a tight loop.
      if (ids.length === 0 && now() - started < 1000) await sleep(2000, signal);
    }
  } finally {
    await adapter.dispose?.();
  }
}
