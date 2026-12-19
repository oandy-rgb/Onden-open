// 隨機對拍：Lean 模型（formal/lean 的執行檔 `onden-model`，永久刪除新設計第 2.11 節）、TypeScript 參考模型（helpers/permanentDeleteRef，
// 精確的點集合）與實作（spine/stampedMerge/store.ts 的純函式，`saw` 是每個來源的最大序號），同一串操作，比每一台的檢視
// （代數、存在與否、第幾代、每個欄位的頭、救回清單、待顯示）。三方怎麼對應、哪些刻意不比：helpers/leanDifferential.ts 檔頭。
//
// 三條斷言（每一組都檢查）：
//   1. 實作 ＝ 參考模型（提案現行版）：任何送達，含亂序與只送一部分。
//   2. Lean ＝ 參考模型（提案現行版，`seen` 記號碼＋欄位）：Lean 證的是這一版、在部分送達的系統上（formal/lean/README.md），
//      兩份獨立寫法要一致。
//   3. 實作 ＝ Lean：任何送達。
//   4. 收到同一組元素的兩台，實作存的這一列一字不差（每個欄位的頭與順序）：Lean 的收斂定理在存法上，不只在檢視上。
// 操作除了寫入、永久刪除、按掉、存成新筆記、重建、整份與部分送達，還有清空一個欄位（墓碑，一筆普通寫入）與
// 送沒有值的副本（實作 `unit.ts` 的 `valueless`；Lean 的 `Sys.deliverKept`，`norm` 在有值的那份也在時去掉它）。
// 舊寫法（`seen` 只記號碼）在部分送達下的反例由固定情境釘住（下面「反例對照」），和 Lean 的 `dot_seen_loses_unseen` 同一個形狀。
//
// 失敗時印出 fast-check 縮小後的意圖、解成的步驟與第一個不同的地方，和重放用的 `PROPS_SEED`、`LEAN_DIFF_RUNS`。
//
// 模式：整份送達、亂序與只送一部分（一個或兩個欄位）、改名（一個號碼寫兩格，可以分開到）、長序列。每一步都是 Partial.lean 的 `PStep`。
//
// 執行檔要先在 formal/lean 裡 `lake build`（需要 Lean，見 formal/lean/README.md）。沒有它的機器上整組略過並在標題寫明原因；
// 這個檔不在一般的 vitest 設定裡（vitest.config.ts 排除 *.lean.test.ts），只由 vitest.lean.config.ts 跑（`npm run test:lean`），
// 所以不會增加 PGlite／Postgres 那幾輪的略過數。CI 的每週工作設 ONDEN_REQUIRE_LEAN=1：沒有執行檔就失敗，不略過。
// 不需要 Lean 的那一半（實作 ＝ 參考模型、`saw` 的最大序號和點集合等價）在一般的 vitest 裡跑：stampedSawExactness.test.ts。
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { mergeStore } from "../spine/stampedMerge/store.js";
import { type Mode, type Outcome, type Step, KEPT_TEXT, OLD_SEEN, firstViewDifference, implView, intentsArb, runImpl, runLeanBatch, runRef, stepsOf, storedFormDifference } from "./helpers/leanDifferential.js";
import { SPEC } from "./helpers/permanentDeleteRef/model.js";
import { PROPS_SEED } from "./helpers/propsConfig.js";

const BINARY = process.env.ONDEN_LEAN_MODEL ?? fileURLToPath(new URL("../../../../formal/lean/.lake/build/bin/onden-model", import.meta.url));
const REQUIRED = process.env.ONDEN_REQUIRE_LEAN === "1";
const HAVE_BINARY = existsSync(BINARY);
/** 每一種模式跑幾組（三種模式加起來是三倍）。 */
const RUNS = Number(process.env.LEAN_DIFF_RUNS) > 0 ? Number(process.env.LEAN_DIFF_RUNS) : 3000;
const NODES = ["a", "b", "c"] as const;

/** 每組最多幾個意圖（約等於步數）；每週工作可用 `LEAN_DIFF_MAX_STEPS` 拉長。 */
const MAX_STEPS = Number(process.env.LEAN_DIFF_MAX_STEPS) > 0 ? Number(process.env.LEAN_DIFF_MAX_STEPS) : 24;

