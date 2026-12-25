// How ci.yml's real-Postgres shards are dealt out (scripts/ci/pgShardLib.mjs, scripts/ci/pgShardPlan.mjs, scripts/ci/pgShardDurations.mjs):
// by each file's recorded duration, and every file of the suite in exactly one shard whatever the durations say. Each rule has its negative
// control here: take the rule out of pgShardLib.mjs and that case goes red. The same completeness check runs on the real files in the guard
// lane (`node scripts/ci/pgShardPlan.mjs check`), where the suite's file list comes from vitest itself.
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  DURATIONS_FILE, FRONTEND_DATABASE_SECONDS, UNIT_DURATIONS_FILE, WALL_FACTOR, ambiguousFilters, parseDurations, planProblems, planShards, planWarnings, predictedMinutes,
} from "../../../../../scripts/ci/pgShardLib.mjs";
import { POSTGRES_SHARDS, UNIT_SHARDS } from "../../../../../scripts/ci/knownRedLib.mjs";

const root = join(import.meta.dirname, "../../../../..");
const names = (n: number, prefix = "src/test/f") => Array.from({ length: n }, (_, i) => `${prefix}${String(i).padStart(3, "0")}.integration.test.ts`);
/** A fixed spread of durations: a few long files, many short ones. */
const spread = (files: string[]) => Object.fromEntries(files.map((f, i) => [f, i % 50 === 0 ? 1200 : 1 + ((i * 37) % 90)]));
const flat = (shards: string[][]) => shards.flat().sort();

describe("every file of the suite runs in exactly one shard", () => {
  const files = names(300);
  const durations = spread(files);

  it("the shards together are the file list, each file once, and no shard is empty", () => {
    for (const count of [1, 2, 7, 12, 40]) {
      const { shards } = planShards({ files, durations, count });
      expect(shards).toHaveLength(count);
      expect(planProblems(files, shards)).toEqual([]);
      expect(flat(shards)).toEqual([...files].sort());
    }
  });

  it("a file with no recorded duration is still run (the others' mean stands in), and an entry for a file that is gone is ignored", () => {
    const fresh = ["src/test/brandNew.integration.test.ts", "src/test/alsoNew.test.ts"];
    const withGone = { ...durations, "src/test/deleted.integration.test.ts": 5000 };
    const plan = planShards({ files: [...files, ...fresh], durations: withGone, count: 12 });
    expect(flat(plan.shards)).toEqual([...files, ...fresh].sort());
    expect(plan.unlisted).toEqual([...fresh].sort());
    expect(plan.stale).toEqual(["src/test/deleted.integration.test.ts"]);
    expect(flat(plan.shards)).not.toContain("src/test/deleted.integration.test.ts");
    // The deleted file's 5000 seconds took no room: the shards are as even as without it.
    const without = planShards({ files: [...files, ...fresh], durations, count: 12 });
    expect(plan.seconds).toEqual(without.seconds);
  });

  it("with no duration file content at all, every file is still run", () => {
    const { shards, unlisted } = planShards({ files, durations: {}, count: 12 });
    expect(flat(shards)).toEqual([...files].sort());
    expect(unlisted).toHaveLength(files.length);
  });

  it("planProblems names a file that is dropped, run twice, not in the suite, or a shard left empty", () => {
    const { shards } = planShards({ files, durations, count: 4 });
    const dropped = shards.map((s, i) => (i === 0 ? s.slice(1) : s));
    expect(planProblems(files, dropped).join()).toMatch(/沒有分到任何分片/);
    const twice = shards.map((s, i) => (i === 1 ? [...s, shards[0][0]] : s));
    expect(planProblems(files, twice).join()).toMatch(/同時在分片 1 和 2/);
    expect(planProblems(files, shards.map((s, i) => (i === 2 ? [...s, "src/test/ghost.test.ts"] : s))).join()).toMatch(/ghost\.test\.ts 不在測試檔清單裡/);
    expect(planProblems(files, [...shards, []]).join()).toMatch(/分片 5 沒有分到任何測試檔/);
  });
});

