// A unit that only moves forward shows the furthest of the heads that had not seen each other (spine/stampedMerge/unit.ts `FurthestShown`; dbUnits.ts RowSource
// `conflicts: { furthest }`, today actor_prefs by its order_key: A59). The pure core only; the database end is test/prefsForwardTravel.integration.test.ts. Each claim
// has its negative control (the same writes under `keep`, every table's default, show the later-written head).
import { PROPS_SEED } from "./helpers/propsConfig.js";
import { describe, expect, it } from "vitest";
import { type ConflictRules, type Store, createRow, effectiveUnit, mergeStore, rowOf, writeField } from "../spine/stampedMerge/store.js";
import { type Cell, type ConflictRule, type Stamp, conflictsOf, mergeUnit, settleHeads } from "../spine/stampedMerge/unit.js";
import { UNIT_SOURCES } from "../spine/stampedMerge/dbUnits.js";
import { makeRng } from "./helpers/distSim/rng.js";

const T0 = 1_700_000_000_000;
const st = (origin: string, seq: number, wall: number): Stamp => ({ origin, seq, wall, counter: 0, author: origin, device: null });
/** A preference's unit value as the stamp trigger names it: the composite's JSON text (dbUnits.ts actor_prefs `value+order_key+edited_at+updated_at`). */
const pref = (value: string | null, order: number | null) => JSON.stringify({ value, order_key: order, edited_at: null, updated_at: null });
const rule = UNIT_SOURCES.find((u) => u.label === "actor_prefs")!.conflicts as ConflictRule;
const cell = (origin: string, wall: number, order: number | null): Cell => ({ stamp: st(origin, 1, T0 + wall), saw: {}, deleted: false, value: pref(`v${order}`, order) });

describe("settleHeads under furthest", () => {
  const further = cell("a", 1, 20), later = cell("b", 2, 10), plain = cell("c", 3, null);
  it("the head furthest forward is shown, whichever was written later; every head stays", () => {
    expect(settleHeads([later, further], rule)).toEqual([further, later]);
    expect(settleHeads([plain, later, further], rule)).toEqual([further, later, plain]);
  });
  it("heads it does not rank (a key that does not move forward) keep winner order: the later is shown", () => {
    const x = cell("x", 1, null), y = cell("y", 2, null);
    expect(settleHeads([y, x], rule)).toEqual([y, x]);
  });
  it("mergeUnit in either order gives the same unit, the further shown, the other kept as a conflict", () => {
    const one = mergeUnit([further], [later], undefined, rule).unit, two = mergeUnit([later], [further], undefined, rule).unit;
    expect(one).toEqual(two);
    expect(one[0]).toEqual(further);
    expect(conflictsOf(one)).toEqual([later]);
  });
  it("a write that saw both replaces them, even when it is behind (a reset)", () => {
    const both = mergeUnit([further], [later], undefined, rule).unit;
    const reset: Cell = { stamp: st("a", 2, T0 + 5), saw: { a: 1, b: 1 }, deleted: false, value: pref(null, null) };
    expect(mergeUnit(both, [reset], undefined, rule).unit).toEqual([reset]);
  });
  it("negative control: under keep the later-written head is shown", () => {
    expect(settleHeads([later, further], "keep")[0]).toEqual(later);
  });
});

/** Random histories of three nodes moving one forward preference: each node moves it forward from what it shows (the write path's guard: never behind what it
 *  shows) and now and then takes another node's store. At the end every node takes every other's: all show the same head, and under `furthest` it is the furthest
 *  value any node wrote. */
function furthestConverges(seed: number, r: ConflictRule): { same: boolean; furthest: boolean } {
  const rng = makeRng(seed);
  const rules: ConflictRules = (t) => (t === "actor_prefs" ? r : "keep");
  const row = { table: "actor_prefs", row: "person/changesSeen" };
  let stores: Store[] = [new Map(), new Map(), new Map()];
  const seq = [0, 0, 0];
  let clock = T0, top = -1;
  const shownOrder = (s: Store): number => { const u = effectiveUnit(s, { ...row, field: "value" }, rules); return u ? (JSON.parse(u[0]!.value as string) as { order_key: number }).order_key : -1; };
  for (let step = 0; step < 16; step++) {
    const n = rng.int(3), s = st(`n${n}`, ++seq[n]!, clock += 1 + rng.int(3));
    const order = shownOrder(stores[n]!) + 1 + rng.int(5);
    top = Math.max(top, order);
    stores[n] = rowOf(stores[n]!, row.table, row.row, rules).exists
      ? writeField(stores[n]!, { ...row, field: "value" }, s, { value: pref(`v${order}`, order) }, "person", rules)
      : createRow(stores[n]!, row, s, { value: pref(`v${order}`, order) });
    if (rng.chance(0.3)) { const from = rng.int(3); stores[n] = mergeStore(stores[n]!, stores[from]!, undefined, rules).store; }
  }
  stores = stores.map((s, i) => [0, 1, 2].filter((j) => j !== i).sort(() => (rng.chance(0.5) ? 1 : -1)).reduce((out, j) => mergeStore(out, stores[j]!, undefined, rules).store, s));
  const shown = new Set(stores.map((s) => JSON.stringify(effectiveUnit(s, { ...row, field: "value" }, rules)?.[0])));
  return { same: shown.size === 1, furthest: stores.every((s) => shownOrder(s) === top) };
}

describe("furthest, random histories of three nodes (moves made without seeing each other; partial exchanges)", () => {
  it("every node shows the same head, the furthest any node wrote", () => {
    for (let seed = PROPS_SEED; seed < PROPS_SEED + 300; seed++) {
      const out = furthestConverges(seed, rule);
      expect(out.same, `seed ${seed}`).toBe(true);
      expect(out.furthest, `seed ${seed}`).toBe(true);
    }
  });
  it("negative control: under keep the same histories show a head behind the furthest somewhere", () => {
    let behind = 0;
    for (let seed = PROPS_SEED; seed < PROPS_SEED + 300; seed++) if (!furthestConverges(seed, "keep").furthest) behind++;
    expect(behind).toBeGreaterThan(0);
  });
});
