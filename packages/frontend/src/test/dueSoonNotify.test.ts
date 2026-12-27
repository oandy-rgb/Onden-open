import { describe, it, expect } from "vitest";
import {
  dueTasks,
  dueSoonCount,
  pendingDueNotices,
  pendingRemindNotices,
  reminderMoment,
  REMIND_CATCH_UP_MS,
  type Agenda,
  type AgendaTask,
} from "../lib/dueSoonNotify";

function task(p: Partial<AgendaTask> & { id: string; bucket: string }): AgendaTask {
  return {
    node_id: `n-${p.id}`,
    node_title: "A note",
    title: `Task ${p.id}`,
    status: "todo",
    due_date: null,
    recur: null,
    ...p,
  };
}

function agenda(buckets: Record<string, AgendaTask[]>): Agenda {
  const count = Object.values(buckets).reduce((a, b) => a + b.length, 0);
  return { buckets, count };
}

const TODAY = "2026-06-13";

describe("dueTasks", () => {
  it("flattens only the deadlines that have come, overdue first", () => {
    const a = agenda({
      upcoming: [task({ id: "t1", bucket: "upcoming", due_date: "2026-06-15", deadline: TODAY })],
      unscheduled: [task({ id: "o1", bucket: "unscheduled", deadline: "2026-06-10" })],
      scheduled: [task({ id: "u1", bucket: "scheduled", due_date: "2026-07-30", deadline: "2026-06-15" })],
      later: [task({ id: "x1", bucket: "later" })],
    });
    expect(dueTasks(a, TODAY).map((t) => t.id)).toEqual(["o1", "t1"]);
  });

  it("excludes done / cancelled even if the server bucketed them", () => {
    const a = agenda({
      overdue: [
        task({ id: "o1", bucket: "overdue", status: "todo", deadline: "2026-06-10" }),
        task({ id: "o2", bucket: "overdue", status: "done", deadline: "2026-06-10" }),
        task({ id: "o3", bucket: "overdue", status: "cancelled", deadline: "2026-06-10" }),
      ],
    });
    expect(dueTasks(a, TODAY).map((t) => t.id)).toEqual(["o1"]);
  });

  it("is empty for null / missing buckets", () => {
    expect(dueTasks(null, TODAY)).toEqual([]);
    expect(dueTasks(undefined, TODAY)).toEqual([]);
    expect(dueTasks({ buckets: {}, count: 0 }, TODAY)).toEqual([]);
  });
});

describe("the due notice follows the deadline, not the day to do it", () => {
  const today = "2026-06-13";
  const due = (a: Agenda) => pendingDueNotices(a, new Set(), today).notices;

  it("a deadline today is told even when the task has no day to do it", () => {
    const a = agenda({ unscheduled: [task({ id: "a", bucket: "unscheduled", deadline: today })] });
    expect(due(a).map((n) => n.title)).toEqual(["Due today: Task a"]);
  });

  it("a past deadline is overdue while the day to do it is still ahead, and the body names the deadline", () => {
    const a = agenda({ upcoming: [task({ id: "b", bucket: "upcoming", due_date: "2026-06-15", deadline: "2026-06-10" })] });
    expect(due(a).map((n) => [n.key, n.title, n.body])).toEqual([["overdue:b", "Overdue: Task b", "Overdue since 2026-06-10 · A note"]]);
  });

  it("a day to do it that has come is not a due notice without a deadline", () => {
    const a = agenda({
      overdue: [task({ id: "o", bucket: "overdue", due_date: "2026-06-10" })],
      today: [task({ id: "t", bucket: "today", due_date: today })],
      upcoming: [task({ id: "later", bucket: "upcoming", due_date: "2026-06-15", deadline: "2026-06-20" })],
    });
    expect(due(a)).toEqual([]);
  });

  it("waiting, done and cancelled tasks are not told", () => {
    const a = agenda({ waiting: [task({ id: "w", bucket: "waiting", status: "waiting", deadline: today })], overdue: [task({ id: "d", bucket: "overdue", status: "done", deadline: today })] });
    expect(due(a)).toEqual([]);
  });
});

describe("many deadlines already past at once", () => {
  const past = (n: number) => agenda({ overdue: Array.from({ length: n }, (_, i) => task({ id: `p${i}`, bucket: "overdue", deadline: "2026-06-01", title: `作業 ${i}` })) });

  it("come as one notice that counts and names them, and none comes again", () => {
    const first = pendingDueNotices(past(8), new Set(), TODAY);
    expect(first.notices).toHaveLength(1);
    expect(first.notices[0]!.title).toContain("8");
    expect(first.notices[0]!.body).toContain("作業 0");
    expect(first.notices[0]!.nodeId).toBeNull();
    expect(first.firedKeys.size).toBe(8);
    expect(pendingDueNotices(past(8), first.firedKeys, TODAY).notices).toEqual([]);
  });

  it("five or fewer are told one by one, and what is due today is never folded in", () => {
    expect(pendingDueNotices(past(5), new Set(), TODAY).notices).toHaveLength(5);
    const mixed = past(8);
    mixed.buckets.today = [task({ id: "t", bucket: "today", deadline: TODAY })];
    expect(pendingDueNotices(mixed, new Set(), TODAY).notices.map((n) => n.urgent)).toEqual([true, false]);
  });
});