describe("the plan is the same wherever it is worked out", () => {
  const files = names(800);
  const durations = spread(files);
  const reversed = (o: Record<string, number>) => Object.fromEntries(Object.entries(o).reverse());

  it("does not depend on the order of the file list or of the durations file's keys", () => {
    const a = planShards({ files, durations, count: 12, firstShardHead: FRONTEND_DATABASE_SECONDS });
    const b = planShards({ files: [...files].reverse(), durations: reversed(durations), count: 12, firstShardHead: FRONTEND_DATABASE_SECONDS });
    const c = planShards({ files: [...files, ...files], durations, count: 12, firstShardHead: FRONTEND_DATABASE_SECONDS });
    expect(b.shards).toEqual(a.shards);
    expect(c.shards).toEqual(a.shards);
  });

  it("each shard, working out the whole plan alone, takes its own part: the parts are disjoint and complete", () => {
    const parts = Array.from({ length: 12 }, (_, i) => planShards({ files: [...files].sort(() => (i % 2 ? 1 : -1)), durations, count: 12 }).shards[i]);
    expect(planProblems(files, parts)).toEqual([]);
  });

  it("puts the longest files first on the shard with the least: files of equal length with 12 shards land twelve apart, not together", () => {
    const equal = names(24);
    const { shards } = planShards({ files: equal, durations: Object.fromEntries(equal.map((f) => [f, 100])), count: 12 });
    expect(shards.every((s) => s.length === 2)).toBe(true);
  });

  it("shard 1's head start (the frontend database step) takes room from shard 1: it gets less file time than without it", () => {
    const withHead = planShards({ files, durations, count: 12, firstShardHead: FRONTEND_DATABASE_SECONDS }).seconds;
    const noHead = planShards({ files, durations, count: 12 }).seconds;
    expect(withHead[0] - FRONTEND_DATABASE_SECONDS).toBeLessThan(noHead[0]);
    expect(withHead[0]).toBeGreaterThanOrEqual(FRONTEND_DATABASE_SECONDS);
  });
});

describe("a plan that left a shard with nothing, or cannot be made, is refused instead of green", () => {
  it("more shards than files, a count that is not a whole number, and a shard that got no file all throw", () => {
    expect(() => planShards({ files: names(3), durations: {}, count: 4 })).toThrow(/分不到 4 個分片/);
    expect(() => planShards({ files: names(10), durations: {}, count: 0 })).toThrow(/正整數/);
    expect(() => planShards({ files: names(10), durations: {}, count: 2.5 })).toThrow(/正整數/);
    // Shard 1 starts with so much work that the others take every file.
    expect(() => planShards({ files: names(3), durations: Object.fromEntries(names(3).map((f) => [f, 10])), count: 3, firstShardHead: 100000 })).toThrow(/分片 1 沒有分到任何測試檔/);
  });
});

describe("a vitest file filter selects the files whose path contains it", () => {
  it("names a file whose path (any case) is inside another's, which would run in two shards", () => {
    expect(ambiguousFilters(["src/test/a.test.ts", "src/test/x/src/test/a.test.ts"])).toEqual([["src/test/a.test.ts", "src/test/x/src/test/a.test.ts"]]);
    expect(ambiguousFilters(["src/test/Foo.test.ts", "src/test/foo.test.ts"]).length).toBe(2);
    expect(ambiguousFilters(["src/test/a.test.ts", "src/test/b.test.ts", "src/test/sub/a.test.ts"])).toEqual([]);
  });
});

