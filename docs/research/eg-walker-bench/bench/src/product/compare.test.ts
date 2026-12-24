// 產品的重播引擎對官方實作（提案 eg-walker-step2-2026-12-20 第 3.6 節）。只在測試裡比，伺服器不載入這些實作。
//   npm run test:product            （trace 要先 ./scripts/fetch-data.sh，沒有就失敗，不跳過）
//   PRODUCT_N=20000 npm run test:product   隨機歷史加量
import test from "node:test";
import assert from "node:assert/strict";
import { replayMerge } from "../../../../../../packages/backend/src/services/bodyReplay/index.js";
import { randomHistory, RIGHT_ORIGIN_CASE, type History } from "../../../../../../packages/backend/src/test/helpers/replayHistories.js";
import { loadDt } from "../dtLoader.node.js";
import { dtBuild } from "../impls.js";
import { buildRefLog, ref } from "../refAdapter.js";
import type { History as BenchHistory, PatchOp, Txn } from "../types.js";
import { fixedCase, PROPS_SEED } from "../../../../../../scripts/lib/testSeed.mjs";
import { BASE, TRACES, UNBOUNDED, origin, traceEdits } from "./load.js";
import { checkoutFugueMax } from "./referenceMax.js";

const N = Number(process.env.PRODUCT_N ?? 2000);
// 每次新的隨機歷史（PROPS_SEED=<印出的種子> 重放）。
const FIRST = PROPS_SEED;

for (const id of TRACES) {
  test(`trace ${id}：產品引擎逐字等於預期文字`, () => {
    const { edits, endContent } = traceEdits(id);
    const result = replayMerge({ base: BASE, edits }, UNBOUNDED);
    assert.ok(result.ok, result.ok ? "" : result.reason);
    assert.ok(result.text === endContent, `${id}: 文字不同`);
  });
}

/** 同一段歷史給參考實作與 diamond-types：一個版本一筆交易，位置換成逐步套用的座標；起點是第一筆。 */
function benchHistory(h: History): { history: BenchHistory; textBefore: string[] } {
  const txns: Txn[] = [];
  const textBefore: string[] = [];
  const endOf = new Map<string, number>();
  let lv = 0;
  const add = (key: string, agent: string, parents: string[], ops: PatchOp[], before: string) => {
    const units = ops.reduce((n, o) => n + (o[1] > 0 ? o[1] : o[2].length), 0);
    if (units === 0) return;
    txns.push({ agent, start: lv, parents: parents.map((p) => endOf.get(p)!), ops });
    textBefore.push(before);
    lv += units;
    endOf.set(key, lv - 1);
  };
  // 起點空字串時用一個固定的字開頭，兩邊都多這個字（它排最前面，比對時去掉）。
  add(h.base.key, "0", [], [[0, 0, "^" + h.base.text]], "");
  for (const e of h.edits) {
    const ops: PatchOp[] = [];
    let offset = 1;
    for (const [pos, del, ins] of e.ops) {
      if (del > 0) ops.push([pos + offset, del, ""]);
      if (ins !== "") ops.push([pos + offset, 0, ins]);
      offset += ins.length - del;
    }
    add(e.key, origin(e.key.split(":")[1]!), [...e.parents], ops, "^" + e.before);
  }
  return { history: { txns }, textBefore };
}

const dt = await loadDt();

/** 同一段歷史在四份實作算出的文字。 */
function four(h: History): { ours: string; max: string; dts: string; fugue: string } {
  const result = replayMerge({ base: h.base, edits: h.edits });
  assert.ok(result.ok, result.ok ? "" : result.reason);
  const { history, textBefore } = benchHistory(h);
  const branch = dtBuild(dt, history, (i) => textBefore[i]!).ol.checkout();
  const dts = branch.get().slice(1);
  branch.free();
  const log = buildRefLog(history);
  return { ours: result.text, max: checkoutFugueMax(log).slice(1), dts, fugue: ref.checkoutSimpleString(log).slice(1) };
}
const historyOf = (seed: number) => randomHistory(seed, 6 + (seed % 20));

test(`隨機並行歷史 ${N} 組：產品引擎、參考實作（FugueMax 版）、diamond-types 逐字相同`, () => {
  const differ: string[] = [];
  let edits = 0;
  let fugueOnly = 0;
  for (let seed = FIRST; seed < FIRST + N && differ.length <= 10; seed++) {
    const h = historyOf(seed);
    edits += h.edits.length;
    const { ours, max, dts, fugue } = four(h);
    if (ours !== max) differ.push(`seed=${seed} 對參考實作（FugueMax 版）不同`);
    if (ours !== dts) differ.push(`seed=${seed} 對 diamond-types 不同`);
    if (ours !== fugue) fugueOnly++;
  }
  console.log(`比了 ${N} 組、${edits} 個版本；其中 ${fugueOnly} 組和原樣的參考實作（Fugue 版右原點）不同`);
  assert.deepEqual(differ, []);
});

// 第 3.6 節 (a)：已知差別的輸入收進測試。我們要的是 FugueMax 那一邊（diamond-types 也是）；原樣的參考實作是 Fugue 版。
for (const [name, h] of [["最短的例子（4 個版本）", RIGHT_ORIGIN_CASE], ["固定例子 737", historyOf(fixedCase(737, "分得出兩種右原點的歷史"))], ["固定例子 1537", historyOf(fixedCase(1537, "分得出兩種右原點的歷史"))]] as const) {
  test(`${name}：兩種右原點算出不同文字，產品引擎是 FugueMax 那一邊`, () => {
    const { ours, max, dts, fugue } = four(h);
    assert.equal(ours, max);
    assert.equal(ours, dts);
    assert.notEqual(ours, fugue);
  });
}

test("產品測試固定住雜湊的那 600 組，三份也逐字相同", () => {
  for (let seed = 1; seed <= 600; seed++) {
    const { ours, max, dts } = four(randomHistory(fixedCase(seed, "產品測試固定住的歷史")));
    assert.ok(ours === max && ours === dts, `seed=${seed}`);
  }
});
