// 差分測試的骨架：Lean 模型（formal/lean，永久刪除新設計第 2.11 節）的執行檔 vs 今天的合併核心（spine/stampedMerge 的純函式
// `writeUnit`、`mergeUnit`），在**不涉及永久刪除**的小情境裡比「每一台、每個欄位的頭」（號碼與值的集合）。
//
// 新設計還沒實作，所以只比兩邊應該已經一樣的部分。會因新設計而不同、這裡刻意不比的地方：
//   - 代數：模型每一列有 `life`、每一格有 `gen`；今天沒有，整列的 `*` 是建立值或墓碑（store.ts）。這裡只建立一次、從不刪除，兩邊都只有第 1 代。
//   - 看過什麼：模型的 `saw` 是號碼的集合；今天是「每個來源看過的最大序號」（unit.ts `sawOf`）。整份送達時兩者表示同一件事，
//     所以只用整份送達（`deliver` = 把來源那一台的整個欄位交給 `mergeUnit`）。只送一部分的情境要等新設計實作後再加。
//   - 顯示哪一個：模型只說頭的集合（提案「顯示的值＝標記最大的頭（今天的 compareOps）」），不比順序與勝者。
//   - 永久刪除、救回、重建：今天的核心另有一套（rules/trash.ts），新設計第 1 批實作後才比。
//
// 執行檔要先在 formal/lean 裡 `lake build`（需要 Lean，見 formal/lean/README.md）。沒有它的機器上整組略過並在標題寫明原因；
// 這個檔不在一般的 vitest 設定裡（vitest.config.ts 排除 *.lean.test.ts），只由 vitest.lean.config.ts 跑（`npm run test:lean`），
// 所以不會增加 PGlite／Postgres 那幾輪的略過數。CI 的每週工作設 ONDEN_REQUIRE_LEAN=1：沒有執行檔就失敗，不略過。
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { type Stamp, type Unit, mergeUnit, writeUnit } from "../spine/stampedMerge/unit.js";

const BINARY = process.env.ONDEN_LEAN_MODEL ?? fileURLToPath(new URL("../../../../formal/lean/.lake/build/bin/onden-model", import.meta.url));
const REQUIRED = process.env.ONDEN_REQUIRE_LEAN === "1";
const HAVE_BINARY = existsSync(BINARY);

type Step =
  | { op: "create"; at: string; fields: [string, string][] }
  | { op: "write"; at: string; unit: string; val: string }
  | { op: "deliver"; from: string; to: string };

/** 每一台、每個欄位的頭，寫成排序過的 `來源:序號=值`。 */
type Heads = Record<string, Record<string, string[]>>;

const T0 = 1_700_000_000_000;

/** 今天的核心：每一台每個欄位一個 Unit；序號與模型一樣，每台從 1 起、每個本機操作加一。 */
function runToday(steps: Step[]): Heads {
  const units = new Map<string, Map<string, Unit>>();
  const next = new Map<string, number>();
  let clock = 0;
  const of = (n: string) => units.get(n) ?? units.set(n, new Map()).get(n)!;
  const stamp = (n: string): Stamp => {
    const seq = next.get(n) ?? 1;
    next.set(n, seq + 1);
    clock += 1;
    return { origin: n, seq, wall: T0 + clock, counter: 0, author: null, device: null };
  };
  for (const s of steps) {
    if (s.op === "create") {
      const st = stamp(s.at);
      for (const [u, v] of s.fields) of(s.at).set(u, writeUnit(of(s.at).get(u), st, { value: v }));
    } else if (s.op === "write") {
      of(s.at).set(s.unit, writeUnit(of(s.at).get(s.unit), stamp(s.at), { value: s.val }));
    } else {
      for (const [u, incoming] of of(s.from)) of(s.to).set(u, mergeUnit(of(s.to).get(u), incoming).unit);
    }
  }
  const out: Heads = {};
  for (const [n, us] of units) {
    out[n] = {};
    for (const [u, cells] of us) out[n][u] = cells.map((c) => `${c.stamp.origin}:${c.stamp.seq}=${String(c.value)}`).sort();
  }
  return out;
}

type LeanDevice = { exists: boolean; currentGen: number; heads: Record<string, { origin: string; seq: number; val: string }[]> };