describe("old durations make a shard slower, and say so; they never fail the run", () => {
  const files = names(100);
  const healthy = () => planShards({ files, durations: spread(files), count: 12 });

  it("a healthy plan has no remark; a plan with too many unlisted or stale entries, or a slow shard, has one", () => {
    expect(planWarnings(healthy(), files.length)).toEqual([]);
    expect(planWarnings(planShards({ files, durations: {}, count: 12 }), files.length).join()).toMatch(/不在 .* 裡/);
    expect(planWarnings({ ...healthy(), stale: names(20, "src/test/gone") }, files.length).join()).toMatch(/已不存在/);
    const slow = { ...healthy(), seconds: [4 * 3600, ...healthy().seconds.slice(1)] };
    expect(planWarnings(slow, files.length).join()).toMatch(/最慢的分片預估/);
  });

  it("the durations file is only paths and seconds, and a malformed one is refused", () => {
    expect(() => parseDurations("not json")).toThrow(/不是有效的 JSON/);
    expect(() => parseDurations("[]")).toThrow(/物件/);
    expect(() => parseDurations(JSON.stringify({ "src/test/a.test.ts": 0 }))).toThrow(/正數/);
    expect(() => parseDurations(JSON.stringify({ "src/test/a.test.ts": "12" }))).toThrow(/正數/);
    expect(() => parseDurations(JSON.stringify({ "../outside.test.ts": 3 }))).toThrow(/測試檔路徑/);
    expect(() => parseDurations(JSON.stringify({ "src/test/a.test.ts": { seconds: 3 } }))).toThrow(/正數/);
  });

  it("the file in the repository parses, lists only src/…test.ts paths with positive seconds, and is sorted (so a refresh diffs cleanly)", () => {
    const text = readFileSync(join(root, DURATIONS_FILE), "utf8");
    const durations = parseDurations(text);
    const keys = Object.keys(durations);
    expect(keys.length).toBeGreaterThan(500);
    expect(keys).toEqual([...keys].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)));
    expect(Object.values(durations).every((s) => Number.isInteger(s))).toBe(true);
  });
});

