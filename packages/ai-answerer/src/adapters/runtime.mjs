// Shared process, filesystem-isolation and executable-lookup helpers for AI CLI adapters.
// Every adapter runs its child with no shell, ONDEN_* stripped from the environment, an empty
// 0700 working directory removed on exit, a process-group kill on deadline/abort, and a 5 MB cap on the answer.
import { spawn } from "node:child_process";
import { access, constants } from "node:fs";
import { chmod, mkdir, mkdtemp, realpath, rm, stat } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { delimiter, isAbsolute, join } from "node:path";

export const MAX_OUTPUT_BYTES = 5_000_000;

/** What `detect()` says when the tool is not there (or is only an installer shim). Plain words, no path or code.
 * @param {string} command the name the person knows the tool by */
export const missingToolMessage = (command) => `在這台電腦上找不到命令列 AI 工具（${command}）。請先安裝它並登入，再重新開始。`;
export const NOT_LOGGED_IN_MESSAGE = "命令列 AI 工具還沒登入。請在終端機執行它並完成登入，再重新開始。";

/** Our own settings are not the tool's business: nothing named ONDEN_* reaches it.
 * @param {NodeJS.ProcessEnv} env
 * @param {Record<string, string | undefined>} [extra]
 * @returns {NodeJS.ProcessEnv}
 */
export function childEnvironment(env, extra = {}) {
  /** @type {NodeJS.ProcessEnv} */
  const clean = Object.fromEntries(Object.entries(env).filter(([name]) => !name.startsWith("ONDEN_")));
  for (const [name, value] of Object.entries(extra)) {
    if (name.startsWith("ONDEN_")) continue;
    if (value === undefined) delete clean[name];
    else clean[name] = value;
  }
  return clean;
}

/** Where AI tools usually live when the program was not started from a shell (a systemd user service and a desktop app get a short PATH). */
const COMMON_TOOL_DIRS = () => [
  join(homedir(), ".local/bin"),
  join(homedir(), ".npm-global/bin"),
  join(homedir(), ".claude/local"),
  "/home/linuxbrew/.linuxbrew/bin",
  "/opt/homebrew/bin",
  "/usr/local/bin",
  "/usr/bin",
];

/** @param {string} file */
const isExecutable = (file) => new Promise((resolve) => access(file, constants.X_OK, (error) => resolve(!error)));

/**
 * The tool as an absolute path, or null: a path is checked as given; a bare name is looked up in PATH, then in the
 * usual install folders. A background service must be started with this path, not the name.
 * @param {string} command @param {NodeJS.ProcessEnv} env @returns {Promise<string | null>}
 */
export async function resolveExecutable(command, env) {
  if (isAbsolute(command) || command.includes("/")) return (await isExecutable(command)) ? command : null;
  for (const dir of [...(env.PATH ?? "").split(delimiter).filter(Boolean), ...COMMON_TOOL_DIRS()]) {
    const candidate = join(dir, command);
    if (await isExecutable(candidate)) return candidate;
  }
  return null;
}

/** Resolve the first executable found among candidate names/paths.
 * @param {readonly string[]} candidates @param {NodeJS.ProcessEnv} env @returns {Promise<string | null>}
 */
export async function resolveFirstExecutable(candidates, env) {
  for (const name of candidates) {
    const found = await resolveExecutable(name, env);
    if (found) return found;
  }
  return null;
}

/** Run a short probe command with stdin closed so interactive wrappers (e.g. installer shims) cannot hang.
 * @param {string} command @param {string[]} args @param {{ env?: NodeJS.ProcessEnv, timeoutMs?: number }} [options]
 * @returns {Promise<{ code: number | null, out: string, err: string, error: Error | null }>}
 */
export function runToEnd(command, args, { env = process.env, timeoutMs = 15_000 } = {}) {
  return new Promise((resolve) => {
    let out = "";
    let err = "";
    const child = spawn(command, args, { env: childEnvironment(env), stdio: ["ignore", "pipe", "pipe"] });
    const timer = setTimeout(() => child.kill("SIGKILL"), timeoutMs);
    child.stdout.on("data", (d) => { out += d; });
    child.stderr.on("data", (d) => { err += d; });
    child.on("error", (error) => { clearTimeout(timer); resolve({ code: null, out, err, error }); });
    child.on("close", (code) => { clearTimeout(timer); resolve({ code, out, err, error: null }); });
  });
}

/** `--version` output per executable file, re-read when the file changes (`fingerprint`). @type {Map<string, { fingerprint: string, text: string | null }>} */
const versions = new Map();

/** What identifies the installed file behind `exe` (symlinks followed): a new install or upgrade changes it. */
async function fingerprint(/** @type {string} */ exe) {
  try {
    const real = await realpath(exe);
    const info = await stat(real);
    return JSON.stringify([real, info.ino, info.size, info.mtimeMs]);
  } catch {
    return null;
  }
}

/**
 * What the tool says its version is (`--version` or `versionArgs`), or null when it does not run, fails, or (with
 * `requireSemver`) prints no `x.y.z`, which is how an installer shim answers. The text identifies the installed tool:
 * the self-check (selfCheck.mjs) is redone when it changes. `--version` is run again only when the executable file
 * changed since the last time (path, inode, size, modification time), so a question does not pay for it.
 * @param {string} exe @param {string[]} versionArgs @param {NodeJS.ProcessEnv} env @param {{ requireSemver: boolean }} options
 * @returns {Promise<string | null>}
 */
