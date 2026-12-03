// Which calendar day an instant belongs to, and where a day ends, is computed in
// three places that must agree: the backend (localDay.ts localDayId), the
// frontend (lib/localDate.ts dateIdAt) and an independent reference here
// (wall clock from Intl, shifted by the day start hour). Where a day ends is
// the server's alone (History's `end_at`, SQL): `endOfDay` below only probes
// the boundary the two clocks must agree on.
// The SQL half (sqlLocalDay / sqlLocalDate / sqlDayStart) is in
// localDayAgreement.property.integration.test.ts, on the same generators.
//
// Invariants, for any instant, IANA zone and day start hour 0–6:
//  D1  localDayId (backend) = dateIdAt (frontend) = the reference day.
//  D2  endOfDay(day) is in `day`, and +1 ms is in the next day
//      (backend and frontend clocks both say so).
//  D3  the days partition time: an instant belongs to exactly the day whose
//      [endOfDay(day-1)+1ms, endOfDay(day)] range holds it — no overlap, no gap.
//  D4  the ranges are in order: endOfDay(day) < endOfDay(day+1).
//
// The start hour is a wall-clock hour (localDay.ts). D2–D4 skip (zone, day,
// start hour) triples where start hour > 0 and the zone's offset changes within
// 24 h of the day's end; D1 never skips.
//
// Replay: PROPS_SEED=… PROPS_RUNS=… npx vitest run src/test/properties/localDayAgreement.property.test.ts

import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { pathToFileURL } from "node:url";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { canonicalTimeZone, isValidTimeZone, localDayId, supportedTimeZones } from "../../localDay.js";
import { check } from "../helpers/propsConfig.js";

type FrontendDate = {
  dateIdAt(at: Date, timeZone: string | undefined, dayStartHour: number): string;
  addDays(id: string, days: number): string;
};
const lib: FrontendDate = await import(
  pathToFileURL(resolve(dirname(fileURLToPath(import.meta.url)), "../../../../frontend/src/lib/localDate.ts")).href
);

import { DAY, HALF_HOUR_DST_CASES, HOUR, instantArb, offsetChangesNear, referenceDay, startHourArb, zoneArb } from "../helpers/dayGenerators.js";

const backendDay = (at: number, timeZone: string, dayStartHour: number) => localDayId(new Date(at), { timeZone, dayStartHour });
const frontendDay = (at: number, timeZone: string, dayStartHour: number) => lib.dateIdAt(new Date(at), timeZone, dayStartHour);

/** The last millisecond of `dateId` on the clock (zone, start hour): the last instant whose reference day is
 *  `dateId`, found from the zone's real offsets rather than computed from one. Around the next day's start
 *  (wall midnight + start hour; the real instant is within about 14 h of it) it walks back in 15-minute steps
 *  to the latest instant still on the day, then bisects the step after it. 15 minutes is below every offset
 *  shift and every repeated stretch in the tz database (the shortest is 30 minutes), so a step holds at most
 *  one boundary. That covers a skipped midnight, a clock set back over midnight (the day's last hour happens
 *  twice) and 30-minute shifts alike. */
function endOfDay(dateId: string, timeZone: string, dayStartHour: number): number {
  const STEP = 15 * 60_000;
  const nextStartAsUtc = Date.parse(`${lib.addDays(dateId, 1)}T00:00:00Z`) + dayStartHour * HOUR;
  const onDay = (instant: number) => referenceDay(instant, timeZone, dayStartHour) === dateId;
  let lastOn = Math.floor((nextStartAsUtc + 14 * HOUR) / STEP) * STEP;
  while (!onDay(lastOn)) {
    lastOn -= STEP;
    if (lastOn < nextStartAsUtc - 40 * HOUR) throw new Error(`no instant on ${dateId} in ${timeZone}`);
  }
  let lo = lastOn, hi = lastOn + STEP; // onDay(lo); the day ends before hi
  while (hi - lo > 1) {
    const mid = Math.floor((lo + hi) / 2);
    if (onDay(mid)) lo = mid; else hi = mid;
  }
  return lo;
}

