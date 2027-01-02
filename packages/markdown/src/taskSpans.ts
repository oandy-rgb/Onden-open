// The several times one task is planned for — the one owner of that list: its
// stored shape, order, merge, which span is next, what an edit does to it, and
// when each span reminds. The server, the app, the calendar, the reminders and
// the export all call this; none of them reads the JSON itself.
//
// Stored as the `_task_times` attribute, only for a task that has been given a
// second time. A task without it keeps `_task_when` / `_task_time` /
// `_task_until` and behaves as it always did. With it, the list is the truth and
// those three are written from it (the next span, else the last), so an older
// app still reads a day and a time, and what it changes there is the next span.
// `remind_at` is relative to those three.
//
// At most one span has no day (UNDATED_SPAN_ID): the next time, while nothing with a day is ahead to hold it. It comes
// last, is not drawn and reminds of nothing.

import { addDays, daysBetween } from "./calendar.js";
import { isClockTime } from "./taskTime.js";
import { isLeadReminder, reminderAfterMove } from "./taskReminder.js";

export type PlannedSpan = {
  /** Stable id: the merge matches spans by it. */
  id: string;
  /** The workspace day (YYYY-MM-DD); absent only on the span with no day. */
  date?: string;
  /** HH:MM; absent = no time. */
  start?: string;
  /** HH:MM later than `start`. */
  end?: string;
};

/** The id of the span a task had before it got a second one: the same on every device, so two devices that each add a
 *  span to it do not end up with it twice. A repeating task's next occurrence is made from it. */
export const FIRST_SPAN_ID = "first";

/** The one id of a span with no day, so that two devices that each make one end up with one. */
export const UNDATED_SPAN_ID = "undated";

/** Times with a day. The span with no day is not one of them: a time typed on a line always has somewhere to go. */
export const TASK_SPANS_MAX = 50;

const SPAN_ID = /^[A-Za-z0-9_-]{1,32}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const isDay = (v: unknown): v is string => typeof v === "string" && DAY.test(v) && addDays(v, 0) === v;

function isSpan(v: unknown): v is PlannedSpan {
  // Not jsonMerge's isJsonRecord: importing it here would put that whole module in the app's first download.
  if (typeof v !== "object" || v === null) return false;
  const { id, date, start, end } = v as Record<string, unknown>;
  if (typeof id !== "string" || !SPAN_ID.test(id)) return false;
  if (date === undefined ? id !== UNDATED_SPAN_ID : id === UNDATED_SPAN_ID || !isDay(date)) return false;
  if (start !== undefined && !isClockTime(start)) return false;
  return end === undefined || (isClockTime(end) && typeof start === "string" && end > start);
}

/** `max` is TASK_SPANS_MAX for a stored list. What a writer sends may be longer, so that editTaskSpans is what says full. */
export function isTaskSpanList(v: unknown, max: number = TASK_SPANS_MAX): v is PlannedSpan[] {
  return Array.isArray(v) && v.every(isSpan) && v.filter((s) => s.date).length <= max && new Set(v.map((s) => s.id)).size === v.length;
}

/** By day; the span with no day after every day. */
const byDay = (a: PlannedSpan, b: PlannedSpan) => Number(!a.date) - Number(!b.date) || (a.date ?? "").localeCompare(b.date ?? "");

const order = (a: PlannedSpan, b: PlannedSpan) =>
  byDay(a, b) || (a.start ?? "").localeCompare(b.start ?? "") || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

export const sortTaskSpans = (spans: readonly PlannedSpan[]): PlannedSpan[] => [...spans].sort(order);

/** The stored text as spans in time order, or null for none, unreadable text or a value that breaks a rule. */
export function decodeTaskSpans(raw: string | null | undefined): PlannedSpan[] | null {
  if (!raw) return null;
  try {
    const value: unknown = JSON.parse(raw);
    return isTaskSpanList(value) ? sortTaskSpans(value) : null;
  } catch {
    return null;
  }
}

/** Whether this text may be stored under `_task_times`. */
export const isTaskSpansValue = (raw: string): boolean => decodeTaskSpans(raw) !== null;

export const encodeTaskSpans = (spans: readonly PlannedSpan[]): string => JSON.stringify(sortTaskSpans(spans).map(
  ({ id, date, start, end }) => ({ id, date, ...(start ? { start } : {}), ...(start && end ? { end } : {}) })));

/** A task's fields as every holder has them (a row, a patch's previous row). */
export type TaskTimeFields = {
  when: string | null;
  time: string | null;
  until: string | null;
  /** The `_task_times` text, when the task has the list. */
  times?: string | null;
};

/** A task's spans: its list, or the one its day and time make (the span with no day, for a time alone), or none. */
export function taskSpans(task: TaskTimeFields): PlannedSpan[] {
  const listed = decodeTaskSpans(task.times);
  if (listed) return listed;
  if (!task.when) return task.time ? [placed(UNDATED_SPAN_ID, undefined, task.time, task.until)] : [];
  return [placed(FIRST_SPAN_ID, task.when.split("T")[0]!, task.time, task.until)];
}

/** The moment "now" for spans: the workspace day, its clock (HH:MM) and the hour its day starts at. */
export type SpanNow = { day: string; clock: string; dayStartHour: number };