describe("dueSoonCount", () => {
  it("counts the deadlines that have come only", () => {
    const a = agenda({
      overdue: [task({ id: "o1", bucket: "overdue", deadline: "2026-06-10" })],
      today: [task({ id: "t1", bucket: "today", deadline: TODAY }), task({ id: "t2", bucket: "today", deadline: TODAY })],
      upcoming: [task({ id: "u1", bucket: "upcoming", deadline: "2026-06-20" })],
    });
    expect(dueSoonCount(a, TODAY)).toBe(3);
  });
});

describe("pendingDueNotices", () => {
  it("builds a notice per due task, overdue marked urgent", () => {
    const a = agenda({
      overdue: [task({ id: "o1", bucket: "overdue", deadline: "2026-06-10", title: "Pay bill", node_title: "Finance" })],
      today: [task({ id: "t1", bucket: "today", deadline: TODAY, title: "School run", node_title: "Today" })],
    });
    const { notices } = pendingDueNotices(a, new Set(), TODAY);
    expect(notices).toHaveLength(2);
    const overdue = notices.find((n) => n.taskId === "o1")!;
    expect(overdue.urgent).toBe(true);
    expect(overdue.title).toBe("Overdue: Pay bill");
    expect(overdue.body).toContain("Overdue since 2026-06-10");
    expect(overdue.nodeId).toBe("n-o1");
    expect(overdue.key).toBe("overdue:o1");

    const today = notices.find((n) => n.taskId === "t1")!;
    expect(today.urgent).toBe(false);
    expect(today.title).toBe("Due today: School run");
    expect(today.body).toContain("Due today");
  });

  it("does not re-fire a task already notified (de-dupe)", () => {
    const a = agenda({ overdue: [task({ id: "o1", bucket: "overdue", deadline: "2026-06-10" })] });
    const first = pendingDueNotices(a, new Set(), TODAY);
    expect(first.notices).toHaveLength(1);
    expect(first.firedKeys.has("overdue:o1")).toBe(true);

    // Same agenda, feeding the persisted fired set back in → nothing new fires.
    const second = pendingDueNotices(a, first.firedKeys, TODAY);
    expect(second.notices).toHaveLength(0);
    expect(second.firedKeys.has("overdue:o1")).toBe(true);
  });

  it("re-fires once when the deadline passes (today → overdue is a new key)", () => {
    const a = agenda({ today: [task({ id: "x", bucket: "today", deadline: TODAY })] });
    const s1 = pendingDueNotices(a, new Set(), TODAY);
    expect(s1.notices.map((n) => n.key)).toEqual(["today:x"]);

    const s2 = pendingDueNotices(a, s1.firedKeys, "2026-06-14");
    expect(s2.notices.map((n) => n.key)).toEqual(["overdue:x"]);
    // The stale key is pruned so the set can't grow unbounded.
    expect([...s2.firedKeys]).toEqual(["overdue:x"]);
  });

  it("prunes fired keys whose tasks left the due buckets (completed)", () => {
    const before = agenda({ overdue: [task({ id: "o1", bucket: "overdue", deadline: "2026-06-10" })] });
    const s1 = pendingDueNotices(before, new Set(), TODAY);
    // Task completed → gone from the agenda's due buckets entirely.
    const after = agenda({});
    const s2 = pendingDueNotices(after, s1.firedKeys, TODAY);
    expect(s2.notices).toHaveLength(0);
    expect(s2.firedKeys.size).toBe(0);
  });
});

