// The day and time a task row is shown with, on the workspace's clock. A task planned more than once goes by its
// next time (@onden/markdown shownTaskTimes); any other by its own fields.

import { shownTaskTimes, taskSpans, type SpanNow } from "@onden/markdown/task-spans";
import { dayAndClock, workspaceDayStartHour } from "./localDate";

/** The moment "now" as a task's several times are judged. */
export function deviceSpanNow(now: Date = new Date()): SpanNow {
  const { today, nowTime } = dayAndClock(now);
  return { day: today, clock: nowTime, dayStartHour: workspaceDayStartHour() };
}

type Row = { when_date?: string | null; due_date?: string | null; time?: string | null; until?: string | null; times?: string | null };

export function taskShown(row: Row): { when: string | null; time: string | null; until: string | null; more: number } {
  const when = (row.when_date ?? row.due_date)?.split("T")[0] ?? null;
  const stored = { when, time: row.time ?? null, until: row.until ?? null };
  return row.times ? shownTaskTimes({ ...stored, times: row.times }, deviceSpanNow()) : { ...stored, more: 0 };
}

/** The time of one block of a task on the calendar: its span's own, or, not a span's block, the time the task is shown with. */
export function blockTimes(row: Row, span: string | null): { time: string | null; until: string | null } {
  const shown = taskShown(row);
  if (!span) return shown;
  const own = taskSpans({ ...shown, times: row.times }).find((s) => s.id === span);
  return { time: own?.start ?? null, until: own?.end ?? null };
}
