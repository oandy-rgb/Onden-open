/**
 * 參考模型的固定情境：提案第 6.6 節第一到第六則（含它們的負向對照），與第 6.4 節要寫成固定測試的幾個最小交錯
 * （186 個的兩個最小交錯、2 × 6 多出來的類別、第 2.3 節「一台永久刪除、另一台離線用同一個 id 建立」）。
 * 「每一種到達順序」＝把每一步寫下的元素用每一種先後送給一台新的裝置；「每一種分組」＝幾份狀態的每一種先後與每一種先合哪兩份。
 * 模型：src/test/helpers/permanentDeleteRef/model.ts；入口：world.ts。
 */
import { describe, expect, it } from "vitest";
import {
  ackedOf,
  compact,
  type Frontier,
  meetFrontiers,
  refDismiss,
  dismissed,
  EMPTY,
  itemKey,
  merge,
  receiveWithFrontier,
  refRescue,
  SPEC,
  type State,
  stateKey,
  type Variant,
  view,
  rowViewKey,
} from "../helpers/permanentDeleteRef/model.js";
import { runScenario, type Step } from "../helpers/permanentDeleteRef/world.js";
import { seenGoneUnseenRescued } from "../helpers/permanentDeleteRef/properties.js";

const R = "note";

function permutations<T>(xs: readonly T[]): T[][] {
  if (xs.length <= 1) return [[...xs]];
  return xs.flatMap((x, i) => permutations([...xs.slice(0, i), ...xs.slice(i + 1)]).map((p) => [x, ...p]));
}

/** 每一種先後、每一種分組合併幾份狀態，回傳得到的不同結果（以狀態鍵去重）。 */
function everyGrouping(states: readonly State[], v: Variant = SPEC): Map<string, State> {
  const trees = (xs: readonly State[]): State[] => {
    if (xs.length === 1) return [xs[0]];
    const out: State[] = [];
    for (let k = 1; k < xs.length; k++) {
      for (const a of trees(xs.slice(0, k))) for (const b of trees(xs.slice(k))) out.push(merge(a, b, v));
    }
    return out;
  };
  const results = new Map<string, State>();
  for (const p of permutations(states)) for (const S of trees(p)) results.set(stateKey(S), S);
  return results;
}

/** 每一步寫下的元素，用每一種先後送給一台新的裝置，回傳得到的不同結果。 */
function everyArrivalOrder(steps: readonly Step[], row = R): Map<string, State> {
  const deltas = runScenario(steps).deltas.flatMap((d) => (d?.get(row) ? [d.get(row)!] : []));
  const results = new Map<string, State>();
  for (const p of permutations(deltas)) {
    const S = p.reduce((acc, d) => merge(acc, d), EMPTY);
    results.set(stateKey(S), S);
  }
  return results;
}

/** 前 n 步做完時，一台這一列的狀態。 */
function stateAfter(steps: readonly Step[], n: number, at: string, v: Variant = SPEC): State {
  return runScenario(steps.slice(0, n), v).states.get(at)?.get(R) ?? EMPTY;
}

