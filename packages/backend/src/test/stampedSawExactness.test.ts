// 「每個來源一個最大序號」和「精確的點集合」說的是不是同一件事：在亂序與只送一部分之下逐步核對。
//
// 實作的 `saw`（unit.ts `Saw`）、永久刪除的 `seen`（life.ts `DeleteHeld`）與按掉的 `items` 都是「每個來源看過的最大序號」，
// 提案第 2.11 節的模型是精確的點集合。最大序號表示不了缺號：如果一台看過某來源在某欄位的第 7 號、卻沒看過同一來源同一欄位同一代的
// 第 5 號，最大序號會多說「也看過第 5 號」。life.ts 檔頭寫了為什麼不會發生：同一台在同一欄位、同一代寫第二次時一定看過自己的第一次
// （只有死掉的代會結束一筆寫入，而沒有人寫死掉的代），`saw` 又是遞移的，所以每個來源、每個欄位、每一代看過的號碼一定是從頭連續的一段。
// 這個不變式和送達順序無關：缺的是「別台的哪一號」時，最大序號本來就只對那一台、那一欄位、那一代的號碼說話。
//
// 這裡用隨機的多台操作（寫入、永久刪除、按掉、存成新筆記、重建、亂序、只送一部分）把它釘住：同一串操作交給實作與參考模型
// （helpers/permanentDeleteRef，精確的點集合），每一步之後對每一台檢查
//   1. 檢視相同（代數、存在、第幾代、頭、救回、待顯示）；
//   2. 實作握有的每一筆欄位寫入，模型也握有，而且它的 `saw` 照最大序號展開（在「全世界寫過的同欄位同一代的號碼」裡）＝模型的點集合；
//   3. 每一筆永久刪除的 `seen`、每一筆按掉的 `items`，逐欄位照同樣的方式展開，＝模型的（號碼、欄位）集合。
// 第 2、3 點若不成立，就是最大序號和點集合不等價的實際例子（產品 bug）；檔尾另有一則手做的缺號，說明這個表示法本身做不到的事。
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { type Mode, type Step, ImplWorld, RefWorld, ROW, TABLE, firstViewDifference, implView, intentsArb, refViewOf, stepsOf, storedFormDifference } from "./helpers/leanDifferential.js";
import { type State as RefState, SPEC, dotKey } from "./helpers/permanentDeleteRef/model.js";
import { PROPS_SEED } from "./helpers/propsConfig.js";
import { type Cell, type Saw, covers, sawOf } from "../spine/stampedMerge/unit.js";
import { type Store, DISMISSED, STAR, parseAddress } from "../spine/stampedMerge/store.js";
import { dismissItemsIn, heldIn } from "../spine/stampedMerge/life.js";

const RUNS = Number(process.env.SAW_EXACT_RUNS) > 0 ? Number(process.env.SAW_EXACT_RUNS) : 600;
const MODE: Mode = { units: ["title", "slug"], partial: true, nodes: ["a", "b", "c"] };

/** 全世界寫過的格子：（欄位、代）→ 號碼（`來源#序號`）。從每台收到過的元素收集（自己寫下的也算收到）。 */
function universe(ref: RefWorld): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  for (const S of ref.received.values()) for (const c of S.cells.values()) {
    const k = `${c.unit}|${c.gen}`;
    (out.get(k) ?? out.set(k, new Set()).get(k)!).add(dotKey(c.dot));
  }
  return out;
}
/** 最大序號照全世界展開成點集合：這個欄位、這一代寫過的號碼裡，序號不超過 `saw` 對它來源說的那些。 */
function expand(saw: Saw, unit: string, gen: number, U: Map<string, Set<string>>): string[] {
  return [...(U.get(`${unit}|${gen}`) ?? [])].filter((d) => {
    const at = d.lastIndexOf("#");
    return Number(d.slice(at + 1)) <= (saw[d.slice(0, at)] ?? -1);
  }).sort();
}

