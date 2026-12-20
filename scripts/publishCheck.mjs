// 公開前的三道檢查，只有這一份：守門通道（scripts/guard-lane.sh）每次都跑，scripts/public-mirror/public-push.sh 推公開庫前也呼叫它。
// 公開庫改當正本（issue #2425）後 public-push 不用了，檢查仍在守門通道裡。
//   1. 驗收卡：PR 說明的五欄（判斷在 scripts/prCardLib.mjs）。
//   2. 會公開什麼：這次「新增」的圖片、影片、壓縮檔、資料庫檔、金鑰檔，超過 1 MiB 的新檔，加進來的文字裡像金鑰或權杖的。
//      守門通道先扣掉鏡像本來就會拿掉的路徑（scripts/public-mirror/removed-paths.json，例如 docs/ 底下的截圖），它們不會公開。
//   3. 提交訊息：會帶進公開提交的那幾行（ratchet-override／文件不需要更新／公開前已看過／畫面要求／畫面腳本／畫面不變，見 carriedLines）裡像 IP 位址或金鑰的文字
//      （公開庫的提交訊息是永久的歷史）。私人庫提交訊息的其餘部分不會公開，所以不查；公開庫改當正本時再擴大到整則訊息。
// 只用 node 內建模組：public-mirror.yml 沒有 npm ci 就呼叫 public-push.sh。
// 測試：packages/markdown/src/test/guards/publishCheck.guard.test.ts（每道都有「放回一處要紅」的對照）。
//
// 命令列（成功 0；擋下 1，訊息寫在 stderr）：
//   node scripts/publishCheck.mjs guard                         守門通道用：比對 origin/main 的分叉點到 HEAD，三道全跑
//   node scripts/publishCheck.mjs added <base> [--cached]       只跑第 2 道：base 到 HEAD（--cached：到暫存區）
//   node scripts/publishCheck.mjs messages                      只跑第 3 道：stdin 的文字（呼叫者已挑出要公開的行）
// 第 2 道看過、確定要公開（例如新的說明圖片）時，在 PR 說明或任一提交訊息寫一行「公開前已看過：<原因>」；第 1、3 道沒有放行。
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { cardProblems, cardRequired } from "./prCardLib.mjs";
import { phraseReasons } from "./prLines.mjs";
import { isRemovedPath, loadRemovedRules } from "./public-mirror/removedPaths.mjs";

/** 新增了就要人看過才公開的檔案種類。 */
export const LOOK_FIRST_FILE = /\.(png|jpe?g|webp|gif|bmp|heic|mp4|mov|webm|mp3|wav|pdf|zip|tar|gz|tgz|7z|sqlite|db|dump|pem|key|p12|env)$/i;
export const MAX_NEW_FILE_BYTES = 1024 * 1024;
/** 像金鑰或權杖的文字。 */
export const KEY_TEXT = /BEGIN [A-Z ]*PRIVATE KEY|ghp_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,}|AKIA[0-9A-Z]{16}|xox[bp]-[0-9A-Za-z-]{20,}|sk-ant-[A-Za-z0-9_-]{20,}|onden_[A-Za-z0-9]{32,}/;
/** 測試裡故意做出來、長得像權杖的假值（連續字母表、重複字元）。 */
const FIXTURE_TEXT = /abcdefghijklmnopqrstuvwxyz|PLAINTEXT|edgesedges|wpmwpm|"a"\.repeat|"z"\.repeat/;
export const IP_TEXT = /[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}/;
export const LOOKED_AT_PHRASE = "公開前已看過";

/**
 * 第 2 道。added：這次新增的檔 { path, bytes }；addedLines：加進來的文字行 { path, text }（所有改動的檔，不只新增的）。
 * 回傳要擋的理由（空＝可以公開）。
 *   exposureProblems([{ path: "docs/a.png", bytes: 10 }], []) → ["新增了要先看過才公開的檔：docs/a.png"]
 */
export function exposureProblems(added, addedLines) {
  const problems = [];
  for (const { path, bytes } of added) {
    if (LOOK_FIRST_FILE.test(path)) problems.push(`新增了要先看過才公開的檔：${path}`);
    if (bytes > MAX_NEW_FILE_BYTES) problems.push(`新增的檔超過 1 MiB（${bytes} bytes）：${path}`);
  }
  for (const { path, text } of addedLines) {
    if (KEY_TEXT.test(text) && !FIXTURE_TEXT.test(text)) problems.push(`加進來的文字像金鑰或權杖：${path}：${text.slice(0, 120)}`);
  }
  return problems;
}

/** 第 3 道：提交訊息（或要放進公開提交訊息的行）裡像 IP 或金鑰的行。 */
export function messageProblems(text) {
  return text.split("\n").filter((line) => KEY_TEXT.test(line) || IP_TEXT.test(line))
    .map((line) => `提交訊息裡有像 IP 或金鑰的文字：${line.trim().slice(0, 120)}`);
}

/** public-push.sh 從私人庫的提交訊息與 PR 說明帶進公開提交的行（它的 `overrides`）；其餘的私人提交訊息不會公開。
 *   carriedLines("fix: 只綁 127.0.0.1\n文件不需要更新：a.md…") → ["文件不需要更新：a.md…"] */