describe("第 6.6 節第一則：救回清單在每一種到達順序下相同", () => {
  // 1. 甲建立（第 1 代），乙、丙收到。2. 乙改標題 b；丙收到 b，再改成 c。3. 甲沒收到 b、c 就永久刪除。
  // 4. 乙收到刪除：b 進救回；丙收到刪除：c 進救回。5. 丙對 c 按「不要了」。
  const steps: Step[] = [
    { op: "create", at: "甲", row: R, fields: [["title", "x"]] }, // 0：甲#1
    { op: "deliver", from: "甲", to: "乙" },
    { op: "deliver", from: "甲", to: "丙" },
    { op: "write", at: "乙", row: R, fields: [["title", "b"]] }, // 3：乙#1
    { op: "deliverStep", step: 3, to: "丙" },
    { op: "write", at: "丙", row: R, fields: [["title", "c"]] }, // 5：丙#1
    { op: "purge", at: "甲", row: R }, // 6：甲#2
    { op: "deliverStep", step: 6, to: "乙" }, // 7：乙第 4 步
    { op: "deliverStep", step: 6, to: "丙" }, // 8：丙第 4 步
    { op: "dismiss", at: "丙", row: R, cells: [{ dot: "丙#1", unit: "title" }] }, // 9：丙第 5 步
  ];
  const fourStates = (v: Variant): State[] => [
    stateAfter(steps, 10, "甲", v),
    stateAfter(steps, 8, "乙", v),
    stateAfter(steps, 9, "丙", v),
    stateAfter(steps, 10, "丙", v),
  ];

  it("第 4 步：乙的救回是 b，丙的救回是 c", () => {
    expect(refRescue(stateAfter(steps, 8, "乙")).map((c) => c.val)).toEqual(["b"]);
    expect(refRescue(stateAfter(steps, 9, "丙")).map((c) => c.val)).toEqual(["c"]);
  });

  it("四份狀態的每一種先後與分組：結果相同，救回清單是空的", () => {
    const results = everyGrouping(fourStates(SPEC));
    expect(results.size).toBe(1);
    expect(refRescue([...results.values()][0])).toEqual([]);
  });

  it("負向對照：初稿的 `dismiss`（只記按的那幾格）破壞結合律，有一種順序的救回清單裡有 b", () => {
    const v: Variant = { ...SPEC, dismissItems: "clickedOnly" };
    const results = [...everyGrouping(fourStates(v), v).values()];
    expect(results.length).toBeGreaterThan(1);
    expect(results.some((S) => refRescue(S, v).some((c) => c.val === "b"))).toBe(true);
    // 具體的三份：(乙⊔丙按之後)⊔丙按之前 與 乙⊔(丙按之後⊔丙按之前)。
    const [, B, C4, C5] = fourStates(v);
    expect(stateKey(merge(merge(B, C5, v), C4, v))).not.toBe(stateKey(merge(B, merge(C5, C4, v), v)));
  });
});

describe("第 6.6 節第二則：按掉一格，不連帶去掉同一筆寫入的另一格", () => {
  // 乙改名：b 同時寫標題與網址代稱（同一個 Dot）。丙收到 b，只再改標題 c。甲兩筆都沒看過就永久刪除。人只按掉標題 c。
  const steps: Step[] = [
    { op: "create", at: "甲", row: R, fields: [["title", "x"]] },
    { op: "deliver", from: "甲", to: "乙" },
    { op: "deliver", from: "甲", to: "丙" },
    { op: "write", at: "乙", row: R, fields: [["title", "b-title"], ["slug", "b-slug"]] }, // 3：乙#1
    { op: "deliverStep", step: 3, to: "丙" },
    { op: "write", at: "丙", row: R, fields: [["title", "c"]] }, // 5：丙#1
    { op: "purge", at: "甲", row: R }, // 6
    { op: "deliverStep", step: 6, to: "乙" },
    { op: "deliverStep", step: 6, to: "丙" }, // 8
    { op: "dismiss", at: "丙", row: R, cells: [{ dot: "丙#1", unit: "title" }] }, // 9
  ];

  it("刪除之後丙的救回清單有兩項：標題 c、網址代稱 b", () => {
    expect(view(stateAfter(steps, 9, "丙")).rescue.map((c) => `${c.unit}=${c.val}`)).toEqual(["slug=b-slug", "title=c"]);
  });

  it("dismissed 加入 (c, 標題) 與 (b, 標題)、不加 (b, 網址代稱)；網址代稱 b 仍在救回清單；每一種先後與分組結果相同", () => {
    const after = stateAfter(steps, 10, "丙");
    // c 的 saw 是遞移閉包，所以也含建立那一格（甲#1）；提案的文字只列了 c 與 b。
    expect([...dismissed(after)].sort()).toEqual([itemKey("丙#1", "title"), itemKey("乙#1", "title"), itemKey("甲#1", "title")].sort());
    expect(dismissed(after).has(itemKey("乙#1", "slug"))).toBe(false);
    const states = [stateAfter(steps, 10, "甲"), stateAfter(steps, 8, "乙"), stateAfter(steps, 9, "丙"), after];
    const results = everyGrouping(states);
    expect(results.size).toBe(1);
    expect(view([...results.values()][0]).rescue.map((c) => `${c.unit}=${c.val}`)).toEqual(["slug=b-slug"]);
  });

  it("負向對照第 9 條（`dismissed` 只記號碼）：網址代稱 b 被一起去掉", () => {
    const v: Variant = { ...SPEC, dismissedBy: "dotOnly" };
    const after = runScenario(steps, v).states.get("丙")!.get(R)!;
    expect(view(after, v).rescue).toEqual([]);
  });
});