type ModeCase = { name: string; mode: Mode; runs: number; minSteps: number; maxSteps: number };
const MODES: ModeCase[] = [
  { name: "兩個欄位、整份送達（照因果順序）", mode: { units: ["title", "slug"], partial: false, nodes: NODES }, runs: RUNS, minSteps: 4, maxSteps: MAX_STEPS },
  { name: "一個欄位、亂序與只送一部分", mode: { units: ["title"], partial: true, nodes: NODES }, runs: RUNS, minSteps: 4, maxSteps: MAX_STEPS },
  { name: "兩個欄位、亂序與只送一部分", mode: { units: ["title", "slug"], partial: true, nodes: NODES }, runs: RUNS, minSteps: 4, maxSteps: MAX_STEPS },
  { name: "改名（一個號碼寫兩格，PStep.writes）、亂序與只送一部分", mode: { units: ["title", "slug"], partial: true, writes: true, nodes: NODES }, runs: RUNS, minSteps: 4, maxSteps: MAX_STEPS },
  { name: "兩個欄位、亂序與只送一部分、長序列（30–50 步）", mode: { units: ["title", "slug"], partial: true, nodes: NODES }, runs: Math.max(1, Math.round(RUNS / 3)), minSteps: 30, maxSteps: Math.max(50, MAX_STEPS) },
];

/** 一組的問題（`null`＝三方一致）。 */
function judge(steps: readonly Step[], lean: Outcome): string | null {
  const run = runImpl(steps, NODES);
  const impl: Outcome = { views: run.views };
  const spec = runRef(steps, NODES, SPEC);
  const a = firstViewDifference(impl, spec);
  if (a) return `實作 ≠ 參考模型（現行版）：${a}`;
  const b = firstViewDifference(lean, spec);
  if (b) return `Lean ≠ 參考模型（現行版）：${b}`;
  const c = firstViewDifference(impl, lean);
  if (c) return `實作 ≠ Lean：${c}`;
  // 4. 收到同一組元素的兩台，實作存的這一列（頭與順序）相同：Lean 的收斂定理在存法上（helpers/leanDifferential.ts storedFormDifference）
  const d = spec.world ? storedFormDifference(run.world, spec.world, NODES) : null;
  if (d) return `存法：${d}`;
  return null;
}

const show = (steps: readonly Step[]) => steps.map((s) => JSON.stringify(s)).join("\n  ");

/**
 * 先一次把全部組數交給執行檔（快）；有任何一組不對時，再用 fast-check 從同一顆種子重跑、每組各叫一次執行檔，讓它縮小反例。
 * `fc.sample` 與 `fc.assert` 同一顆種子產生同一串值，所以重跑一定會遇到同一組。
 */
type Coverage = Record<string, number>;
/** 這一組碰到了什麼（印出來，確認產生器真的走到永久刪除、按掉、救回、待顯示，而不是只有寫入）。 */
function coverageOf(steps: readonly Step[], lean: Outcome, into: Coverage): void {
  for (const s of steps) into[s.op] = (into[s.op] ?? 0) + 1;
  if (!("views" in lean)) return;
  const vs = Object.values(lean.views);
  const add = (k: string, yes: boolean) => { if (yes) into[k] = (into[k] ?? 0) + 1; };
  add("組：結尾有救回", vs.some((v) => v.rescue.length > 0));
  add("組：結尾有待顯示", vs.some((v) => v.pending.length > 0));
  add("組：結尾有衝突", vs.some((v) => Object.values(v.heads).some((h) => h.length > 1)));
  add("組：第 2 代以上", vs.some((v) => v.currentGen >= 2));
}
const coverageText = (c: Coverage) => Object.entries(c).map(([k, n]) => `${k} ${n}`).join("、");

function runMode({ mode, runs, minSteps, maxSteps }: ModeCase, seed: number): { runs: number; steps: number; coverage: Coverage } {
  const arb = intentsArb(maxSteps, minSteps);
  const all = fc.sample(arb, { seed, numRuns: runs }).map((intents) => stepsOf(intents, mode));
  const leans = runLeanBatch(BINARY, all, NODES);
  let bad = false, total = 0;
  const coverage: Coverage = {};
  all.forEach((steps, i) => {
    total += steps.length;
    coverageOf(steps, leans[i]!, coverage);
    if (judge(steps, leans[i]!)) bad = true;
  });
  if (bad) {
    try {
      fc.assert(fc.property(arb, (intents) => {
        const steps = stepsOf(intents, mode);
        const problem = judge(steps, runLeanBatch(BINARY, [steps], NODES)[0]!);
        if (problem) throw new Error(`${problem}\n步驟：\n  ${show(steps)}`);
      }), { seed, numRuns: runs });
    } catch (e) {
      throw new Error(`${e instanceof Error ? e.message : String(e)}\n\nreplay: PROPS_SEED=${PROPS_SEED} LEAN_DIFF_RUNS=${RUNS} LEAN_DIFF_MAX_STEPS=${MAX_STEPS} npm run test:lean`, { cause: e });
    }
    throw new Error(`批次比對有不一致，但逐組重跑沒有重現（種子 ${seed}）：執行檔的批次與單組輸出不同？`);
  }
  return { runs: all.length, steps: total, coverage };
}

