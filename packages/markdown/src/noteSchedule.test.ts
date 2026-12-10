import { describe, expect, it } from "vitest";
import {
  classNoteKey, decodeNoteSchedule, encodeNoteSchedule, isClassNoteKey, isNoteScheduleValue, mergeNoteSchedule,
  revertNoteScheduleConflicts, slotsOnDay, type ScheduleSlot,
} from "./noteSchedule.js";

type NoteSchedule = Parameters<typeof encodeNoteSchedule>[0];
type ScheduleOverride = NonNullable<NoteSchedule["overrides"]>[number];
import { SCHEDULE_ATTR } from "./sharedContract.js";

const slot = (id: string, over: Partial<ScheduleSlot> = {}): ScheduleSlot => ({ id, weekday: 2, start: "10:10", end: "12:00", ...over });
const enc = (slots: ScheduleSlot[], overrides?: ScheduleOverride[]) => encodeNoteSchedule({ slots, ...(overrides ? { overrides } : {}) });
const ids = (value: string) => decodeNoteSchedule(value)!.slots.map((s) => s.id).sort();
const COURSE = "11111111-1111-4111-8111-111111111111";
const note = (id: string, schedule: NoteSchedule | string, attrs: Record<string, string> = {}) => ({
  id, attrs: { ...attrs, [SCHEDULE_ATTR.schedule]: typeof schedule === "string" ? schedule : encodeNoteSchedule(schedule) },
});
// 2026-12-08 is a Tuesday.
const TUE = "2026-12-08";

describe("schedule value", () => {
  it("round-trips and accepts removal", () => {
    const value = enc([slot("a"), slot("b", { weekday: 4, start: "13:10", end: "15:00", from: "2026-09-01", until: "2027-01-15" })]);
    expect(encodeNoteSchedule(decodeNoteSchedule(value)!)).toBe(value);
    expect(isNoteScheduleValue(value)).toBe(true);
    expect(isNoteScheduleValue("")).toBe(true);
  });

  it("refuses what breaks a rule (negative controls for each rule)", () => {
    const bad = [
      "not json", "[]", "{}", '{"slots":{}}',
      enc([slot("a", { weekday: 0 as never })]),
      enc([slot("a", { weekday: 8 as never })]),
      enc([slot("a", { start: "12:00", end: "10:00" })]), // ends before it starts
      enc([slot("a", { start: "10:00", end: "10:00" })]),
      enc([slot("a", { start: "24:00", end: "25:00" })]),
      enc([slot("a", { start: "9:00" })]),
      enc([slot("a", { from: "2026-02-30" })]), // not a calendar day
      enc([slot("a", { from: "2027-01-01", until: "2026-01-01" })]),
      enc([slot("a"), slot("a")]), // repeated id
      enc([slot("has space")]),
      enc([slot("a")], [{ id: "wrong", slotId: "a", date: TUE, kind: "skip" }]), // id is not slotId:date
      enc([slot("a")], [{ id: `a:${TUE}`, slotId: "a", date: TUE, kind: "skip", toDate: TUE }]), // a skip goes nowhere
      enc([slot("a")], [{ id: `a:${TUE}`, slotId: "a", date: TUE, kind: "move", toStart: "11:00" }]), // start without end
      enc([slot("a")], [{ id: `a:${TUE}`, slotId: "a", date: TUE, kind: "other" as never }]),
      enc(Array.from({ length: 51 }, (_, n) => slot(`s${n}`))),
    ];
    for (const raw of bad) {
      expect(isNoteScheduleValue(raw), raw).toBe(false);
      expect(decodeNoteSchedule(raw)).toBeNull();
    }
    // The control: the same shapes with the rule kept are accepted.
    expect(isNoteScheduleValue(enc([slot("a")], [{ id: `a:${TUE}`, slotId: "a", date: TUE, kind: "move", toStart: "11:00", toEnd: "12:00" }]))).toBe(true);
    expect(isNoteScheduleValue(enc(Array.from({ length: 50 }, (_, n) => slot(`s${n}`))))).toBe(true);
  });

  it("class note keys: course id, slot id and a real day", () => {
    expect(isClassNoteKey(classNoteKey(COURSE, "a1", TUE))).toBe(true);
    for (const raw of ["", "x/a1/2026-12-08", `${COURSE}/a1`, `${COURSE}/a 1/${TUE}`, `${COURSE}/a1/2026-13-01`, `${COURSE}/a1/${TUE}/x`]) {
      expect(isClassNoteKey(raw), raw).toBe(false);
    }
  });
});