describe("第 6.6 節第三則：按掉要等每一台都收到才能壓實", () => {
  // 甲（中心）、乙都握有死掉那一代的 c（c ≤ F）；人在甲上按掉 c；甲壓實；乙之後才收到「按掉」。
  const steps: Step[] = [
    { op: "create", at: "甲", row: R, fields: [["title", "x"]] }, // 甲#1
    { op: "deliver", from: "甲", to: "乙" },
    { op: "write", at: "乙", row: R, fields: [["title", "c"]] }, // 乙#1
    { op: "purge", at: "甲", row: R }, // 甲#2（沒看過 c）
    { op: "deliver", from: "乙", to: "甲" },
    { op: "deliver", from: "甲", to: "乙" },
  ];
  // 兩台都收到過 甲#1、甲#2、乙#1。
  const F: Frontier = new Map([
    ["甲", 2],
    ["乙", 1],
  ]);

  function play(v: Variant): { hub: State; other: State } {
    const out = runScenario(steps, v);
    let hub = out.states.get("甲")!.get(R)!;
    let other = out.states.get("乙")!.get(R)!;
    expect(refRescue(hub, v).map((c) => c.val)).toEqual(["c"]);
    expect(refRescue(other, v).map((c) => c.val)).toEqual(["c"]);
    hub = refDismiss(hub, { origin: "甲", seq: 3 }, refRescue(hub, v), v); // 甲#3：按掉，還沒送出
    hub = compact(F, hub, v); // 甲照 F 壓實
    hub = receiveWithFrontier(F, hub, other, v); // 甲收到乙（乙還沒收到按掉）
    other = receiveWithFrontier(F, other, hub, v); // 乙收到甲
    // 之後兩台都收到過 甲#3，F 往前，兩台各自壓實，再交換一次。
    const F2: Frontier = new Map([...F, ["甲", 3]]);
    hub = compact(F2, hub, v);
    other = compact(F2, other, v);
    return { hub: receiveWithFrontier(F2, hub, other, v), other: receiveWithFrontier(F2, other, hub, v) };
  }

  it("照提案（以「按掉」自己的 Dot 判斷）：兩台最後的救回清單都是空的", () => {
    const { hub, other } = play(SPEC);
    expect(refRescue(hub)).toEqual([]);
    expect(refRescue(other)).toEqual([]);
    expect(rowViewKey(view(hub))).toBe(rowViewKey(view(other)));
  });

  it("負向對照第 8 條（用被按掉那筆的號碼判斷）：乙的救回清單永遠留著 c，兩台不一樣", () => {
    const v: Variant = { ...SPEC, stableDismissBy: "itemDots" };
    const { hub, other } = play(v);
    expect(refRescue(hub, v)).toEqual([]);
    expect(refRescue(other, v).map((c) => c.val)).toEqual(["c"]);
  });
});