describe("reminders at a time", () => {
  const at = (wall: string) => ({ ms: Date.parse(`${wall.slice(0, 16)}:00Z`), wall });
  const day = agenda({ today: [
    task({ id: "a", bucket: "today", due_date: "2026-10-30", deadline: "2026-10-30", time: "15:00" }),
    task({ id: "b", bucket: "today", due_date: "2026-10-30", deadline: "2026-10-30", remind_at: "2026-10-30T09:30" }),
    task({ id: "c", bucket: "today", due_date: "2026-10-30", deadline: "2026-10-30" }),
  ] });

  it("uses the reminder when there is one, else the time it starts", () => {
    expect(reminderMoment({ remind_at: "2026-10-30T09:30", time: "15:00", due_date: "2026-10-30" })).toEqual({ text: "2026-10-30T09:30", instant: false });
    expect(reminderMoment({ remind_at: null, time: "15:00", due_date: "2026-10-30" })).toEqual({ text: "2026-10-30T15:00", instant: false });
    expect(reminderMoment({ remind_at: "2026-10-30T01:30:00.000Z", time: null, due_date: null })?.instant).toBe(true);
    expect(reminderMoment({ remind_at: null, time: null, due_date: "2026-10-30" })).toBeNull();
  });

  it("waits for the moment, fires it once, and not again", () => {
    expect(pendingRemindNotices(day, at("2026-10-30T09:29:50"), new Set()).notices).toHaveLength(0);
    const first = pendingRemindNotices(day, at("2026-10-30T09:30:05"), new Set());
    expect(first.notices.map((n) => n.taskId)).toEqual(["b"]);
    expect(pendingRemindNotices(day, at("2026-10-30T09:30:20"), first.firedKeys).notices).toHaveLength(0);
    const later = pendingRemindNotices(day, at("2026-10-30T15:00:10"), first.firedKeys);
    expect(later.notices.map((n) => n.taskId)).toEqual(["a"]);
    expect(later.firedKeys.has(first.notices[0]!.key)).toBe(true);
  });

  it("catches up on what passed while the app was away, but only recent moments", () => {
    const back = pendingRemindNotices(day, at("2026-10-30T16:00:00"), new Set());
    expect(back.notices.map((n) => n.taskId).sort()).toEqual(["a", "b"]);
    const longAgo = pendingRemindNotices(day, at("2026-10-31T09:31:00"), new Set());
    expect(longAgo.notices.map((n) => n.taskId)).toEqual([]); // past the catch-up window (12 h): the late list says it
    expect(REMIND_CATCH_UP_MS).toBe(12 * 3_600_000);
  });

  it("names the moment the way a push does, so the two share one notification (tag)", () => {
    const first = pendingRemindNotices(day, at("2026-10-30T09:30:05"), new Set());
    expect(first.notices[0]!.key).toBe("remind:b:2026-10-30T09:30");
  });

  it("moves with a changed time, never nags about a finished task, and compares instants as instants", () => {
    const moved = agenda({ today: [task({ id: "a", bucket: "today", due_date: "2026-10-30", time: "18:00" })] });
    const fired = new Set(["remind:a:2026-10-30T15:00"]);
    expect(pendingRemindNotices(moved, at("2026-10-30T18:00:05"), fired).notices).toHaveLength(1);
    const done = agenda({ today: [task({ id: "a", bucket: "today", due_date: "2026-10-30", time: "15:00", status: "done" })] });
    expect(pendingRemindNotices(done, at("2026-10-30T15:01:00"), new Set()).notices).toHaveLength(0);
    const instant = agenda({ today: [task({ id: "i", bucket: "today", remind_at: "2026-10-30T01:00:00.000Z" })] });
    expect(pendingRemindNotices(instant, { ms: Date.parse("2026-10-30T01:00:30Z"), wall: "2026-10-30T09:00:30" }, new Set()).notices).toHaveLength(1);
    expect(pendingRemindNotices(instant, { ms: Date.parse("2026-10-30T00:59:30Z"), wall: "2026-10-30T08:59:30" }, new Set()).notices).toHaveLength(0);
  });

  it("the due check and the reminder check share one fired set: each reminder and each due notice fires once over many polls", () => {
    // The hook runs pendingDueNotices, then pendingRemindNotices, every poll, on one persisted set.
    let fired: ReadonlySet<string> = new Set();
    const shown: string[] = [];
    for (const wall of ["2026-10-30T09:30:05", "2026-10-30T09:35:05", "2026-10-30T09:40:05", "2026-10-30T15:00:10", "2026-10-30T15:05:10", "2026-10-30T15:10:10"]) {
      const dueNow = pendingDueNotices(day, fired, "2026-10-30");
      const remindNow = pendingRemindNotices(day, at(wall), dueNow.firedKeys);
      fired = remindNow.firedKeys;
      shown.push(...dueNow.notices.map((n) => n.key), ...remindNow.notices.map((n) => n.key));
    }
    expect(shown.filter((key) => key.startsWith("remind:")).sort()).toEqual(["remind:a:2026-10-30T15:00", "remind:b:2026-10-30T09:30"]);
    expect(shown.filter((key) => key.startsWith("today:")).sort()).toEqual(["today:a", "today:b", "today:c"]);
  });

  it("each check keeps the other's keys and still prunes its own", () => {
    const fired = new Set(["remind:z:2026-10-30T08:00", "today:gone", "overdue:gone"]);
    expect([...pendingDueNotices(day, fired, "2026-10-30").firedKeys].sort()).toEqual(["remind:z:2026-10-30T08:00", "today:a", "today:b", "today:c"]);
    // a reminder of a task that left the agenda is remembered while its moment can still be caught up (a task finished and reopened)
    expect([...pendingRemindNotices(day, at("2026-10-30T09:00:00"), fired).firedKeys].sort()).toEqual(["overdue:gone", "remind:z:2026-10-30T08:00", "today:gone"]);
    expect([...pendingRemindNotices(day, at("2026-10-31T09:00:00"), fired).firedKeys].sort()).toEqual(["overdue:gone", "today:gone"]);
  });
});
