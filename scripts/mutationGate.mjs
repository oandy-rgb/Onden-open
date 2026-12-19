// `npm run mutation:gate`: mutates only the lines this branch changed in the hot files (scripts/mutation-hot-files.json)
// and fails when a changed line has a surviving mutant that scripts/mutation-exceptions-baseline.json does not explain.
// Why, the exception rules and the time budget: docs/agents/testing.md「變異測試：改到的行」. Logic: scripts/mutationGateLib.mjs.
//
//   node scripts/mutationGate.mjs                  against the merge-base with origin/main
//   node scripts/mutationGate.mjs --base <ref>     against another ref
//   node scripts/mutationGate.mjs --full           every line of every hot file (the first-results sweep), still fails on survivors
//   node scripts/mutationGate.mjs --plan           only print what would be mutated
//   --root <dir> --hot <file> --exceptions <file>  another repo/lists (the self-test's fixture)
import { execFileSync, spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { changedLinesByFile, checkHotList, evaluate, globToRegExp, toRanges } from "./mutationGateLib.mjs";

const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const opt = (name, fallback) => (args.includes(name) ? args[args.indexOf(name) + 1] : fallback);

const root = resolve(opt("--root", execFileSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" }).trim()));
const git = (...a) => execFileSync("git", a, { cwd: root, encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
const hotPath = resolve(root, opt("--hot", "scripts/mutation-hot-files.json"));
const exceptionsPath = resolve(root, opt("--exceptions", "scripts/mutation-exceptions-baseline.json"));
const STRYKER_CONFIG = "stryker.changedLines.config.mjs";

const fail = (lines) => {
  for (const l of lines) console.error(l);
  process.exit(1);
};
const summary = (text) => {
  console.log(text);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${text}\n`);
};

// ── the base: where this branch left main. No origin/main = fail (a skipped gate is not a passed one).
let base = opt("--base", null);
if (!base && !flag("--full")) {
  try {
    base = git("merge-base", "HEAD", "origin/main").trim();
  } catch {
    fail(["變異閘門：找不到 origin/main，無法比對改到的行。先 `git fetch origin main`（CI 的 checkout 要 fetch-depth: 0）。"]);
  }
}

const hot = JSON.parse(readFileSync(hotPath, "utf8"));
const allFiles = git("ls-files").split("\n").filter(Boolean);
const changedFiles = flag("--full") ? allFiles : git("diff", "--name-only", "--diff-filter=ACMR", base).split("\n").filter(Boolean);
const problems = checkHotList(hot, allFiles, changedFiles);
if (problems.length) fail(["變異閘門：scripts/mutation-hot-files.json 有問題：", ...problems.map((p) => `  - ${p}`)]);

const hotRes = hot.entries.map((e) => globToRegExp(e.pattern));
const hotFiles = allFiles.filter((f) => hotRes.some((re) => re.test(f)));

// ── which lines
let changed;
if (flag("--full")) {
  changed = new Map(hotFiles.map((f) => [f, new Set(Array.from({ length: readFileSync(join(root, f), "utf8").split("\n").length }, (_, i) => i + 1))]));
} else {
  const touched = hotFiles.filter((f) => changedFiles.includes(f));
  changed = touched.length ? changedLinesByFile(git("diff", "-U0", "--no-color", "--diff-filter=ACMR", base, "--", ...touched)) : new Map();
  for (const [f, lines] of [...changed]) if (!lines.size) changed.delete(f);
}

if (!changed.size) {
  summary(`### 變異閘門：略過\n沒有改到清單內的檔案（${hotFiles.length} 個受保護檔，見 scripts/mutation-hot-files.json），不需要變異測試。`);
  process.exit(0);
}

// ── group by the nearest folder that has the gate's Stryker config (a package)
const packageDirOf = (file) => {
  for (let dir = dirname(file); ; dir = dirname(dir)) {
    if (existsSync(join(root, dir, STRYKER_CONFIG))) return dir;
    if (dir === "." || dir === "/") fail([`變異閘門：${file} 的上層找不到 ${STRYKER_CONFIG}`]);
  }
};
const byPackage = new Map();
for (const [file, lines] of changed) {
  const dir = packageDirOf(file);
  if (!byPackage.has(dir)) byPackage.set(dir, new Map());
  byPackage.get(dir).set(relative(dir, file), lines);
}

const plan = [...byPackage].map(([dir, files]) => ({ dir, mutate: [...files].flatMap(([f, lines]) => toRanges(lines).map((r) => `${f}:${r}`)) }));
for (const p of plan) console.log(`變異閘門：${p.dir} ← ${p.mutate.length} 段（${p.mutate.slice(0, 6).join("  ")}${p.mutate.length > 6 ? " …" : ""}）`);
if (flag("--plan")) process.exit(0);

// ── run Stryker once per package
const excepted = new Set(Object.keys(JSON.parse(existsSync(exceptionsPath) ? readFileSync(exceptionsPath, "utf8") : '{"exceptions":{}}').exceptions ?? {}));
const started = Date.now();
const all = { counts: { generated: 0, killed: 0, survived: 0, noCoverage: 0, other: 0, excepted: 0 }, failing: [] };
for (const p of plan) {
  const reportFile = join(root, p.dir, "reports/mutation-changedLines/mutation.json");
  rmSync(reportFile, { force: true });
  mkdirSync(dirname(reportFile), { recursive: true });
  const run = spawnSync("npx", ["--no-install", "stryker", "run", STRYKER_CONFIG, "--mutate", p.mutate.join(",")], { cwd: join(root, p.dir), stdio: "inherit" });
  if (run.status !== 0) fail([`變異閘門：Stryker 在 ${p.dir} 失敗（exit ${run.status}）。上面的輸出會說明；測試本身紅了也會停在這裡。`]);
  if (!existsSync(reportFile)) continue; // no mutants in those lines (comments, types): Stryker writes nothing
  const report = JSON.parse(readFileSync(reportFile, "utf8"));
  const r = evaluate(report, (key) => relative(root, resolve(root, p.dir, key)), new Map([...changed]), excepted);
  for (const k of Object.keys(all.counts)) all.counts[k] += r.counts[k];
  all.failing.push(...r.failing);
}
const seconds = Math.round((Date.now() - started) / 1000);
const c = all.counts;

summary(`### 變異閘門：${all.failing.length ? "失敗" : "通過"}
| 產生 | 殺掉 | 存活 | 沒有測試涵蓋 | 例外清單放行 | 秒 |
| ---: | ---: | ---: | ---: | ---: | ---: |
| ${c.generated} | ${c.killed} | ${c.survived} | ${c.noCoverage} | ${c.excepted} | ${seconds} |`);

if (all.failing.length) {
  const out = ["", `改到的行上有 ${all.failing.length} 個變異沒被任何測試殺掉：`];
  for (const f of all.failing) {
    out.push(`  ${f.file}:${f.line}  [${f.mutator}${f.status === "NoCoverage" ? "，沒有測試涵蓋" : ""}]  ${f.original}  →  ${f.replacement}`);
  }
  out.push(
    "",
    "處理：寫一個「變異版會失敗」的測試（首選；測試要列在該套件的 vitest.mutation.changedLines.config.ts），",
    "或確認它是等價變異（改了也不改變任何行為），再把下面這行當鍵加進 scripts/mutation-exceptions-baseline.json 的 exceptions，值寫為什麼等價。",
    "例外清單只准減少（npm run ratchet:check）；加條目要擁有者在 PR 說明寫明原因並用 ratchet-override。",
    "",
    ...all.failing.map((f) => `  "${f.key.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`),
  );
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `\n\`\`\`\n${out.join("\n")}\n\`\`\`\n`);
  console.error(out.join("\n"));
  const findings = opt("--findings-out", null);
  if (findings) writeFileSync(resolve(findings), JSON.stringify({ counts: c, seconds, survivors: all.failing }, null, 2));
  process.exit(1);
}
const findings = opt("--findings-out", null);
if (findings) writeFileSync(resolve(findings), JSON.stringify({ counts: c, seconds, survivors: [] }, null, 2));