describe("不照因果順序送達：按掉要等它依賴的刪除也穩定才能丟（第 2.12 節，性質 7b、7c）", () => {
  // n0 建立、改標題；n1 收到建立後永久刪除（沒看過改標題）；n0 收到刪除，改標題進救回，n0 按掉它（after = {n1#1}）。
  // n2 收到 n0 的三步，**還沒收到 n1 的刪除**（送達不照因果順序）。此時三台都收到過 n0#1–n0#3，所以 F = {n0: 3}。
  // 舊的條件（「按掉」自己的 Dot 與 items 都 ≤ F）說它穩定，但在 n2 上這一代還活著，按掉還沒生效：n2 壓實丟掉它之後再收到刪除，
  // 改標題回到救回清單。現在的條件還要 after（n1#1）≤ F，n1#1 不 ≤ F，所以 n2 留著按掉，收到刪除之後它生效。
  const steps: Step[] = [
    { op: "create", at: "n0", row: R, fields: [["title", "x"]] }, // 0：n0#1
    { op: "write", at: "n0", row: R, fields: [["title", "y"]] }, // 1：n0#2
    { op: "deliverStep", step: 0, to: "n1" },
    { op: "purge", at: "n1", row: R }, // 3：n1#1，看過 n0#1
    { op: "deliverStep", step: 3, to: "n0" },
    { op: "dismiss", at: "n0", row: R, cells: [{ dot: "n0#2", unit: "title" }] }, // 5：n0#3
    { op: "deliverStep", step: 0, to: "n2" },
    { op: "deliverStep", step: 1, to: "n2" },
    { op: "deliverStep", step: 5, to: "n2" },
    { op: "deliverStep", step: 1, to: "n1" },
    { op: "deliverStep", step: 5, to: "n1" },
  ];
  const F: Frontier = new Map([["n0", 3]]);

  function check(v: Variant): { compacted: string; uncompacted: string } {
    const out = runScenario(steps, v);
    const n2 = out.states.get("n2")!.get(R)!;
    const n1 = out.states.get("n1")!.get(R)!;
    expect(refRescue(n1, v)).toEqual([]); // n1：刪除之後按掉生效
    expect(view(n2, v).heads.title?.map((c) => c.val)).toEqual(["y"]); // n2：這一代還活著
    return {
      compacted: rowViewKey(view(receiveWithFrontier(F, compact(F, n2, v), n1, v), v)),
      uncompacted: rowViewKey(view(merge(n2, n1, v), v)),
    };
  }

  it("照提案：按掉記下它依賴的刪除 n1#1；n2 壓實時不丟它，壓實後收到 n1 的檢視和沒壓實時相同，救回清單是空的", () => {
    const r = check(SPEC);
    expect(r.compacted).toBe(r.uncompacted);
    expect(JSON.parse(r.compacted).rescue).toEqual([]);
    const n0 = runScenario(steps).states.get("n0")!.get(R)!;
    expect([...n0.dismissals.values()].map((e) => [...e.after])).toEqual([["n1#1"]]);
  });

  it("負向對照第 11 條（舊的條件：不看按掉依賴的刪除）：n2 壓實後收到 n1，改標題回到救回清單", () => {
    const r = check({ ...SPEC, stableDismissBy: "ownDot" });
    expect(r.compacted).not.toBe(r.uncompacted);
    expect(JSON.parse(r.compacted).rescue.map((c: { val: string }) => c.val)).toEqual(["y"]);
    expect(JSON.parse(r.uncompacted).rescue).toEqual([]);
  });
});