describe("calendar day: backend = frontend = reference", () => {
  it("D1: the same instant is on the same day everywhere", () => {
    check(fc.property(instantArb, zoneArb, startHourArb, (at, zone, hour) => {
      const ref = referenceDay(at, zone, hour);
      expect({ backend: backendDay(at, zone, hour), frontend: frontendDay(at, zone, hour) }).toEqual({ backend: ref, frontend: ref });
    }));
  });

  it("D2–D4: a day's end is in the day, +1 ms is the next day, ranges tile time in order", () => {
    check(fc.property(instantArb, zoneArb, startHourArb, (at, zone, hour) => {
      const day = frontendDay(at, zone, hour);
      const prev = lib.addDays(day, -1);
      const next = lib.addDays(day, 1);
      const end = endOfDay(day, zone, hour);
      if (hour > 0 && offsetChangesNear(end, zone)) return; // documented one-hour slack
      for (const id of [backendDay, frontendDay]) {
        expect(id(end, zone, hour)).toBe(day);
        expect(id(end + 1, zone, hour)).toBe(next);
      }
      const prevEnd = endOfDay(prev, zone, hour);
      const nextEnd = endOfDay(next, zone, hour);
      expect(prevEnd).toBeLessThan(end);
      expect(end).toBeLessThan(nextEnd);
      // the instant itself lies in (prevEnd, end]
      expect(at).toBeGreaterThan(prevEnd);
      expect(at).toBeLessThanOrEqual(end);
      expect(backendDay(prevEnd + 1, zone, hour)).toBe(day);
    }));
  }, 120_000);

  // #2286: both clocks subtracted the start hour as elapsed time, so for the hour after a DST jump inside
  // [00:00, start hour) they disagreed with the wall clock (and with SQL). St. John's 2027-03-14T06:30Z is
  // 04:00 NDT — with the day starting at 04:00 it is already 2027-03-14; the clocks said 2027-03-13.
  it("St. John's 2027-03-14 04:00 NDT with the day starting at 04:00 is 2027-03-14", () => {
    expect(backendDay(1805005800000, "America/St_Johns", 4)).toBe("2027-03-14");
    expect(frontendDay(1805005800000, "America/St_Johns", 4)).toBe("2027-03-14");
    expect(backendDay(1805005800000 - 1, "America/St_Johns", 4)).toBe("2027-03-13");
  });

  it("half-hour zones within an hour of a DST jump: every start hour agrees with the wall clock", () => {
    for (const { zone, at } of HALF_HOUR_DST_CASES) for (let hour = 0; hour <= 6; hour++) {
      const ref = referenceDay(at, zone, hour);
      expect({ zone, at: new Date(at).toISOString(), hour, backend: backendDay(at, zone, hour), frontend: frontendDay(at, zone, hour) })
        .toEqual({ zone, at: new Date(at).toISOString(), hour, backend: ref, frontend: ref });
    }
  });

  // The reference endOfDay once mis-computed the day end when 00:00 does not exist (Santiago, 2029-09-02;
  // found by PROPS_SEED=20261114). localDayId / dateIdAt were right.
  it("Santiago DST at midnight: end of day is in the day, +1 ms is the next day", () => {
    const at = 1882929600000, zone = "America/Santiago", hour = 0;
    const day = frontendDay(at, zone, hour);
    const end = endOfDay(day, zone, hour);
    for (const id of [backendDay, frontendDay]) {
      expect(id(end, zone, hour)).toBe(day);
      expect(id(end + 1, zone, hour)).toBe(lib.addDays(day, 1));
    }
  });

  // Clock set back (Auckland 2026-04-05 and 2021-04-04, 03:00 -> 02:00) and a 30-minute shift (Lord Howe
  // 2028-04-01, 02:00 -> 01:30), both over the end of a day or its repeated hours; plus Santiago's skipped midnight.
  it.each([
    ["Pacific/Auckland", "2026-04-05"],
    ["Pacific/Auckland", "2021-04-04"],
    ["Australia/Lord_Howe", "2028-04-01"],
    ["America/Santiago", "2029-09-01"],
  ])("%s %s (and its neighbours): end of day is the last instant on the day", (zone, date) => {
    for (const hour of [0, 1, 2, 3, 6]) for (const offset of [-1, 0, 1]) {
      const day = lib.addDays(date, offset);
      const end = endOfDay(day, zone, hour);
      for (const id of [backendDay, frontendDay]) {
        expect(id(end, zone, hour)).toBe(day);
        expect(id(end + 1, zone, hour)).toBe(lib.addDays(day, 1));
      }
      // nothing later on the day: the next 3 hours never come back to it
      for (let t = end + 1; t <= end + 3 * HOUR; t += 5 * 60_000) expect(backendDay(t, zone, hour)).not.toBe(day);
    }
  });
});

// Node 22's ICU names India and Nepal by their pre-rename ids (Asia/Calcutta, Asia/Katmandu). The names browsers,
// the database and the frontend's ZH_NAMES use are Asia/Kolkata and Asia/Kathmandu; both spellings are accepted
// and stored as the modern one. The same goes for the other renamed zones the ICU list still carries.
describe("zone allow-list", () => {
  it("accepts the modern names of the renamed zones, and stores the legacy spelling under them", () => {
    expect(["Asia/Kolkata", "Asia/Kathmandu"].map(isValidTimeZone)).toEqual([true, true]);
    expect(["Asia/Calcutta", "Asia/Katmandu"].map(canonicalTimeZone)).toEqual(["Asia/Kolkata", "Asia/Kathmandu"]);
    expect(canonicalTimeZone("Mars/Olympus")).toBeNull();
  });

  it("lists no pre-rename name, and every listed name is one Intl accepts", () => {
    const zones = supportedTimeZones();
    for (const legacy of ["Asia/Calcutta", "Asia/Katmandu", "Europe/Kiev", "America/Buenos_Aires"]) expect(zones).not.toContain(legacy);
    for (const z of ["Asia/Kolkata", "Asia/Kathmandu", "Europe/Kyiv", "America/Argentina/Buenos_Aires"]) expect(zones).toContain(z);
    for (const z of zones) expect(() => new Intl.DateTimeFormat("en", { timeZone: z })).not.toThrow();
  });
});
