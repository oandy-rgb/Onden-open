// How the real-Postgres suite (ci.yml `backend-postgres`) is dealt out to its shards: by how long each test file takes, not by a hash of
// its path. A shard runs several files at once (packages/backend/src/test/helpers/workerDatabase.ts), and the plan balances the sum of
// each shard's file durations. `vitest --shard` (a hash)
// left the slowest shard at 109 minutes beside a fastest one at 56 (public run 50728896796). Here the longest files are placed first, each
// on the shard with the least so far (longest-processing-time-first); the durations come from scripts/ci/pg-shard-durations.json.
// Rules (tests: packages/markdown/src/test/guards/pgShardPlan.guard.test.ts; the guard lane step `real-Postgres shard plan`):
//   - Complete and disjoint: every file the suite selects goes to exactly one shard. A file the durations do not list is still run (it
//     gets the mean of the listed ones); an entry for a file that no longer exists is ignored. Stale durations make a shard slower, never wrong.
//   - Deterministic: the plan depends only on the file list, the durations and the shard count, never on time, order of arrival or randomness,
//     so each shard computes its own list on its own runner and the lists still fit together.
//   - A shard with no file is a mistake (a count larger than the files, or a plan that broke), not a green shard that tested nothing.
// Used by scripts/ci/pgShardPlan.mjs (the CLI) and scripts/ci/pgShardDurations.mjs (writes the durations file).

/** The same for the backend's no-database shards (ci.yml `backend-unit`). */
export const UNIT_DURATIONS_FILE = "scripts/ci/unit-shard-durations.json";
/** A hosted runner against the machine the unit durations were measured on (39 minutes of CI for a 26-minute run, 2026-12-23). */
export const UNIT_WALL_FACTOR = 1.5;
export const UNIT_SLOW_SHARD_WARN_MINUTES = 15;
/** { "<path under packages/backend>": seconds a file took in a measured run (the test results' end − start of the file) }; scripts/ci/pgShardDurations.mjs writes it. */
export const DURATIONS_FILE = "scripts/ci/pg-shard-durations.json";
/** Predicted wall time of a shard: the sum of its files × this + the setup below. A shard runs several files at once, so its wall
 *  time is well under the sum: the suite step's duration over the sum of its files was 0.26 to 0.56 (middle 0.33) over 36 shards of
 *  public runs 51787220207, 51811650539 and 51821657724. It does not see that one long file is a floor for its shard. */
export const WALL_FACTOR = 0.35;
/** checkout, npm ci, building the Postgres image, loading the schema: about 1.5 minutes a shard. */
export const SHARD_SETUP_SECONDS = 90;
/** The frontend files that need a database run in shard 1 after its suite; the plan gives shard 1 this much less, in the plan's own
 *  unit (seconds of files one after another): about 210 s of wall time in the runs above, over WALL_FACTOR. */
export const FRONTEND_DATABASE_SECONDS = 600;
/** Warn (never fail) when the slowest shard is predicted past this many minutes, or this share of the files has no duration. */
export const SLOW_SHARD_WARN_MINUTES = 45;
export const UNLISTED_SHARE_WARN = 0.1;

const byCodePoint = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/** The durations file's text → `{ "<path under packages/backend>": seconds }`; throws with a readable reason when it is anything else. */
export function parseDurations(text, file = DURATIONS_FILE) {
  let root;
  try { root = JSON.parse(text); } catch (e) { throw new Error(`${file} 不是有效的 JSON：${e.message}`); }
  if (!root || typeof root !== "object" || Array.isArray(root)) throw new Error(`${file} 要是 { "檔案路徑": 秒數 } 的物件`);
  for (const [path, seconds] of Object.entries(root)) {
    if (!/^src\/.+\.test\.ts$/.test(path)) throw new Error(`${file}：「${path}」不是 packages/backend 底下的測試檔路徑（src/…test.ts）`);
    if (!Number.isFinite(seconds) || seconds <= 0) throw new Error(`${file}：「${path}」的秒數要是正數，現在是 ${JSON.stringify(seconds)}`);
  }
  return root;
}

/**
 * Files one filter would also select: vitest's positional arguments match any path that CONTAINS them, ignoring case, so a file whose
 * path sits inside another's would run in the shard of both. Returns the `[contained, container]` pairs; none today.
 */
export function ambiguousFilters(files) {
  const lower = files.map((f) => f.toLowerCase());
  const pairs = [];
  files.forEach((f, i) => lower.forEach((other, j) => { if (i !== j && other.includes(lower[i])) pairs.push([f, files[j]]); }));
  return pairs;
}

