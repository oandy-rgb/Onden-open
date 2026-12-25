// 量產品重播引擎的工作量上限（結果與取值理由：../../../replay-budget.md）。
//   npx tsx src/product/budget.measure.ts
// 「步數」＝版本數＋所有版本的 [位置, 刪幾個, 插入] 筆數，和引擎的 REPLAY_BUDGET.steps 同一個算法。
import { replayMerge, REPLAY_BUDGET } from "../../../../../../packages/backend/src/services/bodyReplay/index.js";
import type { ReplayEdit } from "./load.js";
import { TRACES, UNBOUNDED, BASE, traceEdits } from "./load.js";

const text = "0123456789".repeat(Number(process.env.BASE_CHARS ?? 200_000) / 10); // 預設 200 KB
const base = { key: "g:0", text };
const edit = (key: string, parents: string[], ops: ReplayEdit["ops"]): ReplayEdit => ({ key: `s:${key}`, parents, ops });
const chain = (who: string, n: number, op: (i: number) => ReplayEdit["ops"]): ReplayEdit[] =>
  Array.from({ length: n }, (_, i) => edit(`${who}:${i + 1}:1`, [i === 0 ? base.key : `s:${who}:${i}:1`], op(i)));

/** 每個形狀給步數 n，回傳版本。一個版本一筆 op＝2 步。 */
const SHAPES: Record<string, (n: number) => ReplayEdit[]> = {
  "影子的樣子：長的一串＋一筆並行": (n) => [...chain("a", n / 2 - 1, (i) => [[i * 7, 0, "x"]]), edit("b:1:1", [base.key], [[5, 0, "y"]])],
  "兩串一樣長的並行修改": (n) => [...chain("a", n / 4, (i) => [[i * 7, 0, "x"]]), ...chain("b", n / 4, (i) => [[i * 11, 0, "y"]])],
  "全部並行、插在同一點": (n) => Array.from({ length: n / 2 }, (_, i) => edit(`n${i}:1:1`, [base.key], [[5, 0, "x"]])),
  "兩人每一版都合併對方上一版": (n) => Array.from({ length: n / 2 }, (_, i) =>
    edit(`${i % 2 ? "a" : "b"}:${i + 1}:1`, i < 2 ? [base.key] : [`s:${i % 2 ? "b" : "a"}:${i - 0}:1`, `s:${i % 2 ? "a" : "b"}:${i - 1}:1`], [[(i * 7) % 1000, 0, "x"]])),
  "先切得很碎，兩邊再各刪一大段": (n) => {
    const cut = chain("c", n / 4, (i) => [[i * 9, 0, "x"]]);
    const head = cut.at(-1)!.key;
    const side = (who: string) => Array.from({ length: n / 8 }, (_, i) =>
      edit(`${who}:${i + 1}:1`, [i === 0 ? head : `s:${who}:${i}:1`], [[i, 30, "z"]]));
    return [...cut, ...side("a"), ...side("b")];
  },
  "一版很多處（一次存檔改很多地方）": (n) => ["a", "b"].map((who) => edit(`${who}:1:1`, [base.key], Array.from({ length: n / 2 - 1 }, (_, i) => [i * 5, 1, who] as [number, number, string]))),
};

const ms = (run: () => void, times = 5): number => {
  const all = Array.from({ length: times }, () => { const t = performance.now(); run(); return performance.now() - t; }).sort((a, b) => a - b);
  return Math.round(all[times >> 1]! * 10) / 10;
};

const rows: Record<string, Record<string, number>> = {};
for (const [name, shape] of Object.entries(SHAPES)) {
  rows[name] = {};
  for (const n of [1000, REPLAY_BUDGET.steps, 20_000]) {
    const edits = shape(n);
    rows[name]![`${n} 步 (ms)`] = ms(() => {
      const r = replayMerge({ base, edits }, UNBOUNDED);
      if (!r.ok) throw new Error(`${name} ${r.reason}`);
    }, n > REPLAY_BUDGET.steps ? 3 : 5);
  }
}
console.table(rows);
console.table(Object.fromEntries(TRACES.map((id) => {
  const { edits } = traceEdits(id);
  const steps = edits.length + edits.reduce((n, e) => n + e.ops.length, 0);
  return [id, { 版本數: edits.length, 步數: steps, "ms": ms(() => replayMerge({ base: BASE, edits }, UNBOUNDED), 1) }];
})));
