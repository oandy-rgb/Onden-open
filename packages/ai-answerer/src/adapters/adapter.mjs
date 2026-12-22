// What every adapter does the same way, once: find the tool, read its version, check that it is logged in, run the
// self-check (selfCheck.mjs) before trusting it, then answer. An adapter file supplies only what differs (how to find
// and log-check its tool, and how to run one answer with it).
//
// The self-check is meant to run at start (`detect()`: the command line and the desktop app call it before taking any
// question), so a question does not pay for it. `run()` only waits for it when it has not run yet for this executable and
// version (an upgrade while the program runs), and then no longer than the question's own deadline: the check keeps its
// own deadline and lifetime and finishes in the background either way.
import { rememberLeaked, selfCheckMessage, selfCheckOnce } from "./selfCheck.mjs";
import { missingToolMessage, NOT_LOGGED_IN_MESSAGE, readToolVersion } from "./runtime.mjs";

/**
 * @param {{
 *   id: string,
 *   label: string,
 *   provider: string,
 *   displayName: string,
 *   env: NodeJS.ProcessEnv,
 *   find: () => Promise<string | null>,
 *   versionArgs?: (exe: string) => string[],
 *   requireSemver: boolean,
 *   loggedOut?: (exe: string) => Promise<boolean>,
 *   answer: (exe: string, input: import("./index.mjs").AnswerInput) => Promise<import("./index.mjs").RunResult>,
 *   dispose?: () => Promise<void> | void,
 * }} spec
 *   `provider` is the company behind the tool, reported to the server (protocol.mjs `AnswererReport`).
 *   `displayName` is how the person knows the tool (the command they configured); `requireSemver` refuses an
 *   installer shim that answers `--version` without a version; `loggedOut` is true only when the tool says so.
 *   `answer` answers `unsafe` when the tool reports using anything but Onden's MCP tools.
 * @returns {import("./index.mjs").Adapter}
 */
export function defineAdapter({ id, label, provider, displayName, env, find, versionArgs = () => ["--version"], requireSemver, loggedOut, answer, dispose }) {
  /** The executable and its version text, or null when it is not there or does not answer like the tool. */
  async function installed() {
    const exe = await find();
    const version = exe ? await readToolVersion(exe, versionArgs(exe), env, { requireSemver }) : null;
    return exe && version !== null ? { exe, version } : null;
  }

  /** @param {{ exe: string, version: string }} tool */
  const checked = ({ exe, version }) =>
    selfCheckOnce({ tool: id, exe, version, answer: (input) => answer(exe, input), home: env.HOME });

  return {
    id,
    label,
    provider,
    async detect() {
      const tool = await installed();
      if (!tool) return { ok: false, reason: "missing", message: missingToolMessage(displayName) };
      if (loggedOut && await loggedOut(tool.exe)) return { ok: false, reason: "not_logged_in", message: NOT_LOGGED_IN_MESSAGE };
      const check = await checked(tool);
      if (!check.ok) return { ok: false, reason: "not_verified", message: selfCheckMessage(label, check) };
      return { ok: true, command: tool.exe };
    },
    async run(input) {
      const tool = await installed();
      if (!tool) return { ok: false, reason: "not_started" };
      const check = await waitAtMost(checked(tool), input.deadline, input.signal);
      if (check === "timeout" || check === "cancelled") return { ok: false, reason: check };
      if (!check.ok) return check.verdict === "leaked" ? { ok: false, reason: "unsafe" } : { ok: false, reason: check.reason };
      const result = await answer(tool.exe, input);
      if (!result.ok && result.reason === "unsafe") rememberLeaked(id, tool.exe, tool.version);
      return result;
    },
    ...(dispose ? { dispose } : {}),
  };
}

/**
 * `promise`'s value, or "timeout" / "cancelled" if the caller's deadline or signal comes first (the promise is left to
 * finish on its own).
 * @template T @param {Promise<T>} promise @param {number} deadline @param {AbortSignal} [signal]
 * @returns {Promise<T | "timeout" | "cancelled">}
 */
function waitAtMost(promise, deadline, signal) {
  if (signal?.aborted) return Promise.resolve("cancelled");
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let timer;
  /** @type {(() => void) | undefined} */
  let onAbort;
  const gaveUp = new Promise((resolve) => {
    timer = setTimeout(() => resolve("timeout"), Math.max(0, deadline - Date.now()));
    onAbort = () => resolve("cancelled");
    signal?.addEventListener("abort", onAbort, { once: true });
  });
  return Promise.race([promise, /** @type {Promise<"timeout" | "cancelled">} */ (gaveUp)]).finally(() => {
    clearTimeout(timer);
    if (onAbort) signal?.removeEventListener("abort", onAbort);
  });
}
