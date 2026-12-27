// When a day begins (localDay.ts dayStartInstant: a card put off until a day comes back then, and "due before this day"
// filters cut there). Against the reference day of helpers/dayGenerators (wall clock from Intl), for any day, zone and
// start hour: the instant is on that day or, where the day never happens (a zone that skips it), on the first day after,
// and the millisecond before it is still earlier. localDayAgreement covers the day of an instant; this is the other way.
//
// Replay: PROPS_SEED=… PROPS_RUNS=… npx vitest run src/test/properties/dayStartInstant

import { afterAll, describe, expect, it } from "vitest";
import fc from "fast-check";
import { addDays, dayStartInstant, resetDayClock, setDayClock } from "../../localDay.js";
import { DAY, referenceDay, startHourArb, zoneArb } from "../helpers/dayGenerators.js";
import { check } from "../helpers/propsConfig.js";

// Whole days around clock changes as often as any other day.
const dayArb = fc.oneof(
  fc.integer({ min: Date.UTC(2020, 0, 1) / DAY, max: Date.UTC(2031, 0, 1) / DAY }).map((n) => new Date(n * DAY).toISOString().slice(0, 10)),
  fc.tuple(fc.constantFrom("2011-12-30", "2026-03-08", "2026-11-01", "2027-03-14", "2027-04-04", "2027-10-03", "2029-09-02"), fc.integer({ min: -1, max: 1 }))
    .map(([day, by]) => addDays(day, by)),
);

// The far ends of the map too: there the day begins more than half a day away from its noon in UTC.
const anyZone = fc.oneof(zoneArb, fc.constantFrom("Pacific/Pago_Pago", "Pacific/Honolulu", "Pacific/Kiritimati"));

afterAll(() => resetDayClock());

describe("dayStartInstant", () => {
  it("is the first instant that belongs to the day or later", () => {
    check(fc.property(dayArb, anyZone, startHourArb, (day, zone, hour) => {
      setDayClock({ timeZone: zone, dayStartHour: hour });
      const start = dayStartInstant(day).getTime();
      const at = referenceDay(start, zone, hour);
      expect(at >= day, `${zone} ${hour} ${day}: ${at}`).toBe(true);
      // the day itself, unless the zone skipped it (Apia had no 2011-12-30)
      if (day !== "2011-12-30" || zone !== "Pacific/Apia") expect(at).toBe(day);
      expect(referenceDay(start - 1, zone, hour) < day).toBe(true);
    }));
  }, 30_000);
});
