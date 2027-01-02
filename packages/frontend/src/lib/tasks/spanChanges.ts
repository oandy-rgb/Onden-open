// The list of times the task sheet shows and what an edit to it writes: the one owner of that choice. A task
// planned once is written as its plain day and time, as it always was; from the second time on (or once it has
// the list) the change goes as `times`, which the server merges by id (@onden/markdown editTaskSpans). Apart from
// lib/tasks' index: only the task sheet loads it.

import { FIRST_SPAN_ID, inDayOrder, placed, spanPassed, TASK_SPANS_MAX, taskSpans, type PlannedSpan } from "@onden/markdown/task-spans";
import { editTaskSpans } from "@onden/markdown/task-spans-edit";
import { workspaceDayStartHour } from "../localDate";
import { deviceSpanNow } from "../taskShown";
import { randomUUID } from "../uuid";
import type { TaskChanges, TaskItem } from "./taskModel";

/** Every time the task is planned for, in the order they happen. */
export function sheetSpans(task: TaskItem): PlannedSpan[] {
  const spans = task.spans ?? taskSpans({ when: task.whenDate, time: task.time, until: task.until });
  return inDayOrder(spans, workspaceDayStartHour());
}

export const canAddSpan = (task: TaskItem): boolean => sheetSpans(task).length < TASK_SPANS_MAX;

/** A time to add beside `others`. The only one a task has goes by the id it is read back with. */
export function newSpan(others: readonly PlannedSpan[], date: string, time: string | null, until: string | null): PlannedSpan {
  return placed(others.length ? randomUUID().replaceAll("-", "") : FIRST_SPAN_ID, date, time, until);
}

/** The write that turns the task's times into `next`. */
export function spanChanges(task: TaskItem, next: readonly PlannedSpan[]): TaskChanges {
  const from = sheetSpans(task);
  // A new time still ahead takes a shelved task off the shelf; an edit of what has passed does not.
  const now = deviceSpanNow();
  const ahead = new Set(from.filter((span) => !spanPassed(span, now)).map((span) => span.id));
  const unshelve = task.someday && next.some((span) => !ahead.has(span.id) && !spanPassed(span, now)) ? { someday: false } : {};
  if (task.spans || next.length > 1) return { times: { from, to: [...next] }, ...unshelve };
  const [span] = next;
  if (!span) return { when_date: null, time: null, until: null };
  const before = from[0];
  return {
    ...(span.date !== before?.date ? { when_date: span.date } : {}),
    ...(span.start !== before?.start ? { time: span.start ?? null } : {}),
    ...(span.end !== before?.end ? { until: span.end ?? null } : {}),
    ...unshelve,
  };
}

/** The times a listed task has once its day is cleared (shelving): what the server will keep, by the same rule. */
export function spansAfterShelving(task: TaskItem): PlannedSpan[] {
  if (!task.spans) return [];
  const edited = editTaskSpans({ when: task.whenDate, time: task.time, until: task.until, times: JSON.stringify(task.spans) }, { when: null }, deviceSpanNow());
  return edited.full ? [...task.spans] : taskSpans(edited);
}

/** The write that takes back the change from the task's times to `next`. */
export function undoSpanChanges(task: TaskItem, next: readonly PlannedSpan[]): TaskChanges {
  const [first] = next;
  const after = { ...task, someday: false, spans: task.spans || next.length > 1 ? [...next] : null, whenDate: first?.date ?? null, time: first?.start ?? null, until: first?.end ?? null };
  return spanChanges(after, sheetSpans(task));
}