export const CARRIED_LINE = /^ratchet-override:\s*\S|^\s*(文件不需要更新|公開前已看過|畫面不變|畫面腳本|畫面要求)：\s*\S/i;
export function carriedLines(text) {
  return (text ?? "").replace(/\r/g, "").split("\n").filter((line) => CARRIED_LINE.test(line));
}

/** 「公開前已看過：<原因>」的原因；沒寫回 null。 */
export const lookedAtReason = (texts) => phraseReasons(texts, LOOKED_AT_PHRASE)[0] ?? null;

/** `git diff -U0` 的輸出 → 加進來的行，標上檔名。 */
export function addedLinesOf(diff) {
  const lines = [];
  let path = null;
  for (const line of diff.split("\n")) {
    if (line.startsWith("+++ ")) path = line === "+++ /dev/null" ? null : line.slice(4).replace(/^b\//, "");
    else if (line.startsWith("+") && path !== null) lines.push({ path, text: line.slice(1) });
  }
  return lines;
}

const git = (args, input) => execFileSync("git", args, { encoding: "utf8", maxBuffer: 512 * 1024 * 1024, input });

/** base 到 HEAD（cached：到暫存區）新增的檔與大小、加進來的行。 */
export function readChange(base, { cached = false } = {}) {
  const to = cached ? ["--cached"] : ["HEAD"];
  const paths = git(["diff", "--name-only", "--diff-filter=A", "-z", "--no-renames", base, ...to]).split("\0").filter(Boolean);
  const sizes = paths.length === 0 ? [] : git(["cat-file", "--batch-check=%(objectsize)"], paths.map((p) => `${cached ? "" : "HEAD"}:${p}\n`).join("")).trim().split("\n");
  const added = paths.map((path, i) => ({ path, bytes: Number(sizes[i]) || 0 }));
  const addedLines = addedLinesOf(git(["-c", "core.quotePath=false", "diff", "-U0", "--no-renames", "--no-color", "--no-ext-diff", base, ...to]));
  return { added, addedLines };
}

/** 驗收卡要讀的 PR：CI 的 pull_request 事件給 PR_BODY 與 PR_CREATED_AT；沒有 PR（push、還沒開 PR）回 null。 */
function prOf(env) {
  if (!env.PR_CREATED_AT) return null;
  return { body: env.PR_BODY ?? "", createdAt: env.PR_CREATED_AT };
}

function report(title, problems) {
  if (problems.length === 0) { console.log(`ok  ${title}`); return true; }
  console.error(`擋下：${title}\n  ${problems.join("\n  ")}`);
  return false;
}

function guard(env) {
  const base = git(["merge-base", "origin/main", "HEAD"]).trim();
  const changed = git(["diff", "--name-only", "-z", base, "HEAD"]).split("\0").filter(Boolean);
  const messages = git(["log", "--format=%B", `${base}..HEAD`]);
  let ok = true;

  const pr = prOf(env);
  if (!pr) console.log("略過  驗收卡：這一輪沒有 PR 說明可讀（push 或還沒開 PR；PR 的 CI 會帶 PR_CREATED_AT 與 PR_BODY）");
  else if (!cardRequired(pr.createdAt)) console.log("略過  驗收卡：這張 PR 在要求驗收卡之前開的");
  else ok = report("驗收卡（scripts/prCardLib.mjs；動到畫面時含「## 畫面」，scripts/uiChangeLib.mjs）", cardProblems(pr.body, changed, { createdAt: pr.createdAt })) && ok;

  const rules = loadRemovedRules(join(dirname(fileURLToPath(import.meta.url)), ".."));
  const published = (p) => !isRemovedPath(rules, p.path);
  const { added, addedLines } = readChange(base);
  const exposure = exposureProblems(added.filter(published), addedLines.filter(published));
  const looked = lookedAtReason([env.PR_BODY, messages]);
  if (exposure.length > 0 && looked) console.log(`放行  會公開什麼：「公開前已看過：${looked}」\n  ${exposure.join("\n  ")}`);
  else ok = report("會公開什麼（新增的媒體／壓縮／資料庫／金鑰檔、超過 1 MiB 的新檔、像金鑰的文字）", exposure) && ok;

  ok = report("會帶進公開提交的行裡沒有像 IP 或金鑰的文字", messageProblems(carriedLines(`${messages}\n${env.PR_BODY ?? ""}`).join("\n"))) && ok;
  if (!ok) console.error("寫法與放行方式見 scripts/publishCheck.mjs 開頭。");
  return ok ? 0 : 1;
}

function main(argv, env) {
  const [command, ...rest] = argv;
  if (command === "guard") return guard(env);
  if (command === "added" && rest[0]) {
    const { added, addedLines } = readChange(rest[0], { cached: rest.includes("--cached") });
    return report("會公開什麼", exposureProblems(added, addedLines)) ? 0 : 1;
  }
  if (command === "messages") return report("要公開的提交訊息", messageProblems(readFileSync(0, "utf8"))) ? 0 : 1;
  console.error("usage: publishCheck.mjs guard | added <base> [--cached] | messages < text");
  return 2;
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split("/").pop())) process.exit(main(process.argv.slice(2), process.env));
