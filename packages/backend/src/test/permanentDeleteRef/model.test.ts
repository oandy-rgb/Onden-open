/**
 * 參考模型的本機操作、檢視與入口（world.ts）的基本行為：代數怎麼走、前提、`recover`、`drop`／`receive`、`rowLife`。
 * 性質在 exhaustive.test.ts、compaction.test.ts；固定情境在 scenarios.test.ts。
 */
import { describe, expect, it } from "vitest";
import {
  create,
  drop,
  EMPTY,
  merge,
  PreconditionError,
  purge,
  receiveWithFrontier,
  refRowLife,
  stateKey,
  view,
  writeCell,
} from "../helpers/permanentDeleteRef/model.js";
import { runScenario } from "../helpers/permanentDeleteRef/world.js";

const d = (origin: string, seq: number) => ({ origin, seq });

describe("參考模型：本機操作與檢視", () => {
  it("代數：0 → 建立 1 → 刪除 2 → 重建 3；第幾代 = ceil(life / 2)", () => {
    let S = EMPTY;
    expect(refRowLife(S)).toEqual({ life: 0, gen: 0, alive: false });
    S = create(S, d("a", 1), [["title", "x"]]);
    expect(refRowLife(S)).toEqual({ life: 1, gen: 1, alive: true });
    S = purge(S, d("a", 2));
    expect(refRowLife(S)).toEqual({ life: 2, gen: 1, alive: false });
    S = create(S, d("a", 3), [["title", "y"]]);
    expect(refRowLife(S)).toEqual({ life: 3, gen: 2, alive: true });
    expect(view(S).heads).toEqual({ title: [{ dot: "a#3", unit: "title", gen: 2, val: "y" }] });
  });

  it("前提：對活著的列建立、對不存在的列寫入或刪除都拒絕", () => {
    const S = create(EMPTY, d("a", 1), [["title", "x"]]);
    expect(() => create(S, d("a", 2), [])).toThrow(PreconditionError);
    expect(() => writeCell(EMPTY, d("a", 1), "title", "x")).toThrow(PreconditionError);
    expect(() => purge(EMPTY, d("a", 1))).toThrow(PreconditionError);
  });

  it("同一個 Dot 寫兩格：每格的 saw 各自只看同一個單位", () => {
    const out = runScenario([
      { op: "create", at: "a", row: "r", fields: [["title", "x"]] },
      { op: "write", at: "a", row: "r", fields: [["title", "t"], ["slug", "s"]] },
    ]);
    const cells = [...out.states.get("a")!.get("r")!.cells.values()];
    expect(cells.map((c) => [c.unit, [...c.saw]]).sort()).toEqual([
      ["slug", []],
      ["title", ["a#1"]],
    ]);
  });

  it("recover：新列以救回的值建立，這一列記一筆按掉；用兩個 Dot", () => {
    const out = runScenario([
      { op: "create", at: "a", row: "r", fields: [["title", "x"]] },
      { op: "deliver", from: "a", to: "b" },
      { op: "write", at: "b", row: "r", fields: [["body", "late"]] },
      { op: "purge", at: "a", row: "r" },
      { op: "deliver", from: "a", to: "b" },
      { op: "recover", at: "b", row: "r", cells: [{ dot: "b#1", unit: "body" }], newRow: "r2" },
    ]);
    expect(out.dots[5]).toBe("b#3");
    expect(out.devices.b.r.rescue).toEqual([]);
    expect(out.devices.b.r2.heads).toEqual({ body: [{ dot: "b#2", unit: "body", gen: 1, val: "late" }] });
  });

  it("按的格不在救回清單：拒絕", () => {
    expect(() =>
      runScenario([
        { op: "create", at: "a", row: "r", fields: [["title", "x"]] },
        { op: "purge", at: "a", row: "r" },
        { op: "dismiss", at: "a", row: "r", cells: [{ dot: "a#1", unit: "title" }] },
      ]),
    ).toThrow(PreconditionError);
  });

  it("drop：拿掉 T 裡 Dot ≤ F 而 S 沒有的元素；receive = merge S (drop F S T)", () => {
    const T = writeCell(create(EMPTY, d("a", 1), [["title", "x"]]), d("a", 2), "title", "y");
    const S = create(EMPTY, d("a", 1), [["title", "x"]]);
    const F = new Map([["a", 1]]);
    expect(stateKey(drop(F, S, T))).toBe(stateKey(T)); // a#1 S 也有、a#2 > F：都留
    const F2 = new Map([["a", 2]]);
    // T 已正規化（a#1 被 a#2 取代），a#2 ≤ F2 而 S 沒有：拿掉；建立事件 a#1 S 也有：留。
    expect([...drop(F2, S, T).cells.values()]).toEqual([]);
    expect([...drop(F2, S, T).lives.values()].map((e) => e.dot.seq)).toEqual([1]);
    expect(stateKey(receiveWithFrontier(F2, S, T))).toBe(stateKey(merge(S, drop(F2, S, T))));
  });
});
