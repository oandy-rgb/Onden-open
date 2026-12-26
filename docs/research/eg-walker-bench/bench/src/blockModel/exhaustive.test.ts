// 窮舉：每個空間裡「哪一台、它這時收到了哪些、做哪個動作」的所有組合。執行：npm run test:block。
// BLOCK_QUICK=1 只跑兩步的空間（約半分鐘）；BLOCK_FULL=1 多跑兩個全部動作的 3 步空間。紅了是發現：照實寫進 findings，不要放寬性質。
import test from "node:test";
import assert from "node:assert/strict";
import { BASE_DOCS, PROPS, check, exhaustive, Violation, type Act, type Prop, type Space } from "./harness.js";

const ALL: ReadonlySet<Act["t"]> = new Set(["typeStart", "typeEnd", "delLast", "split", "join", "addLine", "addPara", "addBlank", "fillBlank", "delBlock", "tag", "cut", "move", "paste", "resolve"]);
const CORE: ReadonlySet<Act["t"]> = new Set(["typeEnd", "addLine", "join", "cut", "move", "paste", "resolve"]);
const quick = process.env.BLOCK_QUICK === "1";
const full = process.env.BLOCK_FULL === "1";
const MOVES: ReadonlySet<Act["t"]> = new Set(["move"]);

const SPACES: Array<[string, Space]> = [
  ["圖片與表格，2 台 2 步", { doc: BASE_DOCS.small, devices: 2, ops: 2, menu: ALL }],
  ["清單與標題，2 台 2 步", { doc: BASE_DOCS.list, devices: 2, ops: 2, menu: ALL }],
  ["三個段落，2 台 2 步", { doc: BASE_DOCS.paras, devices: 2, ops: 2, menu: ALL }],
  ["八個區塊，2 台 2 步", { doc: BASE_DOCS.rich, devices: 2, ops: 2, menu: ALL }],
  ...(quick ? [] : [
    ["三個段落只搬移，3 台 4 步", { doc: BASE_DOCS.paras, devices: 3, ops: 4, menu: MOVES }],
    ["圖片與表格只搬移，3 台 3 步", { doc: BASE_DOCS.small, devices: 3, ops: 3, menu: MOVES }],
    ["兩個小節，拖區塊與拖整節，3 台 3 步", { doc: "## a\n\nx\n\n## b\n\ny", devices: 3, ops: 3, menu: new Set(["move", "moveSection"]) }],
    ["三個段落，先存空行再打字，2 台 3 步", { doc: BASE_DOCS.paras, devices: 2, ops: 3, menu: new Set(["addBlank", "fillBlank", "move", "typeEnd"]) }],
    ["三個段落，3 台 3 步（動作少一些）", { doc: BASE_DOCS.paras, devices: 3, ops: 3, menu: CORE }],
    ["兩個區塊，2 台 4 步（動作少一些）", { doc: "ab\n\n|x|", devices: 2, ops: 4, menu: CORE }],
  ] as Array<[string, Space]>),
  // 全部動作的 3 步（約十分鐘）。
  ...(full ? [
    ["圖片與表格，3 台 3 步", { doc: BASE_DOCS.small, devices: 3, ops: 3, menu: ALL }],
    ["清單與標題，3 台 3 步", { doc: BASE_DOCS.list, devices: 3, ops: 3, menu: ALL }],
  ] as Array<[string, Space]> : []),
];

const fired = new Map<Prop, number>();
let total = 0;

for (const [name, space] of SPACES) {
  test(`窮舉：${name}`, () => {
    const bad = new Map<Prop, { n: number; first: string }>();
    const n = exhaustive(space, "ok", (h) => {
      try {
        const err = (h as { error?: unknown }).error;
        if (err) throw err;
        for (const [p, k] of Object.entries(check(h, "ok", 24).fired)) fired.set(p as Prop, (fired.get(p as Prop) ?? 0) + k);
      } catch (e) {
        const prop: Prop = e instanceof Violation ? e.prop : "例外";
        const b = bad.get(prop);
        if (b) b.n++;
        else bad.set(prop, { n: 1, first: `${h.steps.map((s) => `n${s.device} ${JSON.stringify(s.act)}`).join("; ")}\n${(e as Error).message}` });
      }
    });
    total += n;
    console.log(`[block] ${name}：${n} 個情形`);
    assert.ok(n > 0, "一個情形都沒有");
    assert.equal(bad.size, 0, [...bad].map(([p, b]) => `${p} 紅了 ${b.n} 次，第一個：${b.first}`).join("\n"));
  });
}

test("每一條性質都真的比過", () => {
  console.log(`[block] 共 ${total} 個情形；各性質實際比了：${[...fired].map(([p, n]) => `${p} ${n}`).join("、")}`);
  for (const p of PROPS) if (p !== "P8 打什麼看到什麼" && p !== "P10 存得進位置格式") assert.ok((fired.get(p) ?? 0) > 0, `${p} 一次都沒比到`);
});
