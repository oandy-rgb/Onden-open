#!/usr/bin/env node
// 犯過的錯（docs/agents/mistakes/，一筆一檔）。
//   npm run mistakes                        新的在前，印出日期、標題、路徑
//   npm run mistakes -- --new "<標題>"      依範本寫一個新檔（標題不含日期時自動加今天）
//   node scripts/mistakes.mjs --from-conflict <檔>
//                                           舊分支的 mistakes.md 衝突時：把檔裡（含衝突兩側）的每一筆寫成新檔，
//                                           再把 mistakes.md 還原成 origin/main 的版本
// 不產生要提交的索引：索引會把「大家都改同一個檔」帶回來。
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import { ENTRY_DIR, HEADING_RE, entryFileName, entryHeading, entryTemplate } from "./mistakesLib.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const dir = path.join(root, ENTRY_DIR);
const args = process.argv.slice(2);

function today() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

const fromAt = args.indexOf("--from-conflict");
const newAt = args.indexOf("--new");
if (fromAt >= 0) {
  const target = args[fromAt + 1];
  if (!target) { console.error("用法：node scripts/mistakes.mjs --from-conflict docs/agents/mistakes.md"); process.exit(1); }
  const entries = []; let cur = null;
  for (const line of fs.readFileSync(path.resolve(target), "utf8").split("\n")) {
    if (HEADING_RE.test(line)) { cur = [line]; entries.push(cur); }
    else if (/^(<{7}|={7}|>{7})/.test(line)) cur = null;
    else if (cur) cur.push(line);
  }
  fs.mkdirSync(dir, { recursive: true });
  for (const e of entries) {
    while (e.length && e[e.length - 1].trim() === "") e.pop();
    const file = path.join(dir, entryFileName(e[0].slice(4).trimEnd()));
    if (fs.existsSync(file)) continue; // main 上已經有的（已被搬過）不重寫
    fs.writeFileSync(file, `${e.join("\n")}\n`);
    console.log(path.relative(root, file));
  }
  fs.writeFileSync(path.resolve(target), execFileSync("git", ["show", `origin/main:${ENTRY_DIR}.md`], { cwd: root, encoding: "utf8" }));
  console.log(`${target} 已還原成 origin/main 的版本；請 git add 後繼續合併`);
} else if (newAt >= 0) {
  let heading = (args[newAt + 1] ?? "").trim();
  if (!heading) { console.error('用法：npm run mistakes -- --new "<標題>"'); process.exit(1); }
  if (!/^\d{4}-\d{2}-\d{2}/.test(heading)) heading = `${today()}　${heading}`;
  const file = path.join(dir, entryFileName(heading));
  if (fs.existsSync(file)) { console.error(`已存在：${path.relative(root, file)}`); process.exit(1); }
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(file, entryTemplate(heading));
  console.log(path.relative(root, file));
} else {
  const rows = fs.readdirSync(dir).filter((f) => f.endsWith(".md")).map((f) => {
    const heading = entryHeading(fs.readFileSync(path.join(dir, f), "utf8")) ?? "（第一行不是標題）";
    return { f, heading };
  }).sort((a, b) => b.f.localeCompare(a.f));
  for (const r of rows) console.log(`${r.heading}\n    ${ENTRY_DIR}/${r.f}`);
}
