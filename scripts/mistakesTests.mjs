// 錯誤紀錄引用的測試是不是真的存在、沒被跳過、CI 跑得到。
// 「CI 跑得到」重用 scripts/ciReachLib.mjs 的 ownership（和 ciReach 守門同一份判斷，不另寫一套）；
// 測試清單來自 vitest 的收集與 Playwright `--list`，不讀原始碼文字。
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { ownership, trackedFiles } from "./ciReachLib.mjs";
import { SCRIPT_TEST_NAME } from "./mistakesLib.mjs";

// 收集不連資料庫，但後端測試用 `isTestDb` 之類的閘門在載入時決定 skipIf；給一個名稱合格、沒有人在聽的網址，閘門才是開的。
const COLLECT_ENV = { ...process.env, DATABASE_URL: "postgresql://collect@127.0.0.1:1/onden_collect_test", ONDEN_TESTS_WITHOUT_DATABASE: "1" };
const here = dirname(fileURLToPath(import.meta.url)); // URL.pathname 在有中文的路徑上會是編碼過的

const pkgDir = (file) => (/^packages\/[^/]+/.exec(file)?.[0]) ?? ".";

/** vitest：同一個 config 的檔案一起收集。回傳 Map<檔案, Map<名稱, mode>>。 */
function collectVitest(root, config, files) {
  const dir = pkgDir(config);
  const tmp = mkdtempSync(join(tmpdir(), "mistakes-collect-"));
  try {
    const out = join(tmp, "tests.json");
    execFileSync("node", [join(here, "lib/collectVitestTests.mjs"), out, relative(dir, config), ...files.map((f) => relative(dir, f))], { cwd: join(root, dir), stdio: ["ignore", "ignore", "pipe"], env: COLLECT_ENV });
    const result = new Map();
    for (const row of JSON.parse(readFileSync(out, "utf8"))) {
      const f = join(dir, row.file).split("\\").join("/");
      if (!result.has(f)) result.set(f, new Map());
      result.get(f).set(row.name, row.mode);
    }
    return result;
  } finally { rmSync(tmp, { recursive: true, force: true }); }
}

/** Playwright：`--list --reporter=json`；標題層級（describe 與 test）用 " > " 接起來。用最近的本地 playwright（全域的版本會和 e2e 資料夾裡的衝突）。 */
function collectPlaywright(root, config, files) {
  const dir = pkgDir(config);
  const local = [join(dir, "e2e/node_modules/.bin/playwright"), join(dir, "node_modules/.bin/playwright"), "node_modules/.bin/playwright"].find((p) => existsSync(join(root, p)));
  const [cmd, pre] = local ? [resolve(root, local), []] : ["npx", ["playwright"]];
  const text = execFileSync(cmd, [...pre, "test", "--list", "--reporter=json", "--config", relative(dir, config), ...files.map((f) => relative(dir, f))], { cwd: join(root, dir), encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], maxBuffer: 64 * 1024 * 1024 });
  const json = JSON.parse(text);
  const result = new Map();
  const walk = (suite, titles) => {
    for (const spec of suite.specs ?? []) {
      const f = relative(root, join(json.config.rootDir, spec.file)).split("\\").join("/");
      if (!result.has(f)) result.set(f, new Map());
      const skipped = (spec.tests ?? []).every((t) => t.expectedStatus === "skipped");
      result.get(f).set([...titles, spec.title].join(" > "), skipped ? "skip" : "run");
    }
    for (const child of suite.suites ?? []) walk(child, [...titles, child.title]);
  };
  for (const fileSuite of json.suites ?? []) walk(fileSuite, []); // 最上層是檔案，標題不算
  return result;
}

/**
 * 解析器：`resolver(root)` 回傳 `resolve(file, name)`，用 `prepare(refs)` 先把用到的檔案收集好（同一個 config 一次）。
 * `ownershipOf` 與 `collectors` 可以換掉，給測試的小型 repository 用。
 */
export function makeResolver(root, { ownershipOf = ownership, collectors = { vitest: collectVitest, playwright: collectPlaywright } } = {}) {
  const tracked = new Set(trackedFiles(root));
  const { r, owned } = ownershipOf(root);
  const tests = new Map(); // 檔案 → Map<名稱, mode>（腳本檔是 { SCRIPT_TEST_NAME → run }）
  const problems = new Map(); // 檔案 → 為什麼不能用
  return {
    prepare(files) {
      const byConfig = new Map();
      for (const f of new Set(files)) {
        if (!tracked.has(f) || !existsSync(join(root, f))) { problems.set(f, "檔案不存在（或沒被 git 追蹤）"); continue; }
        const by = owned.get(f) ?? [];
        const runner = by.find((b) => b.ran);
        if (!runner && !r.files.has(f)) { problems.set(f, by.length ? `只在 ${by.map((b) => b.id).join("、")} 裡，沒有任何 CI 工作會跑它` : "沒有任何 CI 工作會跑這個檔案（ciReach 的判斷）"); continue; }
        if (!runner) { tests.set(f, new Map([[SCRIPT_TEST_NAME, "run"]])); continue; }
        const key = `${runner.kind}\0${runner.id}`;
        byConfig.set(key, [...(byConfig.get(key) ?? []), f]);
      }
      for (const [key, files2] of byConfig) {
        const [kind, config] = key.split("\0");
        try { for (const [f, m] of collectors[kind](root, config, files2)) tests.set(f, m); }
        catch (e) { for (const f of files2) problems.set(f, `測試清單收集失敗（${kind} ${config}）：${String(e.message).split("\n")[0]}`); }
        for (const f of files2) if (!tests.has(f) && !problems.has(f)) tests.set(f, new Map());
      }
    },
    /** 這個檔案由誰跑：{ kind: "vitest" | "playwright", id: config } 或 { kind: "script" }；CI 不跑就是 null。 */
    locate(file) {
      const runner = (owned.get(file) ?? []).find((b) => b.ran);
      return runner ? { kind: runner.kind, id: runner.id } : r.files.has(file) ? { kind: "script" } : null;
    },
    resolve(file, name) {
      if (problems.has(file)) return { ok: false, why: problems.get(file) };
      const list = tests.get(file);
      if (!list) return { ok: false, why: "沒有先收集這個檔案" };
      if (!list.has(name)) return { ok: false, why: `檔案裡沒有叫這個名字的測試（名稱要是 describe > it 的全名${list.size ? `；這個檔有 ${list.size} 則` : ""}）` };
      const mode = list.get(name);
      if (mode !== "run") return { ok: false, why: `這則測試被 ${mode === "todo" ? "todo" : "skip"} 了，不會執行` };
      return { ok: true };
    },
  };
}
