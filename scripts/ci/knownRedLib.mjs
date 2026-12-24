// The list of tests known to be red on main (scripts/ci/known-red-on-main.json) and its checks.
// Design: docs/architecture/proposals/known-red-on-main-2026-12-03.md (§2.1 the list, §6 the details). Only the merge gate reads the
// list to let a red run through; the same-tree receipt (scripts/ci/sameTreeReceipt.sh) still counts only a real green.
//   validateList   the guard lane's check of the file (scripts/ci/knownRed.mjs check): fields, term, extension, at most 5
//   freshStatus / stillListedButPassed   what this run's per-test results say of each entry (knownRed.mjs fresh, on main): red, not run,
//                          or green. A fixed-name entry that is green must be taken off; a seeded one (wildcard name, or with a replay) only by its replay
//   runReplays             a seeded entry is fixed only when its recorded seed, replayed on main, goes green (knownRed.mjs replay)
//   sameRun                a report counts only when it was written by this run and this commit (onden.runId / onden.sha)
//   testArea       what an entry covers: the test file's import closure plus what every such test depends on
//   ciResultsProblems   ci.yml writes and uploads the per-test results of every required vitest job
//   judgeRedRun    the merge gate: may a red run be merged on the list, or as must-fix reds? (scripts/ci/knownRedGate.mjs, scripts/ci/mergeGate.sh check 1)
// Tests: packages/markdown/src/test/guards/knownRedOnMain.guard.test.ts.
import { judgeMainsOwn } from "./mainsOwnLib.mjs";
import { OWNER_CONSENT_LINK } from "../ratchetLib.mjs";
import { ciStepCheck, jobsIn, mergeFindings, testDetail, tierOf } from "./mustFixLib.mjs";