describe("the real suite: node scripts/ci/pgShardPlan.mjs", () => {
  it("check passes on this branch (the guard lane runs the same command): complete, disjoint, nothing empty", () => {
    // Without the vitest of the surrounding run: it lists the backend's files itself.
    const { VITEST, VITEST_WORKER_ID, VITEST_POOL_ID, ...env } = process.env;
    void [VITEST, VITEST_WORKER_ID, VITEST_POOL_ID];
    const out = execFileSync(process.execPath, [join(root, "scripts/ci/pgShardPlan.mjs"), "check"], { env, encoding: "utf8" });
    expect(out).toMatch(new RegExp(`分到 ${POSTGRES_SHARDS} 片.*不漏不重`));
  });

  it("a shard's own list, asked for on its own, is a part of the suite and disjoint from another shard's (all twelve together: `check` above)", () => {
    const { VITEST, VITEST_WORKER_ID, VITEST_POOL_ID, ...env } = process.env;
    void [VITEST, VITEST_WORKER_ID, VITEST_POOL_ID];
    const ask = (n: number) => {
      const r = spawnSync(process.execPath, [join(root, "scripts/ci/pgShardPlan.mjs"), String(n), String(POSTGRES_SHARDS)], { env, encoding: "utf8" });
      expect(r.status).toBe(0);
      return r.stdout.split("\n").filter(Boolean);
    };
    const [one, last] = [ask(1), ask(POSTGRES_SHARDS)];
    const all = execFileSync(process.execPath, [join(root, "node_modules/vitest/vitest.mjs"), "list", "--filesOnly"], { cwd: join(root, "packages/backend"), env, encoding: "utf8" })
      .split("\n").filter((l) => /\.test\.ts$/.test(l.trim())).map((l) => l.trim());
    expect(one.length).toBeGreaterThan(0);
    expect(last.length).toBeGreaterThan(0);
    expect(one.filter((f) => last.includes(f))).toEqual([]);
    expect([...one, ...last].every((f) => all.includes(f))).toBe(true);
  });

  it("the unit shards: check covers them, and all their lists together are the suite, each file once", () => {
    const { VITEST, VITEST_WORKER_ID, VITEST_POOL_ID, ...env } = process.env;
    void [VITEST, VITEST_WORKER_ID, VITEST_POOL_ID];
    const lists = Array.from({ length: UNIT_SHARDS }, (_, i) => execFileSync(process.execPath, [join(root, "scripts/ci/pgShardPlan.mjs"), "unit", String(i + 1), String(UNIT_SHARDS)], { env, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).split("\n").filter(Boolean));
    const all = execFileSync(process.execPath, [join(root, "node_modules/vitest/vitest.mjs"), "list", "--filesOnly"], { cwd: join(root, "packages/backend"), env, encoding: "utf8" })
      .split("\n").map((l) => l.trim()).filter((l) => /\.test\.ts$/.test(l));
    expect(planProblems(all, lists)).toEqual([]);
    const durations = parseDurations(readFileSync(join(root, UNIT_DURATIONS_FILE), "utf8"), UNIT_DURATIONS_FILE);
    expect(Object.keys(durations).length).toBeGreaterThan(500);
  }, 300_000);

  it("a shard number outside 1..count, and a missing argument, exit non-zero without a list", () => {
    const run = (...args: string[]) => spawnSync(process.execPath, [join(root, "scripts/ci/pgShardPlan.mjs"), ...args], { encoding: "utf8" });
    const outside = run("13", "12");
    expect(outside.status).toBe(1);
    expect(outside.stdout).toBe("");
    expect(run().status).toBe(2);
  });
});

describe("refreshing the durations (scripts/ci/pgShardDurations.mjs)", () => {
  let dir = "";
  afterEach(() => { if (dir) rmSync(dir, { recursive: true, force: true }); dir = ""; });

  it("reads the shards' backend-postgres.json files of a downloaded run and prints only paths and whole seconds, sorted; other files are ignored", () => {
    dir = mkdtempSync(join(tmpdir(), "pgdur-"));
    const report = (rows: [string, number][]) => JSON.stringify({ testResults: rows.map(([name, ms]) => ({ name: `/home/runner/work/Onden-open/Onden-open/packages/backend/${name}`, startTime: 1000, endTime: 1000 + ms })) });
    mkdirSync(join(dir, "test-results-backend-postgres-1"));
    mkdirSync(join(dir, "test-results-backend-postgres-2"));
    writeFileSync(join(dir, "test-results-backend-postgres-1", "backend-postgres.json"), report([["src/test/b.integration.test.ts", 90400], ["src/test/a.test.ts", 120]]));
    writeFileSync(join(dir, "test-results-backend-postgres-1", "frontend-database.json"), report([["src/test/ignored.test.ts", 99999]]));
    writeFileSync(join(dir, "test-results-backend-postgres-2", "backend-postgres.json"), report([["src/test/c.test.ts", 2600]]));
    const out = execFileSync(process.execPath, [join(root, "scripts/ci/pgShardDurations.mjs"), dir, "--print"], { encoding: "utf8" });
    expect(JSON.parse(out)).toEqual({ "src/test/a.test.ts": 1, "src/test/b.integration.test.ts": 90, "src/test/c.test.ts": 3 });
    expect(Object.keys(JSON.parse(out))).toEqual(["src/test/a.test.ts", "src/test/b.integration.test.ts", "src/test/c.test.ts"]);
    expect(() => parseDurations(out)).not.toThrow();
  });

  it("a folder with no backend-postgres.json is refused, not written as an empty file", () => {
    dir = mkdtempSync(join(tmpdir(), "pgdur-"));
    const r = spawnSync(process.execPath, [join(root, "scripts/ci/pgShardDurations.mjs"), dir, "--print"], { encoding: "utf8" });
    expect(r.status).toBe(1);
    expect(r.stdout).toBe("");
  });
});

describe("what the plan predicts", () => {
  it("is the sum of the files times the measured factor plus the setup, in minutes", () => {
    expect(predictedMinutes(0)).toBeCloseTo(1.5, 5);
    expect(predictedMinutes(3000)).toBeCloseTo((3000 * WALL_FACTOR + 90) / 60, 5);
  });
});