/** 固定情境：建立一次，之後只有寫入與整份送達（從 3 個寫死的案例留下來的回歸）。 */
const FIXED: { name: string; steps: Step[] }[] = [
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
      { op: "deliver", from: "b", to: "c" },
      { op: "deliver", from: "a", to: "b" },
      { op: "write", at: "b", unit: "title", val: "AB" },
      { op: "deliver", from: "b", to: "a" },
      { op: "deliver", from: "a", to: "c" },
      { op: "deliver", from: "b", to: "c" },
      { op: "deliver", from: "b", to: "c" },
    ],
  },
  {
    name: "刪的人只收到別台網址代稱的那一格：沒收到的標題留在救回清單",
    // 提案第 6.6 節第四則的最小形狀（Lean 的 `dot_seen_loses_unseen`）：a、b 互不知情各建一次（同一代）；c 只拿到 a 的建立，
    // 改網址代稱（saw 含 a:1）；b 只收到 c 的那一格就永久刪除。舊的 seen 只記號碼，含 a:1，連帶結束 a:1 的標題（b 從沒收到它）；
    // 記號碼＋欄位時只結束 a:1 的網址代稱，a:1 的標題進救回清單（性質 5：沒看過的不默默不見）。
    steps: [
      { op: "create", at: "a", fields: [["title", "ta"], ["slug", "sa"]] },
      { op: "create", at: "b", fields: [["title", "tb"], ["slug", "sb"]] },
      { op: "deliver", from: "a", to: "c" },
      { op: "write", at: "c", unit: "slug", val: "s1" },
      { op: "deliverPart", from: "c", to: "b", items: [{ origin: "c", seq: 1, unit: "slug" }] },
      { op: "purge", at: "b" },
      { op: "deliver", from: "b", to: "a" },
    ],
  },
  {
    name: "清空的格照原樣送（墓碑說了它寫的是什麼），不做成沒有值的副本",
    // 隨機對拍找到的建模差（2026-12-13）：Lean 原本把要送的清空格丟掉，實作與參考模型照原樣送，b 有兩個頭
    steps: [
      { op: "create", at: "a", fields: [["title", "v1"]] },
      { op: "clear", at: "a", unit: "title" },
      { op: "create", at: "b", fields: [["title", "v2"]] },
      { op: "deliverKept", from: "a", to: "b", items: [{ origin: "a", seq: 2, unit: "title" }] },
    ],
  },
  {
    name: "有值勝過無值：沒有值的副本先到、有值的後到，留有值的；反過來也一樣",
    steps: [
      { op: "create", at: "a", fields: [["title", "v1"]] },
      { op: "deliver", from: "a", to: "b" },
      { op: "deliver", from: "a", to: "c" },
      { op: "write", at: "a", unit: "title", val: "v2" },
      { op: "deliverKept", from: "a", to: "b", items: [{ origin: "a", seq: 2, unit: "title" }] },
      { op: "deliverPart", from: "a", to: "b", items: [{ origin: "a", seq: 2, unit: "title" }] },
      { op: "deliverPart", from: "a", to: "c", items: [{ origin: "a", seq: 2, unit: "title" }] },
      { op: "deliverKept", from: "a", to: "c", items: [{ origin: "a", seq: 2, unit: "title" }] },
    ],
  },
];

