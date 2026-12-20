// vitest 的 reporter：數「裸的 `it.fails`」，超過 scripts/bare-it-fails-baseline.json 列的個數就讓這輪失敗。
//
// 用 vitest 跑完的任務資訊（task.fails）計數，不掃原始碼文字，所以 `const known = flag ? it : it.fails` 這類
// 寫法也算數。裸的 `it.fails` 對任何失敗都算通過；該用 itFailsBecause（scripts/lib/expectedFailure.mjs），它要求
// 失敗訊息符合指名的原因。基準是 { 檔案: 個數 }，只准減少（npm run ratchet:check 對 origin/main 比）；目標是空物件。
// 只看「多了」：用 -t 或單檔跑時看到的比較少，不算錯。
import { readFileSync } from "node:fs";
import { relative } from "node:path";
import { fileURLToPath } from "node:url";

export const BASELINE_FILE = fileURLToPath(new URL("../bare-it-fails-baseline.json", import.meta.url));
const REPO_ROOT = fileURLToPath(new URL("../../", import.meta.url));

/** @param {ReadonlyArray<any>} testModules @param {Record<string, number>} baseline @returns {string[]} 一個問題一行 */
export function bareItFailsProblems(testModules, baseline) {
  const counted = new Map();
  for (const module of testModules) {
    const file = relative(REPO_ROOT, module.moduleId).split("\\").join("/");
    for (const test of module.children.allTests()) {
      if (test.task?.fails === true) counted.set(file, (counted.get(file) ?? 0) + 1);
    }
  }
  const problems = [];
  for (const [file, n] of [...counted].sort(([a], [b]) => a.localeCompare(b))) {
    const listed = baseline[file] ?? 0;
    if (n > listed) problems.push(`${file}：${n} 個裸的 it.fails（基準 ${listed}）。改用 itFailsBecause(/失敗訊息/)(名稱, fn)（scripts/lib/expectedFailure.mjs），它要求失敗的原因符合。`);
  }
  return problems;
}

const REGISTERS = /reporters:\s*\[[^\]]*new BareItFailsReporter\(\)/;

/**
 * 計數只在接上它的 vitest 設定裡有效：沒接上的設定寫裸的 `it.fails` 照樣會綠。每份設定要自己在 `reporters` 登記
 * BareItFailsReporter，或從同一資料夾的設定 `import base from "./…"` 並展開 `...base.test`（且不自己另設 `reporters`），
 * 而那份設定也算有接上。看原始碼文字，不載入設定：astro 的設定要 astro 的 Vite 外掛才載得起來。
 * @param {Record<string, string>} configs { "packages/x/vitest.config.ts": 原始碼 }
 * @returns {string[]} 沒接上的設定路徑（排序）
 */
export function unwiredVitestConfigs(configs) {
  const wired = new Set(Object.keys(configs).filter((path) => REGISTERS.test(configs[path])));
  for (let grew = true; grew;) {
    grew = false;
    for (const [path, text] of Object.entries(configs)) {
      if (wired.has(path) || /reporters:/.test(text)) continue;
      const dir = path.slice(0, path.lastIndexOf("/") + 1);
      for (const [, name, file] of text.matchAll(/import\s+(\w+)\s+from\s+["']\.\/([\w.-]+?)(?:\.(?:ts|js|mjs))?["']/g)) {
        const base = Object.keys(configs).find((p) => p === `${dir}${file}.ts` || p === `${dir}${file}.mjs` || p === `${dir}${file}.js`);
        if (base && wired.has(base) && text.includes(`...${name}.test`)) { wired.add(path); grew = true; break; }
      }
    }
  }
  return Object.keys(configs).filter((path) => !wired.has(path)).sort();
}

export class BareItFailsReporter {
  onInit() { this.baseline = readBaseline(); }

  onTestRunEnd(testModules) {
    const problems = bareItFailsProblems(testModules, this.baseline ?? readBaseline());
    if (problems.length === 0) return;
    console.error("\n[tests] FAILED: 裸的 it.fails 對任何失敗都算通過，名稱說的原因可能根本沒被測到。");
    for (const p of problems) console.error(`  - ${p}`);
    process.exitCode = 1;
  }
}

function readBaseline() {
  try { return JSON.parse(readFileSync(BASELINE_FILE, "utf8")); } catch { return {}; }
}
