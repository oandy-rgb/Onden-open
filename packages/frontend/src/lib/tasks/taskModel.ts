// The task page's model: one normalised task shape and the pure rules that
// sort tasks by where they belong (today / a later day / any time / someday).
// The page is a calendar (業主 2026-12-08); its 「待辦」 lists any time and someday.
//
// Where a task belongs is @onden/markdown's rule (taskHome), the same one the
// server's agenda and the exported list follow.

import { taskBucket, taskHome, weekdayOf } from "@onden/markdown";
import { shownTaskTimes, type SpanNow, type PlannedSpan, type TaskSpanEdit } from "@onden/markdown/task-spans";
import type { NodeTask } from "../api";
import { addDays, daysBetween } from "../localDate";
import { deviceSpanNow } from "../taskShown";

/** The task row. Fields past NodeTask are optional so the offline mirror's rows still type-check. */
export type TaskRow = Omit<NodeTask, "node_id"> & {
  node_id: string | null;
  when_date?: string | null;
  evening?: boolean;
  someday?: boolean;
  deadline?: string | null;
  recur_mode?: "fixed" | "after";
  remind_at?: string | null;
  time?: string | null;
  until?: string | null;
  done_at?: string | null;
  times?: string | null;
  block_ref?: string | null;
  space_id?: string | null;
  has_body?: boolean;
};

/** Where an item comes from: its own task node (standalone) or a checkbox line of a note. */
export type TaskSource = "standalone" | "line";

export type TaskItem = {
  id: string;
  title: string;
  status: NodeTask["status"];
  source: TaskSource;
  /** The note holding this task as a checkbox line; null = a standalone task. */
  noteId: string | null;
  /** "" for a standalone task or a note that is gone. */
  noteTitle: string;
  /** YYYY-MM-DD, or null. */
  whenDate: string | null;
  evening: boolean;
  someday: boolean;
  deadline: string | null;
  /** `<n><d|w|m>` or null. */
  recur: string | null;
  recurMode: "fixed" | "after";
  /** YYYY-MM-DDTHH:MM wall clock, or null. */
  remindAt: string | null;
  /** HH:MM it starts and ends (written at the start of its line), or null. */
  time: string | null;
  until: string | null;
  /** Times still ahead after the one above (a task planned more than once). */
  moreTimes?: number;
  /** Its list of times, when it has one. */
  spans?: PlannedSpan[] | null;
  /** ISO instant it was completed, or null. */
  doneAt: string | null;
  /** The `^id` of its line in `noteId`, or null. */
  blockRef: string | null;
  hasBody: boolean;
};

/** Where a task belongs by its own fields: today (or late), a later day, any time, someday. */
type TaskTab = "today" | "upcoming" | "anytime" | "someday";

/** A deadline this close (in days, today included) floats onto 今天. */
export const DEADLINE_SOON_DAYS = 2;

const dayOf = (value: string | null | undefined): string | null => (value ? value.slice(0, 10) : null);

export function isOpen(status: NodeTask["status"]): boolean {
  return status !== "done" && status !== "cancelled";
}

export function toTaskItem(row: TaskRow, noteTitleOf: (noteId: string) => string | undefined, now?: SpanNow): TaskItem {
  const stored = { when: dayOf(row.when_date), time: row.time ?? null, until: row.until ?? null, times: row.times };
  // A task planned more than once is where its next time is (none left: no day, not late).
  const shown = row.times ? shownTaskTimes(stored, now ?? deviceSpanNow()) : { ...stored, spans: null, more: 0 };
  const whenDate = shown.when;
  return {
    id: row.id,
    title: row.title,
    status: row.status,
    source: row.node_id ? "line" : "standalone",
    noteId: row.node_id,
    noteTitle: row.node_id ? noteTitleOf(row.node_id) ?? "" : "",
    whenDate,
    evening: row.evening ?? false,
    someday: !whenDate && (row.someday ?? false),
    deadline: dayOf(row.deadline),
    recur: row.recur ?? null,
    recurMode: row.recur_mode ?? "fixed",
    remindAt: row.remind_at ?? null,
    time: shown.time,
    until: shown.until,
    moreTimes: shown.more,
    spans: shown.spans,
    doneAt: row.done_at ?? null,
    blockRef: row.block_ref ?? null,
    hasBody: row.has_body ?? false,
  };
}

export type DayGroup = { date: string; items: TaskItem[] };

type TaskBuckets = {
  today: { today: TaskItem[]; evening: TaskItem[]; dueSoon: TaskItem[] };
  upcoming: DayGroup[];
  anytime: TaskItem[];
  someday: TaskItem[];
};