describe.skipIf(!HAVE_BINARY && !REQUIRED)(
  HAVE_BINARY || REQUIRED ? "Lean 模型、參考模型與實作的隨機對拍" : "略過：這台機器沒有 Lean 模型的執行檔（formal/lean 裡 lake build 才有；CI 的每週工作會跑）",
  () => {
    it("找得到執行檔", () => {
      expect(existsSync(BINARY), `找不到 ${BINARY}：先在 formal/lean 裡跑 lake build`).toBe(true);
    });

    for (const { name, steps } of FIXED) {
      it(`固定：${name}`, () => {
        const [lean] = runLeanBatch(BINARY, [steps], NODES);
        expect(judge(steps, lean!)).toBeNull();
      });
    }

    it(`反例對照：${FIXED[2]!.name}（舊的 seen 只記號碼時，那一格默默不見）`, () => {
      const steps = FIXED[2]!.steps;
      const [lean] = runLeanBatch(BINARY, [steps], NODES);
      const old = runRef(steps, NODES, OLD_SEEN);
      // b 刪除時沒握有 a:1 的標題：Lean、實作與現行提案把它留給 a 的救回清單
      expect("views" in lean! && lean.views.a!.rescue).toContain("title|a:1|1=ta");
      expect(runImpl(steps, NODES).views.a!.rescue).toContain("title|a:1|1=ta");
      // 舊寫法把它結束（a 的任何檢視裡都沒有它），和 Lean 的反例定理同一個結果
      expect("views" in old && old.views.a!.rescue).not.toContain("title|a:1|1=ta");
      expect(firstViewDifference(lean!, old)).not.toBeNull();
    });

    it(`有值勝過無值（Lean 的 \`valued_wins\`）：${FIXED[4]!.name}`, () => {
      const steps = FIXED[4]!.steps;
      const [lean] = runLeanBatch(BINARY, [steps], NODES);
      // 兩種到達順序，b、c 都只有有值的那一份
      for (const n of ["b", "c"]) expect("views" in lean! && lean.views[n]!.heads.title).toEqual(["a:2=v2"]);
      // 只收到沒有值的副本時，頭印成 `?`（不知道值；和清空的 `null` 分開）
      const [mid] = runLeanBatch(BINARY, [steps.slice(0, 5)], NODES);
      expect("views" in mid! && mid.views.b!.heads.title).toEqual([`a:2=${KEPT_TEXT}`]);
    });

    it(`負向對照：${FIXED[3]!.name}——把清空的格做成沒有值的副本，就和 Lean 不同`, () => {
      const steps = FIXED[3]!.steps;
      const [lean] = runLeanBatch(BINARY, [steps], NODES);
      expect("views" in lean! && lean.views.b!.heads.title).toContain("a:2=null");
      // 實作照做到送達之前，再把 a 的墓碑當成沒有值的副本送給 b（故意做錯的那一方）
      const w = runImpl(steps.slice(0, -1), NODES).world;
      const wrong = new Map([...w.get("a")].map(([key, unit]) => [key, unit.filter((c) => c.stamp.origin === "a" && c.stamp.seq === 2).map((c) => (c.deleted ? { ...c, deleted: false, value: null, valueless: true as const } : c))] as const).filter(([, unit]) => unit.length));
      const r = mergeStore(w.get("b"), wrong);
      expect(r.rejected).toEqual([]);
      const views = { ...runImpl(steps, NODES).views, b: implView(r.store) };
      expect(views.b.heads.title).toContain(`a:2=${KEPT_TEXT}`);
      expect(firstViewDifference(lean!, { views })).toMatch(/^b 的 heads/);
    });

    it("建立一次之後兩台來回整份送 30 次，5 秒內跑完（執行檔存的狀態不能越送越長）", () => {
      const steps: Step[] = [{ op: "create", at: "a", fields: [["title", "t0"], ["slug", "s0"]] }];
      for (let i = 0; i < 30; i++) steps.push({ op: "deliver", from: "a", to: "b" }, { op: "deliver", from: "b", to: "a" });
      const t0 = Date.now();
      const [lean] = runLeanBatch(BINARY, [steps], NODES, 5_000);
      expect(Date.now() - t0).toBeLessThan(5_000);
      expect(judge(steps, lean!)).toBeNull();
    }, 20_000);

    it("反向對照：比較本身抓得到不同（少送一次，結果就不一樣）", () => {
      const steps = FIXED[0]!.steps;
      const [lean] = runLeanBatch(BINARY, [steps], NODES);
      expect(firstViewDifference(lean!, { views: runImpl(steps.slice(0, -1), NODES).views })).not.toBeNull();
    });

    MODES.forEach((c, i) => {
      it(`隨機 ${c.runs} 組：${c.name}（種子 ${PROPS_SEED + i}）`, () => {
        const r = runMode(c, PROPS_SEED + i);
        console.log(`[lean-diff] ${c.name}：${r.runs} 組、${r.steps} 步\n  ${coverageText(r.coverage)}`);
        expect(r.runs).toBe(c.runs);
        // 產生器真的走到這次的重點（改產生器時不會悄悄掉到 0）：每 1000 組至少這麼多
        const per = (k: string) => ((r.coverage[k] ?? 0) * 1000) / r.runs;
        expect(per("purge"), "永久刪除太少").toBeGreaterThan(200);
        expect(per("dismiss") + per("recover"), "按掉與存成新筆記太少").toBeGreaterThan(50);
        expect(per("組：結尾有救回"), "結尾有救回清單的組太少").toBeGreaterThan(50);
        if (c.mode.partial) expect(per("組：結尾有待顯示"), "結尾有待顯示的組太少").toBeGreaterThan(1);
        if (c.mode.writes) expect(per("writes"), "改名（一個號碼寫兩格）太少").toBeGreaterThan(100);
        expect(per("clear"), "清空太少").toBeGreaterThan(100);
        if (c.mode.partial) expect(per("deliverKept"), "送沒有值的副本太少").toBeGreaterThan(50);
      }, 600_000);
    });
  },
);