export const KNOWN_RED_FILE = "scripts/ci/known-red-on-main.json";
export const MAX_ENTRIES = 5;
export const TERM_DAYS = 7;
/** An extension adds one more term, once, with the owner's consent link in `extended`. */
export const EXTENDED_TERM_DAYS = 2 * TERM_DAYS;
export const ENTRY_FIELDS = ["test", "jobs", "issue", "area", "signature", "evidence", "added", "until"];
const OPTIONAL_FIELDS = ["extended", "replay"];
const ISSUE_LINK = /^https:\/\/github\.com\/oandy-rgb\/Onden\/issues\/\d+$/;
/** A run on either repository, or a command in backticks (a replay on main with the same seed, and its result). */
const EVIDENCE = /https:\/\/github\.com\/oandy-rgb\/Onden(?:-open)?\/actions\/runs\/\d+|`[^`]{8,}`/;
/** A replay: a seed assignment, then the command (run in the test's package folder, see replayCwd). */
const REPLAY = /^(?:[A-Z][A-Z_]*SEED=\d+)\s+\S.*$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * How many shards `backend-postgres` in ci.yml deals the real-Postgres suite out to (`vitest --shard=n/POSTGRES_SHARDS`). The merge gate
 * and the same-tree receipt count the required jobs of a run (GREEN_RUN_WANT in scripts/ci/greenRunLib.sh), so a run with a shard
 * missing is never green; postgresShardProblems fails when ci.yml, this number and GREEN_RUN_WANT do not name the same count.
 */
export const POSTGRES_SHARDS = 12;
/** The one shard that also runs the frontend files that need a database (ci.yml: `matrix.shard == 1`). */
export const FRONTEND_DATABASE_SHARD = 1;
/** How many shards `backend-unit` in ci.yml deals the backend's no-database run out to (unitShardProblems checks ci.yml against it). */
export const UNIT_SHARDS = 4;

/**
 * The required jobs that run vitest, the artifact each uploads, and its test steps with the results file each writes
 * (ONDEN_TEST_RESULTS, scripts/lib/testResultsReporter.mjs). A red required job outside this table, or a failed step
 * that is not one of its test steps, has no per-test results: the merge gate never lets it through.
 */
export const RESULT_JOBS = [
  { job: "Backend — lint · typecheck · PGlite", artifact: "test-results-backend", steps: { "Tests that only run on PGlite": "backend-pglite.json" } },
  ...Array.from({ length: UNIT_SHARDS }, (_, i) => i + 1).map((n) => ({ job: `Backend — lint · typecheck · unit (${n}/${UNIT_SHARDS})`,
    artifact: `test-results-backend-unit-${n}`, steps: { "Unit tests (no database)": "backend-unit.json" } })),
  ...Array.from({ length: POSTGRES_SHARDS }, (_, i) => i + 1).map((n) => ({ job: `Backend — real Postgres (${n}/${POSTGRES_SHARDS})`, artifact: `test-results-backend-postgres-${n}`,
    steps: { [`Suite on real Postgres (shard ${n} of ${POSTGRES_SHARDS})`]: "backend-postgres.json",
      ...(n === FRONTEND_DATABASE_SHARD ? { "Frontend tests that need a database": "frontend-database.json" } : {}) } })),
  { job: "Frontend — lint · typecheck · unit · build", artifact: "test-results-frontend", steps: { "Unit tests (no database)": "frontend-unit.json" } },
  { job: "Pairing and relay — typecheck · unit", artifact: "test-results-pairing-relay",
    steps: { "Pairing typecheck and tests": "pairing.json", "Relay typecheck and tests (local Workers runtime, no account)": "relay.json" } },
];

/** `"Backend — real Postgres"` names every shard; a full job name (`Backend — real Postgres (3/12)`) names one. */
export const jobMatches = (listed, job) => job === listed || job.startsWith(`${listed} (`);

/** The id of one test, as vitest's console prints it: `<repo path> > <describe> > … > <title>`. */
export const testId = (file, ancestorTitles, title) => [file, ...ancestorTitles, title].join(" > ");
/** The repo path of a test file in a results report (its absolute path on whatever machine ran it). */
export function repoPath(abs) {
  const i = abs.replaceAll("\\", "/").indexOf("/packages/");
  return i >= 0 ? abs.replaceAll("\\", "/").slice(i + 1) : abs;
}
export const testFileOf = (id) => id.split(" > ")[0];
/**
 * A property test may put its random seed in its own name, so the name differs on every run. Both sides of every comparison
 * (an entry's `test`, a result's id) go through this: only `seed <n>` and `<UPPER_CASE>SEED=<n>` (ONDEN_SAW_SEED=, PROPS_SEED=,
 * MERGE_INVARIANT_SEED=…) lose their number, to `seed *` and `XXX_SEED=*`; every other character and number stays. The entry's
 * `signature` still has to match the failure message, so this lets in no other red.
 *   sameTest("a.test.ts > seed 431709 (replay: ONDEN_SAW_SEED=431708): t", "a.test.ts > seed * (replay: ONDEN_SAW_SEED=*): t") → true
 */
export const normalizeSeeds = (id) => id.replace(/\bseed \d+/g, "seed *").replace(/\b([A-Z][A-Z_]*SEED)=\d+/g, "$1=*");
export const sameTest = (a, b) => normalizeSeeds(a) === normalizeSeeds(b);
/** An entry whose test name carries a seed wildcard: it is red only under some seeds, so one green seed proves nothing. */
export const isSeedWild = (id) => /\bseed \*|\b[A-Z][A-Z_]*SEED=\*/.test(id);
/** Red only under some seeds: a wildcard name, or a recorded replay (a property test the merge gate wrote down). One green run proves nothing. */
export const isSeeded = (entry) => isSeedWild(entry.test) || typeof entry.replay === "string";

export const addDays = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
const validDay = (d) => typeof d === "string" && DAY.test(d) && addDays(d, 0) === d;
/** Today in Taiwan, where the owner reads the dates. */
export const taipeiToday = (now = new Date()) => new Date(now.getTime() + 8 * 3600000).toISOString().slice(0, 10);

/** The entries of the file's text; throws with a readable reason when it is not the list. */
export function parseList(text) {
  let root;
  try { root = JSON.parse(text); } catch (e) { throw new Error(`${KNOWN_RED_FILE} 不是有效的 JSON：${e.message}`); }
  if (!root || typeof root !== "object" || !Array.isArray(root.entries)) throw new Error(`${KNOWN_RED_FILE} 要有 entries 陣列`);
  return root.entries;
}

/**
 * The guard lane's check of the list (proposal §2.1, §6.3). `base` is the list on `git merge-base HEAD origin/main`
 * (an extension and the added date are compared with it), `exists(path)` says whether a repo file exists.
 * Returns one message per problem; [] means the list is valid.
 *   validateList([{ test: "packages/x/a.test.ts > t", jobs: ["Backend — real Postgres"], issue: "https://github.com/oandy-rgb/Onden/issues/1",
 *     area: [], signature: "RangeError", evidence: "https://github.com/oandy-rgb/Onden-open/actions/runs/9", added: "2026-12-01", until: "2026-12-08" }],
 *     { base: [], today: "2026-12-03", exists: () => true }) → []
 */
export function validateList(entries, { base = [], today, exists }) {
  const errors = [];
  if (entries.length > MAX_ENTRIES) errors.push(`清單最多 ${MAX_ENTRIES} 筆，現在 ${entries.length} 筆：先修掉一筆再加`);
  const seen = new Set();
  const key = (t) => (typeof t === "string" ? normalizeSeeds(t) : t);
  const before = new Map(base.map((e) => [key(e?.test), e]));
  entries.forEach((e, i) => {
    const at = `第 ${i + 1} 筆${typeof e?.test === "string" ? `（${e.test}）` : ""}`;
    if (!e || typeof e !== "object" || Array.isArray(e)) { errors.push(`${at}：不是物件`); return; }
    for (const f of ENTRY_FIELDS) if (!(f in e)) errors.push(`${at}：缺 ${f}`);
    for (const f of Object.keys(e)) if (!ENTRY_FIELDS.includes(f) && !OPTIONAL_FIELDS.includes(f)) errors.push(`${at}：不認得的欄位 ${f}`);
    if (typeof e.test !== "string" || !e.test.includes(" > ")) errors.push(`${at}：test 要寫成「檔案路徑 > 測試名稱」，和 vitest 印的一樣`);
    else {
      if (!exists(testFileOf(e.test))) errors.push(`${at}：測試檔 ${testFileOf(e.test)} 不存在`);
      if (seen.has(key(e.test))) errors.push(`${at}：同一則測試列了兩次`);
      seen.add(key(e.test));
    }
    if (!Array.isArray(e.jobs) || e.jobs.length === 0) errors.push(`${at}：jobs 要列出會紅的必跑工作`);
    else for (const j of e.jobs) if (typeof j !== "string" || !RESULT_JOBS.some((r) => jobMatches(j, r.job))) errors.push(`${at}：jobs 的「${j}」不是有逐則結果的必跑工作（${RESULT_JOBS.map((r) => r.job).join("、")}）`);
    if (typeof e.issue !== "string" || !ISSUE_LINK.test(e.issue)) errors.push(`${at}：issue 要是本 repo 的 issue 連結（https://github.com/oandy-rgb/Onden/issues/<n>）`);
    if (typeof e.test === "string" && isSeedWild(e.test) && !("replay" in e)) errors.push(`${at}：種子萬用的條目（test 含 seed *）要有 replay：在 main 上重放那顆會紅的種子的完整指令，修好與否只看它`);
    if ("replay" in e) {
      const file = typeof e.test === "string" ? testFileOf(e.test) : "";
      if (typeof e.replay !== "string" || !REPLAY.test(e.replay) || !file || !e.replay.includes(file.split("/").at(-1)))
        errors.push(`${at}：replay 要是「<大寫>SEED=<種子> <指令>」，指令要點名這則測試的檔案（例：ONDEN_SAW_SEED=431708 npm run test:pglite -- src/test/x.integration.test.ts）`);
    }
    if (typeof e.signature !== "string" || e.signature.trim() === "") errors.push(`${at}：signature 要是比對失敗訊息的正規表示式`);
    else { try { new RegExp(e.signature); } catch (err) { errors.push(`${at}：signature 不是有效的正規表示式：${err.message}`); } }
    if (typeof e.evidence !== "string" || !EVIDENCE.test(e.evidence)) errors.push(`${at}：evidence 要證明它在沒有車上 PR 的 main 上也紅：main 的 run 連結，或在 main 上重放的指令（用反引號）和結果`);
    if (!Array.isArray(e.area)) errors.push(`${at}：area 要是陣列（issue 指名的檔；測試檔的 import 閉包由閘門自己算）`);
    else for (const p of e.area) if (typeof p !== "string" || !exists(p.replace(/\/$/, ""))) errors.push(`${at}：area 的「${p}」不存在`);
    if (!validDay(e.added) || !validDay(e.until)) { errors.push(`${at}：added 與 until 要是 YYYY-MM-DD 的日期`); return; }
    if (today && e.added > today) errors.push(`${at}：added ${e.added} 在今天 ${today} 之後`);
    if (e.until < e.added) errors.push(`${at}：until ${e.until} 早於 added ${e.added}`);
    if ("extended" in e) {
      if (typeof e.extended !== "string" || !OWNER_CONSENT_LINK.test(e.extended)) errors.push(`${at}：extended 要是擁有者同意延期的連結（本 repo 的 issue 或留言）`);
      if (e.until > addDays(e.added, EXTENDED_TERM_DAYS)) errors.push(`${at}：延期一次最多到 added 加 ${EXTENDED_TERM_DAYS} 天（${addDays(e.added, EXTENDED_TERM_DAYS)}），現在是 ${e.until}`);
    } else if (e.until > addDays(e.added, TERM_DAYS)) errors.push(`${at}：until 最多是 added 加 ${TERM_DAYS} 天（${addDays(e.added, TERM_DAYS)}），現在是 ${e.until}；延期要附擁有者同意的連結（extended）`);
    const was = before.get(key(e.test));
    if (was && typeof was === "object") {
      if (was.added !== e.added) errors.push(`${at}：added 不能改（main 上是 ${was.added}）：期限從加入那天算`);
      if ("extended" in was && (was.until !== e.until || was.extended !== e.extended)) errors.push(`${at}：已經延期過一次（${was.extended}），不能再延`);
    }
  });
  return errors;
}