describe("merging two devices' schedules (by id)", () => {
  it("each adds a slot: both stay, no conflict", () => {
    const base = enc([slot("a")]);
    const r = mergeNoteSchedule(base, enc([slot("a"), slot("b", { weekday: 4 })]), enc([slot("a"), slot("c", { weekday: 5 })]));
    expect(ids(r.value)).toEqual(["a", "b", "c"]);
    expect(r.conflicts).toEqual([]);
  });

  it("negative control: an overwrite (no merge) would lose the stored side's slot", () => {
    const stored = enc([slot("a"), slot("b", { weekday: 4 })]);
    const incoming = enc([slot("a"), slot("c", { weekday: 5 })]);
    expect(ids(incoming)).not.toContain("b");
    expect(ids(mergeNoteSchedule(enc([slot("a")]), stored, incoming).value)).toContain("b");
  });

  it("from nothing: two devices that each set the first slot keep both", () => {
    const r = mergeNoteSchedule("", enc([slot("a")]), enc([slot("b")]));
    expect(ids(r.value)).toEqual(["a", "b"]);
  });

  it("one edits a slot, the other deletes it: the edit is kept and reported", () => {
    const base = enc([slot("a"), slot("b")]);
    const edited = enc([slot("a", { start: "09:10" }), slot("b")]);
    const deleted = enc([slot("b")]);
    for (const [stored, incoming] of [[edited, deleted], [deleted, edited]] as const) {
      const r = mergeNoteSchedule(base, stored, incoming);
      expect(decodeNoteSchedule(r.value)!.slots.find((s) => s.id === "a")?.start).toBe("09:10");
      expect(r.conflicts).toEqual([{ list: "slots", id: "a" }]);
    }
  });

  it("one deletes a slot the other did not touch: gone, no conflict", () => {
    const base = enc([slot("a"), slot("b")]);
    const r = mergeNoteSchedule(base, enc([slot("a"), slot("b"), slot("c")]), enc([slot("b")]));
    expect(ids(r.value)).toEqual(["b", "c"]);
    expect(r.conflicts).toEqual([]);
  });

  it("the same day skipped on one device and moved on the other: one conflict on that override, incoming's kept", () => {
    const base = enc([slot("a")]);
    const skip: ScheduleOverride = { id: `a:${TUE}`, slotId: "a", date: TUE, kind: "skip", label: "停課" };
    const move: ScheduleOverride = { id: `a:${TUE}`, slotId: "a", date: TUE, kind: "move", toDate: "2026-12-09" };
    const r = mergeNoteSchedule(base, enc([slot("a")], [skip]), enc([slot("a")], [move]));
    expect(r.conflicts).toEqual([{ list: "overrides", id: `a:${TUE}` }]);
    expect(decodeNoteSchedule(r.value)!.overrides).toEqual([move]);
    // Revert takes the other device's version of that override back.
    const back = revertNoteScheduleConflicts(r.value, enc([slot("a")], [skip]), r.conflicts);
    expect(decodeNoteSchedule(back)!.overrides).toEqual([skip]);
  });

  it("negative control: overrides on different days of the same slot are no conflict", () => {
    const base = enc([slot("a")]);
    const one: ScheduleOverride = { id: `a:${TUE}`, slotId: "a", date: TUE, kind: "skip" };
    const two: ScheduleOverride = { id: "a:2026-12-15", slotId: "a", date: "2026-12-15", kind: "skip" };
    const r = mergeNoteSchedule(base, enc([slot("a")], [one]), enc([slot("a")], [two]));
    expect(r.conflicts).toEqual([]);
    expect(decodeNoteSchedule(r.value)!.overrides!.map((o) => o.id).sort()).toEqual([`a:${TUE}`, "a:2026-12-15"]);
  });

  it("drops an override whose slot the merge removed", () => {
    const skip: ScheduleOverride = { id: `a:${TUE}`, slotId: "a", date: TUE, kind: "skip" };
    const base = enc([slot("a"), slot("b")], [skip]);
    const r = mergeNoteSchedule(base, enc([slot("b")], [skip]), base);
    expect(decodeNoteSchedule(r.value)!.overrides).toBeUndefined();
  });

  it("does not depend on which side is stored when there is no conflict", () => {
    const base = enc([slot("a")]);
    const x = enc([slot("a"), slot("b", { weekday: 4 })]), y = enc([slot("a", { end: "12:30" }), slot("c")]);
    expect(decodeNoteSchedule(mergeNoteSchedule(base, x, y).value)!.slots.sort((p, q) => p.id.localeCompare(q.id)))
      .toEqual(decodeNoteSchedule(mergeNoteSchedule(base, y, x).value)!.slots.sort((p, q) => p.id.localeCompare(q.id)));
  });
});

