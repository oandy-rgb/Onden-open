// 隨機並行歷史：我們的引擎、參考實作（FugueMax 版）、diamond-types 逐字相同（提案 eg-walker-step2-2026-12-20 第 3.6 節）。
// CI 每次跑（ci.yml 的 eg-walker-compare），每次換種子；紅了不重試，照印出的指令重放。不用網路、不用 trace。
//   npm run test:compare
//   PROPS_SEED=<種子> PRODUCT_N=1 npm run test:compare   重放一組
//   PROPS_SEED=<種子> npm run test:compare               重放「故意寫壞」那一項（少於 500 組會略過它，所以不加 PRODUCT_N）
//   PRODUCT_N=<組數>、PRODUCT_N_FACTOR=10                組數（手動與每天的排程用十倍）
import test from "node:test";
import assert from "node:assert/strict";
import { HISTORY_SHAPES, shapesOf, wideHistory, type Shape } from "../../../../../../packages/backend/src/test/helpers/replayHistories.js";
import { PROPS_SEED } from "../../../../../../scripts/lib/testSeed.mjs";
import { BREAKS, brokenEngine } from "./breaks.js";
import { differs, report, runAll, shrink } from "./differ.js";
import { ENGINES, textAt } from "./engines.js";

/** 量出來的：這個數字在 CI 的機器上約一到兩分鐘（README「產品引擎的比對」）。 */
const PER_RUN = 55_000;
/** 組數不是正整數（0、空字串、打錯字、倍數 0）就不跑：比了 0 組不能算綠。 */
function historyCount(): number {
  const { PRODUCT_N, PRODUCT_N_FACTOR } = process.env;
  const n = PRODUCT_N !== undefined ? Number(PRODUCT_N) : PER_RUN * Number(PRODUCT_N_FACTOR ?? 1);
  if (!Number.isSafeInteger(n) || n <= 0) {
    throw new Error(`組數要是正整數，現在是 ${n}（PRODUCT_N=${JSON.stringify(PRODUCT_N)}、PRODUCT_N_FACTOR=${JSON.stringify(PRODUCT_N_FACTOR)}）`);
  }
  return n;
}
const N = historyCount();
/** 第 i 組的種子：任何一組都能單獨當 PROPS_SEED 重放。 */
const seedAt = (i: number) => ((PROPS_SEED - 1 + i) % (2 ** 31 - 2)) + 1;
const historyOf = (seed: number) => wideHistory(seed, textAt);
/** 每種形狀至少要出現在這麼多（千分之幾）的歷史裡；少於這個表示產生器不再做它了。 */
const AT_LEAST: Record<Shape, number> = {
  "two writers": 50, "six or more writers": 200, "a branch eight versions apart": 100, "a merge of merges": 200, "inserts at one place": 50,
  "overlapping deletes": 20, "a delete over where another typed": 20, undo: 100, emoji: 200, "combining characters": 100, CRLF: 100,
  "empty text": 80, "replace all": 100, "paste of many lines": 100, "a list": 200, "a table": 100, "a code fence": 100,
  "three or more places in one save": 100, "a writer concurrent with themselves": 50, "Chinese outside the basic plane": 100, "two hundred edits or more": 0.2,
};
/** 故意寫壞的引擎要在這麼多組裡抓到。最少見的一種（右原點）量到約每 250 組一次，換種子不會偶爾漏掉。 */
const CAUGHT_WITHIN = 20_000;
/** 重放單一組時不檢查出現率、也不跑故意寫壞的版本。 */
const few = N < 500 && `只有 ${N} 組`;
/** 最少見的形狀（長歷史）要上萬組才穩。 */
const fewForShapes = N < 10_000 && `只有 ${N} 組`;

const counts = new Map<Shape, number>(HISTORY_SHAPES.map((s) => [s, 0]));
/** 比對跑完了全部 N 組：中途紅掉時，下面的出現次數只是一部分。 */
let compared = false;

test(`隨機並行歷史 ${N} 組：${ENGINES.map((e) => e.name).join("、")} 逐字相同`, () => {
  console.log(`[compare] 第一個種子 ${seedAt(0)}，共 ${N} 組`);
  const started = Date.now();
  let edits = 0;
  let histories = 0;
  for (let i = 0; i < N; i++) {
    const seed = seedAt(i);
    let history;
    try {
      history = historyOf(seed);
    } catch (error) {
      assert.fail(`種子 ${seed} 的歷史產生不出來（產生器或參考實作）：${error instanceof Error ? error.stack : error}`);
    }
    edits += history.edits.length;
    for (const shape of shapesOf(history)) counts.set(shape, counts.get(shape)! + 1);
    // 第一個不同就停：後面的多半是同一個原因，種子已經足夠重現。
    if (differs(runAll(history, ENGINES))) assert.fail(report(seed, history, ENGINES));
    histories++;
  }
  assert.equal(histories, N, "實際比過的組數和要求的不同");
  compared = true;
  console.log(`[compare] 相同：${histories} 組歷史、${edits} 筆修改、${((Date.now() - started) / 1000).toFixed(1)} 秒`);
});

test("產生器走到實際使用會碰到的每一種情形", { skip: fewForShapes }, () => {
  assert.ok(compared, "比對沒跑完（見上一個紅），出現次數不完整");
  console.log(`[compare] 各種情形出現在幾組歷史裡（共 ${N} 組）：\n${HISTORY_SHAPES.map((s) => `  ${s}: ${counts.get(s)}`).join("\n")}`);
  assert.deepEqual(HISTORY_SHAPES.filter((s) => counts.get(s)! * 1000 < AT_LEAST[s] * N).map((s) => `${s}: ${counts.get(s)}`), []);
});

test("故意寫壞的引擎，每一種都會讓比對變紅", { skip: few }, async () => {
  const replay = `重放：PROPS_SEED=${seedAt(0)} npm run test:compare（不要加 PRODUCT_N：少於 500 組會略過這一項）`;
  const rows: string[] = [];
  for (const spec of BREAKS) {
    const broken = await brokenEngine(spec);
    const engines = [broken, ...ENGINES.filter((e) => !e.ours)];
    const started = Date.now();
    let found = 0;
    for (let i = 0; i < CAUGHT_WITHIN && !found; i++) {
      const history = historyOf(seedAt(i));
      // 兩份官方彼此相同、只有寫壞的不同，才算抓到：官方自己當掉不能算數。
      const [mine, max, dts] = runAll(history, engines);
      if (max!.text !== null && max!.text === dts!.text && mine!.text !== max!.text) found = i + 1;
    }
    assert.ok(found, `${spec.what}：${CAUGHT_WITHIN} 組都沒抓到。${replay}`);
    const caught = Date.now() - started;
    const small = shrink(historyOf(seedAt(found - 1)), engines, 10_000);
    assert.ok(differs(runAll(small, engines)), `${spec.what}：縮小後的歷史應該還是紅的。${replay}`);
    rows.push(`  ${spec.what}｜第 ${found} 組抓到｜${caught} ms｜縮到 ${small.edits.length} 筆修改`);
  }
  console.log(`[compare] 故意寫壞的版本：\n${rows.join("\n")}`);
});
