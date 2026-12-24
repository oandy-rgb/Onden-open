// Is a red main's own? The proof a person used to make by hand before writing a known-red entry, made by CI.
//   ci.yml job `mains-own` (scripts/ci/mainsOwn.mjs) replays each red that neither the known-red list nor the must-fix tier covers,
//   twice, on the merge base with main: same test, same PROPS_SEED, same vitest order seed, same kind of database. It writes what
//   it saw and one verdict per red into mains-own.json (artifact `mains-own`).
//   The merge gate (knownRedLib.mjs judgeRedRun) asks one question, judgeMainsOwn: is every one of those reds main's own? It trusts
//   only what the replays printed: the verdict and every other condition are worked out again here. Any doubt is a no.
// MAINS_OWN_ACCEPTS is the switch (the owner's decision): while false the gate says what it would accept and still refuses.
// A red it lets through is written into the known-red list (same file, same 7 days, same limit of entries), with the seed and the run.
// Design and the other design weighed: docs/architecture/proposals/red-is-mains-own-2026-12-24.md.
// Tests: packages/markdown/src/test/guards/mainsOwn.guard.test.ts; the gate end to end: scripts/merge-gate-selftest.sh.
import { MAX_ENTRIES, TERM_DAYS, addDays, normalizeSeeds, testArea, testFileOf, touched, validateList } from "./knownRedLib.mjs";

/** false: report only. The one line that switches the acceptance on. BEFORE turning it on read 「打開」 in
 *  docs/architecture/proposals/red-is-mains-own-2026-12-24.md: known ways a batch's own red can still pass. */
export const MAINS_OWN_ACCEPTS = false;

export const PROOF_FILE = "mains-own.json";
export const PROOF_ARTIFACT = "mains-own";
export const REPLAYS = 2;
export const VERDICTS = { red: "main is red too, same failure", green: "main is green", unknown: "cannot tell" };
/** The job of ci.yml that makes the proof, and its upload step: the gate takes a proof only when both ended green. */
export const PROOF_JOB = "Is each red main's own? — replay on the merge base";
export const PROOF_STEP = "Keep the verdicts";
/**
 * A batch that changes CI, any script, or a guard rule gets nothing through as main's own. The proof does not depend on this list
 * to be honest (ci.yml runs the replay program from main, never from the tested commit): it is the second lock.
 */
const CI_AND_GUARDS = /^(\.github\/|scripts\/(ci|lib|public-mirror)\/|scripts\/[^/]+\.(mjs|mts|js|sh)$)|\/(test\/guards|eslint-rules)\/|(^|\/)eslint[^/]*\.config\.[mc]?js$/;
/** The files of the batch that void a proof for a test: CI and guard rules, and its package's test helpers (read or imported). */
export const voiding = (changed, testFile) => {
  const helpers = `${/^packages\/[^/]+/.exec(testFile)?.[0]}/src/test/helpers/`;
  return changed.filter((f) => CI_AND_GUARDS.test(f) || f.startsWith(helpers));
};

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
/** A hex id: 7 or more hex characters holding both a letter and a digit. */
const HEX = /\b(?=[0-9a-f]*[a-f])(?=[0-9a-f]*\d)[0-9a-f]{7,}\b/gi;

/**
 * A failure message with what differs between two machines and two runs taken out: colour codes, the stack, the checkout and temp
 * folders, ids and numbers.
 *   normalizeFailure("Error: note 3f9a0c1d2e has 12 rows\n    at x") → "Error: note <id> has <n> rows"
 */