/** 一台的實作與模型：第 2、3 點（檔頭）。回傳第一個不同的地方。 */
function exactness(store: Store, S: RefState, U: Map<string, Set<string>>): string | null {
  const cellOf = new Map([...S.cells.values()].map((c) => [`${dotKey(c.dot)}|${c.unit}`, c]));
  const genOf = (item: string): number | undefined => {
    const [d, u] = item.split("|") as [string, string];
    for (const [k, ds] of U) if (k.startsWith(`${u}|`) && ds.has(d)) return Number(k.slice(u.length + 1));
    return undefined;
  };
  for (const [key, unit] of store) {
    const a = parseAddress(key);
    if (a.table !== TABLE || a.row !== ROW) continue;
    for (const c of unit) {
      const dot = `${c.stamp.origin}#${c.stamp.seq}`;
      if (a.field === STAR) {
        if (!c.deleted) continue;
        const e = [...S.lives.values()].find((x) => dotKey(x.dot) === dot);
        if (!e) return `實作握有永久刪除 ${dot}，模型沒有`;
        const held = heldIn(c), gen = c.gen ?? 1;
        const mine = Object.entries(held).flatMap(([u, saw]) => expand(saw, u, gen, U).map((d) => `${d}|${u}`)).sort();
        const theirs = [...e.seen].sort();
        if (JSON.stringify(mine) !== JSON.stringify(theirs)) return `永久刪除 ${dot} 的 seen：最大序號展開 ${JSON.stringify(mine)} ≠ 點集合 ${JSON.stringify(theirs)}`;
      } else if (a.field === DISMISSED) {
        const e = [...S.dismissals.values()].find((x) => dotKey(x.dot) === dot);
        if (!e) return `實作握有按掉 ${dot}，模型沒有`;
        const mine = [...new Set(dismissItemsIn(c).flatMap((d) => expand(d.saw, d.field, d.gen, U).map((x) => `${x}|${d.field}`)))].sort();
        const theirs = [...e.items].filter((i) => genOf(i) !== undefined).sort();
        if (JSON.stringify(mine) !== JSON.stringify(theirs)) return `按掉 ${dot} 的 items：最大序號展開 ${JSON.stringify(mine)} ≠ 點集合 ${JSON.stringify(theirs)}`;
      } else {
        const r = cellOf.get(`${dot}|${a.field}`);
        if (!r) return `實作握有 ${dot} 的 ${a.field}，模型沒有`;
        const mine = expand(c.saw, a.field, c.gen ?? 1, U), theirs = [...r.saw].sort();
        if (JSON.stringify(mine) !== JSON.stringify(theirs)) return `${dot} 的 ${a.field} 的 saw：最大序號展開 ${JSON.stringify(mine)} ≠ 點集合 ${JSON.stringify(theirs)}`;
      }
    }
  }
  return null;
}

/** 照步驟同時走實作與模型，每一步之後檢查每一台。 */
function walk(steps: readonly Step[]): string | null {
  const impl = new ImplWorld(), ref = new RefWorld(SPEC);
  for (const [i, s] of steps.entries()) {
    impl.apply(s);
    ref.apply(s);
    const U = universe(ref);
    for (const n of MODE.nodes) {
      const d = firstViewDifference({ views: { [n]: implView(impl.get(n)) } }, { views: { [n]: refViewOf(ref.get(n), SPEC) } });
      if (d) return `第 ${i + 1} 步之後檢視不同：${d}`;
      const e = exactness(impl.get(n), ref.get(n), U);
      if (e) return `第 ${i + 1} 步之後 ${n}：${e}`;
    }
    // 收到同一組元素的兩台，實作存的這一列一字不差（helpers/leanDifferential.ts storedFormDifference）
    const f = storedFormDifference(impl, ref, MODE.nodes);
    if (f) return `第 ${i + 1} 步之後：${f}`;
  }
  return null;
}

