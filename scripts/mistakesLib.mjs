// 犯過的錯：一筆一個檔（docs/agents/mistakes/），一個標題行加三個欄位。什麼時候寫、怎麼寫見 docs/agents/mistakes.md。
// 一般的修正不寫紀錄：「修之前會紅」的測試就是紀錄。這裡只檢查有寫的那些。
// 守門：packages/markdown/src/test/guards/mistakes.guard.test.ts；「修之前要紅」：scripts/mistakesRed.mjs（CI）。
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { OWNER_CONSENT_LINK } from "./ratchetLib.mjs";

export const ENTRY_DIR = "docs/agents/mistakes";
export const ARCHIVE_DIR = "docs/archive/mistakes";
export const HOWTO_FILE = "docs/agents/mistakes.md";

/** 只有這四種情況要寫紀錄；寫在「發生了什麼」開頭的〔〕裡。 */
export const CASES = ["擁有者先發現", "資料遺失或外洩", "對擁有者說錯", "同一種錯第二次"];
export const SECOND_TIME = "同一種錯第二次";

/** 種類：按「修正改了什麼」分。清單只在這裡；mistakes.md 的表由守門核對要一致。 */
export const KINDS = ["少處理一種情況", "兩邊接不起來", "先後順序不對", "規則或算法錯了", "資料還沒準備好就拿來用", "測試或檢查不對或沒量到", "沒查證就做或就說"];

/** 沒有測試名稱的整支腳本（CI 直接跑的 `.mjs`，例如 e2e/browser-app/*.mjs）在「現在靠什麼擋」裡寫成 `測試：<路徑> › 整支腳本`。 */
export const SCRIPT_TEST_NAME = "整支腳本";
export const FIELDS = ["發生了什麼", "種類", "現在靠什麼擋"];
export const HEADING_RE = /^### (\d{4}-\d{2}-\d{2})(?:\s|　)/;
export const ENTRY_FILE_RE = /^(\d{4}-\d{2}-\d{2})-([0-9a-f]{8})\.md$/;

/** 標題文字（不含「### 」）→ `YYYY-MM-DD-<sha1 前 8 碼>.md`；同一天兩個 PR 不會撞名。 */
export function entryFileName(heading) {
  const date = /^(\d{4}-\d{2}-\d{2})/.exec(heading)?.[1];
  if (!date) throw new Error(`標題要以 YYYY-MM-DD 開頭：${heading}`);
  return `${date}-${createHash("sha1").update(heading).digest("hex").slice(0, 8)}.md`;
}

export function entryTemplate(heading) {
  return `### ${heading}\n${FIELDS.map((f) => `- **${f}**：`).join("\n")}\n`;
}

