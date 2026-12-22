// formal/lean/Onden/Partial.lean 的定理 1–6（部分送達版），直接在實作（spine/stampedMerge/store.ts 的純函式）上檢查。
//
// Lean 證的是模型；leanModel.lean.test.ts 比的是「實作、參考模型與 Lean 每一台的檢視相同」（要 Lean 的執行檔，只在 CI 跑）。
// 這裡不需要 Lean：同一串隨機操作（helpers/leanDifferential.ts 的產生器：寫入、改名〔一個號碼寫兩格〕、永久刪除、按掉、存成新筆記、重建、
// 整份送達、亂序與只送一部分），把每條定理的**結論**在實作的狀態與檢視上檢查。前提裡用到模型才有的量（這一代死了沒、刪的人看過哪一格、
// 按掉了哪一格、收到過哪些元素）照參考模型（helpers/permanentDeleteRef，精確的點集合）算：實作與參考模型逐步一致由 stampedSawExactness.test.ts 守著。
//
// 每一步之後，對動到的那一台：
//   partial_step_inflates          merge(舊的自己, 新的自己) = 新的自己，代數不變小
//   partial_merge_idem             merge(S, S) = S
//   old_gen_not_head               頭都是目前這一代的
//   partial_seen_stays_gone        這一台曾經知道「刪的人看過這一格」的格，之後不在頭、救回、待顯示裡
//   partial_received_unseen_is_rescued  收到過、那一代已死、刪的人沒看過這一格、沒被按掉 ⇒ 在救回清單，或被救回清單裡同欄位同一代、看過它的格蓋住
//   partial_received_newer_is_pending   收到過、沒被取代、比目前的代新 ⇒ 在待顯示
//   partial_no_resurrection        這一台看到存在、而且有死掉的代：握有一筆目前這一代的建立，建立它的那一台當時的代數正好少一（≥ 2g）
//   （改名的模式另外比實作與參考模型的檢視，讓一般的 vitest 也走到 `writes`）
// 每組結尾：
//   partial_convergence、partial_inv_reachable  每一台的狀態＝把它收到過的元素（自己寫的也算）一個一個、換一種先後重新合起來
//   partial_merge_assoc（與交換）  這一組走過的狀態裡挑幾組三份：先合哪兩份都一樣
// 「相等」照 Lean 的 `≈ₛ`：元素相同（每一格排序後比），不比順序。只比一列（table `t`、row `r`）；「存成新筆記」另建的那一列不比。
//
//   PARTIAL_THEOREM_RUNS  每種模式幾組（預設 300）；種子 PROPS_SEED（helpers/propsConfig.ts）。
// 負向對照在檔尾：把合併換成「永久刪除結束那一代的每一格」，收斂與救回的檢查會紅。
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { type Mode, type Step, ImplWorld, RefWorld, ROW, TABLE, deliveryPiece, firstViewDifference, implItems, implView, intentsArb, pickImpl, refViewOf, stepsOf } from "./helpers/leanDifferential.js";
import { type State as RefState, SPEC, currentGen as refCurrentGen, dead as refDead, dismissed as refDismissed, itemKey, seenCovers, superseded as refSuperseded } from "./helpers/permanentDeleteRef/model.js";
import { PROPS_SEED } from "./helpers/propsConfig.js";
import { type Store, DISMISSED, STAR, addressKey, mergeStore, pending as implPending, rescue as implRescue, rowLife, rowOf } from "../spine/stampedMerge/store.js";
import { canonical } from "../spine/stampedMerge/unit.js";
import { generationOf, isAlive } from "../spine/stampedMerge/life.js";

const RUNS = Number(process.env.PARTIAL_THEOREM_RUNS) > 0 ? Number(process.env.PARTIAL_THEOREM_RUNS) : 300;
const NODES = ["a", "b", "c"] as const;
const MODES: { name: string; mode: Mode }[] = [
  { name: "兩個欄位、整份送達", mode: { units: ["title", "slug"], partial: false, nodes: NODES } },
  { name: "兩個欄位、改名、亂序與只送一部分", mode: { units: ["title", "slug"], partial: true, writes: true, nodes: NODES } },
];

/** 這一列在實作裡的元素（「存成新筆記」另建的列不算）。 */
const rowOnly = (s: Store): Store => pickImpl(s, implItems(s));
/** 元素相同（Lean 的 `≈ₛ`）：每個 unit 的格排序後比，空的 unit 不算。 */
const text = (s: Store): string =>
  [...s].filter(([, u]) => u.length).map(([k, u]) => `${k}=${u.map((c) => canonical(c)).sort().join(",")}`).sort().join("\n");