export async function readToolVersion(exe, versionArgs, env, { requireSemver }) {
  const key = JSON.stringify([exe, versionArgs, requireSemver]);
  const file = await fingerprint(exe);
  const known = versions.get(key);
  if (file && known && known.fingerprint === file && known.text !== null) return known.text;
  const version = await runToEnd(exe, versionArgs, { env });
  const text = `${version.out}\n${version.err}`.trim();
  const result = version.error || version.code !== 0 || (requireSemver && !/\d+\.\d+\.\d+/.test(text)) ? null : text;
  if (file) versions.set(key, { fingerprint: file, text: result });
  return result;
}

/** Kill a child and (on Unix) its entire process group.
 * @param {import("node:child_process").ChildProcess} child
 */
export function killProcessGroup(child) {
  const pid = child.pid;
  try {
    if (pid === undefined || process.platform === "win32") child.kill("SIGKILL");
    else process.kill(-pid, "SIGKILL");
  } catch {
    child.kill("SIGKILL");
  }
}

/** Create a 0700 temp directory with separate empty `work` and `config` folders; the caller must `remove()` it.
 * For a directory that lives as long as one call, use `withIsolatedRunDir`.
 * @returns {Promise<{ root: string, work: string, configDir: string, remove: () => Promise<void> }>}
 */
export async function createIsolatedRunDir() {
  const root = await mkdtemp(join(tmpdir(), "onden-ai-"));
  const remove = () => rm(root, { recursive: true, force: true });
  try {
    await chmod(root, 0o700);
    const work = join(root, "work");
    const configDir = join(root, "config");
    await mkdir(work, { mode: 0o700 });
    await mkdir(configDir, { mode: 0o700 });
    return { root, work, configDir, remove };
  } catch (error) {
    await remove().catch(() => {});
    throw error;
  }
}

/** Run `fn` in a fresh isolated run directory (`createIsolatedRunDir`), always removed afterwards.
 * @template T
 * @param {(dirs: { root: string, work: string, configDir: string }) => Promise<T>} fn
 * @returns {Promise<T>}
 */
export async function withIsolatedRunDir(fn) {
  const dirs = await createIsolatedRunDir();
  try {
    return await fn(dirs);
  } finally {
    await dirs.remove();
  }
}

/**
 * How `spawnBounded` reads a tool that prints one JSON event per line (Claude Code `stream-json`, Codex `--json`). Each
 * complete line goes to `line` and is then dropped, so a large event (a tool result holding an image's base64) costs
 * no memory and does not count toward the answer limit: the reader counts only the answer it keeps and answers
 * `too_long` itself. `line` answers `unsafe` when the event shows the tool used something it must not have; either
 * stops the tool at once. `finish` gives the result once the tool exited.
 * @typedef {{
 *   line: (line: string) => "unsafe" | "too_long" | null,
 *   finish: (code: number | null) => import("./index.mjs").RunResult,
 * }} LineReader
 */

/** One event line longer than this is refused (`too_long`) before it is read: a bound on memory, not on the answer. */
export const MAX_LINE_CHARS = 4 * MAX_OUTPUT_BYTES;

/**
 * Spawn an AI tool with stdin piped and hard deadline/abort termination. Its output is read one of two ways:
 * `parse` gets the whole output once the tool exited (bounded by `MAX_OUTPUT_BYTES`); `read` gets it line by line
 * (`LineReader`: only the answer counts toward the limit, and a line can stop the tool as `unsafe`).
 * `onOutput` sees the raw stdout as it arrives (the self-check reads it for leaked secrets).
 * @param {{
 *   exe: string,
 *   args: string[],
 *   cwd: string,
 *   env: NodeJS.ProcessEnv,
 *   stdin: string,
 *   deadline: number,
 *   signal?: AbortSignal,
 *   onOutput?: (chunk: string) => void,
 * } & ({ parse: (stdout: string, code: number | null) => import("./index.mjs").RunResult, read?: undefined }
 *     | { read: LineReader, parse?: undefined })} input
 * @returns {Promise<import("./index.mjs").RunResult>}
 */
export function spawnBounded({ exe, args, cwd, env, stdin, deadline, signal, onOutput, parse, read }) {
  return new Promise((resolve) => {
    const child = spawn(exe, args, {
      cwd,
      env,
      stdio: ["pipe", "pipe", "ignore"],
      detached: process.platform !== "win32",
    });
    let out = "";
    let partial = "";
    let ended = false;
    /** @param {import("./index.mjs").RunResult} result */
    const end = (result) => {
      if (!ended) {
        ended = true;
        clearTimeout(timer);
        signal?.removeEventListener("abort", stop);
        resolve(result);
      }
    };
    /** @param {"unsafe" | "too_long" | "cancelled" | "timeout"} reason */
    const kill = (reason) => { killProcessGroup(child); end({ ok: false, reason }); };
    const stop = () => kill("cancelled");
    const timer = setTimeout(() => kill("timeout"), Math.max(0, deadline - Date.now()));
    if (signal?.aborted) { stop(); return; }
    signal?.addEventListener("abort", stop);
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (/** @type {string} */ d) => {
      if (ended) return;
      onOutput?.(d);
      if (!read) {
        out += d;
        if (out.length > MAX_OUTPUT_BYTES) kill("too_long");
        return;
      }
      const lines = (partial + d).split("\n");
      partial = lines.pop() ?? "";
      for (const line of lines) {
        const verdict = read.line(line);
        if (verdict) { kill(verdict); return; }
      }
      if (partial.length > MAX_LINE_CHARS) kill("too_long");
    });
    child.on("error", () => end({ ok: false, reason: "not_started" }));
    child.on("close", (code) => {
      if (ended) return;
      if (!read) { end(parse(out, code)); return; }
      const verdict = partial ? read.line(partial) : null;
      end(verdict ? { ok: false, reason: verdict } : read.finish(code));
    });
    child.stdin.on("error", () => {});
    child.stdin.end(stdin);
  });
}
