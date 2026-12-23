// 子行程：在一個套件資料夾裡，用 vitest 自己的收集（不執行測試）列出指定檔案的測試全名與狀態，寫成 JSON。
//   node scripts/lib/collectVitestTests.mjs <輸出 json 路徑> <config 檔名> <測試檔（相對套件資料夾）…>
// 輸出：[{ file（相對套件資料夾）, name（describe > it）, mode: "run" | "skip" | "todo" }]。呼叫者：scripts/mistakesTests.mjs。
// 全域設定（資料庫重建）與報告器關掉：這裡只讀測試清單，不連資料庫。
import { writeFileSync } from "node:fs";
import { relative } from "node:path";
import { createVitest } from "vitest/node";

const [out, config, ...files] = process.argv.slice(2);
const v = await createVitest("test", { watch: false, config, reporters: [], globalSetup: [] });
try {
  const res = await v.collect(files);
  const rows = [];
  for (const m of res.testModules) for (const t of m.children.allTests()) rows.push({ file: relative(process.cwd(), m.moduleId).split("\\").join("/"), name: t.fullName, mode: t.options.mode });
  writeFileSync(out, JSON.stringify(rows));
} finally {
  await v.close();
}