// 名稱裡有反引號的測試用兩個反引號包住：``測試：路徑 › 名稱``。
const TEST_SPAN = /``測試：([^`›]+?) › (.+?)``|`測試：([^`›]+?) › ([^`]+)`/g;
const CASE_SPAN = /〔([^〔〕：]+)(?:：([^〔〕]*))?〕/g;
const EXEMPT_SPAN = /〔修正前紅不適用：([^〕]*)〕/;
const NOT_YET = /^還沒有(?:[：:，,]\s*(.*))?$/;

export const testId = (t) => `${t.file} › ${t.name}`;

const OLD_FORMAT = `這是舊格式（或多了別的行）。紀錄現在是一個標題行加「${FIELDS.join("」「")}」三行，舊的紀錄在 ${ARCHIVE_DIR}/。` +
  `這件事如果是這四種情況之一（${CASES.join("、")}），用 npm run mistakes -- --new "<標題>" 改寫成三欄；不是就刪掉這個檔（修正附的測試就是紀錄）`;

/** 一個紀錄檔 → { key, heading, happened, kind, guard, cases, earlier, tests, notYet, exempt }。格式不對的欄位是空字串。 */
export function parseEntryFile(fileName, text) {
  const lines = text.split("\n").map((l) => l.trimEnd()).filter((l) => l !== "");
  const heading = HEADING_RE.test(lines[0] ?? "") ? lines[0].slice(4) : null;
  const shaped = lines.length === 1 + FIELDS.length && FIELDS.every((f, i) => lines[i + 1].startsWith(`- **${f}**：`));
  const [happened, kind, guard] = FIELDS.map((f, i) => (shaped ? lines[i + 1].slice(`- **${f}**：`.length).trim() : ""));
  const marks = [...happened.matchAll(CASE_SPAN)].map((m) => ({ name: m[1].trim(), arg: (m[2] ?? "").trim() }));
  return {
    key: fileName, heading, shaped, happened, kind, guard,
    cases: marks.map((m) => m.name),
    earlier: marks.find((m) => m.name === SECOND_TIME)?.arg ?? "",
    tests: [...guard.matchAll(TEST_SPAN)].map((m) => ({ file: (m[1] ?? m[3]).trim(), name: (m[2] ?? m[4]).trim() })),
    notYet: NOT_YET.exec(guard)?.[1]?.trim() ?? null,
    exempt: EXEMPT_SPAN.exec(guard)?.[1].trim() ?? null,
  };
}

/** 檢查一個檔名與內容，回傳問題清單（空＝沒問題）。`exists(repo 相對路徑)` 用來核對「第二次」指的那一筆。 */
export function entryProblems(fileName, text, { exists }) {
  const e = parseEntryFile(fileName, text);
  const problems = [];
  const say = (m) => problems.push(`${fileName}：${m}`);
  if (!ENTRY_FILE_RE.test(fileName)) say("檔名要是 YYYY-MM-DD-<8 碼>.md");
  else if (e.heading === null) say("第一行要是「### YYYY-MM-DD　標題」");
  else if (entryFileName(e.heading) !== fileName) say(`檔名與標題不符，應為 ${entryFileName(e.heading)}`);
  if (!e.shaped) { say(OLD_FORMAT); return problems; }

  const known = e.cases.filter((c) => CASES.includes(c));
  if (!known.length || known.length !== e.cases.length) say(`「發生了什麼」要用〔〕標出是哪一種情況，只能是 ${CASES.join("、")}；都不是就不用寫紀錄`);
  if (!e.happened.replace(CASE_SPAN, "").split("證據：")[0].trim()) say("「發生了什麼」要寫一句發生的事");
  if (!/證據：\s*\S/.test(e.happened)) say("「發生了什麼」要附「證據：<PR、commit、留言或測試的連結>」");
  if (!KINDS.includes(e.kind)) say(`「種類」只能是 ${KINDS.join("、")}，不是「${e.kind}」`);

  const notYet = NOT_YET.test(e.guard);
  if (notYet && !e.notYet) say("「還沒有」後面要寫原因：「還沒有：<原因>」");
  if (notYet === e.tests.length > 0) say("「現在靠什麼擋」寫「`測試：<路徑> › <describe > it>`」，或「還沒有：<原因>」，二選一");
  if (e.exempt !== null && !OWNER_CONSENT_LINK.test(e.exempt)) say("「修正前紅不適用」要在同一個〔〕裡附擁有者同意的留言連結（https://github.com/oandy-rgb/Onden/issues/<n>#issuecomment-<id> 之類）");

  if (e.cases.includes(SECOND_TIME)) {
    const inRecords = [ENTRY_DIR, ARCHIVE_DIR].some((d) => e.earlier.startsWith(`${d}/`) && ENTRY_FILE_RE.test(e.earlier.slice(d.length + 1)));
    if (!inRecords || e.earlier === `${ENTRY_DIR}/${fileName}` || !exists(e.earlier)) say(`〔${SECOND_TIME}：<前一筆的檔案>〕要指名一個存在的前一筆（${ENTRY_DIR}/ 或 ${ARCHIVE_DIR}/ 裡的檔案）`);
    if (!e.tests.length) say("同一種錯第二次一定要做出自動檢查，不能寫「還沒有」：多一句規則不夠");
  }
  return problems;
}

const entryNames = (root) => {
  const dir = path.join(root, ENTRY_DIR);
  return fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => !f.startsWith(".")).sort() : [];
};

/** docs/agents/mistakes/ 的每個檔（檔名排序）。 */
export function readEntries(root) {
  return entryNames(root).map((f) => parseEntryFile(f, fs.readFileSync(path.join(root, ENTRY_DIR, f), "utf8")));
}

/** 整個 repo 的格式檢查：說明檔不列紀錄、每個紀錄檔符合規則。 */
export function mistakesProblems(root) {
  const problems = [];
  const howto = path.join(root, HOWTO_FILE);
  // 範本在程式碼區塊裡，不算紀錄
  if (fs.existsSync(howto) && /^### \d{4}-/m.test(fs.readFileSync(howto, "utf8").replace(/^```[\s\S]*?^```/gm, ""))) {
    problems.push(`${HOWTO_FILE}：不得列紀錄（「### YYYY-」開頭的段落）；用 npm run mistakes -- --new "<標題>" 寫成 ${ENTRY_DIR}/ 裡的新檔`);
  }
  const exists = (p) => fs.existsSync(path.join(root, p));
  for (const f of entryNames(root)) problems.push(...entryProblems(f, fs.readFileSync(path.join(root, ENTRY_DIR, f), "utf8"), { exists }));
  return problems;
}

/** 紀錄引用的測試：`resolve(file, name)` 回傳 `{ ok: true }` 或 `{ ok: false, why }`（存在、沒被跳過、CI 跑得到）。 */
export function citedTestProblems(entries, resolve) {
  return entries.flatMap((e) => e.tests.flatMap((t) => {
    const r = resolve(t.file, t.name);
    return r.ok ? [] : [`${e.key}：引用的測試有問題 — ${testId(t)}：${r.why}`];
  }));
}