const minutes = (clock: string, dayStartHour: number) => {
  const [h = "0", m = "0"] = clock.split(":");
  const value = Number(h) * 60 + Number(m);
  // A clock time before the day's start hour is early the next morning of that day.
  return Number(h) < dayStartHour ? value + 1440 : value;
};

/** Whether the span is over: its day has passed, or it is today and its end has. A span with no end lasts the day. */
export function spanPassed(span: PlannedSpan, now: SpanNow): boolean {
  if (!span.date) return false;
  if (span.date !== now.day) return span.date < now.day;
  return !!span.end && minutes(span.end, now.dayStartHour) <= minutes(now.clock, now.dayStartHour);
}

/** In the order they happen: a time before the day's start hour comes at the end of its day. */
export const inDayOrder = (spans: readonly PlannedSpan[], dayStartHour: number): PlannedSpan[] => [...spans].sort((a, b) =>
  byDay(a, b) || (a.start ? minutes(a.start, dayStartHour) : -1) - (b.start ? minutes(b.start, dayStartHour) : -1) || order(a, b));

export const nextSpan = (spans: readonly PlannedSpan[], now: SpanNow): PlannedSpan | null =>
  inDayOrder(spans, now.dayStartHour).find((span) => !spanPassed(span, now)) ?? null;

/** The spans of `date` to draw. Of a task ticked at `doneAt`, those that had not begun by then are gone. */
export function spansOn(spans: readonly PlannedSpan[], date: string, doneAt: SpanNow | null): PlannedSpan[] {
  const begun = (span: PlannedSpan, at: SpanNow) => (span.date ?? "") < at.day
    || (span.date === at.day && (!span.start || minutes(span.start, at.dayStartHour) <= minutes(at.clock, at.dayStartHour)));
  return spans.filter((span) => span.date === date && (!doneAt || begun(span, doneAt)));
}

/** The list with one span put on another day or time; the others stay. */
export const putSpan = (spans: readonly PlannedSpan[], id: string, date: string, start: string | null, end: string | null): PlannedSpan[] =>
  spans.map((span) => (span.id === id ? placed(id, date, start, end) : span));

export const spanFields = (span: PlannedSpan | null) => ({ when: span?.date ?? null, time: span?.start ?? null, until: span?.end ?? null });

/** The day and time a task is shown with, and what else is planned. A task with no list reads as its own fields. A
 *  list of one reads as that span (a past day is overdue). One of several reads as its next span, else the one with no
 *  day; when all have passed and there is none it has no day: it is back among the things to do, not late. The list is the truth: stored fields can be stale. */
export function shownTaskTimes(task: TaskTimeFields, now: SpanNow): {
  when: string | null; time: string | null; until: string | null;
  spans: PlannedSpan[];
  /** Spans still ahead after the one shown. */
  more: number;
} {
  const spans = taskSpans(task);
  if (!decodeTaskSpans(task.times)) return { when: task.when, time: task.time, until: task.until, spans, more: 0 };
  if (spans.length === 1) return { ...spanFields(spans[0]!), spans, more: 0 };
  const ahead = inDayOrder(spans, now.dayStartHour).filter((span) => !spanPassed(span, now));
  return { ...spanFields(ahead[0] ?? null), spans, more: Math.max(0, ahead.filter((span) => span.date).length - 1) };
}

/** What a repeating task's next occurrence is made from: the fields, or, planned more than once, the time it was
 *  planned with (else the earliest), with the reminder's lead before that one. Planned with a time and no day, that time
 *  is on the earliest day listed. */
export function repeatBase(
  task: TaskTimeFields & { remindAt: string | null }, dayStartHour: number,
): { when: string | null; time: string | null; until: string | null; remindAt: string | null } {
  const spans = decodeTaskSpans(task.times);
  const timeAlone = spans?.find((s) => s.id === UNDATED_SPAN_ID && s.start);
  const span = spans && (spans.find((s) => s.id === FIRST_SPAN_ID)
    ?? (timeAlone ? placed(timeAlone.id, spans[0]!.date, timeAlone.start, timeAlone.end) : spans[0]));
  if (!spans || !span) return { when: task.when, time: task.time, until: task.until, remindAt: task.remindAt };
  const anchor = leadSpan(spans, task.remindAt, dayStartHour);
  const remindAt = anchor && span.start
    ? reminderAfterMove(task.remindAt, startOf(anchor), startOf(span), dayStartHour) : task.remindAt;
  return { ...spanFields(span), remindAt };
}

export const startOf = (span: PlannedSpan) => ({ when: span.date ?? null, time: span.start ?? null });

/** The span a reminder is "so long before": the first to start at or after it on its day. Null for a reminder set to
 *  an exact moment. */
export function leadSpan(spans: readonly PlannedSpan[], remindAt: string | null, dayStartHour: number): PlannedSpan | null {
  if (!remindAt) return null;
  return inDayOrder(spans, dayStartHour).find((span) => !!span.date && !!span.start && isLeadReminder(remindAt, startOf(span), dayStartHour)) ?? null;
}

/** The same span with this day and these times; an end that is not after the start is dropped. */
export const placed = (id: string, date: string | undefined, start: string | null | undefined, end: string | null | undefined): PlannedSpan => ({
  id, ...(date ? { date } : {}), ...(start ? { start, ...(end && end > start ? { end } : {}) } : {}),
});
