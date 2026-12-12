// What the running answerer is doing, left in a small file so `onden-ai-answerer status` can say it (the background service
// is another process). It holds a state word and a time, nothing else: never the connection code.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export const STATE_WORDS = { waiting: "等問題中", answering: "回答中", refused: "連線碼被拒絕", unreachable: "連不上伺服器" };

/** @param {NodeJS.ProcessEnv} env */
export const stateFilePath = (env = process.env) => join(env.XDG_STATE_HOME || join(homedir(), ".local/state"), "onden-ai-answerer", "state.json");

/** Records the state and since when; a repeat of the same state keeps its first time. @param {string} path */
export function createStateRecorder(path, now = () => new Date()) {
  /** @type {string | null} */
  let last = null;
  let since = now().toISOString();
  return async (/** @type {string} */ state) => {
    if (state !== last) { last = state; since = now().toISOString(); }
    try {
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, JSON.stringify({ state, since }), { mode: 0o600 });
    } catch { /* a state file that cannot be written must not stop answering */ }
  };
}

/** @param {string} path @returns {Promise<{ state: string, since: string } | null>} */
export async function readState(path) {
  try {
    const value = JSON.parse(await readFile(path, "utf8"));
    return typeof value?.state === "string" && typeof value?.since === "string" ? value : null;
  } catch { return null; }
}