describe("不照因果順序送達：刪除的「看過」記號碼＋欄位，被取代的寫入不默默不見（第 2.11 節，性質 5）", () => {
  // n0 建立；改標題（n0#2）；改名（n0#3：標題與網址代稱同一個 Dot，標題那一格取代 n0#2）；改網址代稱（n0#4，saw = {n0#3}）。
  // n1 只收到建立與 n0#4（不照因果順序），就永久刪除。照現在的 purge：seen = {(n0#1, 標題), (n0#4, 網址代稱), (n0#3, 網址代稱)}。
  // n1 從沒收到 n0#2、n0#3 的標題，所以改名的標題那一格沒被結束，進救回；n0#2 被它取代（被救回清單裡的格蓋住，性質 5 的系統版）。
  // 舊的寫法只記號碼：seen = {n0#1, n0#3, n0#4}，n0#3 的標題也被結束，n0#2 跟著去掉，兩筆都默默不見。
  const steps: Step[] = [
    { op: "create", at: "n0", row: R, fields: [["title", "x"]] }, // 0：n0#1
    { op: "write", at: "n0", row: R, fields: [["title", "a"]] }, // 1：n0#2
    { op: "write", at: "n0", row: R, fields: [["title", "b"], ["slug", "b"]] }, // 2：n0#3
    { op: "write", at: "n0", row: R, fields: [["slug", "c"]] }, // 3：n0#4
    { op: "deliverStep", step: 0, to: "n1" },
    { op: "deliverStep", step: 3, to: "n1" },
    { op: "purge", at: "n1", row: R }, // 6：n1#1
    { op: "deliverStep", step: 6, to: "n0" },
  ];

  function atN0(v: Variant): { rescue: string[]; violations: string[] } {
    const out = runScenario(steps, v);
    const S = out.states.get("n0")!.get(R)!;
    const known = out.deltas.flatMap((d) => (d?.get(R) ? [...d.get(R)!.cells.values()] : []));
    return { rescue: view(S, v).rescue.map((c) => `${c.dot} ${c.unit}`), violations: seenGoneUnseenRescued(S, known, v) };
  }

  it("照提案：n0#3 的標題進救回、網址代稱的兩筆被刪除結束，沒有默默不見", () => {
    const r = atN0(SPEC);
    expect(r.rescue).toEqual(["n0#3 title"]);
    expect(r.violations).toEqual([]);
  });

  it("負向對照第 10 條（舊的寫法：seen 只記號碼）：n0 的救回清單是空的，n0#2 默默不見", () => {
    const r = atN0({ ...SPEC, seenBy: "dot" });
    expect(r.rescue).toEqual([]);
    expect(r.violations).toContain("沒看過的：n0#2 title 沒進救回清單（默默不見）");
  });
});

describe("第 6.6 節第四則的另一條路：建立的兩格分開到，不需要改名（負向對照第 10 條）", () => {
  // n0 建立時同一個號碼寫標題 T 與網址代稱 S（n0#1），再改網址代稱 S2（n0#2，saw = {n0#1}）。
  // n1 只收到建立事件（沒收到建立的兩格）和 S2，就永久刪除（n1#1）。n1 從沒握有標題 T，所以 T 沒被看過，要進救回。
  // 舊的寫法只記號碼：seen = {n0#1, n0#2}，T 被結束，默默不見。
  const steps: Step[] = [
    { op: "create", at: "n0", row: R, fields: [["title", "T"], ["slug", "S"]] }, // 0：n0#1
    { op: "write", at: "n0", row: R, fields: [["slug", "S2"]] }, // 1：n0#2
    { op: "deliverStep", step: 0, to: "n1", only: { lives: true } },
    { op: "deliverStep", step: 1, to: "n1" },
    { op: "purge", at: "n1", row: R }, // 4：n1#1
    { op: "deliverStep", step: 4, to: "n0" },
  ];
  const rescueAtN0 = (v: Variant): string[] =>
    view(runScenario(steps, v).states.get("n0")!.get(R)!, v).rescue.map((c) => `${c.dot}/${c.unit}`);

  it("照提案：n0 的救回清單有 n0#1 的標題", () => {
    expect(rescueAtN0(SPEC)).toEqual(["n0#1/title"]);
  });
  it("負向對照第 10 條（seen 只記號碼）：救回清單是空的，標題 T 默默不見", () => {
    expect(rescueAtN0({ ...SPEC, seenBy: "dot" })).toEqual([]);
  });
});