export function normalizeFailure(message) {
  const text = String(message ?? "").replace(/\x1b\[[0-9;]*m/g, "");
  const stack = text.search(/\n\s+at /);
  return (stack < 0 ? text : text.slice(0, stack))
    .replace(/(?:file:\/\/)?(?:\/[^\s/'"():]+)+\/(?=packages\/|scripts\/|node_modules\/)/g, "")
    .replace(/\/(?:tmp|var\/folders)\/[^\s'"():]+/g, "<tmp>")
    .replace(UUID, "<id>").replace(HEX, "<id>").replace(/\d+/g, "<n>").replace(/\s+/g, " ").trim();
}

/** The lines of the test file the stack passes through. The file is the same on both sides, so another line is another failure. */
export function testFrames(message, testFile) {
  const name = testFile.split("/").at(-1).replace(/[.*+?^$()|[\]\\{}]/g, "\\$&");
  return [...new Set([...String(message ?? "").matchAll(new RegExp(`/${name}:(\\d+:\\d+)`, "g"))].map((m) => m[1]))].sort().join();
}

const sameFailure = (a, b, file) => a.length > 0 && a.length === b.length
  && a.every((m, i) => normalizeFailure(m) !== "" && normalizeFailure(m) === normalizeFailure(b[i]) && testFrames(m, file) === testFrames(b[i], file));

/** A red that may be the machine's time or load and not the code's: a green replay of it says nothing. */
export const isTimeOrLoad = (message) => /timed out|statement timeout|lock timeout|canceling statement|ETIMEDOUT|to be (less|below|at most)/i.test(String(message ?? ""));

/**
 * The verdict of one red. `messages`: its failure messages in the run under judgement; `runs`: the replays on the merge base,
 * `[{ status: "passed"|"failed"|null, messages, broken }]` (status null: no result for that test; broken: the replay had errors
 * outside the test, so its result is not read); `file`: the test file; `testFileSame`: it is the same on the merge base.
 */
export function verdictOf({ messages, runs, file, testFileSame }) {
  if (!testFileSame || !Array.isArray(runs) || runs.length < REPLAYS || runs.some((r) => !r || r.broken || !r.status)) return VERDICTS.unknown;
  if (runs.every((r) => r.status === "failed" && sameFailure(messages, r.messages ?? [], file))) return VERDICTS.red;
  if (runs.every((r) => r.status === "passed") && !messages.some(isTimeOrLoad)) return VERDICTS.green;
  return VERDICTS.unknown;
}

/** The key of one red: its job, and its test with the seed numbers out. */
export const redKey = (job, test) => `${job} :: ${normalizeSeeds(test)}`;

const DB_ENV = {
  postgres: "",
  pglite: " ONDEN_DB_DRIVER=pglite DATABASE_URL=postgres://x@localhost/onden_cloud_test",
  none: " ONDEN_TESTS_WITHOUT_DATABASE=1",
};
export const KNOWN_DBS = Object.keys(DB_ENV);
const packageRelative = (file) => file.replace(/^packages\/[^/]+\//, "");

const shellQuote = (s) => `'${s.replace(/'/g, `'\\''`)}'`;

/** vitest's `-t` pattern for exactly one test of an id (its describes and title, as vitest joins them). */
export const onlyThat = (test) => `^${escapeRegExp(test.split(" > ").slice(1).join(" "))}$`;

/**
 * The arguments that replay exactly one red from its package folder. `-t` skips the file's other tests, which the skip gate does
 * not fail; the tests of this repository may not depend on each other's order (vitest.config.ts shuffles them).
 */
export const replayArgs = ({ test, order }) => ["vitest", "run", packageRelative(testFileOf(test)), "-t", onlyThat(test), `--sequence.seed=${order}`];

/** The same as one shell line, as the known-red list records it. It needs DATABASE_URL set already when db is "postgres". */
export const replayCommand = ({ test, seed, order, db }) => `PROPS_SEED=${seed}${DB_ENV[db]} npx ${replayArgs({ test, order })
  .map((a) => (/^[\w./=-]+$/.test(a) ? a : shellQuote(a))).join(" ")}`;

const escapeRegExp = (s) => s.replace(/[.*+?^$()|[\]\\{}]/g, "\\$&");
/** The known-red signature of a failure: its first line, with numbers and ids left open. */
export function signatureOf(message) {
  const first = String(message ?? "").replace(/\x1b\[[0-9;]*m/g, "").split("\n").find((l) => l.trim()) ?? "";
  return first.trim().slice(0, 200).split(new RegExp(`(${UUID.source}|${HEX.source}|\\d+)`, "gi"))
    .map((part, i) => (i % 2 ? (/^\d+$/.test(part) ? "\\d+" : "[0-9a-f-]+") : escapeRegExp(part))).join("");
}

const jobFamily = (job) => job.replace(/ \(\d+\/\d+\)$/, "");

/**
 * Is every one of these reds main's own?
 *   reds    the failed tests nothing else covers: `[{ job, test, messages, onden }]` (onden: the results report's field)
 *   proof   mains-own.json of the run, or null
 *   run     `{ id, url, sha }` of the run under judgement (sha: its head commit, as GitHub says it)
 *   base    the private merge base of the tested commit and origin/main
 *   changed the batch's files (origin/main to the tested commit); `tree` reads the tested commit (testArea)
 *   sameOnMain(file)  is the file the same on the merge base, on origin/main and in the tested commit (and there)?
 *   entries the known-red list the tested commit holds; `today` Taipei's date; `exists(path)` in the tested commit
 * Returns `{ refusals: [why not], own: [{ test, job, seed, order, db }], record: [known-red entries without issue] }`;
 * `own` and `record` are empty when anything refuses.
 */
export function judgeMainsOwn({ reds, proof, run, base, changed, tree, sameOnMain, entries, today, exists }) {
  const refusals = [];
  const no = (why) => ({ refusals: why, own: [], record: [] });
  if (!proof) return no([`這次 run 沒有重放證明（artifact ${PROOF_ARTIFACT}）`]);
  if (!run?.id || String(proof.runId) !== String(run.id)) return no(["重放證明不是這次 run 寫的"]);
  const baseSha = /^同步：私人庫 ([0-9a-f]{9})/.exec(String(proof.base?.subject ?? ""))?.[1];
  if (!base || !baseSha || !base.startsWith(baseSha)) return no([`重放用的 base（${proof.base?.subject ?? "沒寫"}）不是這班車和 main 的 merge base ${String(base).slice(0, 9)}`]);

  const own = [];
  const byTest = new Map();
  for (const red of reds) {
    const at = `「${red.job}」的 ${red.test}`;
    const file = testFileOf(red.test);
    const { seed, order, db } = { seed: red.onden?.seeds?.props, order: red.onden?.seeds?.order, db: red.onden?.db };
    if (!Number.isInteger(seed) || !Number.isInteger(order) || !KNOWN_DBS.includes(db)) { refusals.push(`${at}：逐則結果沒有記下種子或資料庫種類`); continue; }
    if (String(red.onden.runId) !== String(run.id) || !run.sha || red.onden.sha !== run.sha || proof.sha !== run.sha) { refusals.push(`${at}：逐則結果和重放證明不是同一次 run、同一個 commit`); continue; }
    const seen = (proof.reds ?? []).filter((p) => redKey(p.job, p.test) === redKey(red.job, red.test));
    if (seen.length !== 1) { refusals.push(`${at}：沒有重放到它（cannot tell）`); continue; }
    const p = seen[0];
    if (p.seed !== seed || p.order !== order || p.db !== db) { refusals.push(`${at}：重放用的種子或資料庫和這次紅的不同`); continue; }
    const voided = voiding(changed, file);
    if (voided.length) { refusals.push(`${at}：這班車改到 CI、守門規則或測試輔助檔（${voided.slice(0, 5).join("、")}），不能當作 main 自己的紅`); continue; }
    if (!sameOnMain(file)) { refusals.push(`${at}：測試檔 ${file} 在 main 上不存在，或和這班車的不一樣`); continue; }
    const verdict = verdictOf({ messages: red.messages, runs: p.runs, file, testFileSame: p.testFileSame === true });
    if (verdict !== VERDICTS.red) { refusals.push(`${at}：${verdict}`); continue; }
    const hit = touched(testArea(file, tree), changed);
    if (hit.length) { refusals.push(`${at}：這班車改到它的範圍（${hit.slice(0, 5).join("、")}）`); continue; }
    own.push({ test: red.test, job: red.job, seed, order, db });
    const id = normalizeSeeds(red.test);
    const entry = byTest.get(id) ?? { red, seed, order, db, jobs: new Set() };
    entry.jobs.add(jobFamily(red.job));
    byTest.set(id, entry);
  }
  if (entries.length + byTest.size > MAX_ENTRIES) refusals.push(`main 已知紅清單已有 ${entries.length} 筆，再記 ${byTest.size} 筆超過上限 ${MAX_ENTRIES}`);
  if (refusals.length) return no(refusals);

  const record = [...byTest].map(([id, { red, seed, order, db, jobs }]) => {
    const replay = replayCommand({ test: red.test, seed, order, db });
    return { test: id, jobs: [...jobs].sort(), issue: null, area: [], signature: signatureOf(red.messages[0]),
      evidence: `${run.url} 紅了；合併閘門的重放（artifact ${PROOF_ARTIFACT}）：在 merge base ${base.slice(0, 9)} 上用 \`${replay}\` 兩次都是同樣的紅`,
      added: today, until: addDays(today, TERM_DAYS), replay };
  });
  // An entry the guard lane would refuse is not written down, so it does not let its red through either.
  const invalid = validateList([...entries, ...record.map((e) => ({ ...e, issue: "https://github.com/oandy-rgb/Onden/issues/1" }))], { base: entries, today, exists });
  return invalid.length ? no(invalid.map((m) => `記不進 main 已知紅清單：${m}`)) : { refusals: [], own, record };
}
