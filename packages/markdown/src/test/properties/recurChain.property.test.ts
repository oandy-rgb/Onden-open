// A repeating task's chain of days over a random life (recur.ts nextOccurrenceDate, the one "next day" rule of the
// server and the app): the machine sleeps for months, the scheduler rolls what was missed, the person finishes early
// or late, across month ends, leap days and years. Each next occurrence is made from the one before, as the server does.
//
//  N1  never early: the next day is after today (the day it is rolled or finished) and after the occurrence it replaces;
//  N2  never skipped: (照時間表) it is the FIRST day of the schedule after both, the schedule being the first day plus
//      whole intervals; (完成後起算) it is today plus one interval;
//  N3  never twice: the days of a 照時間表 chain strictly increase (完成後起算 can repeat a day when finished early);
//  N4  the device's own zone changes nothing (day arithmetic is calendar arithmetic).
//
// The reference calendar is written here (month lengths and the leap rule, one day at a time), not taken from calendar.ts.
// Month rules anchored on day 29–31 lose the anchor between two occurrences (KNOWN, below): the main property keeps to
// days 1–28 for `m` unless PROPS_INCLUDE_KNOWN=1 (#3561, pinned through the real routes in the backend's
// test/properties/recurringTimeZone: this function alone is not told the anchor day, so a fix cannot show here).
//
// Replay: PROPS_SEED=<seed> PROPS_RUNS=<n> npx vitest run src/test/properties/recurChain

import { afterAll, describe, expect, it } from "vitest";
import fc from "fast-check";
import { INCLUDE_KNOWN, PROPS_RUNS, PROPS_SEED } from "../helpers/propsConfig.js";
import { nextOccurrenceDate, type RecurMode } from "../../recur.js";

const fcOpts = { seed: PROPS_SEED, numRuns: PROPS_RUNS };

type Ymd = [number, number, number];
const leap = (y: number) => y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0);
const monthLength = (y: number, m: number) => [31, leap(y) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][m - 1]!;
const spell = ([y, m, d]: Ymd) => `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
const read = (day: string) => day.split("-").map(Number) as Ymd;
const tomorrow = ([y, m, d]: Ymd): Ymd => d < monthLength(y, m) ? [y, m, d + 1] : m < 12 ? [y, m + 1, 1] : [y + 1, 1, 1];
function later(day: string, days: number): string {
  let at = read(day);
  for (let i = 0; i < days; i++) at = tomorrow(at);
  return spell(at);
}
/** `day` moved `months` on: the same day of the month, or the month's last one. */
function monthsOn(day: string, months: number): string {
  const [y, m, d] = read(day);
  const index = y * 12 + (m - 1) + months;
  const [ty, tm] = [Math.floor(index / 12), (index % 12) + 1];
  return spell([ty, tm, Math.min(d, monthLength(ty, tm))]);
}

type Rule = { n: number; unit: "d" | "w" | "m" };
const slot = (anchor: string, rule: Rule, k: number) => rule.unit === "m" ? monthsOn(anchor, rule.n * k) : later(anchor, rule.n * k * (rule.unit === "w" ? 7 : 1));
/** The first day of the schedule after `after` (day and week rules step one interval at a time from the anchor). */
function firstSlotAfter(anchor: string, rule: Rule, after: string): string {
  let k = 1;
  if (rule.unit === "m") { while (monthsOn(anchor, rule.n * k) <= after) k++; return monthsOn(anchor, rule.n * k); }
  let at = slot(anchor, rule, 1);
  while (at <= after) at = later(at, rule.n * (rule.unit === "w" ? 7 : 1));
  return at;
}

type Op = { gap: number; k: "tick" | "finish" };
const opArb: fc.Arbitrary<Op> = fc.record({
  gap: fc.oneof({ weight: 6, arbitrary: fc.integer({ min: 0, max: 3 }) }, { weight: 3, arbitrary: fc.integer({ min: 20, max: 45 }) }, { weight: 1, arbitrary: fc.integer({ min: 200, max: 400 }) }),
  k: fc.constantFrom("tick" as const, "finish" as const),
});
const ANCHORS = ["2024-02-29", "2025-12-31", "2026-01-28", "2026-01-29", "2026-01-30", "2026-01-31", "2026-04-30", "2027-02-28", "2028-02-28", "2028-02-29", "2099-12-31", "2100-02-28"];
const anchorArb = fc.oneof(fc.constantFrom(...ANCHORS), fc.integer({ min: 0, max: 2000 }).map((n) => new Date(Date.UTC(2024, 0, 1) + n * 86_400_000).toISOString().slice(0, 10)));
const ruleArb: fc.Arbitrary<Rule> = fc.oneof(
  fc.record({ unit: fc.constant("d" as const), n: fc.integer({ min: 1, max: 40 }) }),
  fc.record({ unit: fc.constant("w" as const), n: fc.integer({ min: 1, max: 8 }) }),
  fc.record({ unit: fc.constant("m" as const), n: fc.constantFrom(1, 1, 2, 3, 6, 12, 24, 48) }),
);
const ZONES = ["UTC", "America/New_York", "Pacific/Kiritimati", "Pacific/Pago_Pago", "Australia/Lord_Howe", "America/Santiago"];
const deviceZone = process.env.TZ;
afterAll(() => { if (deviceZone === undefined) delete process.env.TZ; else process.env.TZ = deviceZone; });

type World = { anchor: string; rule: Rule; mode: RecurMode; ops: Op[]; zone: string };
const worldArb: fc.Arbitrary<World> = fc.record({
  anchor: anchorArb, rule: ruleArb, mode: fc.constantFrom("fixed" as const, "after" as const),
  ops: fc.array(opArb, { minLength: 1, maxLength: 8 }), zone: fc.constantFrom(...ZONES),
});

/** Plays one chain, checking N1–N4; returns the days made. */
function play(w: World): string[] {
  process.env.TZ = w.zone;
  const token = `${w.rule.n}${w.rule.unit}`;
  let today = w.anchor;
  let when = w.anchor;
  const made = [when];
  const trace = () => `${w.anchor} every ${token} ${w.mode} (device ${w.zone}); ops ${JSON.stringify(w.ops)}; chain ${made.join(" ")}; today ${today}`;
  for (const op of w.ops) {
    today = later(today, op.gap);
    // the scheduler only rolls a fixed repeat whose day has passed; anything can be finished
    if (op.k === "tick" && (w.mode === "after" || when >= today)) continue;
    const next = nextOccurrenceDate({ recur: token, recurMode: w.mode, when }, today);
    const expected = w.mode === "after"
      ? (w.rule.unit === "m" ? monthsOn(today, w.rule.n) : later(today, w.rule.n * (w.rule.unit === "w" ? 7 : 1)))
      // the schedule is the first day's: the anchor, not the previous occurrence
      : firstSlotAfter(w.anchor, w.rule, when > today ? when : today);
    // the plain properties first: after N2's exact day they could never be the ones to fail
    expect(next !== null && next > today, `N1 ${next} ${trace()}`).toBe(true);
    if (w.mode === "fixed") expect(next! > when, `N3 ${next} ${trace()}`).toBe(true);
    expect(next, `N2 ${trace()}`).toBe(expected);
    when = next!;
    made.push(when);
  }
  return made;
}

describe("a repeating task's chain over a random life", () => {
  it("N1–N4: every next day is the first one due, never early, never twice", () => {
    fc.assert(fc.property(worldArb, (w) => {
      fc.pre(INCLUDE_KNOWN || w.rule.unit !== "m" || w.mode === "after" || read(w.anchor)[2] <= 28);
      play(w);
    }), fcOpts);
  });
});