type Merge = (a: Store, b: Store) => Store;
const realMerge: Merge = (a, b) => {
  const r = mergeStore(a, b);
  if (r.rejected.length || r.deferred.length) throw new Error(`實作拒收或延後了：${JSON.stringify(r.rejected)}`);
  return r.store;
};

/** 一格的名字：`來源#序號|欄位|代`（和參考模型的 itemKey 加上代）。 */
const cellName = (origin: string, seq: number, unit: string, gen: number) => `${origin}#${seq}|${unit}|${gen}`;

/** 實作在這一台的頭、救回、待顯示裡的每一格的名字。 */
function shownNames(s: Store): Set<string> {
  const out = new Set<string>();
  for (const [f, cells] of rowOf(s, TABLE, ROW).fields) for (const c of cells) out.add(cellName(c.stamp.origin, c.stamp.seq, f, c.gen ?? 1));
  for (const { field, cell } of [...implRescue(s, TABLE, ROW), ...implPending(s, TABLE, ROW)]) out.add(cellName(cell.stamp.origin, cell.stamp.seq, field, cell.gen ?? 1));
  return out;
}

/** 這一台（參考模型的狀態）知道「刪的人看過」的每一格（`inSeen`）。 */
function seenByDeletes(S: RefState): string[] {
  const out: string[] = [];
  for (const e of S.lives.values()) if (e.life % 2 === 0) for (const i of e.seen) out.push(`${i}|${e.life / 2}`);
  return out;
}