describe("第 6.6 節第五則的另一條路：刪的人之前先寫過另一筆（負向對照第 11 條）", () => {
  // n1 先寫內文（n1#1），再永久刪除（n1#2，沒看過 n0 的改標題 y）；n0 按掉 y（after = {n1#2}）。
  // n2 握有 n0#1–3 與 n1#1、沒有 n1#2。三台各自算 acked，F = {n0: 3, n1: 1}。舊條件丟掉按掉，n2 收到 n1 之後 y 回到救回清單。
  const steps: Step[] = [
    { op: "create", at: "n0", row: R, fields: [["title", "x"]] }, // 0：n0#1
    { op: "deliverStep", step: 0, to: "n1" },
    { op: "write", at: "n1", row: R, fields: [["body", "b"]] }, // 2：n1#1
    { op: "write", at: "n0", row: R, fields: [["title", "y"]] }, // 3：n0#2
    { op: "purge", at: "n1", row: R }, // 4：n1#2
    { op: "deliverStep", step: 2, to: "n0" },
    { op: "deliverStep", step: 4, to: "n0" },
    { op: "dismiss", at: "n0", row: R, cells: [{ dot: "n0#2", unit: "title" }] }, // 7：n0#3
    { op: "deliverStep", step: 0, to: "n2" },
    { op: "deliverStep", step: 2, to: "n2" },
    { op: "deliverStep", step: 3, to: "n2" },
    { op: "deliverStep", step: 7, to: "n2" },
    { op: "deliverStep", step: 3, to: "n1" },
    { op: "deliverStep", step: 7, to: "n1" },
  ];

  function check(v: Variant): { F: Frontier; compacted: string; uncompacted: string } {
    const out = runScenario(steps, v);
    const F = meetFrontiers(["n0", "n1", "n2"].map((n) => ackedOf(out.received.get(n)!.get(R)!, v)));
    const n2 = out.states.get("n2")!.get(R)!;
    const n1 = out.states.get("n1")!.get(R)!;
    return {
      F,
      compacted: rowViewKey(view(receiveWithFrontier(F, compact(F, n2, v), n1, v), v)),
      uncompacted: rowViewKey(view(merge(n2, n1, v), v)),
    };
  }

  it("照提案：F = {n0: 3, n1: 1}；n2 不丟按掉，壓實後收到 n1 的檢視和沒壓實時相同", () => {
    const r = check(SPEC);
    expect([...r.F].sort()).toEqual([["n0", 3], ["n1", 1]]);
    expect(r.compacted).toBe(r.uncompacted);
    expect(JSON.parse(r.compacted).rescue).toEqual([]);
  });
  it("負向對照第 11 條（不看按掉依賴的刪除）：y 回到救回清單", () => {
    const r = check({ ...SPEC, stableDismissBy: "ownDot" });
    expect(r.compacted).not.toBe(r.uncompacted);
    expect(JSON.parse(r.compacted).rescue.map((c: { val: string }) => c.val)).toEqual(["y"]);
  });
});

describe("第 6.6 節第六則：只送一部分時，號碼收齊才算握有（第 2.8 節 acked，負向對照第 12 條）", () => {
  // n0 建立（n0#1）並改名（n0#2：標題 t2、網址代稱 s2）；n1 收到建立和改名的標題那格，還沒收到網址代稱那格。
  // 每一台自己從收到過的元素算 acked（ackedOf），F 是它們的最小值。n1 只握有 n0#2 的 1 個元素（共 2 個），所以 n0#2 不算握有，
  // F = {n0: 1}；之後收到網址代稱那格照常合併。照「收到任一份就算」，F = {n0: 2}，那一格被 drop 當成「≤ F 而這台沒有」丟掉，
  // n1 的網址代稱永遠是空的、n0 是 s2：沒壓實也壞（性質 7a）。
  const steps: Step[] = [
    { op: "create", at: "n0", row: R, fields: [["title", "t"]] }, // 0：n0#1（2 個元素）
    { op: "write", at: "n0", row: R, fields: [["title", "t2"], ["slug", "s2"]] }, // 1：n0#2（2 個元素）
    { op: "deliverStep", step: 0, to: "n1" },
    { op: "deliverStep", step: 1, to: "n1", only: { units: ["title"] } },
  ];

  function check(v: Variant): { F: Frontier; received: string; merged: string; n0Slug: unknown } {
    const out = runScenario(steps, v);
    const F = meetFrontiers(["n0", "n1"].map((n) => ackedOf(out.received.get(n)!.get(R)!, v)));
    const n1 = out.states.get("n1")!.get(R)!;
    const d = out.deltas[1]!.get(R)!;
    const slugPiece = { ...d, cells: new Map([...d.cells].filter(([, c]) => c.unit === "slug")) };
    return {
      F,
      received: rowViewKey(view(receiveWithFrontier(F, n1, slugPiece, v), v)),
      merged: rowViewKey(view(merge(n1, slugPiece, v), v)),
      n0Slug: out.devices.n0[R].shown.slug,
    };
  }

  it("照提案（收齊才算）：F = {n0: 1}，收到網址代稱那格之後 n1 的網址代稱是 s2，和直接合併相同", () => {
    const r = check(SPEC);
    expect([...r.F]).toEqual([["n0", 1]]);
    expect(r.received).toBe(r.merged);
    expect(JSON.parse(r.received).shown.slug).toBe("s2");
    expect(r.n0Slug).toBe("s2");
  });
  it("負向對照第 12 條（收到任一份就算）：F = {n0: 2}，網址代稱那格被丟掉，n1 的網址代稱是空的", () => {
    const r = check({ ...SPEC, frontierBy: "anyPiece" });
    expect([...r.F]).toEqual([["n0", 2]]);
    expect(r.received).not.toBe(r.merged);
    expect(JSON.parse(r.received).shown.slug).toBeUndefined();
  });
});