/** Every test in a results report: `{ id, status, failureMessages }`. */
export function testsInReport(report) {
  return (report?.testResults ?? []).flatMap((file) => (file.assertionResults ?? []).map((a) => ({
    id: testId(repoPath(file.name), a.ancestorTitles ?? [], a.title ?? ""), status: a.status, failureMessages: a.failureMessages ?? [],
  })));
}

/**
 * What this run's results say of each entry: `red` (it failed under some seed or in some shard), `green` (every result of it passed),
 * `green-seed` (the same, for a seed-wildcard entry: this run's seed was green, which says nothing about the seed that is red),
 * `not-run` (no result carries its name: the job did not run, or the test did not).
 */
export function freshStatus(entries, reports) {
  const seen = new Map();
  for (const r of reports) for (const t of testsInReport(r)) {
    const id = normalizeSeeds(t.id);
    const cur = seen.get(id) ?? { passed: false, failed: false };
    if (t.status === "passed") cur.passed = true; else if (t.status === "failed") cur.failed = true;
    seen.set(id, cur);
  }
  return entries.map((entry) => {
    const s = seen.get(normalizeSeeds(entry.test));
    const state = !s || (!s.passed && !s.failed) ? "not-run" : s.failed ? "red" : isSeeded(entry) ? "green-seed" : "green";
    return { entry, state };
  });
}

/**
 * Fixed-name entries whose test passed in these results and failed nowhere in them: fixed, so the entry must go (proposal §2.1,
 * 「修好就刪掉」). Read on main's own runs (ci.yml, job known-red-fresh), where green means green on main. A seed-wildcard
 * entry is never decided here (freshStatus `green-seed`): see runReplays.
 */
export const stillListedButPassed = (entries, reports) => freshStatus(entries, reports).filter((s) => s.state === "green")
  .map(({ entry: e }) => `${e.test} 在這次 main 的 run 裡通過了：修好了就把這一筆從 ${KNOWN_RED_FILE} 刪掉（${e.issue}）`);

/** One line per entry for the log of knownRed.mjs fresh. */
export const freshLine = ({ entry, state }) => `${entry.test}：${{
  red: "仍然紅", "not-run": "這次沒跑（不判紅也不判綠）", "green-seed": "這次的種子是綠的，不算修好（要看 replay）", green: "通過了",
}[state]}`;

