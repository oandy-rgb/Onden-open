// 產品的重播引擎對官方實作（提案 eg-walker-step2-2026-12-20 第 3.6 節）的固定部分：公開 trace 與固定例子。隨機歷史在 random.test.ts。
//   npm run test:traces      （trace 要先 ./scripts/fetch-data.sh，沒有就失敗，不跳過）
import test from "node:test";
import assert from "node:assert/strict";
import { replayMerge } from "../../../../../../packages/backend/src/services/bodyReplay/index.js";
import { randomHistory, RIGHT_ORIGIN_CASE, type History } from "../../../../../../packages/backend/src/test/helpers/replayHistories.js";
import { fixedCase } from "../../../../../../scripts/lib/testSeed.mjs";
import { differs, report, runAll } from "./differ.js";
import { ENGINES, plainFugue } from "./engines.js";
import { BASE, TRACES, UNBOUNDED, traceEdits } from "./load.js";

for (const id of TRACES) {
  test(`trace ${id}：產品引擎逐字等於預期文字`, () => {
    const { edits, endContent } = traceEdits(id);
    const result = replayMerge({ base: BASE, edits }, UNBOUNDED);
    assert.ok(result.ok, result.ok ? "" : result.reason);
    assert.ok(result.text === endContent, `${id}: 文字不同`);
  });
}

const historyOf = (seed: number) => randomHistory(seed, 6 + (seed % 20));
const same = (seed: number, h: History) => {
  if (differs(runAll(h, ENGINES))) assert.fail(report(seed, h, ENGINES));
};

// 第 3.6 節 (a)：已知差別的輸入收進測試。我們要的是 FugueMax 那一邊（diamond-types 也是）；原樣的參考實作是 Fugue 版。
for (const [name, h] of [["最短的例子（4 個版本）", RIGHT_ORIGIN_CASE], ["固定例子 737", historyOf(fixedCase(737, "分得出兩種右原點的歷史"))], ["固定例子 1537", historyOf(fixedCase(1537, "分得出兩種右原點的歷史"))]] as const) {
  test(`${name}：兩種右原點算出不同文字，產品引擎是 FugueMax 那一邊`, () => {
    same(0, h);
    assert.notEqual(runAll(h, [plainFugue])[0]!.text, runAll(h, ENGINES)[0]!.text);
  });
}

test("產品測試固定住雜湊的那 600 組，每一份也逐字相同", () => {
  for (let seed = 1; seed <= 600; seed++) same(seed, randomHistory(fixedCase(seed, "產品測試固定住的歷史")));
});
