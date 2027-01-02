import { describe, expect, it } from "vitest";
import {
  decodeTaskSpans, encodeTaskSpans, putSpan, reminderMoments, spansOn, shownTaskTimes, taskSpans, FIRST_SPAN_ID,
  type SpanNow, type PlannedSpan, type TaskTimeFields,
} from "./taskSpansEntry.js";
import { editTaskSpans as editOrFull } from "./taskSpanEditEntry.js";
import { PROPS_SEED } from "./test/helpers/propsConfig.js";
import { dueReminderMoment } from "./index.js";

const NOW: SpanNow = { day: "2027-01-04", clock: "09:00", dayStartHour: 0 };
const single: TaskTimeFields & { remindAt?: string | null } = { when: "2027-01-05", time: "10:00", until: "11:00", times: null };
const first = taskSpans(single)[0]!;
const add = (span: PlannedSpan) => ({ times: { from: [first], to: [first, span] } });
/** The edit's fields, for the cases that stay under the cap. */
const editTaskSpans = (...args: Parameters<typeof editOrFull>) => {
  const r = editOrFull(...args);
  if (r.full) throw new Error("the list is full");
  return r;
};
const after = (task: TaskTimeFields, edit: Parameters<typeof editTaskSpans>[1], now = NOW) => {
  const r = editTaskSpans(task, edit, now);
  return { when: r.when, time: r.time, until: r.until, times: r.times };
};