describe("第 6.4 節：186 個的兩個最小交錯", () => {
  it("一台 5 個動作（建立、改網址代稱、永久刪除、重建、再永久刪除）：每一種到達順序結果相同，網址代稱被第 1 代的刪除結束", () => {
    const steps: Step[] = [
      { op: "create", at: "n0", row: R, fields: [["title", "t"]] },
      { op: "write", at: "n0", row: R, fields: [["slug", "s"]] },
      { op: "purge", at: "n0", row: R },
      { op: "create", at: "n0", row: R, fields: [["title", "t2"]] },
      { op: "purge", at: "n0", row: R },
    ];
    const results = everyArrivalOrder(steps);
    expect(results.size).toBe(1);
    const r = view([...results.values()][0]);
    expect(r.life).toBe(4);
    expect(r.rescue).toEqual([]);
    expect(r.heads).toEqual({});
  });

  it("兩台 7 個動作（n0 建立、改網址代稱、永久刪除；送到 n1；n1 重建；送回 n0；n0 再永久刪除）：每一種順序相同，網址代稱不在任何檢視", () => {
    const steps: Step[] = [
      { op: "create", at: "n0", row: R, fields: [["title", "t"]] },
      { op: "write", at: "n0", row: R, fields: [["slug", "s"]] },
      { op: "purge", at: "n0", row: R },
      { op: "deliver", from: "n0", to: "n1" },
      { op: "create", at: "n1", row: R, fields: [["title", "t2"]] },
      { op: "deliver", from: "n1", to: "n0" },
      { op: "purge", at: "n0", row: R },
    ];
    const results = everyArrivalOrder(steps);
    expect(results.size).toBe(1);
    const r = view([...results.values()][0]);
    expect(r.life).toBe(4);
    expect(r.rescue).toEqual([]);
    const out = runScenario([...steps, { op: "deliver", from: "n0", to: "n1" }]);
    expect(out.devices.n0[R]).toEqual(out.devices.n1[R]);
    expect(rowViewKey(out.devices.n0[R])).toBe(rowViewKey(r));
  });
});