/** Where the task belongs by its own fields (快到期 is an extra view onto
 *  today, not a home). */
export function homeTab(task: TaskItem, today: string): TaskTab {
  return taskHome({ when: task.whenDate, someday: task.someday }, today);
}

/** An open task whose day has passed: it sits on 今天, but the page says it is
 *  late, in the word the due-soon notification uses (taskBucket "overdue"). */
export function isOverdue(task: TaskItem, today: string): boolean {
  return taskBucket({ status: task.status, when: task.whenDate, someday: task.someday }, today) === "overdue";
}

/** True when the deadline is within `days` (DEADLINE_SOON_DAYS) of `today` (or past). */
export function deadlineIsSoon(deadline: string | null, today: string, days = DEADLINE_SOON_DAYS): boolean {
  return deadline !== null && daysBetween(today, deadline) <= days;
}

/** Sort tasks by where they belong. `today` is the workspace's YYYY-MM-DD
 *  (lib/localDate todayId), so the day rolls over in the workspace's zone.
 *  Open tasks only, plus any id in `keepDone` — a task just ticked stays on
 *  its row, struck through, until the page moves on. */
export function bucketTasks(tasks: readonly TaskItem[], today: string, keepDone: ReadonlySet<string> = new Set()): TaskBuckets {
  const out: TaskBuckets = { today: { today: [], evening: [], dueSoon: [] }, upcoming: [], anytime: [], someday: [] };
  const groups = new Map<string, TaskItem[]>();
  for (const task of tasks) {
    if (task.status === "cancelled") continue;
    if (!isOpen(task.status) && !keepDone.has(task.id)) continue;
    const home = homeTab(task, today);
    if (home === "today") (task.evening ? out.today.evening : out.today.today).push(task);
    else {
      if (home === "upcoming") {
        const date = task.whenDate!;
        groups.set(date, [...(groups.get(date) ?? []), task]);
      } else out[home].push(task);
      if (isOpen(task.status) && deadlineIsSoon(task.deadline, today)) out.today.dueSoon.push(task);
    }
  }
  out.upcoming = [...groups.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([date, items]) => ({ date, items }));
  out.today.dueSoon.sort((a, b) => (a.deadline! < b.deadline! ? -1 : a.deadline! > b.deadline! ? 1 : 0));
  return out;
}

// ── Days ─────────────────────────────────────────────────────────────────

/** The coming Friday (today when today is Friday). */
export function thisFriday(today: string): string {
  return addDays(today, (5 - weekdayOf(today) + 7) % 7);
}

export type DayDescription =
  | { kind: "today" }
  | { kind: "tomorrow" }
  | { kind: "date"; weekday: number; month: number; day: number };

export function describeDay(date: string, today: string): DayDescription {
  const diff = daysBetween(today, date);
  if (diff === 0) return { kind: "today" };
  if (diff === 1) return { kind: "tomorrow" };
  const [, month, day] = date.split("-").map(Number);
  return { kind: "date", weekday: weekdayOf(date), month: month!, day: day! };
}

// ── Writes ───────────────────────────────────────────────────────────────

export type WhenChoice =
  | { kind: "today" }
  | { kind: "evening" }
  | { kind: "tomorrow" }
  | { kind: "anytime" }
  | { kind: "someday" };

/** What a change to a task is, in the contract's field names. */
export type TaskChanges = Partial<{
  title: string;
  status: NodeTask["status"];
  when_date: string | null;
  evening: boolean;
  someday: boolean;
  deadline: string | null;
  recur: string | null;
  recur_mode: "fixed" | "after";
  remind_at: string | null;
  time: string | null;
  until: string | null;
  times: TaskSpanEdit["times"];
}>;

/** The fields a choice of day sets. Each choice sets all three, so choosing
 *  one never leaves a stale flag from the previous choice behind. */
export function whenChanges(choice: WhenChoice, today: string): Pick<TaskChanges, "when_date" | "evening" | "someday"> {
  switch (choice.kind) {
    case "today": return { when_date: today, evening: false, someday: false };
    case "evening": return { when_date: today, evening: true, someday: false };
    case "tomorrow": return { when_date: addDays(today, 1), evening: false, someday: false };
    case "anytime": return { when_date: null, evening: false, someday: false };
    case "someday": return { when_date: null, evening: false, someday: true };
  }
}

/** The repeat rule as pills: none, the three presets, or a custom `<n><unit>`. */
export function recurPreset(recur: string | null): "none" | "1d" | "1w" | "1m" | "custom" {
  if (!recur) return "none";
  return recur === "1d" || recur === "1w" || recur === "1m" ? recur : "custom";
}