/** Lean 模型：同一組步驟交給執行檔。 */
function runLean(steps: Step[]): { heads: Heads; devices: Record<string, LeanDevice> } {
  const text = execFileSync(BINARY, [], { input: JSON.stringify({ steps }), encoding: "utf8" });
  const parsed = JSON.parse(text) as { devices?: Record<string, LeanDevice>; error?: string };
  if (parsed.error !== undefined || !parsed.devices) throw new Error(`Lean 模型拒絕了這組步驟：${parsed.error ?? "沒有輸出"}`);
  const heads: Heads = {};
  for (const [n, d] of Object.entries(parsed.devices)) {
    heads[n] = {};
    for (const [u, hs] of Object.entries(d.heads)) heads[n][u] = hs.map((h) => `${h.origin}:${h.seq}=${h.val}`).sort();
  }
  return { heads, devices: parsed.devices };
}

/** 不涉及永久刪除的小情境：建立一次，之後只有寫入與整份送達（重複送、晚到、轉送都有）。 */
const SCENARIOS: { name: string; steps: Step[] }[] = [
  {
    name: "兩台互不知情改同一個欄位，交換之後兩台都留兩個頭（衝突）",
    steps: [
      { op: "create", at: "a", fields: [["title", "t0"], ["body", "b0"]] },
      { op: "deliver", from: "a", to: "b" },
      { op: "write", at: "a", unit: "title", val: "A" },
      { op: "write", at: "b", unit: "title", val: "B" },
      { op: "deliver", from: "a", to: "b" },
      { op: "deliver", from: "b", to: "a" },
    ],
  },
  {
    name: "看過兩個頭之後再寫，衝突結束；舊的晚到不改變任何東西",
    steps: [
      { op: "create", at: "a", fields: [["title", "t0"]] },
      { op: "deliver", from: "a", to: "b" },
      { op: "deliver", from: "a", to: "c" },
      { op: "write", at: "a", unit: "title", val: "A" },
      { op: "write", at: "b", unit: "title", val: "B" },
      { op: "deliver", from: "b", to: "c" }, // c 先只拿到 B（晚到的 A 等一下才來）
      { op: "deliver", from: "a", to: "b" },
      { op: "write", at: "b", unit: "title", val: "AB" },
      { op: "deliver", from: "b", to: "a" },
      { op: "deliver", from: "a", to: "c" },
      { op: "deliver", from: "b", to: "c" },
      { op: "deliver", from: "b", to: "c" }, // 重複送
    ],
  },
  {
    name: "三台、不同欄位各自改，經過一台只轉送的裝置（等於晚到的包）",
    steps: [
      { op: "create", at: "a", fields: [["title", "t0"], ["body", "b0"], ["slug", "s0"]] },
      { op: "deliver", from: "a", to: "relay" }, // 轉送台先拿到建立時的狀態
      { op: "deliver", from: "a", to: "b" },
      { op: "deliver", from: "a", to: "c" },
      { op: "write", at: "b", unit: "body", val: "b1" },
      { op: "write", at: "c", unit: "title", val: "t1" },
      { op: "write", at: "c", unit: "title", val: "t2" },
      { op: "deliver", from: "c", to: "a" },
      { op: "deliver", from: "b", to: "a" },
      { op: "write", at: "a", unit: "slug", val: "s1" },
      { op: "deliver", from: "relay", to: "c" }, // 舊的狀態晚到
      { op: "deliver", from: "a", to: "b" },
      { op: "deliver", from: "a", to: "c" },
      { op: "deliver", from: "relay", to: "b" },
    ],
  },
];

describe.skipIf(!HAVE_BINARY && !REQUIRED)(
  HAVE_BINARY || REQUIRED ? "Lean 模型與今天的合併核心（不涉及永久刪除）" : "略過：這台機器沒有 Lean 模型的執行檔（formal/lean 裡 lake build 才有；CI 的每週工作會跑）",
  () => {
    it("找得到執行檔", () => {
      expect(existsSync(BINARY), `找不到 ${BINARY}：先在 formal/lean 裡跑 lake build`).toBe(true);
    });
    for (const { name, steps } of SCENARIOS) {
      it(name, () => {
        const lean = runLean(steps);
        // 這幾個情境都只建立一次、不刪除：每一台都是第 1 代、存在
        for (const d of Object.values(lean.devices)) expect([d.exists, d.currentGen]).toEqual([true, 1]);
        expect(lean.heads).toEqual(runToday(steps));
      });
    }
    it("反向對照：比較本身抓得到不同（少送一次，兩邊的結果就不一樣）", () => {
      const steps = SCENARIOS[0]!.steps;
      expect(runLean(steps).heads).not.toEqual(runToday(steps.slice(0, -1)));
    });
  },
);