describe("第 6.4 節：2 × 6 多出來的類別", () => {
  it("「被看過它的刪除結束、重建之後又是頭」：骨架留著每一代的看過，網址代稱不回來", () => {
    const steps: Step[] = [
      { op: "create", at: "n0", row: R, fields: [["title", "t"]] },
      { op: "write", at: "n0", row: R, fields: [["slug", "s"]] },
      { op: "purge", at: "n0", row: R },
      { op: "create", at: "n0", row: R, fields: [["title", "t2"]] },
      { op: "deliver", from: "n0", to: "n1" },
      { op: "purge", at: "n1", row: R },
      { op: "create", at: "n1", row: R, fields: [["title", "t3"]] },
    ];
    const results = everyArrivalOrder(steps);
    expect(results.size).toBe(1);
    const r = view([...results.values()][0]);
    expect(r.life).toBe(5);
    expect(Object.keys(r.heads)).toEqual(["title"]);
    expect(r.heads.title.map((c) => c.val)).toEqual(["t3"]);
    expect(r.rescue).toEqual([]);
  });

  it("「被看過它的寫入取代後仍是頭」：兩筆網址代稱都被第 1 代的刪除結束", () => {
    const steps: Step[] = [
      { op: "create", at: "n0", row: R, fields: [["title", "t"]] },
      { op: "write", at: "n0", row: R, fields: [["slug", "s0"]] },
      { op: "deliver", from: "n0", to: "n1" },
      { op: "write", at: "n1", row: R, fields: [["slug", "s1"]] },
      { op: "purge", at: "n1", row: R },
      { op: "deliver", from: "n1", to: "n0" },
      { op: "create", at: "n0", row: R, fields: [["title", "t2"]] },
      { op: "deliver", from: "n0", to: "n1" },
      { op: "purge", at: "n1", row: R },
    ];
    const results = everyArrivalOrder(steps);
    expect(results.size).toBe(1);
    const r = view([...results.values()][0]);
    expect(r.life).toBe(4);
    expect(r.heads).toEqual({});
    expect(r.rescue).toEqual([]);
  });

  it("「建立不見」：欄位比它那一代的建立先到時存著（pending），兩台從代數 0 建立是同一代；每一種順序結果相同", () => {
    const steps: Step[] = [
      { op: "create", at: "n0", row: R, fields: [["title", "t"]] }, // 0
      { op: "write", at: "n0", row: R, fields: [["title", "t'"]] }, // 1
      { op: "deliverStep", step: 1, to: "n1" }, // 只有改標題那一則
      { op: "create", at: "n1", row: R, fields: [["title", "u"]] }, // 3
      { op: "purge", at: "n1", row: R }, // 4
      { op: "deliver", from: "n1", to: "n0" },
      { op: "create", at: "n0", row: R, fields: [["title", "t2"]] }, // 6
      { op: "deliver", from: "n0", to: "n1" },
      { op: "purge", at: "n1", row: R }, // 8
    ];
    // 改標題先到 n1：n1 的代數是 0，它是第 1 代的寫入，存著、不顯示。
    const early = runScenario(steps.slice(0, 3)).devices.n1[R];
    expect(early.exists).toBe(false);
    expect(early.pending.map((c) => c.dot)).toEqual(["n0#2"]);
    // n1 從代數 0 建立：和 n0 的建立同一代（代數 1）。
    expect(runScenario(steps.slice(0, 4)).devices.n1[R].life).toBe(1);
    const results = everyArrivalOrder(steps);
    expect(results.size).toBe(1);
    const final = [...results.values()][0];
    const r = view(final);
    expect(r.life).toBe(4);
    // n1 只收到改標題，但改標題的 saw 含 n0 的建立那一格，所以 n1 的刪除看過它：第 1 代沒有救回。
    expect(r.rescue).toEqual([]);
    expect(r.heads).toEqual({});
  });
});

describe("第 2.3 節：一台永久刪除、另一台離線用同一個 id 建立", () => {
  it("代數 2；n1 的建立與內文都在救回清單；每一種送達順序結果相同", () => {
    const steps: Step[] = [
      { op: "create", at: "n0", row: R, fields: [["title", "12/3"]] },
      { op: "write", at: "n0", row: R, fields: [["body", "n0 寫的"]] },
      { op: "purge", at: "n0", row: R },
      { op: "create", at: "n1", row: R, fields: [["title", "12/3（手機）"]] },
      { op: "write", at: "n1", row: R, fields: [["body", "n1 寫的"]] },
      { op: "deliver", from: "n0", to: "n1" },
      { op: "deliver", from: "n1", to: "n0" },
    ];
    const results = everyArrivalOrder(steps);
    expect(results.size).toBe(1);
    const r = view([...results.values()][0]);
    expect(r.life).toBe(2);
    expect(r.exists).toBe(false);
    expect(r.rescue.map((c) => `${c.dot} ${c.unit}`)).toEqual(["n1#2 body", "n1#1 title"]);
    const out = runScenario(steps);
    expect(out.devices.n0[R]).toEqual(out.devices.n1[R]);
  });
});