/** Does a results report come from this run and this commit? (the reporter writes both: scripts/lib/testResultsReporter.mjs) */
export const sameRun = (report, { runId, sha }) => String(report?.onden?.runId ?? "") === String(runId) && report?.onden?.sha === sha && !!sha;

/** A replay runs in the package folder of the entry's test file (`npm run test:pglite -- src/test/…` is relative to it). */
export const replayCwd = (entry) => /^packages\/[^/]+/.exec(testFileOf(entry.test))?.[0] ?? ".";

/**
 * The seed-wildcard entries' check (knownRed.mjs replay, ci.yml known-red-replay, on main): run each entry's `replay`, the command
 * with the seed recorded as red. Green under that seed means fixed, so the entry must go; red means it is still there.
 * `run(command, cwd)` returns the exit code. Returns `{ stale: [message], stillRed: [test] }`.
 */
export function runReplays(entries, run) {
  const stale = []; const stillRed = [];
  for (const e of entries) {
    if (typeof e.replay !== "string") continue;
    if (run(e.replay, replayCwd(e)) === 0) stale.push(`${e.test} 用記下的種子重放，在 main 上綠了：修好了就把這一筆從 ${KNOWN_RED_FILE} 刪掉（${e.issue}）`);
    else stillRed.push(e.test);
  }
  return { stale, stillRed };
}

// ---- area: what an entry covers ----