describe("several times of one task", () => {
  it("a task with one time keeps its fields and no list", () => {
    expect(taskSpans(single)).toEqual([{ id: FIRST_SPAN_ID, date: "2027-01-05", start: "10:00", end: "11:00" }]);
    expect(shownTaskTimes(single, NOW)).toMatchObject({ when: "2027-01-05", time: "10:00", more: 0 });
    expect(shownTaskTimes({ ...single, when: "2027-01-01" }, NOW).when).toBe("2027-01-01"); // still late
  });

  it("clearing the day with only a span behind adds one with no day; nothing else does", () => {
    const past = { ...single, times: encodeTaskSpans([{ id: "p", date: "2027-01-01", start: "09:00" }]) };
    for (const edit of [{}, { time: null }, { until: null }]) expect(after(past, edit).times).toBe(past.times);
    const cleared = editTaskSpans(past, { when: null }, NOW);
    expect(decodeTaskSpans(cleared.times)).toEqual([{ id: "p", date: "2027-01-01", start: "09:00" }, { id: "undated" }]);
    expect(shownTaskTimes(cleared, NOW)).toMatchObject({ when: null, time: null, more: 0 });
    expect(after(cleared, { when: null }).times).toBe(cleared.times);
  });

  it("two devices that each add a span to the same task keep both, once", () => {
    const a = editTaskSpans(single, add({ id: "a", date: "2027-01-07" }), NOW);
    const b = editTaskSpans(a, add({ id: "b", date: "2027-01-06", start: "14:00" }), NOW);
    expect(decodeTaskSpans(b.times)!.map((s) => s.id)).toEqual([FIRST_SPAN_ID, "b", "a"]);
    expect({ when: b.when, time: b.time }).toEqual({ when: "2027-01-05", time: "10:00" });
    expect(a.started).toBe(true);
    expect(b.started).toBe(false);
    // the same change replayed
    expect(editTaskSpans(b, add({ id: "a", date: "2027-01-07" }), NOW).times).toBe(b.times);
  });

  it("removing one span and moving another, each from its own base", () => {
    const list = editTaskSpans(single, add({ id: "a", date: "2027-01-07" }), NOW);
    const spans = decodeTaskSpans(list.times)!;
    const removed = editTaskSpans(list, { times: { from: spans, to: [spans[0]!] } }, NOW);
    expect(decodeTaskSpans(removed.times)).toEqual([first]); // the list stays, with one
    const moved = editTaskSpans(removed, { times: { from: spans, to: [spans[0]!, { ...spans[1]!, date: "2027-01-08" }] } }, NOW);
    expect(decodeTaskSpans(moved.times)!.map((s) => s.date)).toEqual(["2027-01-05", "2027-01-08"]); // an edit beats a removal
  });

  it("when a span has passed the next one shows; when all have, there is no day and nothing is late", () => {
    const list = editTaskSpans(single, add({ id: "a", date: "2027-01-07", start: "10:00" }), NOW);
    expect(shownTaskTimes(list, { ...NOW, day: "2027-01-05", clock: "11:00" })).toMatchObject({ when: "2027-01-07", time: "10:00", more: 0 });
    expect(shownTaskTimes(list, { ...NOW, day: "2027-01-08" })).toMatchObject({ when: null, time: null });
    // with a day that starts at 04:00, 01:00 is still the night before
    expect(shownTaskTimes(editTaskSpans(single, add({ id: "n", date: "2027-01-03", start: "01:00", end: "02:00" }), NOW),
      { day: "2027-01-03", clock: "23:00", dayStartHour: 4 }).when).toBe("2027-01-03");
  });

  it("an older app's day and time change the next span; with two ahead a new day is added, not guessed", () => {
    const one = editTaskSpans(single, { times: { from: [first], to: [first, { id: "p", date: "2027-01-01" }] } }, NOW);
    // one ahead: it moves
    expect(decodeTaskSpans(after(one, { when: "2027-01-04" }).times)!.map((s) => s.date)).toEqual(["2027-01-01", "2027-01-04"]);
    const two = editTaskSpans(single, add({ id: "a", date: "2027-01-07" }), NOW);
    const added = after(two, { when: "2027-01-04" });
    expect(decodeTaskSpans(added.times)!.map((s) => s.date)).toEqual(["2027-01-04", "2027-01-05", "2027-01-07"]);
    expect(added.when).toBe("2027-01-04");
    expect(after(added, { when: "2027-01-04" })).toEqual(added);
    const timed = after(two, { time: "15:00", until: "16:00" });
    expect(decodeTaskSpans(timed.times)![0]).toMatchObject({ id: FIRST_SPAN_ID, start: "15:00", end: "16:00" });
    expect(timed).toMatchObject({ time: "15:00", until: "16:00" });
    // no day and nothing behind: one time with no day is a task with one time, and keeps it
    expect(after(editTaskSpans(two, {}, NOW), { when: null })).toMatchObject({ times: null, when: null, time: "10:00", until: "11:00" });
  });

  it("a time with no day comes last, reminds nothing and is the next one only when no day is ahead", () => {
    const listed = editTaskSpans(single, add({ id: "p", date: "2027-01-01", start: "08:00" }), NOW);
    const cleared = editTaskSpans(listed, { when: null }, NOW);
    expect(decodeTaskSpans(cleared.times)).toEqual([{ id: "p", date: "2027-01-01", start: "08:00" }, { id: "undated", start: "10:00", end: "11:00" }]);
    expect(shownTaskTimes(cleared, NOW)).toMatchObject({ when: null, time: "10:00", until: "11:00", more: 0 });
    expect(reminderMoments({ due_date: cleared.when, time: cleared.time, times: cleared.times }).map((m) => m.text)).toEqual(["2027-01-01T08:00"]);
    const given = editTaskSpans(cleared, { when: "2027-01-09" }, NOW);
    expect(decodeTaskSpans(given.times)!.map((s) => `${s.date} ${s.start}`)).toEqual(["2027-01-01 08:00", "2027-01-09 10:00"]);
    expect(editTaskSpans(given, { when: "2027-01-09" }, NOW).times).toBe(given.times);
    expect(decodeTaskSpans('[{"id":"a","start":"10:00"}]')).toBeNull();
    expect(decodeTaskSpans('[{"id":"undated","date":"2027-01-01"}]')).toBeNull();
  });

  it("a lead reminds before every span, an exact reminder once", () => {
    const list = editTaskSpans({ ...single, remindAt: "2027-01-05T09:45" }, add({ id: "a", date: "2027-01-07", start: "14:00" }), NOW);
    const task = { due_date: list.when, time: list.time, times: list.times, remind_at: list.remindAt, status: "todo" };
    expect(reminderMoments(task).map((m) => m.text)).toEqual(["2027-01-05T09:45", "2027-01-07T13:45"]);
    expect(dueReminderMoment(task, { ms: 0, wall: "2027-01-07T13:50" })?.text).toBe("2027-01-07T13:45");
    expect(reminderMoments({ ...task, remind_at: "2027-01-02T08:00" }).map((m) => m.text)).toEqual(["2027-01-02T08:00"]);
    expect(reminderMoments({ ...task, remind_at: null }).map((m) => m.text)).toEqual(["2027-01-05T10:00", "2027-01-07T14:00"]);
  });

  it("another time on a day that has one is added, not written over it", () => {
    const two = editTaskSpans(single, add({ id: "a", date: "2027-01-07" }), NOW);
    const added = after(two, { when: "2027-01-05", time: "15:00" });
    expect(decodeTaskSpans(added.times)!.map((s) => `${s.date} ${s.start ?? ""}`)).toEqual(["2027-01-05 10:00", "2027-01-05 15:00", "2027-01-07 "]);
    expect(after(added, { when: "2027-01-05", time: "15:00" }).times).toBe(added.times);
  });

  it("a lead survives an earlier span with no time, and the 9:00 reminder follows the day", () => {
    const lead = editTaskSpans({ ...single, remindAt: "2027-01-05T09:45" }, add({ id: "a", date: "2027-01-04" }), NOW);
    expect(reminderMoments({ due_date: lead.when, time: lead.time, times: lead.times, remind_at: lead.remindAt }).map((m) => m.text)).toEqual(["2027-01-05T09:45"]);
    const listed = editTaskSpans({ ...single, remindAt: "2027-01-05T09:00" }, add({ id: "a", date: "2027-01-07" }), NOW);
    expect(editTaskSpans({ ...listed, remindAt: listed.remindAt }, { time: "13:00" }, NOW).remindAt).toBe("2027-01-05T09:00");
    const spans = decodeTaskSpans(listed.times)!;
    expect(editTaskSpans(listed, { times: { from: spans, to: putSpan(spans, FIRST_SPAN_ID, "2027-01-06", "10:00", null) } }, NOW).remindAt).toBe("2027-01-06T09:00");
  });

  it("ticked while one is going on: that one stays, what had not begun goes", () => {
    const spans: PlannedSpan[] = [{ id: "a", date: "2027-01-04", start: "08:00", end: "10:00" }, { id: "b", date: "2027-01-04", start: "14:00" }, { id: "c", date: "2027-01-04" }];
    expect(spansOn(spans, "2027-01-04", NOW).map((s) => s.id)).toEqual(["a", "c"]);
    expect(spansOn(spans, "2027-01-04", null)).toHaveLength(3);
  });

  it("refuses a value that breaks a rule", () => {
    for (const bad of ['[{"id":"a","date":"2027-02-30"}]', '[{"id":"a","date":"2027-01-01","end":"10:00"}]', '[{"id":"a","date":"2027-01-01"},{"id":"a","date":"2027-01-02"}]', "{}"]) {
      expect(decodeTaskSpans(bad)).toBeNull();
    }
    expect(decodeTaskSpans(encodeTaskSpans([first]))).toEqual([first]);
  });

  it("random adds, moves and removals from two devices lose nothing and double nothing", () => {
    let seed = (PROPS_SEED % 2147483646) + 1;
    const rand = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    for (let round = 0; round < 300; round++) {
      let server = editTaskSpans(single, add({ id: "base", date: "2027-01-09" }), NOW);
      const base = decodeTaskSpans(server.times)!;
      const untouched = new Set(base.map((s) => s.id));
      const added: string[] = [];
      for (const device of ["x", "y"]) {
        let mine = base;
        for (let step = 0; step < 4; step++) {
          const from = mine;
          const what = rand(3);
          if (what === 0) { const id = `${device}${step}`; mine = [...mine, { id, date: `2027-01-1${rand(9)}` }]; added.push(id); }
          else if (mine.length) {
            const at = mine[rand(mine.length)]!;
            untouched.delete(at.id);
            mine = what === 1 ? mine.map((s) => (s === at ? { ...s, date: `2027-01-2${rand(9)}` } : s)) : mine.filter((s) => s !== at);
          }
          const dropped = from.filter((s) => !mine.some((m) => m.id === s.id)).map((s) => s.id);
          for (const id of dropped) if (added.includes(id)) added.splice(added.indexOf(id), 1);
          server = editTaskSpans(server, { times: { from, to: mine } }, NOW);
        }
      }
      const ids = (decodeTaskSpans(server.times) ?? []).map((s) => s.id); // no list: every time was removed
      expect(new Set(ids).size).toBe(ids.length);
      for (const id of [...added, ...untouched]) expect(ids).toContain(id);
    }
  });
});

