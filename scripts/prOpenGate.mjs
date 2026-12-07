// PreToolUse hook (.claude/settings.json): before an agent opens a pull request for review, the guard lane
// (scripts/guard-lane.sh) runs on what it is about to open. A PR that fails it is not opened; the agent gets the
// failed steps and the log instead. Before this, the merge trains found those failures one CI round at a time
// (docs-covered, unused exports, change notes), most of the trains' time on 2026-12-07.
//
// Which commands it stops: `gh pr create` without --draft, and `gh pr ready` (a draft becoming ready). A draft opens
// freely: it is work in progress, not a request for review.
// What it needs first: everything committed. docs:covered and changes:check compare commits with origin/main, so
// uncommitted work would pass them unseen.
// The PR text: read from --body-file/-F or --body/-b and passed as PR_BODY, so the lane's text rules (驗收卡,
// 「不需要更新說明」, 「文件不需要更新：」) judge the text that will be posted. For `gh pr ready` the text is the
// PR's own (gh pr view).
// Skipping: a line 「守門略過：<原因>」 in the PR text. It opens the PR and the reason stays in the PR for the
// reviewer, the same way the docs and change-note checks are skipped in writing.
// A passing run is remembered for that commit and that text, so retrying the same command does not run it twice.
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const SKIP_GATE_PHRASE = "守門略過";

// Heredocs and quoted strings. They are blanked out (same length, so positions still line up) before the command
// is searched for `gh pr …`, flags and separators: a PR body that says "--draft" or "&&" is text, not a flag or a
// second command.
const HEREDOC = /<<-?[ \t]*(['"]?)(\w+)\1[^\n]*\n([\s\S]*?)\n[ \t]*\2[ \t]*(?=\n|\)|$)/g;
const QUOTED = /"(?:[^"\\]|\\[\s\S])*"|'[^']*'/g;
const blank = (m) => m.replace(/[^\n]/g, " ").replace(/\n/g, " ");
const mask = (command) => command.replace(HEREDOC, blank).replace(QUOTED, blank);

/** The `gh pr …` call in a shell command line that asks for review, or null: `{ verb, args }` where `args` is the
 *  rest of that one command, quotes and heredocs included. `cd x && gh pr create …` is seen too. */
