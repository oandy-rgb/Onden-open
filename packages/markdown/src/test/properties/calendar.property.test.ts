// The calendar the date picker and the task dates stand on, against a calendar written here one day at a time
// (month lengths and the leap rule), over years 1900–2199 so both century rules are crossed.
//
// Replay: PROPS_SEED=<seed> PROPS_RUNS=<n> npx vitest run src/test/properties/calendar

import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { addDays, addMonths, buildMonthGrid, daysBetween, stepMonth, weekdayOf } from "../../calendar.js";
import { PROPS_RUNS, PROPS_SEED } from "../helpers/propsConfig.js";

const fcOpts = { seed: PROPS_SEED, numRuns: PROPS_RUNS };
const leap = (y: number) => y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0);
const length = (y: number, m: number) => [31, leap(y) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][m - 1]!;
const spell = (y: number, m: number, d: number) => `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
type Ymd = [number, number, number];
const tomorrow = ([y, m, d]: Ymd): Ymd => d < length(y, m) ? [y, m, d + 1] : m < 12 ? [y, m + 1, 1] : [y + 1, 1, 1];
// Half the days are month ends (28–31): only those show what a shorter month does with them.
const dayOfMonth = fc.oneof(fc.integer({ min: 1, max: 31 }), fc.integer({ min: 28, max: 31 }));
const day = fc.record({ y: fc.integer({ min: 1900, max: 2199 }), m: fc.integer({ min: 1, max: 12 }), d: dayOfMonth })
  .map(({ y, m, d }): Ymd => [y, m, Math.min(d, length(y, m))]);
/** A month and a today: usually in it or next to it (so the grid can show it), sometimes anywhere. */
const monthAndToday = fc.tuple(day, fc.oneof(
  { weight: 3, arbitrary: fc.record({ by: fc.integer({ min: -1, max: 1 }), d: dayOfMonth }) },
  { weight: 1, arbitrary: day },
)).map(([month, t]): [Ymd, Ymd] => {
  if (Array.isArray(t)) return [month, t];
  const index = month[0] * 12 + (month[1] - 1) + t.by;
  const [y, m] = [Math.floor(index / 12), (index % 12) + 1];
  return [month, [y, m, Math.min(t.d, length(y, m))]];
});

describe("calendar arithmetic", () => {
  it("adding days walks the calendar one day at a time, and daysBetween counts the walk", () => {
    fc.assert(fc.property(day, fc.integer({ min: 0, max: 800 }), (from, n) => {
      let at = from;
      for (let i = 0; i < n; i++) at = tomorrow(at);
      const [a, b] = [spell(...from), spell(...at)];
      expect(addDays(a, n)).toBe(b);
      expect(addDays(b, -n)).toBe(a);
      expect([daysBetween(a, b), daysBetween(b, a) + n]).toEqual([n, 0]);
      expect(weekdayOf(b)).toBe((weekdayOf(a) + n) % 7);
    }), fcOpts);
  });

  it("adding months keeps the day of the month, else takes the month's last one", () => {
    fc.assert(fc.property(day, fc.integer({ min: -600, max: 600 }), ([y, m, d], n) => {
      const index = y * 12 + (m - 1) + n;
      const [ty, tm] = [Math.floor(index / 12), (index % 12) + 1];
      expect(addMonths(spell(y, m, d), n)).toBe(spell(ty, tm, Math.min(d, length(ty, tm))));
      expect(stepMonth(y, m - 1, n)).toEqual({ year: ty, month: tm - 1 });
    }), fcOpts);
  });

  it("a month grid is the whole Monday-first weeks around the month, each day once", () => {
    fc.assert(fc.property(monthAndToday, ([[y, m], today]) => {
      const cells = buildMonthGrid(y, m - 1, spell(...today));
      expect(cells.length % 7).toBe(0);
      expect(weekdayOf(cells[0]!.key)).toBe(1);
      cells.forEach((c, i) => { if (i) expect(c.key).toBe(spell(...tomorrow(cells[i - 1]!.key.split("-").map(Number) as Ymd))); });
      const inside = cells.filter((c) => c.inMonth);
      expect([inside.map((c) => c.day), inside[0]!.key]).toEqual([Array.from({ length: length(y, m) }, (_, i) => i + 1), spell(y, m, 1)]);
      // no week of the grid lies wholly outside the month
      for (let i = 0; i < cells.length; i += 7) expect(cells.slice(i, i + 7).some((c) => c.inMonth)).toBe(true);
      expect(cells.filter((c) => c.isToday).map((c) => c.key)).toEqual(cells.some((c) => c.key === spell(...today)) ? [spell(...today)] : []);
      for (const c of cells) expect(c.day).toBe(Number(c.key.slice(8)));
    }), fcOpts);
  });
});