describe("the cap on how many times", () => {
  const day = (n: number) => `2027-0${1 + Math.floor(n / 28)}-${String(1 + (n % 28)).padStart(2, "0")}`;
  it("moving to today or to another day, or adding on two devices, near the cap: full is refused whole, never stored unreadable", () => {
    let seed = (PROPS_SEED % 2147483646) + 7;
    const rand = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    const now: SpanNow = { day: day(60), clock: "09:00", dayStartHour: 0 };
    for (let round = 0; round < 200; round++) {
      // 45–50 spans, most of them passed and never done
      const spans: PlannedSpan[] = Array.from({ length: 45 + rand(6) }, (_, n) => ({ id: `s${n}`, date: day(rand(2) ? rand(60) : 60 + rand(20)) }));
      let task: TaskTimeFields & { remindAt?: string | null } = { when: null, time: null, until: null, times: encodeTaskSpans(spans) };
      for (let step = 0; step < 8; step++) {
        const held = decodeTaskSpans(task.times)!;
        const what = rand(3);
        const edit = what === 0 ? { when: now.day } // put it on today
          : what === 1 ? { when: day(61 + rand(20)) } // another day
          : { times: { from: held, to: [...held, { id: `n${round}-${step}`, date: day(61 + rand(20)) }] } };
        const r = editOrFull(task, edit, now);
        if (r.full) {
          expect(held.length + 1).toBeGreaterThan(50); // refused only when one more would not fit
          continue; // and nothing is stored
        }
        const kept = decodeTaskSpans(r.times);
        expect(kept, "stored as something that reads back").not.toBeNull();
        expect(kept!.length).toBeLessThanOrEqual(50);
        for (const span of held.filter((s) => s.date < now.day)) expect(kept!.map((s) => s.id)).toContain(span.id); // nothing passed is dropped
        task = { ...task, when: r.when, time: r.time, until: r.until, times: r.times };
      }
    }
  });

  it("fifty passed and one more to today: full, not fifty-one", () => {
    const fifty = Array.from({ length: 50 }, (_, n) => ({ id: `p${n}`, date: day(n) }));
    const task = { when: null, time: null, until: null, times: encodeTaskSpans(fifty) };
    expect(editOrFull(task, { when: day(60) }, { day: day(60), clock: "09:00", dayStartHour: 0 })).toEqual({ full: true });
    const held = fifty.slice(1);
    const stored = { ...task, times: encodeTaskSpans([...held, { id: "a", date: day(61) }]) };
    expect(editOrFull(stored, { times: { from: held, to: [...held, { id: "b", date: day(62) }] } }, { day: day(60), clock: "09:00", dayStartHour: 0 })).toEqual({ full: true });
  });
});
