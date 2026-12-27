// 隨機測試的種子：所有套件（markdown、site、backend、frontend）與 e2e 腳本的唯一來源。
// 業主 2026-11-18 決定「種子都隨機」：每次執行取一個新的種子，開頭印一次；紅燈是發現，不重試、不改回固定種子。
//
// 重現（變數一律是整數）：
//   PROPS_SEED=<n>   整輪用這個種子（fast-check 的屬性、模擬器、fuzz、e2e 腳本沒另設時都從它來）
//   各檔自己的重放變數（SYNC_SIM_SEED、DS_SEED、ONDEN_SAW_SEED、E2E_RANDOM_SEED、FUZZ_SEED、SEED…）
//   只蓋過那一個檔：seedFrom("<變數>")。清單與用法在 docs/agents/testing.md「種子」。
//   PROPS_RUNS=<n>   每個屬性跑幾次（預設 200）
//   PROPS_INCLUDE_KNOWN=1  隨機回合不再排除已知問題（每個排除在同檔有一個 it.fails 釘著）
//   PROPS_ALL_FRESH=1      每天的排程（ci.yml extended=daily）：已知類別清單上的測試也用新種子
//
// 已知類別（業主 2026-11-30）：已知、還沒修的缺陷一直讓某個隨機屬性在新種子上紅，就把它列進
// scripts/known-class-seeds-baseline.json（測試、issue、今天會過的種子、同檔釘住它的 it.fails）。PR 的執行裡
// 那個屬性用列出的種子（knownClassSeed），其他隨機測試照舊用新種子；每天的排程全部用新種子。開頭印出哪些用了列出的種子，
// PR 的執行不會悄悄少探索。清單只准減少；修好時 it.fails 轉紅、改成 it，守門（knownClassSeeds.guard.test.ts）就要求刪掉那一筆。
//
// 一輪一個種子：vitest／playwright 的設定檔呼叫 pinRunSeed()，種子寫進 process.env，之後才開的 worker 繼承它，
// 所以同一輪每個測試檔的種子相同、只印一次。沒經過設定檔（直接 node 一支腳本）時，載入這個模組就會取一個並印出。
import { randomInt } from "node:crypto";
import knownClassList from "../known-class-seeds-baseline.json" with { type: "json" };

const MAX_SEED = 2 ** 31 - 1;
const PRINTED = "ONDEN_TEST_SEED_PRINTED";

/** PROPS_ALL_FRESH=1 (the daily scheduled run): the known-class list is ignored, every randomized test takes the run's seed. */
export const ALL_FRESH = process.env.PROPS_ALL_FRESH === "1";
/**
 * How much a long test does: `full` in the daily scheduled run, `everyday` in every other one. For a file that would hold up a whole
 * real-Postgres shard (its time is a floor for the shard: scripts/ci/pgShardLib.mjs).
 * @param {number} full
 * @param {number} everyday
 */
export const dailyOr = (full, everyday) => (ALL_FRESH ? full : everyday);

/** The known-class list: `{ "<test>": { file, issues, pins, seed } }`, seeds written as strings so the ratchet reads them as values, not counts. */
export const KNOWN_CLASSES = knownClassList.classes;

/** A replay variable's whole number, `undefined` when unset or empty; anything else set there is a mistake worth stopping for. */
function readSeed(name) {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === "") return undefined;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 0 || n > MAX_SEED) throw new Error(`${name}=${raw}: a seed is a whole number from 0 to ${MAX_SEED}`);
  return n;
}

/** This run's seed: PROPS_SEED when set, else a fresh one written to PROPS_SEED so workers started later share it. Prints it once per run. */
export function pinRunSeed() {
  let seed = readSeed("PROPS_SEED");
  if (seed === undefined) {
    seed = randomInt(1, MAX_SEED);
    process.env.PROPS_SEED = String(seed);
  }
  // stderr: vitest and playwright show it unfiltered, and it is the one thing needed to replay a red run.
  if (process.env[PRINTED] !== String(seed)) {
    process.env[PRINTED] = String(seed);
    process.stderr.write(`[seed] PROPS_SEED=${seed} (replay this run: PROPS_SEED=${seed})\n`);
    process.stderr.write(knownClassLine());
  }
  return seed;
}

export const PROPS_SEED = pinRunSeed();

/** The one line saying which listed tests skip exploration in this run (a PR run), or that none does (the daily run). */
function knownClassLine() {
  const names = Object.keys(KNOWN_CLASSES);
  if (names.length === 0) return "";
  if (ALL_FRESH) return `[seed] PROPS_ALL_FRESH=1: the ${names.length} known-class tests take this run's seed too\n`;
  const listed = names.map((name) => `[seed]   ${name} (#${KNOWN_CLASSES[name].issues.join(", #")}): seed ${KNOWN_CLASSES[name].seed}\n`);
  return `[seed] these ${names.length} known-class tests run on their listed seed, not this run's (scripts/known-class-seeds-baseline.json; PROPS_ALL_FRESH=1 explores them too):\n${listed.join("")}`;
}

/**
 * The seed of a listed known-class test: its listed seed in a PR run, the run's seed with PROPS_ALL_FRESH=1.
 * A name that is not on the list throws: the entry was removed while the test still asks for it.
 *   for (let seed = knownClassSeed("inkChunks: one stroke changes few chunks"), end = seed + 60; seed < end; seed++) …
 */
export function knownClassSeed(name) {
  const entry = KNOWN_CLASSES[name];
  if (!entry) throw new Error(`knownClassSeed("${name}"): not on scripts/known-class-seeds-baseline.json. When its class is fixed, drop the call too, so the test takes the run's seed.`);
  if (ALL_FRESH) return PROPS_SEED;
  return Number(entry.seed);
}

/**
 * The seed a randomized test starts from: its own replay variable `name` when set, else the run's seed, or, for a listed
 * known-class test (`knownClass`), knownClassSeed(knownClass).
 */
export function seedFrom(name, knownClass) {
  return readSeed(name) ?? (knownClass === undefined ? PROPS_SEED : knownClassSeed(knownClass));
}

/**
 * A literal seed that is fixed test data, not a randomized run: it builds one fixed input, or replays one regression case.
 * `reason` says which in one line; the seed guard (packages/markdown/src/test/guards/seedRandom.guard.test.ts) accepts a
 * literal seed only here, with a reason.
 *   const sim = pdfInkSim({ seed: fixedCase(21, "the envelope the size budget was measured on") });
 */
export function fixedCase(seed, reason) {
  if (!reason) throw new Error("fixedCase needs a reason");
  return seed;
}

const positive = (raw, fallback) => {
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 ? n : fallback;
};

/** Runs per property (PROPS_RUNS, default 200). */
export const PROPS_RUNS = positive(process.env.PROPS_RUNS, 200);

/** PROPS_INCLUDE_KNOWN=1: random runs stop leaving out the known defects their file pins with an itFailsBecause. */
export const INCLUDE_KNOWN = process.env.PROPS_INCLUDE_KNOWN === "1";

/** Makes fast-check's own default seed this run's seed, so an `fc.assert` that names no seed replays with PROPS_SEED too. Call from a setup file. */
export function seedFastCheck(fc) {
  fc.configureGlobal({ ...fc.readConfigureGlobal(), seed: PROPS_SEED });
}