const IMPORT = /\b(?:import|export)\s+(?:type\s+)?[^'"`;]*?\bfrom\s*["']([^"']+)["']|\bimport\s*["']([^"']+)["']|\bimport\(\s*["']([^"']+)["']\s*\)|\bvi\.(?:mock|doMock|importActual|importMock)\(\s*["']([^"']+)["']|\brequire\(\s*["']([^"']+)["']\s*\)|new URL\(\s*["']([^"']+)["']\s*,\s*import\.meta\.url\s*\)/g;
const EXTENSIONS = ["", ".ts", ".tsx", ".mts", ".js", ".mjs", ".jsx", ".cjs", "/index.ts", "/index.tsx", "/index.js", "/index.mjs"];
const norm = (p) => {
  const out = [];
  for (const part of p.split("/")) { if (part === "..") out.pop(); else if (part !== "." && part !== "") out.push(part); }
  return out.join("/");
};
const dirOf = (p) => p.split("/").slice(0, -1).join("/");

/** What every test of a kind depends on without importing it (proposal §6.2: migrations, schema.sql, test helpers). */
const DATABASE_FILES = ["packages/backend/db/migrations/", "packages/backend/db/schema.sql", "docker/postgres/"];
const ALWAYS = ["package-lock.json", "package.json"];
/** A test that uses the database: every backend test (most do, through helpers), and a frontend test that reads DATABASE_URL. */
const usesDatabase = (file, text) => file.startsWith("packages/backend/") || /process\.env\.DATABASE_URL/.test(text);

function resolveSpecifier(spec, from, tree) {
  const clean = spec.split("?")[0];
  let target;
  if (clean.startsWith(".")) target = norm(`${dirOf(from)}/${clean}`);
  else if (clean.startsWith("/")) return null;
  else {
    const m = /^@onden\/([^/]+)(?:\/(.+))?$/.exec(clean);
    if (!m) return null; // an npm package: changes reach it through package-lock.json
    const pkgDir = `packages/${m[1]}`;
    let exportsMap = {};
    try { exportsMap = JSON.parse(tree.read(`${pkgDir}/package.json`) ?? "{}").exports ?? {}; } catch { /* no map: whole source below */ }
    const entry = exportsMap[m[2] ? `./${m[2]}` : "."];
    const typed = typeof entry === "string" ? entry : entry?.types ?? entry?.import ?? entry?.default;
    if (typeof typed === "string" && /\/src\//.test(typed)) target = norm(`${pkgDir}/${typed}`);
    else return { prefix: `${pkgDir}/src/` };
  }
  for (const ext of EXTENSIONS) if (tree.has(target + ext)) return { file: target + ext };
  if (/\.js$/.test(target)) for (const ext of [".ts", ".tsx"]) if (tree.has(target.replace(/\.js$/, ext))) return { file: target.replace(/\.js$/, ext) };
  return null;
}

/**
 * What an entry covers (proposal §6.2): the test file's import closure (every file reached by following imports, `vi.mock`
 * paths and `new URL(…, import.meta.url)` from it and from its package's vitest config, which brings the setup files), plus
 * what such a test depends on without importing it: for a database test the migrations, schema.sql and the Postgres image;
 * for every test the lockfile and the package manifests. A test helper is in the area of every test that imports it, and a
 * setup file the config names (`setupFiles`, `globalSetup`) in the area of every test of that package. `tree` reads one version of
 * the repository: `has(path)` and `read(path)` (null when absent). Returns `{ files: Set, prefixes: Set }`.
 *   testArea("packages/backend/src/test/a.test.ts", tree) → { files: { "packages/backend/src/test/a.test.ts", "packages/backend/src/a.ts", … },
 *     prefixes: { "packages/backend/db/migrations/", … } }
 */
export function testArea(testFile, tree) {
  const files = new Set(); const prefixes = new Set(ALWAYS.filter((p) => p.endsWith("/")));
  for (const p of ALWAYS) if (!p.endsWith("/")) files.add(p);
  const pkg = /^packages\/[^/]+/.exec(testFile)?.[0];
  if (pkg) files.add(`${pkg}/package.json`);
  const queue = [testFile];
  if (pkg) for (const c of ["vitest.config.ts", "vitest.config.mts", "vitest.config.js"]) if (tree.has(`${pkg}/${c}`)) queue.push(`${pkg}/${c}`);
  while (queue.length) {
    const f = queue.pop();
    if (files.has(f)) continue;
    files.add(f);
    if (!/\.[mc]?[jt]sx?$/.test(f)) continue;
    const text = tree.read(f) ?? "";
    // A vitest config names its setup files as paths from the package: `setupFiles: ["src/test/x.ts"]`, `globalSetup: [...]`.
    if (/\/vitest\.config\.[mc]?[jt]s$/.test(f)) {
      for (const m of text.matchAll(/["'](?:\.\/)?(src\/[^"']+\.[mc]?[jt]sx?)["']/g)) if (tree.has(`${dirOf(f)}/${m[1]}`)) queue.push(`${dirOf(f)}/${m[1]}`);
    }
    // A path built at run time (`resolve(here, "../../../../frontend/src/lib/localDate.ts")` then `import(...)`): any relative
    // string naming an existing source file counts as an import.
    for (const m of text.matchAll(/["'](\.\.?\/[^"'\s]+\.[mc]?[jt]sx?)["']/g)) {
      const hit = resolveSpecifier(m[1], f, tree);
      if (hit?.file && !files.has(hit.file)) queue.push(hit.file);
    }
    for (const m of text.matchAll(IMPORT)) {
      const spec = m.slice(1).find(Boolean);
      const hit = resolveSpecifier(spec, f, tree);
      if (hit?.file && !files.has(hit.file)) queue.push(hit.file);
      if (hit?.prefix) prefixes.add(hit.prefix);
    }
  }
  if (usesDatabase(testFile, tree.read(testFile) ?? "")) for (const p of DATABASE_FILES) (p.endsWith("/") ? prefixes : files).add(p);
  return { files, prefixes };
}

/** The entry's whole area: its test's closure plus the files the issue names (`area`). */
export function entryArea(entry, tree) {
  const area = testArea(testFileOf(entry.test), tree);
  for (const p of entry.area ?? []) (p.endsWith("/") ? area.prefixes : area.files).add(p);
  return area;
}

/** The changed files that fall in an area. */
export const touched = (area, changed) => changed.filter((f) => area.files.has(f) || [...area.prefixes].some((p) => f.startsWith(p)));

// ---- ci.yml writes and uploads the results ----

/**
 * ci.yml's problems with the per-test results (one message each; [] when every RESULT_JOBS job is right): each test step sets
 * ONDEN_TEST_RESULTS to its file under test-results/; every step after the job's first test step runs on a failure too
 * (`if:` with failure() or always()), so a red test step never leaves a later test or the build unrun; and the job uploads
 * test-results/ as its artifact even when it failed. Read as text: the job blocks by their `name:`, the steps by `- name:`.
 */
export function ciResultsProblems(yaml) {
  const problems = [];
  const lines = yaml.split("\n");
  const jobStarts = lines.flatMap((l, i) => (/^ {2}[\w-]+:\s*$/.test(l) ? [i] : []));
  const blocks = jobStarts.map((s, k) => lines.slice(s, jobStarts[k + 1] ?? lines.length));
  for (const want of RESULT_JOBS) {
    const shard = /\((\d+)\/\d+\)$/.exec(want.job)?.[1];
    const template = shard ? want.job.replace(/\(\d+\//, "(${{ matrix.shard }}/") : want.job;
    const block = blocks.find((b) => b.some((l) => /^ {4}name:/.test(l) && l.replace(/^ {4}name:\s*/, "").replace(/^"|"$/g, "") === template));
    if (!block) { problems.push(`ci.yml 沒有「${want.job}」這個工作`); continue; }
    const steps = [];
    block.forEach((l, i) => { if (/^ {6}- (name|uses):/.test(l)) steps.push({ start: i, name: /^ {6}- name:\s*(.*)$/.exec(l)?.[1]?.trim() ?? "" }); });
    steps.forEach((s, k) => { s.text = block.slice(s.start, steps[k + 1]?.start ?? block.length).join("\n"); });
    const fill = (name) => (shard ? name.replaceAll("${{ matrix.shard }}", shard) : name);
    let first = -1;
    for (const [stepName, file] of Object.entries(want.steps)) {
      const k = steps.findIndex((s) => fill(s.name) === stepName);
      if (k < 0) { problems.push(`「${want.job}」沒有「${stepName}」這一步`); continue; }
      if (!steps[k].text.includes(`ONDEN_TEST_RESULTS: \${{ github.workspace }}/test-results/${file}`)) problems.push(`「${want.job}」的「${stepName}」沒有設 ONDEN_TEST_RESULTS: \${{ github.workspace }}/test-results/${file}`);
      if (first < 0 || k < first) first = k;
    }
    if (first < 0) continue;
    for (const s of steps.slice(first + 1)) {
      if (!/\n\s+if:[^\n]*(failure\(\)|always\(\))/.test(s.text)) problems.push(`「${want.job}」測試步驟之後的「${s.name || "(uses)"}」測試紅了就不會跑：if: 要含 failure() 或 always()`);
    }
    const upload = steps.find((s) => /uses: actions\/upload-artifact@/.test(s.text) && s.text.includes("path: test-results/"));
    if (!upload) problems.push(`「${want.job}」沒有上傳 test-results/`);
    else {
      if (!/\n\s+if: always\(\)/.test(upload.text)) problems.push(`「${want.job}」上傳逐則結果那一步要 if: always()（紅的時候才最需要）`);
      const name = shard ? want.artifact.replace(/-\d+$/, "-${{ matrix.shard }}") : want.artifact;
      if (!upload.text.includes(`name: ${name}\n`) && !upload.text.endsWith(`name: ${name}`)) problems.push(`「${want.job}」上傳的 artifact 要叫 ${name}`);
    }
  }
  return problems;
}

/** The lines of one job of ci.yml, or null when there is no such job. */
function jobBlock(yaml, key) {
  const lines = yaml.split("\n");
  const start = lines.findIndex((l) => l === `  ${key}:`);
  if (start < 0) return null;
  const next = lines.findIndex((l, i) => i > start && /^ {2}[\w-]+:\s*$/.test(l));
  return lines.slice(start, next < 0 ? lines.length : next).join("\n");
}
/** The shard numbers a job's `matrix.shard` lists, as written. */
function matrixShards(yaml, key) {
  const listed = /^ {8}shard: \[([^\]]*)\]\s*$/m.exec(jobBlock(yaml, key) ?? "")?.[1];
  return listed === undefined ? [] : listed.split(",").map((x) => x.trim());
}

/**
 * The backend unit shards of ci.yml (`backend-unit`) against UNIT_SHARDS: the matrix lists shards 1..N, the test step asks
 * scripts/ci/pgShardPlan.mjs for its own list out of N and hands exactly that to `npm run test:no-db`, and nothing lets a shard
 * skip it. That the jobs are all counted by the merge gate is postgresShardProblems' GREEN_RUN_WANT check. One message per problem.
 */
export function unitShardProblems(yaml) {
  const block = jobBlock(yaml, "backend-unit");
  if (block === null) return ["ci.yml 沒有 backend-unit 這個工作"];
  const problems = [];
  const shards = matrixShards(yaml, "backend-unit");
  if (shards.join() !== Array.from({ length: UNIT_SHARDS }, (_, i) => String(i + 1)).join()) problems.push(`backend-unit 的 matrix.shard 要列出 1 到 ${UNIT_SHARDS}（UNIT_SHARDS），現在是 [${shards.join(", ")}]：少一個分片，那一片的測試就沒人跑`);
  const suite = /- name: Unit tests \(no database\)\n(?:(?! {6}- ).*\n?)*/.exec(block)?.[0] ?? "";
  const dealt = /files=\$\(node \.\.\/\.\.\/scripts\/ci\/pgShardPlan\.mjs unit \$\{\{ matrix\.shard \}\} (\d+)\)/.exec(suite)?.[1];
  if (dealt !== String(UNIT_SHARDS)) problems.push(`backend-unit 的測試步驟要用 pgShardPlan.mjs unit \${{ matrix.shard }} ${UNIT_SHARDS} 算出這一片的檔案，現在是 ${dealt === undefined ? "找不到" : `/${dealt}`}`);
  const runs = suite.split("\n").filter((l) => /npm run test|vitest run/.test(l)).map((l) => l.trim());
  if (runs.length !== 1 || runs[0] !== "npm run test:no-db -- $files") problems.push(`backend-unit 的測試步驟要剛好跑一次「npm run test:no-db -- $files」，現在是 ${runs.length ? runs.join("；") : "找不到"}`);
  if (/\n\s+if:/.test(suite)) problems.push("backend-unit 的測試步驟不能有 if:（一片不跑就等於那片的檔案沒人跑）");
  return problems;
}

/**
 * The real-Postgres shards of ci.yml against POSTGRES_SHARDS and the required-job count (scripts/ci/greenRunLib.sh, `greenRun` is its text):
 * the matrix lists shards 1..N, the suite step asks scripts/ci/pgShardPlan.mjs for shard `matrix.shard` of N and hands exactly that list to
 * vitest (no `--shard`, no other file filter), the frontend database step sits on FRONTEND_DATABASE_SHARD, and the required jobs the
 * workflow would start (the matrix expanded) are exactly GREEN_RUN_WANT: a number that is smaller than the jobs would let a run with a
 * failed or missing shard count as green; a larger one would never find a green run.
 * (ciResultsProblems checks the job's and the suite step's names and the results upload; scripts/ci/pgShardPlan.mjs check, in the guard
 * lane, that the plan is complete.) One message per problem; [] when they agree.
 */
export function postgresShardProblems(yaml, greenRun) {
  const problems = [];
  const lines = yaml.split("\n");
  const start = lines.findIndex((l) => /^ {2}backend-postgres:\s*$/.test(l));
  if (start < 0) return ["ci.yml 沒有 backend-postgres 這個工作"];
  const next = lines.findIndex((l, i) => i > start && /^ {2}[\w-]+:\s*$/.test(l));
  const block = lines.slice(start, next < 0 ? lines.length : next).join("\n");
  const listed = /^ {8}shard: \[([^\]]*)\]\s*$/m.exec(block)?.[1];
  const shards = listed === undefined ? [] : listed.split(",").map((x) => x.trim());
  const expected = Array.from({ length: POSTGRES_SHARDS }, (_, i) => String(i + 1));
  if (shards.join() !== expected.join()) problems.push(`backend-postgres 的 matrix.shard 要列出 1 到 ${POSTGRES_SHARDS}（POSTGRES_SHARDS），現在是 [${shards.join(", ")}]：少一個分片，那一片的測試就沒人跑`);
  const suite = /- name: Suite on real Postgres[^\n]*\n(?:(?! {6}- ).*\n?)*/.exec(block)?.[0] ?? "";
  const dealt = /files=\$\(node \.\.\/\.\.\/scripts\/ci\/pgShardPlan\.mjs \$\{\{ matrix\.shard \}\} (\d+)\)/.exec(suite)?.[1];
  if (dealt !== String(POSTGRES_SHARDS)) problems.push(`backend-postgres 的測試步驟要用 pgShardPlan.mjs \${{ matrix.shard }} ${POSTGRES_SHARDS} 算出這一片的檔案，現在是 ${dealt === undefined ? "找不到" : `/${dealt}`}：分母和分片數不同，有的檔案不會被任何一片跑到`);
  const runs = suite.split("\n").filter((l) => /npx vitest run/.test(l)).map((l) => l.trim());
  if (runs.length !== 1 || runs[0] !== "npx vitest run $files") problems.push(`backend-postgres 的測試步驟要剛好跑一次「npx vitest run $files」（只跑這一片算出來的檔案，不加 --shard 或別的檔案篩選），現在是 ${runs.length ? runs.join("；") : "找不到"}`);
  if (/\n\s+if:/.test(suite)) problems.push("backend-postgres 的測試步驟不能有 if:（一片不跑就等於那片的檔案沒人跑）");
  const frontend = /- name: Frontend tests that need a database\n\s+if:[^\n]*matrix\.shard == (\d+)/.exec(block)?.[1];
  if (frontend !== String(FRONTEND_DATABASE_SHARD)) problems.push(`「Frontend tests that need a database」要只在 matrix.shard == ${FRONTEND_DATABASE_SHARD}（FRONTEND_DATABASE_SHARD）那一片跑，現在是 ${frontend ?? "找不到條件"}`);
  const required = /^GREEN_RUN_REQUIRED='([^']*)'/m.exec(greenRun)?.[1];
  const want = Number(/^GREEN_RUN_WANT=(\d+)/m.exec(greenRun)?.[1]);
  if (!required || !Number.isInteger(want)) return [...problems, "scripts/ci/greenRunLib.sh 讀不到 GREEN_RUN_REQUIRED 或 GREEN_RUN_WANT"];
  const pattern = new RegExp(required);
  const started = jobsIn(yaml).flatMap((j) => (j.name.includes("${{ matrix.shard }}") ? matrixShards(yaml, j.key).map((n) => j.name.replaceAll("${{ matrix.shard }}", n)) : [j.name])).filter((n) => pattern.test(n));
  if (started.length !== want) problems.push(`ci.yml 啟動的必跑工作有 ${started.length} 個，greenRunLib.sh 的 GREEN_RUN_WANT 是 ${want}：兩邊要一樣（分片數改了就一起改）`);
  return problems;
}

// ---- the merge gate's judgement of a red run (scripts/ci/mergeGate.sh, check 1) ----

/** Expired entries: each blocks every train, green or red, until it is fixed or the owner extends it (proposal §2.1, §7.2). */
export const expiredEntries = (entries, today) => entries.filter((e) => typeof e?.until === "string" && e.until < today)
  .map((e) => `清單上的 ${e.test} 已在 ${e.until} 到期，擋住每一班車：修好它（刪掉這一筆），或擁有者附連結延期一次（${e.issue}）`);

/** Ancestor suites a failed test explains: its file and each describe above it. More failed suites than these is a hook or file error. */
const explainedSuites = (failed) => new Set(failed.flatMap((t) => {
  const parts = t.id.split(" > ");
  return parts.slice(0, -1).map((_, k) => parts.slice(0, k + 1).join(" > "));
}));

/**
 * May a run whose required jobs are not all green be merged on the known-red list? (proposal §2.2, §6) All must hold:
 *  - every required job that is not green failed (not timed out, not cancelled), only in test steps that wrote per-test results
 *    (RESULT_JOBS), with no unhandled error, no file or hook error and no unexpected skip in them;
 *  - every failed test is on the list for that job, and its failure message matches the entry's signature;
 *  - the train's changes (`changed`: origin/main to the tested commit) touch the area of none of those entries;
 *  - no entry has expired (that one holds for a green run too: expiredEntries).
 * A failure that is a must-fix check (scripts/ci/guardTiers.json via mustFixLib.mjs: a must-fix step of the job, or a failed test in a
 * must-fix test file) is no refusal either: it comes back in `mustFix` for the gate's ledger. Without `tiers` every check is block.
 * A failed test neither covers goes to judgeMainsOwn (mainsOwnLib.mjs; `mains` holds what it needs, `accepts` is the switch): while
 * the switch is off it stays a refusal and `wouldAccept`/`wouldRefuse` say what the answer was.
 * `jobs`: the run's required jobs, `{ name, conclusion, steps: [{ name, conclusion }] }`. `results(artifact, file)`: the parsed
 * report or null. `tree`: the tested commit (testArea).
 * Returns `{ refusals, released: [{ test, job, issue }], mustFix: [{ check, detail }], mainsOwn: { own, record, wouldAccept, wouldRefuse } }`.
 */
export function judgeRedRun({ entries, jobs, results, changed, tree, today, tiers = null, mains = null }) {
  const refusals = [...expiredEntries(entries, today)];
  const unlisted = [];
  const released = [];
  const used = new Map();
  const mustFixTests = new Map();
  const mustFix = [];
  const isMustFixTest = (file) => !!tiers && tierOf(tiers, { test: file }) === "must-fix";
  // Called because the run is not green: a jobs answer with no red job contradicts that, and nothing can be let through on it.
  if (!jobs.some((j) => j.conclusion !== "success")) refusals.push("這次 run 不算全綠，工作清單裡卻沒有紅的必跑工作：前後讀到的不一致，不能放行");
  for (const job of jobs) {
    if (job.conclusion === "success") continue;
    const at = `「${job.name}」`;
    if (job.conclusion !== "failure") { refusals.push(`${at}的結論是 ${job.conclusion}（逾時、取消或沒跑），沒有逐則結果，不能靠清單放行`); continue; }
    const kind = RESULT_JOBS.find((r) => r.job === job.name);
    const failedSteps = (job.steps ?? []).filter((s) => s.conclusion === "failure");
    const mustFixSteps = failedSteps.filter((s) => tiers && tierOf(tiers, { job: job.name, step: s.name }) === "must-fix");
    for (const s of mustFixSteps) mustFix.push({ check: ciStepCheck(job.name, s.name), detail: `${job.name} 的「${s.name}」紅了（看那次 run 的紀錄）` });
    if (!kind && !(failedSteps.length > 0 && mustFixSteps.length === failedSteps.length)) { refusals.push(`${at}紅了，它沒有逐則測試結果（建置、型別檢查、lint、guard lane 或只跑這班車改到的測試），不能靠清單放行`); continue; }
    if (failedSteps.length === 0) { refusals.push(`${at}紅了，卻沒有哪一步是紅的：看不出原因，不能靠清單放行`); continue; }
    for (const step of failedSteps) {
      if (mustFixSteps.includes(step)) continue;
      const file = kind.steps[step.name];
      if (!file) { refusals.push(`${at}的「${step.name}」紅了，那不是測試步驟（安裝、建置、型別檢查、lint…），不能靠清單放行`); continue; }
      const report = results(kind.artifact, file);
      if (!report) { refusals.push(`${at}的「${step.name}」紅了，卻沒有逐則結果（${kind.artifact}/${file}）：可能是型別檢查或測試之前就壞了，不能靠清單放行`); continue; }
      const extra = report.onden;
      if (!extra) { refusals.push(`${at}的逐則結果沒有 onden 欄位（不是 scripts/lib/testResultsReporter.mjs 寫的），不能靠清單放行`); continue; }
      if (extra.unhandledErrors > 0) refusals.push(`${at}的「${step.name}」有 ${extra.unhandledErrors} 個測試以外的錯誤，不能靠清單放行`);
      if (extra.unexpectedSkips > 0) refusals.push(`${at}的「${step.name}」有沒列在清單上的略過（skip gate），不能靠清單放行`);
      if (extra.reason === "interrupted") refusals.push(`${at}的「${step.name}」被中斷，結果不完整，不能靠清單放行`);
      for (const f of report.testResults ?? []) if (f.message) refusals.push(`${at}：${repoPath(f.name)} 整個檔案出錯（不是單一測試紅），不能靠清單放行`);
      const failed = testsInReport(report).filter((t) => t.status === "failed");
      if (failed.length === 0) { refusals.push(`${at}的「${step.name}」紅了，逐則結果裡卻沒有紅的測試，不能靠清單放行`); continue; }
      if ((report.numFailedTestSuites ?? 0) > explainedSuites(failed).size) refusals.push(`${at}的「${step.name}」有測試以外的失敗（beforeAll／afterAll 之類），不能靠清單放行`);
      for (const t of failed) {
        const entry = entries.find((e) => sameTest(e.test, t.id) && (e.jobs ?? []).some((j) => jobMatches(j, job.name)));
        if (!entry && isMustFixTest(testFileOf(t.id))) { const f = testFileOf(t.id); mustFixTests.set(f, [...(mustFixTests.get(f) ?? []), t]); continue; }
        if (!entry) { unlisted.push({ job: job.name, test: t.id, messages: t.failureMessages, onden: extra, refusal: `${at}：${t.id} 紅了，不在 main 已知紅清單上（或清單沒列這個工作）` }); continue; }
        let signature;
        try { signature = new RegExp(entry.signature); } catch { refusals.push(`${at}：${t.id} 那一筆的 signature 不是有效的正規表示式`); continue; }
        if (!signature.test(t.failureMessages.join("\n"))) { refusals.push(`${at}：${t.id} 紅了，但失敗訊息和清單那一筆的 signature 不同：換了一種壞法，要查`); continue; }
        released.push({ test: t.id, job: job.name, issue: entry.issue });
        used.set(entry.test, entry);
      }
    }
  }
  for (const entry of used.values()) {
    const hit = touched(entryArea(entry, tree), changed);
    if (hit.length) refusals.push(`這班車改到 ${entry.test} 的範圍（${hit.slice(0, 5).join("、")}${hit.length > 5 ? ` 等 ${hit.length} 個` : ""}）：那則紅可能就是這班車造成的，要查清楚`);
  }
  for (const [file, tests] of mustFixTests) mustFix.push({ check: file, detail: testDetail(tests) });
  // Is every other red main's own? All of them or none.
  const mainsOwn = { own: [], record: [], wouldAccept: [], wouldRefuse: [] };
  if (unlisted.length) {
    const answer = mains ? judgeMainsOwn({ ...mains, reds: unlisted, changed, tree, entries, today }) : { refusals: ["閘門沒有拿到重放需要的資料"], own: [], record: [] };
    mainsOwn.wouldAccept = answer.own;
    mainsOwn.wouldRefuse = answer.refusals;
    if (mains?.accepts && answer.refusals.length === 0) Object.assign(mainsOwn, { own: answer.own, record: answer.record });
    else refusals.push(...unlisted.map((u) => u.refusal), ...(mains?.accepts ? answer.refusals : []));
  }
  if (refusals.length) Object.assign(mainsOwn, { own: [], record: [] });
  return { refusals, released: refusals.length ? [] : released, mustFix: refusals.length ? [] : mergeFindings(mustFix), ...(unlisted.length ? { mainsOwn } : {}) };
}
