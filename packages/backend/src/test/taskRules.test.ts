// What a task's fields accept, what a repeat carries over, and the workspace clock's own settings. No database.

import { afterEach, describe, expect, it, vi } from "vitest";
import { isRecurMode, isRemindAt, nextOccurrence, shiftRemindAt, taskDayFromLegacyDue } from "../modules/tasks/recurrence.js";
import { sameDay, splitValidTaskFields, titleField, untilAfterTime } from "../modules/tasks/fields.js";
import { TASK_TITLE_MAX } from "@onden/markdown";

describe("reminder times", () => {
  it.each(["2026-10-24T09:30", "2026-10-24T09:30:15", "2026-10-24T09:30Z", "2026-10-24T09:30:00.250+08:00", "2026-10-24T23:59:00-03:30"])(
    "%s is one", (v) => expect(isRemindAt(v)).toBe(true));
  it.each([
    "2026-10-24", "2026-02-30T09:30", "2026-10-24T24:00", "2026-02-30T09:30Z", "x2026-10-24T09:30", "2026-10-24T09:30x", "x2026-10-24T09:30Z",
    "2026-10-24T09:30Zx", "2026-10-24T09:30+0800", "2026-10-24 09:30", "2026-10-24T09:30+99:99", "tomorrow", "",
  ])("%j is not", (v) => expect(isRemindAt(v)).toBe(false));

  it("moves by whole days, a wall-clock one keeping its clock", () => {
    expect(shiftRemindAt("2026-10-30T09:05", 3)).toBe("2026-11-02T09:05");
    expect(shiftRemindAt("2026-10-30T09:05:30", -30)).toBe("2026-09-30T09:05:30");
    expect(shiftRemindAt("2026-10-30T09:05+08:00", 2)).toBe("2026-11-01T01:05:00.000Z");
    expect(shiftRemindAt("2026-10-30T09:05+08:00", 0)).toBe("2026-10-30T09:05+08:00");
  });
});

describe("an older client's due_date", () => {
  it("is its day, and its time of day the reminder", () => {
    expect(taskDayFromLegacyDue("2026-10-24")).toEqual({ when: "2026-10-24", remindAt: null });
    expect(taskDayFromLegacyDue("2026-10-24T15:15")).toEqual({ when: "2026-10-24", remindAt: "2026-10-24T15:15" });
  });
});

describe("the next occurrence", () => {
  const task = { when: "2026-10-20", evening: true, deadline: "2026-10-22", remindAt: "2026-10-19T08:00", recur: "1w", recurMode: "fixed" as const };
  it("keeps the deadline and reminder their distance from the day", () => {
    expect(nextOccurrence(task, "2026-10-27")).toEqual({ when: "2026-11-03", evening: true, deadline: "2026-11-05", remindAt: "2026-11-02T08:00" });
  });
  it("counted from completion, a task with no day measures from the day it was done", () => {
    const loose = { ...task, when: null, deadline: "2026-10-30", remindAt: null, recurMode: "after" as const };
    expect(nextOccurrence(loose, "2026-10-27")).toEqual({ when: "2026-11-03", evening: true, deadline: "2026-11-06", remindAt: null });
  });
  it("is none without a schedule to follow", () => {
    expect(nextOccurrence({ ...task, when: null }, "2026-10-27")).toBeNull();
    expect(nextOccurrence({ ...task, recur: "0d" }, "2026-10-27")).toBeNull();
  });
  it("only two repeat modes", () => {
    expect(["fixed", "after", "", "Fixed"].map(isRecurMode)).toEqual([true, true, false, false]);
  });
});

