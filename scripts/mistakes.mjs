#!/usr/bin/env node
// 犯過的錯（docs/agents/mistakes/，一筆一檔）。
//   npm run mistakes                        新的在前，印出日期、標題、路徑，最後是每一種有幾筆
//   npm run mistakes -- --new "<標題>"      寫一個新檔（標題不含日期時自動加今天）
// 不產生要提交的索引：索引會把「大家都改同一個檔」帶回來。
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ARCHIVE_DIR, CASES, ENTRY_DIR, KINDS, entryFileName, entryTemplate, readEntries } from "./mistakesLib.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);

function today() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

const newAt = args.indexOf("--new");
if (newAt >= 0) {
  let heading = (args[newAt + 1] ?? "").trim();
  if (!heading) { console.error('用法：npm run mistakes -- --new "<標題>"'); process.exit(1); }
  if (!/^\d{4}-\d{2}-\d{2}/.test(heading)) heading = `${today()}　${heading}`;
  const file = path.join(root, ENTRY_DIR, entryFileName(heading));
  if (fs.existsSync(file)) { console.error(`已存在：${path.relative(root, file)}`); process.exit(1); }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, entryTemplate(heading));
  console.log(path.relative(root, file));
  console.log(`情況（寫在「發生了什麼」開頭的〔〕裡）：${CASES.join("、")}\n種類（擇一）：${KINDS.join("、")}`);
} else {
  const entries = readEntries(root).reverse(); // 檔名以日期開頭
  for (const e of entries) console.log(`${e.heading ?? "（第一行不是標題）"}\n    ${ENTRY_DIR}/${e.key}`);
  console.log(`\n${entries.length} 筆（更早的在 ${ARCHIVE_DIR}/）`);
  for (const k of KINDS) console.log(`  ${entries.filter((e) => e.kind === k).length}  ${k}`);
}