describe("slotsOnDay", () => {
  const algebra = note("n-alg", { slots: [slot("a"), slot("b", { weekday: 4, start: "13:10", end: "15:00" })] });
  const calculus = note("n-calc", { slots: [slot("c", { start: "08:10", end: "10:00" })] }, { _color: "#3366cc" });

  it("gives each note's meetings on that weekday, by start", () => {
    const day = slotsOnDay([algebra, calculus], TUE);
    expect(day.map((s) => [s.noteId, s.slotId, s.start, s.end])).toEqual([["n-calc", "c", "08:10", "10:00"], ["n-alg", "a", "10:10", "12:00"]]);
    expect(day[0]!.color).toBe("#3366cc");
    expect(day[1]!.color).toBeNull();
    // Negative control: Wednesday has none of them; Thursday only algebra's other slot.
    expect(slotsOnDay([algebra, calculus], "2026-12-09")).toEqual([]);
    expect(slotsOnDay([algebra, calculus], "2026-12-10").map((s) => s.slotId)).toEqual(["b"]);
  });

  it("same note, same colour every time; notes without a schedule give nothing", () => {
    const tones = [TUE, "2026-12-15", "2026-12-22"].map((d) => slotsOnDay([algebra], d)[0]!.tone);
    expect(new Set(tones).size).toBe(1);
    expect(tones[0]).toBeGreaterThanOrEqual(0);
    expect(tones[0]).toBeLessThan(8);
    // Another note's tone is computed from its own id, not from the day.
    expect(slotsOnDay([note("n-other", { slots: [slot("a")] })], TUE)[0]!.tone).toBe(slotsOnDay([note("n-other", { slots: [slot("a")] })], "2026-12-15")[0]!.tone);
    expect(slotsOnDay([{ id: "plain", attrs: {} }, { id: "none" }, note("broken", "not json")], TUE)).toEqual([]);
  });

  it("keeps to from / until", () => {
    const term = note("t", { slots: [slot("a", { from: "2026-12-08", until: "2026-12-15" })] });
    expect(slotsOnDay([term], "2026-12-01")).toEqual([]);
    expect(slotsOnDay([term], "2026-12-08")).toHaveLength(1);
    expect(slotsOnDay([term], "2026-12-15")).toHaveLength(1);
    expect(slotsOnDay([term], "2026-12-22")).toEqual([]);
  });

  it("an override skips a day or moves it, only that once", () => {
    const skipped = note("s", { slots: [slot("a")], overrides: [{ id: `a:${TUE}`, slotId: "a", date: TUE, kind: "skip" }] });
    expect(slotsOnDay([skipped], TUE)).toEqual([]);
    expect(slotsOnDay([skipped], "2026-12-15")).toHaveLength(1);
    const moved = note("m", { slots: [slot("a")], overrides: [{ id: `a:${TUE}`, slotId: "a", date: TUE, kind: "move", toDate: "2026-12-09", toStart: "15:10", toEnd: "17:00" }] });
    expect(slotsOnDay([moved], TUE)).toEqual([]);
    expect(slotsOnDay([moved], "2026-12-09")).toMatchObject([{ slotId: "a", start: "15:10", end: "17:00", moved: true }]);
    // An override on a day the slot does not meet does nothing.
    const stray = note("x", { slots: [slot("a")], overrides: [{ id: "a:2026-12-09", slotId: "a", date: "2026-12-09", kind: "move", toDate: "2026-12-10" }] });
    expect(slotsOnDay([stray], "2026-12-10")).toEqual([]);
  });

});
