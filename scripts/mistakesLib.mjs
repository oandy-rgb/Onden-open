// 犯過的錯：每一筆一個檔（docs/agents/mistakes/），避免所有 PR 都改同一個檔。規則與範本見 docs/agents/mistakes.md。
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export const ENTRY_DIR = "docs/agents/mistakes";
export const HOWTO_FILE = "docs/agents/mistakes.md";
// 範本列出七欄；守門只要求每一筆都有「類別」與「機制」（早期的紀錄沒有其餘欄位，內容原樣搬來、不改寫）。
export const TEMPLATE_FIELDS = ["發生了什麼", "證據", "發現者", "為什麼沒擋到", "類別", "機制", "還沒擋住的"];
export const REQUIRED_FIELDS = ["類別", "機制"];
export const HEADING_RE = /^### (\d{4}-\d{2}-\d{2})(?:\s|　)/;

/** 標題文字（不含「### 」）→ `YYYY-MM-DD-<sha1 前 8 碼>.md`；同一天兩個 PR 不會撞名。 */
export function entryFileName(heading) {
  const date = /^(\d{4}-\d{2}-\d{2})/.exec(heading)?.[1];
  if (!date) throw new Error(`標題要以 YYYY-MM-DD 開頭：${heading}`);
  return `${date}-${createHash("sha1").update(heading).digest("hex").slice(0, 8)}.md`;
}

export const ENTRY_FILE_RE = /^(\d{4}-\d{2}-\d{2})-([0-9a-f]{8})\.md$/;

/** 檔案內容 → 標題文字；第一行必須是 `### YYYY-MM-DD …`。 */
export function entryHeading(text) {
  const first = text.split("\n", 1)[0];
  return HEADING_RE.test(first) ? first.slice(4).trimEnd() : null;
}

export function missingFields(text) {
  return REQUIRED_FIELDS.filter((f) => !text.includes(`**${f}**`));
}

export function entryTemplate(heading) {
  return `### ${heading}\n${TEMPLATE_FIELDS.map((f) => `- **${f}**：`).join("\n")}\n`;
}

/** 檢查一個檔名與內容，回傳問題清單（空＝沒問題）。 */
export function entryProblems(fileName, text) {
  const problems = [];
  const heading = entryHeading(text);
  if (!ENTRY_FILE_RE.test(fileName)) problems.push(`${fileName}：檔名要是 YYYY-MM-DD-<8 碼>.md`);
  else if (heading === null) problems.push(`${fileName}：第一行要是「### YYYY-MM-DD　標題」`);
  else if (entryFileName(heading) !== fileName) problems.push(`${fileName}：檔名與標題不符，應為 ${entryFileName(heading)}`);
  const missing = missingFields(text);
  if (missing.length) problems.push(`${fileName}：缺少欄位 ${missing.map((f) => `「${f}」`).join("、")}`);
  return problems;
}

/** 整個 repo 的檢查：說明檔不列紀錄、每個紀錄檔符合規則。 */
export function mistakesProblems(root) {
  const problems = [];
  const howto = path.join(root, HOWTO_FILE);
  if (fs.existsSync(howto) && /^### \d{4}-/m.test(fs.readFileSync(howto, "utf8"))) {
    problems.push(`${HOWTO_FILE}：不得列紀錄（「### YYYY-」開頭的段落）；用 npm run mistakes -- --new "<標題>" 寫成 ${ENTRY_DIR}/ 裡的新檔`);
  }
  const dir = path.join(root, ENTRY_DIR);
  for (const f of fs.existsSync(dir) ? fs.readdirSync(dir) : []) {
    problems.push(...entryProblems(f, fs.readFileSync(path.join(dir, f), "utf8")));
  }
  return problems;
}
