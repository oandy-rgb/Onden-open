// What the next occurrence of a repeating task carries (modules/tasks/recurrence.ts nextOccurrence), along a chain of
// months with leap days and clock changes: the deadline stays the same number of days after the day, a wall-clock
// reminder stays the same number of days from it at the same clock time, "this evening" stays. Which day comes next is
// @onden/markdown's (test/properties/recurChain there).
//
//  R1  never early: a reminder never lands further ahead of its day than it was, so it cannot ring early for the new one;
//  R2  deadline − day and reminder day − day are the same in every occurrence; the reminder's clock time is unchanged.
//
// Days are counted with Date.UTC here, not with addDays. No database.
// Replay: PROPS_SEED=<seed> PROPS_RUNS=<n> npx vitest run src/test/properties/recurringCarry

import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { nextOccurrence } from "../../modules/tasks/recurrence.js";
import { check } from "../helpers/propsConfig.js";

const DAY = 86_400_000;
const dayId = (n: number) => new Date(Date.UTC(2026, 0, 1) + n * DAY).toISOString().slice(0, 10);
const num = (day: string) => Math.round((Date.parse(`${day.slice(0, 10)}T00:00:00Z`) - Date.UTC(2026, 0, 1)) / DAY);

describe("what a repeat carries over", () => {
  it("R1/R2: deadline and wall-clock reminder keep their distance to the day", () => {
    check(fc.property(
      fc.integer({ min: 0, max: 1000 }), fc.constantFrom("1d", "3d", "1w", "2w", "1m", "3m", "12m"), fc.constantFrom("fixed" as const, "after" as const),
      fc.option(fc.integer({ min: 0, max: 40 })), fc.option(fc.tuple(fc.integer({ min: -40, max: 3 }), fc.constantFrom("00:00", "02:30", "09:00", "23:59"))), fc.boolean(),
      fc.array(fc.integer({ min: 0, max: 80 }), { minLength: 1, maxLength: 6 }),
      (start, recur, recurMode, deadlineBy, reminder, evening, gaps) => {
        let task = {
          when: dayId(start), evening, recur, recurMode,
          deadline: deadlineBy === null ? null : dayId(start + deadlineBy),
          remindAt: reminder === null ? null : `${dayId(start + reminder[0])}T${reminder[1]}`,
        };
        let today = start;
        for (const gap of gaps) {
          today += gap;
          const next = nextOccurrence(task, dayId(today));
          expect(next).not.toBeNull();
          expect(next!.evening).toBe(evening);
          expect(next!.deadline === null ? null : num(next!.deadline) - num(next!.when)).toBe(deadlineBy);
          if (reminder === null) expect(next!.remindAt).toBeNull();
          else {
            expect(next!.remindAt!.slice(10)).toBe(`T${reminder[1]}`);
            expect(num(next!.remindAt!) - num(next!.when)).toBe(reminder[0]);
          }
          task = { ...task, when: next!.when, deadline: next!.deadline, remindAt: next!.remindAt };
        }
      },
    ));
  });
});