export function reviewRequest(command) {
  if (typeof command !== "string") return null;
  const masked = mask(command);
  const call = /(?:^|[\s;&|(])gh\s+pr\s+(create|ready)\b/g;
  for (let m; (m = call.exec(masked)); ) {
    const from = m.index + m[0].length;
    const sep = masked.slice(from).search(/;|&&|\|\||\||\n/);
    const to = sep < 0 ? command.length : from + sep;
    const flags = masked.slice(from, to);
    // A heredoc fed to this command (`--body-file - <<'EOF'`) starts on its line and runs past the separator search.
    const args = command.slice(from, /<<-?[ \t]*['"]?\w+/.test(flags) ? command.length : to);
    if (m[1] === "create" && /(?:^|\s)(?:--draft|-d)(?:\s|=|$)/.test(flags)) continue;
    if (m[1] === "ready" && /(?:^|\s)--undo(?:\s|$)/.test(flags)) continue;
    return { verb: m[1], args };
  }
  return null;
}

/** A PR text the hook cannot know before the shell runs (`--body "$(some command)"`). */
export const UNRESOLVED = Symbol("unresolved PR text");

const unquote = (s) => s.replace(/^(['"])([\s\S]*)\1$/, "$2");
const firstHeredoc = (text) => { HEREDOC.lastIndex = 0; const m = HEREDOC.exec(text); HEREDOC.lastIndex = 0; return m ? m[3] : null; };

/** The PR text a `gh pr create` call gives: the --body-file/-F file's contents (`-` with a heredoc: the heredoc), or
 *  the --body/-b string, including the usual `--body "$(cat <<'EOF' … EOF)"`. Null when it gives none (gh then asks
 *  or uses a template); UNRESOLVED when it is built by another command. A file path is relative to `cwd`. */
export function bodyFromArgs(args, { cwd = process.cwd(), read = (p) => readFileSync(p, "utf8") } = {}) {
  const masked = mask(args);
  // Flags are found in the masked text (a blanked value is whitespace there, so the value itself is read from
  // `args` after skipping the `=` or the spaces in the original).
  const valueAfter = (flag) => args.slice(flag.index + flag[0].length).replace(/^(?:=|\s+)/, "");
  const file = masked.match(/(?:^|\s)(?:--body-file|-F)(?==|\s)/);
  if (file) {
    const raw = valueAfter(file).match(/^("[^"]*"|'[^']*'|\S+)/)?.[1] ?? "";
    const path = unquote(raw);
    if (path === "-") return firstHeredoc(args) ?? null;
    try { return read(isAbsolute(path) ? path : join(cwd, path)); } catch { return null; }
  }
  const flag = masked.match(/(?:^|\s)(?:--body|-b)(?==|\s)/);
  if (!flag) return null;
  const value = valueAfter(flag).match(/^("(?:[^"\\]|\\[\s\S])*"|'[^']*'|\S+)/)?.[1] ?? "";
  if (value.startsWith("'")) return unquote(value);
  const inner = value.startsWith('"') ? value.slice(1, -1) : value;
  if (/^\$\(\s*cat\s+<</.test(inner)) return firstHeredoc(inner) ?? UNRESOLVED;
  if (/\$\(|`/.test(inner)) return UNRESOLVED;
  return inner.replace(/\\(["\\$`])/g, "$1");
}

/** The reason in a 「守門略過：<原因>」 line, or null. An empty reason does not count. */
export function skipReason(body) {
  const m = (body ?? "").match(new RegExp(`^\\s*${SKIP_GATE_PHRASE}[：:]\\s*(\\S.*)$`, "m"));
  return m ? m[1].trim() : null;
}

const git = (args, cwd) => spawnSync("git", args, { cwd, encoding: "utf8" });

/** The hook: returns { code, stderr }. 0 lets the command run; 2 stops it and shows stderr to the agent. */
export function run(stdinText, { cwd = process.cwd(), runLane = defaultLane } = {}) {
  let input;
  try { input = JSON.parse(stdinText); } catch { return { code: 0, stderr: "" }; }
  if (input?.tool_name !== "Bash") return { code: 0, stderr: "" };
  const request = reviewRequest(input?.tool_input?.command);
  if (!request) return { code: 0, stderr: "" };
  const here = input.cwd ?? cwd;

  const body = request.verb === "create"
    ? bodyFromArgs(request.args, { cwd: here })
    : git(["-C", here, "rev-parse", "--is-inside-work-tree"]).status === 0
      ? spawnSync("gh", ["pr", "view", "--json", "body", "-q", ".body"], { cwd: here, encoding: "utf8" }).stdout ?? null
      : null;
  if (body === UNRESOLVED) {
    return { code: 2, stderr: "PR 說明是由別的指令產生的（--body \"$(…)\"），開之前讀不到它的內容，所以沒辦法檢查驗收卡與略過的聲明。請把說明寫進檔案，改用 --body-file <檔案>（或 --body \"$(cat <<'EOF' … EOF)\" 這種直接寫在指令裡的寫法）。\n" };
  }
  const skip = skipReason(body);
  if (skip) return { code: 0, stderr: "" };

  const dirty = git(["status", "--porcelain", "--untracked-files=no"], here).stdout.trim();
  if (dirty) {
    return { code: 2, stderr: `開 PR 前要先 commit：守門通道比對的是 commit，下面這些還沒 commit，會被漏看。\n${dirty}\n` };
  }
  const head = git(["rev-parse", "HEAD"], here).stdout.trim();
  const gitDir = resolve(here, git(["rev-parse", "--git-dir"], here).stdout.trim());
  const stamp = `${head} ${createHash("sha256").update(body ?? "").digest("hex")}`;
  const passFile = join(gitDir, "onden-guard-lane-pass");
  if (existsSync(passFile) && readFileSync(passFile, "utf8").trim() === stamp) return { code: 0, stderr: "" };

  const logFile = join(gitDir, "onden-guard-lane.log");
  const { ok, output } = runLane(here, body);
  writeFileSync(logFile, output);
  if (ok) { writeFileSync(passFile, `${stamp}\n`); return { code: 0, stderr: "" }; }
  const failed = output.match(/^guard lane FAILED: (.*)$/m)?.[1] ?? "（看紀錄）";
  const tail = output.trimEnd().split("\n").slice(-30).join("\n");
  return {
    code: 2,
    stderr: `守門通道沒過，所以還沒開 PR。沒過的步驟：${failed}\n完整紀錄：${logFile}\n最後 30 行：\n${tail}\n\n`
      + `修好、commit 之後再開一次。真的要先開（例如這台機器缺依賴、紅的跟這次改動無關），在 PR 說明寫一行「${SKIP_GATE_PHRASE}：<原因>」，審查的人會看到；或先開成草稿（--draft）。\n`,
  };
}

/** The lane of the checkout the PR comes from (an agent may work in another worktree than the session's own). */
function defaultLane(cwd, body) {
  const top = git(["rev-parse", "--show-toplevel"], cwd).stdout.trim() || repoRoot;
  const script = existsSync(join(top, "scripts/guard-lane.sh")) ? join(top, "scripts/guard-lane.sh") : join(repoRoot, "scripts/guard-lane.sh");
  const env = { ...process.env, PR_CREATED_AT: new Date().toISOString(), ...(body ? { PR_BODY: body } : {}) };
  const lane = spawnSync("bash", [script], { cwd: top, env, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  return { ok: lane.status === 0, output: `${lane.stdout ?? ""}${lane.stderr ?? ""}` };
}

// Compared as paths, not as a file:// string: the URL percent-encodes a path like ~/桌面/…, so the string test never matched there.
if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  let result;
  try { result = run(readFileSync(0, "utf8")); } catch (err) {
    // The gate itself broke: say so, do not stop the agent (exit 1 is shown to the person, not a block).
    process.stderr.write(`prOpenGate 自己壞了，沒有檢查：${String(err).slice(0, 300)}\n`);
    process.exit(1);
  }
  if (result.stderr) process.stderr.write(result.stderr);
  process.exit(result.code);
}
