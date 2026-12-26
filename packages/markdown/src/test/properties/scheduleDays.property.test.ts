// Course time slots and the month grid over many days (noteSchedule.ts slotsOnDay, calendar.ts buildMonthGrid), read
// day by day as the day page and every calendar read them, across leap days, year ends and any device zone.
//
//  S1  every weekly meeting inside from/until is on its own date exactly once, and on no other weekday;
//  S2  a skipped meeting is nowhere; a moved one is exactly once, on the day and time it was moved to (none lost, none
//      made twice); a meeting of a second slot or week is not touched by it;
//  C1  a month grid holds each day once, in order, in whole weeks from Monday, with every day of the month inside.
//
// The reference weekday counts from Monday 2024-01-01 and the month lengths are written here.
//
// Replay: PROPS_SEED=<seed> PROPS_RUNS=<n> npx vitest run src/test/properties/scheduleDays

import { afterAll, describe, expect, it } from "vitest";
import fc from "fast-check";
import { PROPS_RUNS, PROPS_SEED } from "../helpers/propsConfig.js";
import { decodeNoteSchedule, encodeNoteSchedule, slotsOnDay, type ScheduleSlot, type ScheduleWeekday } from "../../noteSchedule.js";
import { buildMonthGrid } from "../../calendar.js";
import { SCHEDULE_ATTR } from "../../sharedContract.js";

const DAY = 86_400_000;
const MONDAY = Date.UTC(2024, 0, 1); // a Monday
const dayId = (n: number) => new Date(MONDAY + n * DAY).toISOString().slice(0, 10);
const weekdayOfDay = (n: number) => (((n % 7) + 7) % 7) + 1;
const leap = (y: number) => y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0);
const monthLength = (y: number, m: number) => [31, leap(y) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][m]!;

const ZONES = ["UTC", "America/New_York", "Pacific/Kiritimati", "Pacific/Pago_Pago", "Australia/Lord_Howe", "America/Santiago"];
const deviceZone = process.env.TZ;
afterAll(() => { if (deviceZone === undefined) delete process.env.TZ; else process.env.TZ = deviceZone; });

const WINDOW = 70; // days walked
// windows that hold a leap day, a year end, the two spring/autumn clock changes, or any week of six years
const firstArb = fc.oneof(fc.constantFrom(20, 345, 690, 1490), fc.integer({ min: 0, max: 2200 }));
const clock = (h: number) => `${String(h).padStart(2, "0")}:00`;
const slotArb = fc.record({ weekday: fc.integer({ min: 1, max: 7 }), hour: fc.integer({ min: 0, max: 22 }), from: fc.option(fc.integer({ min: 0, max: WINDOW }), { nil: undefined }), length: fc.option(fc.integer({ min: 0, max: WINDOW }), { nil: undefined }) });
const overrideArb = fc.record({ slot: fc.nat(3), nth: fc.nat(9), kind: fc.constantFrom("skip" as const, "move" as const), by: fc.integer({ min: -9, max: 9 }), hour: fc.option(fc.integer({ min: 0, max: 22 }), { nil: undefined }) });

describe("course slots and month grids, day by day", () => {
  it("S1/S2: each meeting once on its day, a skip removes exactly one, a move relocates exactly one", () => {
    fc.assert(fc.property(firstArb, fc.array(slotArb, { minLength: 1, maxLength: 4 }), fc.array(overrideArb, { maxLength: 6 }), fc.constantFrom(...ZONES), (first, specs, moves, zone) => {
      process.env.TZ = zone;
      const slots = specs.map((s, i): ScheduleSlot & { fromDay: number; untilDay: number } => {
        const fromDay = s.from === undefined ? -Infinity : first + s.from;
        const untilDay = s.length === undefined ? Infinity : (s.from === undefined ? first : fromDay) + s.length;
        return { id: `s${i}`, weekday: s.weekday as ScheduleWeekday, start: clock(s.hour), end: clock(s.hour + 1), fromDay, untilDay,
          ...(s.from === undefined ? {} : { from: dayId(fromDay) }), ...(s.length === undefined ? {} : { until: dayId(untilDay) }) };
      });
      // the meetings, counted from the rule: day number → slot
      const meetings = new Map<string, { day: number; start: string; slot: string }>();
      for (const s of slots) for (let n = first; n < first + WINDOW; n++) {
        if (weekdayOfDay(n) === s.weekday && n >= s.fromDay && n <= s.untilDay) meetings.set(`${s.id}:${dayId(n)}`, { day: n, start: s.start, slot: s.id });
      }
      const overrides = new Map<string, Record<string, string>>();
      for (const move of moves) {
        const s = slots[move.slot % slots.length]!;
        const own = [...meetings].filter(([, m]) => m.slot === s.id);
        if (own.length === 0) continue;
        const [key, meeting] = own[move.nth % own.length]!;
        if (overrides.has(key)) continue;
        const base = { id: key, slotId: s.id, date: dayId(meeting.day), kind: move.kind };
        overrides.set(key, move.kind === "skip" ? base : { ...base, toDate: dayId(meeting.day + move.by), ...(move.hour === undefined ? {} : { toStart: clock(move.hour), toEnd: clock(move.hour + 1) }) });
      }
      const expected = [...meetings].flatMap(([key, m]) => {
        const o = overrides.get(key);
        if (!o) return [`${dayId(m.day)} ${m.slot} ${m.start}`];
        return o.kind === "skip" ? [] : [`${o.toDate} ${m.slot} ${o.toStart ?? m.start}`];
      }).sort();

      const text = encodeNoteSchedule({ slots: slots.map(({ fromDay: _f, untilDay: _u, ...s }) => s), overrides: [...overrides.values()] as never });
      expect(decodeNoteSchedule(text), text).not.toBeNull();
      const note = { id: "note", attrs: { [SCHEDULE_ATTR.schedule]: text } };
      const read: string[] = [];
      // a moved meeting can land just outside the window: read that much further, and keep what came from inside it
      for (let n = first - 10; n < first + WINDOW + 10; n++) {
        for (const slot of slotsOnDay([note], dayId(n))) {
          if ((n >= first && n < first + WINDOW) || slot.moved) read.push(`${dayId(n)} ${slot.slotId} ${slot.start}`);
        }
      }
      expect(read.sort(), `${zone} from ${dayId(first)} ${text}`).toEqual(expected);
    }), { seed: PROPS_SEED, numRuns: PROPS_RUNS });
  });

  it("C1: a month grid holds every day of the month once, in whole Monday weeks", () => {
    fc.assert(fc.property(fc.oneof(fc.integer({ min: 1999, max: 2101 }), fc.constantFrom(2000, 2028, 2100)), fc.integer({ min: 0, max: 11 }), fc.constantFrom(...ZONES), (year, month, zone) => {
      process.env.TZ = zone;
      const cells = buildMonthGrid(year, month, "2000-01-01");
      const keys = cells.map((c) => c.key);
      const numbers = keys.map((k) => (Date.parse(`${k}T00:00:00Z`) - MONDAY) / DAY);
      expect(cells.length % 7).toBe(0);
      expect(weekdayOfDay(numbers[0]!)).toBe(1);
      expect(numbers).toEqual(numbers.map((_, i) => numbers[0]! + i));
      expect(cells.filter((c) => c.inMonth).map((c) => c.day)).toEqual(Array.from({ length: monthLength(year, month) }, (_, i) => i + 1));
    }), { seed: PROPS_SEED, numRuns: PROPS_RUNS });
  });
});