/**
 * Deal `files` out to `count` shards.
 *   planShards({ files, durations, count })
 *     → { shards: string[][] (each sorted), seconds: number[] (the plan's sum per shard), unlisted: string[], stale: string[], defaultSeconds }
 * `firstShardHead`: seconds already spent in shard 1 before its suite (the frontend database step). Throws for a count that is not a
 * whole number from 1 to the number of files, and for a shard left without a file.
 */
export function planShards({ files, durations, count, firstShardHead = 0 }) {
  const sorted = [...new Set(files)].sort(byCodePoint);
  if (!Number.isInteger(count) || count < 1) throw new Error(`分片數要是正整數，現在是 ${count}`);
  if (sorted.length < count) throw new Error(`只有 ${sorted.length} 個測試檔，分不到 ${count} 個分片`);
  const known = sorted.filter((f) => Object.hasOwn(durations, f));
  const unlisted = sorted.filter((f) => !Object.hasOwn(durations, f));
  const fileSet = new Set(sorted);
  const stale = Object.keys(durations).filter((f) => !fileSet.has(f)).sort(byCodePoint);
  const defaultSeconds = known.length ? Math.round(known.reduce((sum, f) => sum + durations[f], 0) / known.length) : 60;
  const weight = (f) => (Object.hasOwn(durations, f) ? durations[f] : defaultSeconds);
  // Longest first, ties by path; each goes to the shard with the least so far, ties to the lowest number.
  const order = [...sorted].sort((a, b) => weight(b) - weight(a) || byCodePoint(a, b));
  const shards = Array.from({ length: count }, () => []);
  const seconds = Array.from({ length: count }, (_, i) => (i === 0 ? firstShardHead : 0));
  for (const f of order) {
    let at = 0;
    for (let i = 1; i < count; i++) if (seconds[i] < seconds[at]) at = i;
    shards[at].push(f);
    seconds[at] += weight(f);
  }
  shards.forEach((s) => s.sort(byCodePoint));
  const empty = shards.findIndex((s) => s.length === 0);
  if (empty >= 0) throw new Error(`分片 ${empty + 1} 沒有分到任何測試檔：不當成綠（設定錯誤）`);
  return { shards, seconds, unlisted, stale, defaultSeconds };
}

/** The plan's own claim, checked: the shards together are exactly `files`, each once. Returns one message per problem; [] when it holds. */
export function planProblems(files, shards) {
  const problems = [];
  const want = new Set(files);
  const seen = new Map();
  shards.forEach((s, i) => s.forEach((f) => {
    if (seen.has(f)) problems.push(`${f} 同時在分片 ${seen.get(f) + 1} 和 ${i + 1}`);
    seen.set(f, i);
    if (!want.has(f)) problems.push(`${f} 不在測試檔清單裡，卻被分到分片 ${i + 1}`);
  }));
  for (const f of want) if (!seen.has(f)) problems.push(`${f} 沒有分到任何分片：它不會被跑到`);
  shards.forEach((s, i) => { if (s.length === 0) problems.push(`分片 ${i + 1} 沒有分到任何測試檔`); });
  return problems;
}

/** Predicted minutes of a shard whose plan sums to `seconds`. */
export const predictedMinutes = (seconds, factor = WALL_FACTOR) => (seconds * factor + SHARD_SETUP_SECONDS) / 60;

/** Non-blocking remarks on a plan: the durations are old when a shard is predicted slow or many files are not listed. */
export function planWarnings({ shards, seconds, unlisted, stale }, fileCount, { file = DURATIONS_FILE, factor = WALL_FACTOR, slowMinutes = SLOW_SHARD_WARN_MINUTES } = {}) {
  const warnings = [];
  const slowest = Math.max(...seconds.map((x) => predictedMinutes(x, factor)));
  if (slowest > slowMinutes) warnings.push(`最慢的分片預估 ${slowest.toFixed(0)} 分鐘（超過 ${slowMinutes}）：耗時資料可能過時，照 docs/agents/testing.md 更新 ${file}`);
  if (unlisted.length > UNLISTED_SHARE_WARN * fileCount) warnings.push(`${unlisted.length} 個測試檔（${Math.round((100 * unlisted.length) / fileCount)}%）不在 ${file} 裡，用平均耗時估：照 docs/agents/testing.md 更新`);
  if (stale.length > UNLISTED_SHARE_WARN * fileCount) warnings.push(`${file} 有 ${stale.length} 筆對應的測試檔已不存在（會被忽略）：照 docs/agents/testing.md 更新`);
  return warnings;
}
