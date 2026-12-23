// 修正要先證明「修之前會紅」。CI 工作 `Repeat changed tests` 的一個步驟跑它（.github/workflows/ci.yml）：
//   node scripts/mistakesRed.mjs [--base <ref>]      預設：git merge-base HEAD origin/main
// 這次 diff 在 docs/agents/mistakes/ 新增的每一筆：格式要對；它引用的每個測試，取 merge-base 的產品程式，疊上這次 diff 的
// 測試檔與測試輔助（src/test/**、e2e/**、*.test.*、*.spec.*），只跑那個測試；至少一個要因為**斷言失敗**而紅
// （載入、型別、語法錯誤不算）。
// 端對端（Playwright、整支腳本）和要真 Postgres 的測試在這裡跑不了：只引用它們就判不通過。真的證明不了時，在那一行寫
// 〔修正前紅不適用：理由 <擁有者同意的留言連結>〕（和 ratchet-override 一樣：機器只看有沒有連結，審查員要點開核對）。
// 只管有寫紀錄的修正；一般的修正有沒有附「修之前會紅」的測試，由審查員看。
import { execFileSync, spawnSync } from "node:child_process";
import { appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { resolveBase } from "./ratchetLib.mjs";
import { ENTRY_DIR, entryProblems, parseEntryFile, testId } from "./mistakesLib.mjs";

/** 疊在 merge-base 產品程式上的檔案：測試與測試輔助。 */
export const TEST_SIDE = /(^|\/)(src\/test|e2e)\/|\.(test|spec)\.[cm]?[jt]sx?$/;

const git = (cwd, args) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 64 * 1024 * 1024 });

/** vitest -t 比對的是 describe 與 it 用空白接起來的名字；整串錨定、跳脫特殊字元。 */
export const namePattern = (name) => `^${name.split(" > ").map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join(" ")}$`;

/** vitest JSON 報告裡這則測試的結果：passed | assertion | other | missing。 */
export function outcomeOf(report, name) {
  const want = name.split(" > ").join(" ");
  const results = report.testResults ?? [];
  for (const file of results) for (const t of file.assertionResults ?? []) {
    if ((t.fullName ?? "").trim() !== want) continue;
    if (t.status === "passed") return "passed";
    if (t.status === "failed") return (t.failureMessages ?? []).some((m) => /^AssertionError\b/m.test(m)) ? "assertion" : "other";
    return "other";
  }
  // 整個檔案載入就失敗（import、語法、型別）：沒有任何一則測試的結果
  return results.some((f) => f.status === "failed") ? "other" : "missing";
}

/** 一筆新紀錄的判斷：{ status: "ok" | "red" | "exempt" | "none", message, detail[] }。 */
export function judge(entry, outcomes) {
  if (entry.exempt !== null) return { status: "exempt", message: `修正前紅不適用（審查員要點開連結核對是擁有者說的）：${entry.exempt}`, detail: [] };
  if (!entry.tests.length) return { status: "none", message: `沒有引用測試：${entry.guard}`, detail: [] };
  const detail = entry.tests.map((t) => `${testId(t)} → ${outcomes.get(testId(t))}`);
  const vals = entry.tests.map((t) => outcomes.get(testId(t)));
  if (vals.includes("assertion")) return { status: "ok", message: "修之前這個測試因為斷言失敗而紅，擋得住這個錯", detail };
  if (vals.every((v) => v === "deferred")) return { status: "red", message: "引用的都是端對端測試，這裡跑不了；另外引用一個 vitest 測試，或寫〔修正前紅不適用：理由 <擁有者同意的留言連結>〕", detail };
  if (vals.includes("passed")) return { status: "red", message: "這個測試在修之前也會過，擋不住這個錯", detail };
  return { status: "red", message: "這個測試在修之前不是因為斷言失敗而紅（載入、型別、被略過例如要真 Postgres，或找不到），不能證明它擋得住這個錯", detail };
}

/**
 * 借現成的 node_modules：一個套件一個連結。npm workspaces 的連結（指回 repo 裡的套件）改指到 worktree 裡的那一份，
 * 不然跨套件的 import 讀到的是修好的程式，「修之前」就不是修之前了。
 */
function linkModules(root, tree, rel) {
  const from = join(root, rel);
  if (!existsSync(from) || existsSync(join(tree, rel)) || !existsSync(dirname(join(tree, rel)))) return;
  const repo = realpathSync(root);
  const each = (dir) => {
    mkdirSync(join(tree, dir), { recursive: true });
    for (const name of readdirSync(join(root, dir))) {
      if (name.startsWith("@")) { each(`${dir}/${name}`); continue; }
      const real = existsSync(join(root, dir, name)) ? realpathSync(join(root, dir, name)) : null;
      if (real === null) continue;
      const inside = relative(repo, real).split("\\").join("/");
      const workspace = !inside.startsWith("..") && !inside.split("/").includes("node_modules");
      symlinkSync(workspace ? join(tree, inside) : join(root, dir, name), join(tree, dir, name));
    }
  };
  each(rel);
}