describe("task fields", () => {
  const good = {
    _task_when: "2026-10-24", _task_due: "2026-10-24T09:00", _task_deadline: "2026-12-31", _task_recur: "2w", _task_recur_mode: "after",
    _task_remind_at: "2026-10-24T09:00Z", _task_time: "09:00", _task_until: "23:59", _task_done_at: "2026-10-24T09:00:00Z",
    _task_evening: "true", _task_someday: "false", other: "anything",
  };
  it("passes what the create rules accept, and keys without a rule", () => {
    expect(splitValidTaskFields(good)).toEqual({ valid: good, invalid: [] });
    expect(splitValidTaskFields({ _task_evening: "false", _task_someday: "true" }).invalid).toEqual([]);
  });
  it.each<[string, string]>([
    ["_task_when", "2026-02-30"], ["_task_when", "2026-10-24T09:00"], ["_task_due", "2026-02-30"], ["_task_deadline", "soon"], ["_task_recur", "0d"],
    ["_task_recur_mode", "weekly"], ["_task_remind_at", "2026-10-24"], ["_task_time", "24:00"], ["_task_time", "9:00"], ["_task_until", "12:60"],
    ["_task_done_at", "yesterday"], ["_task_evening", "yes"], ["_task_evening", ""], ["_task_someday", "1"],
  ])("keeps out %s = %j", (key, value) => {
    expect(splitValidTaskFields({ [key]: value, other: "x" })).toEqual({ valid: { other: "x" }, invalid: [key] });
  });

  it("a title is trimmed, not empty, and capped", () => {
    expect(titleField.parse("  讀書  ")).toBe("讀書");
    expect(titleField.safeParse("   ").success).toBe(false);
    expect(titleField.safeParse("a".repeat(TASK_TITLE_MAX)).success).toBe(true);
    expect(titleField.safeParse("a".repeat(TASK_TITLE_MAX + 1)).success).toBe(false);
    expect(titleField.safeParse("ab").success).toBe(true);
  });

  it("an end must be later than the start, when both are sent", () => {
    expect([["09:00", "10:00"], ["09:00", "09:00"], ["10:00", "09:00"]].map(([time, until]) => untilAfterTime({ time, until }))).toEqual([true, false, false]);
    for (const half of [{ time: "09:00" }, { until: "09:00" }, { time: null, until: "09:00" }, { time: "09:00", until: null }, {}]) {
      expect(untilAfterTime(half), JSON.stringify(half)).toBe(true);
    }
  });

  it("when_date and due_date, both sent, name one day", () => {
    const day = "2026-10-24";
    for (const same of [{}, { when_date: day }, { due_date: day }, { when_date: null }, { when_date: day, due_date: `${day}T09:00` }, { when_date: null, due_date: null }]) {
      expect(sameDay(same), JSON.stringify(same)).toBe(true);
    }
    for (const other of [{ when_date: day, due_date: "2026-10-25" }, { when_date: null, due_date: day }, { when_date: day, due_date: null }]) {
      expect(sameDay(other), JSON.stringify(other)).toBe(false);
    }
  });
});

describe("the workspace clock's settings", () => {
  async function load(zone: string) {
    vi.resetModules();
    vi.stubEnv("ONDEN_TIMEZONE", zone);
    return import("../localDay.js");
  }
  afterEach(() => { vi.unstubAllEnvs(); vi.resetModules(); });

  it("a day start hour is a whole number from 0 to 6", async () => {
    const { isValidDayStartHour, setDayClock, dayClock } = await load("");
    for (const ok of [0, 1, 6]) expect(isValidDayStartHour(ok), String(ok)).toBe(true);
    for (const bad of [-1, 7, 1.5, NaN, "4", null]) expect(isValidDayStartHour(bad), String(bad)).toBe(false);
    setDayClock({ timeZone: "Asia/Taipei", dayStartHour: 6 });
    expect(() => setDayClock({ timeZone: "UTC", dayStartHour: -1 })).toThrow();
    expect(dayClock()).toEqual({ timeZone: "Asia/Taipei", dayStartHour: 6 });
  });

  it("stores a renamed zone under its modern name, and reads the days in it", async () => {
    const { setDayClock, workspaceTimeZone, localDayId } = await load("");
    setDayClock({ timeZone: "Asia/Calcutta", dayStartHour: 0 });
    expect(workspaceTimeZone()).toBe("Asia/Kolkata");
    expect(localDayId(new Date("2026-10-12T18:30:00Z"))).toBe("2026-10-13");
  });

  it("ONDEN_TIMEZONE is trimmed, blank means UTC, and it can always be gone back to", async () => {
    expect((await load("  Asia/Taipei  ")).workspaceTimeZone()).toBe("Asia/Taipei");
    expect((await load("   ")).workspaceTimeZone()).toBe("UTC");
    // a name Intl accepts that is not on the pick list: still the server's default
    const { setDayClock, resetDayClock, workspaceTimeZone, isValidTimeZone } = await load("Etc/GMT-8");
    expect(isValidTimeZone("Etc/GMT-8")).toBe(false);
    setDayClock({ timeZone: "UTC", dayStartHour: 2 });
    resetDayClock();
    expect(workspaceTimeZone()).toBe("Etc/GMT-8");
    expect(() => setDayClock({ timeZone: "Etc/GMT-9", dayStartHour: 0 })).toThrow();
  });

  it("lists zones in order, and {datetime} is the wall clock whatever hour the day starts at", async () => {
    const { supportedTimeZones, setDayClock, localDateTimeId, localDayId } = await load("");
    const zones = supportedTimeZones();
    expect(zones).toEqual([...zones].sort());
    setDayClock({ timeZone: "Asia/Taipei", dayStartHour: 4 });
    const at = new Date("2026-10-12T17:05:00Z");
    expect(localDateTimeId(at)).toBe("2026-10-13 01:05");
    expect(localDayId(at)).toBe("2026-10-12");
    // asking for another clock does not change the one in use
    expect(localDayId(at, { timeZone: "America/New_York", dayStartHour: 0 })).toBe("2026-10-12");
    expect(localDayId(at, { timeZone: "Asia/Tokyo", dayStartHour: 0 })).toBe("2026-10-13");
    expect(localDateTimeId(at)).toBe("2026-10-13 01:05");
  });
});