/** 一個由小到大的亂數（洗牌用，種子來自 fast-check）。 */
function shuffled<T>(xs: readonly T[], seed: number): T[] {
  const out = [...xs];
  let s = seed >>> 0 || 1;
  for (let i = out.length - 1; i > 0; i--) {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    const j = s % (i + 1);
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}

type Report = { steps: number; checked: Record<string, number> };

/**
 * 照步驟走實作與參考模型，每一步、每組結尾檢查（檔頭）。回傳第一個不成立的定理與地方，或 null。
 * `merge`：實作的合併；負向對照換掉它。
 */
function walkTheorems(steps: readonly Step[], seed: number, report: Report, merge: Merge = realMerge, compareWithRef = false): string | null {
  const impl = new ImplWorld(), ref = new RefWorld(SPEC);
  const received = new Map<string, Store[]>(NODES.map((n) => [n, []]));
  /** 自己的狀態：照 `merge` 合起來（負向對照換掉合併時，只有這一份用換掉的）。 */
  const mine = new Map<string, Store>();
  const localSeq = new Map<string, number>();
  /** 建立的號碼 → 建立它的那一台當時的代數。 */
  const creatorLife = new Map<string, number>();
  const seenGone = new Map<string, Set<string>>(NODES.map((n) => [n, new Set()]));
  const snapshots: Store[] = [];
  const count = (k: string) => { report.checked[k] = (report.checked[k] ?? 0) + 1; };
  for (const [i, s] of steps.entries()) {
    const at = `第 ${i + 1} 步（${JSON.stringify(s)}）之後`;
    const t = "to" in s ? s.to : s.at;
    const before = mine.get(t) ?? new Map();
    let piece: Store;
    if ("from" in s) {
      const src = mine.get(s.from) ?? new Map();
      piece = deliveryPiece(rowOnly(src), s);
      impl.apply(s);
      mine.set(t, merge(before, piece));
    } else {
      const seq = (localSeq.get(t) ?? 0) + 1;
      localSeq.set(t, seq);
      if (s.op === "create") creatorLife.set(`${t}#${seq}`, rowLife(before, TABLE, ROW));
      // 本機操作讀這一台自己的狀態：負向對照換掉合併時，從那一份做（ImplWorld 的那一份只給產生器用）
      impl.stores.set(t, before);
      impl.apply(s);
      const after = impl.get(t);
      piece = pickImpl(after, implItems(after).filter((x) => x.origin === t && x.seq === seq));
      mine.set(t, after);
    }
    ref.apply(s);
    received.get(t)!.push(piece);
    report.steps++;
    const now = mine.get(t)!;
    snapshots.push(rowOnly(now));

    if (text(merge(before, now)) !== text(now)) return `partial_step_inflates：${at}，${t} 的舊狀態沒被新狀態吸收`;
    if (rowLife(now, TABLE, ROW) < rowLife(before, TABLE, ROW)) return `partial_step_inflates：${at}，${t} 的代數變小`;
    count("partial_step_inflates");
    if (text(merge(now, now)) !== text(now)) return `partial_merge_idem：${at}，${t} 收到自己一次就變了`;
    count("partial_merge_idem");

    const life = rowLife(now, TABLE, ROW), gen = generationOf(life);
    for (const [f, cells] of rowOf(now, TABLE, ROW).fields) for (const c of cells) {
      if ((c.gen ?? 1) !== gen) return `old_gen_not_head：${at}，${t} 的 ${f} 有第 ${c.gen ?? 1} 代的頭，目前是第 ${gen} 代`;
    }
    count("old_gen_not_head");

    const S = ref.get(t), R = ref.received.get(t)!;
    for (const k of seenByDeletes(S)) seenGone.get(t)!.add(k);
    const shown = shownNames(now);
    for (const k of seenGone.get(t)!) if (shown.has(k)) return `partial_seen_stays_gone：${at}，${t} 早已知道刪的人看過 ${k}，它又出現在頭、救回或待顯示裡`;
    count("partial_seen_stays_gone");

    const rescued = implRescue(now, TABLE, ROW);
    const pendingNames = new Set(implPending(now, TABLE, ROW).map(({ field, cell }) => cellName(cell.stamp.origin, cell.stamp.seq, field, cell.gen ?? 1)));
    const dismissedHere = refDismissed(S);
    for (const c of R.cells.values()) {
      const name = cellName(c.dot.origin, c.dot.seq, c.unit, c.gen);
      if (refDead(S, c.gen) && !seenCovers(S, c) && !dismissedHere.has(itemKey(c.dot, c.unit))) {
        const ok = rescued.some(({ field, cell }) => field === c.unit && (cell.gen ?? 1) === c.gen
          && ((cell.stamp.origin === c.dot.origin && cell.stamp.seq === c.dot.seq) || (cell.saw[c.dot.origin] ?? -1) >= c.dot.seq));
        if (!ok) return `partial_received_unseen_is_rescued：${at}，${t} 收到過 ${name}，那一代已死、刪的人沒看過、沒被按掉，卻不在救回清單、也沒被救回清單裡的格蓋住`;
        count("partial_received_unseen_is_rescued");
      }
      if (!refSuperseded(R, c) && refCurrentGen(S) < c.gen) {
        if (!pendingNames.has(name)) return `partial_received_newer_is_pending：${at}，${t} 收到過 ${name}（比目前的代新、沒被取代），卻不在待顯示`;
        count("partial_received_newer_is_pending");
      }
    }

    if (isAlive(life) && life >= 3) {
      const star = now.get(addressKey({ table: TABLE, row: ROW, field: STAR })) ?? [];
      const made = star.filter((c) => !c.deleted && (c.gen ?? 1) === gen);
      if (!made.length) return `partial_no_resurrection：${at}，${t} 看到第 ${gen} 代存在，卻沒握有那一代的建立`;
      for (const c of made) {
        const before = creatorLife.get(`${c.stamp.origin}#${c.stamp.seq}`);
        if (before !== life - 1) return `partial_no_resurrection：${at}，${t} 的第 ${gen} 代由 ${c.stamp.origin}#${c.stamp.seq} 建立，建立時那一台的代數是 ${before}，不是 ${life - 1}`;
      }
      count("partial_no_resurrection");
    }

    if (compareWithRef) {
      const d = firstViewDifference({ views: { [t]: implView(now) } }, { views: { [t]: refViewOf(S, SPEC) } });
      if (d) return `${at}，實作與參考模型的檢視不同：${d}`;
    }
  }

  for (const n of NODES) {
    const pieces = received.get(n)!.flatMap((p) => implItems(p).map((x) => pickImpl(p, [x])));
    const again = shuffled(pieces, seed + n.charCodeAt(0)).reduce(merge, new Map() as Store);
    if (text(again) !== text(rowOnly(mine.get(n) ?? new Map()))) return `partial_convergence：${n} 收到過的元素換一種先後、一個一個重新合起來，和它的狀態不同`;
    count("partial_convergence");
  }
  const pick = shuffled(snapshots.map((_, i) => i), seed).slice(0, 9);
  for (let k = 0; k + 2 < pick.length; k += 3) {
    const [a, b, c] = [snapshots[pick[k]!]!, snapshots[pick[k + 1]!]!, snapshots[pick[k + 2]!]!];
    if (text(merge(a, b)) !== text(merge(b, a))) return `merge_comm：第 ${pick[k]} 與第 ${pick[k + 1]} 個狀態`;
    if (text(merge(merge(a, b), c)) !== text(merge(a, merge(b, c)))) return `partial_merge_assoc：第 ${pick[k]}、${pick[k + 1]}、${pick[k + 2]} 個狀態`;
    count("partial_merge_assoc");
  }
  return null;
}

/** 跑一種模式；回傳第一個不成立的地方（含步驟），與統計。 */
function runMode(mode: Mode, seed: number, runs: number, merge?: Merge): { problem: string | null; report: Report } {
  const report: Report = { steps: 0, checked: {} };
  let problem: string | null = null;
  try {
    fc.assert(fc.property(intentsArb(24), fc.nat(), (intents, shuffleSeed) => {
      const steps = stepsOf(intents, mode);
      const p = walkTheorems(steps, shuffleSeed, report, merge, mode.writes === true);
      if (p) throw new Error(`${p}\n步驟：\n  ${steps.map((s) => JSON.stringify(s)).join("\n  ")}`);
    // 換掉合併的負向對照只要知道「找得到」：不縮小反例（縮小一次幾十次重跑，久短看種子，5 秒的上限會超過）
    }), { seed, numRuns: runs, endOnFailure: merge !== undefined });
  } catch (e) {
    // fast-check 把屬性丟出的錯誤放在 cause：定理名稱與步驟在那裡，種子與縮小後的意圖在外層
    const inner = e instanceof Error && e.cause instanceof Error ? `${e.cause.message}\n\n` : "";
    problem = `${inner}${e instanceof Error ? e.message : String(e)}`;
  }
  return { problem, report };
}

describe("Partial.lean 的定理在實作上（純函式，隨機操作）", () => {
  MODES.forEach(({ name, mode }, i) => {
    it(`隨機 ${RUNS} 組：${name}（種子 ${PROPS_SEED + i}）`, () => {
      const { problem, report } = runMode(mode, PROPS_SEED + i, RUNS);
      if (problem) throw new Error(`${problem}\n\nreplay: PROPS_SEED=${PROPS_SEED} PARTIAL_THEOREM_RUNS=${RUNS}`);
      console.log(`[partial-theorems] ${name}：${RUNS} 組、${report.steps} 步\n  ${Object.entries(report.checked).map(([k, n]) => `${k} ${n}`).join("、")}`);
      // 每條都真的檢查到（前提成立的次數），產生器改壞時不會悄悄變成空轉
      for (const k of ["partial_step_inflates", "partial_merge_idem", "partial_seen_stays_gone", "partial_received_unseen_is_rescued", "partial_convergence", "partial_merge_assoc", "partial_no_resurrection"]) {
        expect(report.checked[k] ?? 0, `${k} 檢查到的次數`).toBeGreaterThan(RUNS / 10);
      }
      if (mode.partial) expect(report.checked.partial_received_newer_is_pending ?? 0, "待顯示的前提成立太少").toBeGreaterThan(0);
    }, 300_000);
  });

  it("no_resurrection_here_fails 的情境：b 只收到重建、沒收到它建在其上的刪除；b 看到第 2 代存在，握有的生命事件只有重建，建立它的 a 當時握有刪除", () => {
    const steps: Step[] = [
      { op: "create", at: "a", fields: [["title", "t"]] },
      { op: "purge", at: "a" },
      { op: "create", at: "a", fields: [["title", "u"]] },
      { op: "deliverPart", from: "a", to: "b", items: [{ origin: "a", seq: 3, unit: STAR }] },
    ];
    expect(walkTheorems(steps, 1, { steps: 0, checked: {} })).toBeNull();
    const impl = new ImplWorld();
    for (const s of steps) impl.apply(s);
    const b = impl.get("b");
    expect(implView(b)).toMatchObject({ exists: true, life: 3, currentGen: 2 });
    const star = b.get(addressKey({ table: TABLE, row: ROW, field: STAR })) ?? [];
    expect(star.map((c) => [c.stamp.origin, c.stamp.seq, c.deleted])).toEqual([["a", 3, false]]);
  });

  it("負向對照：合併換成「永久刪除結束那一代的每一格」（不看刪的人看過哪些），找得到違反", () => {
    // 收件之後把已死的代的欄位格全部拿掉：刪的人沒看過的寫入默默不見（提案第 2.11 節之前的寫法），救回清單永遠是空的
    const endEverything: Merge = (a, b) => {
      const m = realMerge(a, b), life = rowLife(m, TABLE, ROW);
      // 格子拿光的欄位要整個拿掉：實作不存空的 unit（store.ts `putRow`），留著就是合併收不到的輸入，壞在定理之前
      return new Map([...m].map(([k, u]) => [k, k.endsWith(`${STAR}`) || k.endsWith(DISMISSED) ? u : u.filter((c) => 2 * (c.gen ?? 1) > life)] as const).filter(([, u]) => u.length));
    };
    const { problem } = runMode(MODES[1]!.mode, PROPS_SEED, 100, endEverything);
    expect(problem, "換掉合併之後應該找得到違反").not.toBeNull();
    expect(problem).toMatch(/(partial_received_unseen_is_rescued|partial_step_inflates|partial_convergence)：/);
  });
});