/** merge-base 的產品程式 + 這次 diff 的測試側檔案，放在一個暫時的 worktree；node_modules 用連結借現成的。 */
export function makeBaseWorktree(root, base) {
  const dir = mkdtempSync(join(tmpdir(), "mistakes-red-"));
  git(root, ["worktree", "add", "--detach", "-f", join(dir, "tree"), base]);
  const tree = join(dir, "tree");
  const changed = git(root, ["diff", "--name-only", "--diff-filter=AMR", base, "HEAD"]).split("\n").filter(Boolean);
  const untracked = git(root, ["ls-files", "-o", "--exclude-standard"]).split("\n").filter(Boolean);
  for (const f of new Set([...changed, ...untracked])) {
    if (!TEST_SIDE.test(f) || !existsSync(join(root, f))) continue;
    mkdirSync(dirname(join(tree, f)), { recursive: true });
    cpSync(join(root, f), join(tree, f));
  }
  linkModules(root, tree, "node_modules");
  if (existsSync(join(root, "packages"))) for (const p of readdirSync(join(root, "packages"))) linkModules(root, tree, `packages/${p}/node_modules`);
  return { tree, cleanup: () => { try { git(root, ["worktree", "remove", "--force", tree]); } catch { /* 暫存資料夾下面整個刪掉 */ } rmSync(dir, { recursive: true, force: true }); } };
}

/** 在 worktree 裡只跑一則 vitest 測試；回傳 outcomeOf 的結果。 */
export function runOne(tree, { file, name, dir, config }) {
  const out = join(dirname(tree), `out-${Math.random().toString(36).slice(2)}.json`);
  const args = ["vitest", "run", relative(dir, file), "-t", namePattern(name), "--reporter=json", `--outputFile=${out}`];
  if (config) args.push("--config", config);
  spawnSync("npx", args, { cwd: join(tree, dir), stdio: ["ignore", "ignore", "ignore"], env: { ...process.env, ONDEN_TESTS_WITHOUT_DATABASE: process.env.DATABASE_URL ? "" : "1" }, timeout: 10 * 60_000 });
  if (!existsSync(out)) return "other";
  return outcomeOf(JSON.parse(readFileSync(out, "utf8")), name);
}

const pkgDir = (file) => (/^packages\/[^/]+/.exec(file)?.[0]) ?? ".";

/** 這次 diff 新增的紀錄檔名（merge-base 沒有的）。 */
export function newEntryNames(root, base) {
  const before = new Set(git(root, ["ls-tree", "--name-only", base, `${ENTRY_DIR}/`]).split("\n").map((p) => p.slice(ENTRY_DIR.length + 1)));
  const dir = join(root, ENTRY_DIR);
  return (existsSync(dir) ? readdirSync(dir) : []).filter((f) => !f.startsWith(".") && !before.has(f)).sort();
}

/**
 * 主流程（可測）：`locate(file)` → { kind, id }（誰跑這個檔），`run` 預設 runOne。
 * 回傳 { results: [{ entry, verdict }], failed }。
 */
export function proveRed(root, { base, locate, run = runOne }) {
  const exists = (p) => existsSync(join(root, p));
  const entries = newEntryNames(root, base).map((name) => {
    const text = readFileSync(join(root, ENTRY_DIR, name), "utf8");
    return { entry: parseEntryFile(name, text), problems: entryProblems(name, text, { exists }) };
  });
  const needsTree = entries.some(({ entry, problems }) => !problems.length && entry.exempt === null && entry.tests.some((x) => locate(x.file)?.kind === "vitest"));
  const wt = needsTree ? makeBaseWorktree(root, base) : null;
  const results = [];
  try {
    for (const { entry, problems } of entries) {
      if (problems.length) { results.push({ entry, verdict: { status: "red", message: "格式不對，沒辦法判斷", detail: problems } }); continue; }
      const outcomes = new Map();
      if (entry.exempt === null) for (const t of entry.tests) {
        const where = locate(t.file);
        if (where?.kind === "vitest") outcomes.set(testId(t), run(wt.tree, { file: t.file, name: t.name, dir: pkgDir(t.file), config: relative(pkgDir(t.file), where.id) }));
        else outcomes.set(testId(t), where ? "deferred" : "missing");
      }
      results.push({ entry, verdict: judge(entry, outcomes) });
    }
  } finally { wt?.cleanup(); }
  return { results, failed: results.some((r) => r.verdict.status === "red") };
}

export function summary({ results }) {
  const lines = ["### 新的錯誤紀錄：引用的測試在修之前會不會紅", ""];
  if (!results.length) lines.push("這次沒有新增錯誤紀錄。一般修正有沒有附「修之前會紅」的測試，這一步不看，由審查員看。");
  const mark = { ok: "通過", red: "不通過", exempt: "豁免", none: "不適用" };
  for (const { entry, verdict } of results) lines.push(`- ${mark[verdict.status]}：${entry.key} — ${verdict.message}`, ...verdict.detail.map((d) => `  - ${d}`));
  return lines.join("\n");
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const root = join(dirname(fileURLToPath(import.meta.url)), "..");
  const i = process.argv.indexOf("--base");
  const resolved = i >= 0 ? { base: process.argv[i + 1] } : resolveBase(root);
  if (resolved.fail) { console.error(resolved.fail); process.exit(1); }
  // 找出誰跑哪個測試要收集整個 repo 的測試清單，很慢：有東西要查才做
  const { makeResolver } = await import("./mistakesTests.mjs");
  let resolver;
  const outcome = proveRed(root, { base: resolved.base, locate: (f) => (resolver ??= makeResolver(root)).locate(f) });
  const text = summary(outcome);
  console.log(text);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${text}\n`);
  if (outcome.failed) process.exit(1);
}