describe("saw 的最大序號與精確的點集合（亂序與只送一部分）", () => {
  it(`隨機 ${RUNS} 組、每一步核對：最大序號展開之後就是模型的點集合，沒有缺號（種子 ${PROPS_SEED}）`, () => {
    let checked = 0;
    try {
      fc.assert(fc.property(intentsArb(24), (intents) => {
        const steps = stepsOf(intents, MODE);
        checked += steps.length;
        const problem = walk(steps);
        if (problem) throw new Error(`${problem}\n步驟：\n  ${steps.map((s) => JSON.stringify(s)).join("\n  ")}`);
      }), { seed: PROPS_SEED, numRuns: RUNS });
    } catch (e) {
      throw new Error(`${e instanceof Error ? e.message : String(e)}\n\nreplay: PROPS_SEED=${PROPS_SEED} SAW_EXACT_RUNS=${RUNS}`, { cause: e });
    }
    expect(checked).toBeGreaterThan(RUNS * 4);
  }, 300_000);

  it("固定：只送一部分，b 先收到 a 在標題的第 3 號（待顯示），之後才收到建立；a 的網址代稱第 2 號 b 從沒收到，刪除之後進救回清單", () => {
    const steps: Step[] = [
      { op: "create", at: "a", fields: [["title", "t0"], ["slug", "s0"]] },
      { op: "write", at: "a", unit: "slug", val: "s1" },
      { op: "write", at: "a", unit: "title", val: "t1" },
      { op: "deliverPart", from: "a", to: "b", items: [{ origin: "a", seq: 3, unit: "title" }] },
      { op: "deliverPart", from: "a", to: "b", items: [{ origin: "a", seq: 1, unit: "*" }] },
      { op: "write", at: "b", unit: "title", val: "t2" },
      { op: "purge", at: "b" },
      { op: "deliver", from: "b", to: "a" },
    ];
    expect(walk(steps)).toBeNull();
    // a 的網址代稱第 2 號 b 從沒收到：b 的刪除只說它看過網址代稱的第 1 號（建立），所以第 2 號在 a 進救回清單
    const impl = new ImplWorld();
    for (const s of steps) impl.apply(s);
    expect(implView(impl.get("a")).rescue).toEqual(["slug|a:2|1=s1"]);
  });

  it("固定：同一欄位，第 5 號先到、第 3 號始終沒到：b 的 saw 寫 {a: 5} 也涵蓋 a:3，這是對的（a:5 的作者看過 a:3）；b 沒收到的網址代稱 a:4 進救回清單", () => {
    const steps: Step[] = [
      { op: "create", at: "a", fields: [["title", "t1"], ["slug", "s1"]] },
      { op: "write", at: "a", unit: "slug", val: "s2" },
      { op: "write", at: "a", unit: "title", val: "t3" },
      { op: "write", at: "a", unit: "slug", val: "s4" },
      { op: "write", at: "a", unit: "title", val: "t5" },
      { op: "deliverPart", from: "a", to: "b", items: [{ origin: "a", seq: 5, unit: "title" }] },
      { op: "deliverPart", from: "a", to: "b", items: [{ origin: "a", seq: 1, unit: "*" }] },
      { op: "write", at: "b", unit: "title", val: "tb" },
      { op: "purge", at: "b" },
      { op: "deliver", from: "b", to: "a" },
      { op: "deliver", from: "a", to: "c" },
    ];
    expect(walk(steps)).toBeNull();
    const impl = new ImplWorld();
    for (const s of steps) impl.apply(s);
    expect(implView(impl.get("a")).rescue).toEqual(["slug|a:4|1=s4"]);
    expect(implView(impl.get("c")).rescue).toEqual(["slug|a:4|1=s4"]);
  });

  it("最大序號表示不了缺號：一筆沒看過自己前一號的寫入（本機操作做不出來），最大序號會多說", () => {
    const at = (seq: number, saw: Saw): Cell => ({ stamp: { origin: "o", seq, wall: seq, counter: 0, author: null, device: null }, saw, deleted: false, value: `v${seq}`, gen: 1 });
    const first = at(2, {}), gapped = at(4, {}); // 第 4 號沒看過第 2 號：同一台同一欄位同一代，本機寫入不會這樣（life.ts 檔頭）
    const onTop = { ...at(9, sawOf([gapped])), stamp: { ...at(9, {}).stamp, origin: "p" } };
    // 點集合：寫在第 4 號上面的那一筆只看過 {o#4}；最大序號 {o: 4} 卻也涵蓋 o#2
    expect(sawOf([gapped])).toEqual({ o: 4 });
    expect(covers(onTop, first)).toBe(true);
    // 所以等價靠的是上面那則隨機核對釘住的不變式，而不是表示法本身
  });
});
