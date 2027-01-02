// What a change does to a task's several times (taskSpans.ts): the merge of two writers' lists, the single day and time
// older writers send, and the three fields and reminder written from the result. Apart from taskSpans.ts because only a
// write needs it: the app loads it then, not at start.

import { mergeValues } from "./jsonMerge.js";
import { reminderAfterMove } from "./taskReminder.js";
import {
  decodeTaskSpans, encodeTaskSpans, spanFields, inDayOrder, leadSpan, nextSpan, placed, sortTaskSpans, spanPassed, startOf, taskSpans,
  FIRST_SPAN_ID, TASK_SPANS_MAX, UNDATED_SPAN_ID, type PlannedSpan, type SpanNow, type TaskTimeFields,
} from "./taskSpans.js";

/** The span the three stored fields spell: the next one, else the last. */
const mirrored = (spans: readonly PlannedSpan[], now: SpanNow): PlannedSpan | null =>
  nextSpan(spans, now) ?? sortTaskSpans(spans).at(-1) ?? null;

/** What a change says about a task's times: the list as the writer had it and as they left it (`times`), or the single
 *  day and time older writers send, which mean the next span. */
export type TaskSpanEdit = {
  times?: { from: readonly PlannedSpan[]; to: readonly PlannedSpan[] };
  when?: string | null;
  time?: string | null;
  until?: string | null;
};

const idForDay = (spans: readonly PlannedSpan[], date: string): string => {
  const base = `d${date.replaceAll("-", "")}`;
  let id = base;
  for (let n = 2; spans.some((span) => span.id === id); n++) id = `${base}-${n}`;
  return id;
};

/** The single day and time applied to a listed task. A time changes the next span with a day still ahead, else the one
 *  with no day, which is made for it. A new day is given to the span with no day, else it moves the one ahead, else
 *  (none, or two or more) it adds a span. No day folds what is ahead into the span with no day, keeping the time the
 *  task was shown with; with nothing ahead that span has no time, and stands for "no day". A span that has passed is
 *  changed by none of these. Applying the same change twice changes
 *  nothing more. */
function editNext(spans: readonly PlannedSpan[], edit: TaskSpanEdit, now: SpanNow): PlannedSpan[] {
  const ahead = inDayOrder(spans, now.dayStartHour).filter((span) => span.date && !spanPassed(span, now));
  const waiting = spans.find((span) => !span.date);
  let target = ahead[0] ?? waiting;
  let rest = [...spans];
  if (edit.when === null) {
    const kept = ahead[0]?.start ? ahead[0] : waiting;
    target = placed(UNDATED_SPAN_ID, undefined, kept?.start, kept?.end);
    rest = [...spans.filter((span) => span.date && spanPassed(span, now)), target];
  } else if (edit.when !== undefined) {
    // On that day already: with a time given, only the span at that very time counts, so another time that day is added.
    const there = ahead.find((span) => span.date === edit.when && (!edit.time || ahead.length === 1 || span.start === edit.time));
    const moving = there ? undefined : waiting ?? (ahead.length === 1 ? ahead[0] : undefined);
    if (there) target = there;
    else if (moving) {
      target = { ...moving, id: moving === waiting ? idForDay(spans, edit.when) : moving.id, date: edit.when };
      rest = rest.map((span) => (span === moving ? target! : span));
    } else {
      target = { id: idForDay(spans, edit.when), date: edit.when };
      rest.push(target);
    }
  } else if (!target && (edit.time || edit.until)) {
    target = { id: UNDATED_SPAN_ID };
    rest.push(target);
  }
  if (!target || (edit.time === undefined && edit.until === undefined)) return rest;
  const id = target.id;
  const start = edit.time !== undefined ? edit.time : target.start;
  const end = edit.until !== undefined ? edit.until : target.end;
  return rest.map((span) => (span.id === id ? placed(span.id, span.date, start, end) : span));
}

/** The list saved from `from` into the one stored meanwhile, by id as a weekly slot is (jsonMerge mergeValues): each side's
 *  additions stay, an edit beats a removal, and what both changed keeps the later save's. Order is by time, so none is kept. */
function merge(from: readonly PlannedSpan[], stored: readonly PlannedSpan[], to: readonly PlannedSpan[]): PlannedSpan[] {
  const [base, now, next] = [from, stored, to].map((spans) => new Map(spans.map((span) => [span.id, span])));
  return [...new Set([...from, ...stored, ...to].map((span) => span.id))]
    .flatMap((id) => mergeValues(base!.get(id), [now!.get(id), next!.get(id)], () => { /* changed on both: the later save's */ }) ?? []);
}

/** What an edit leaves: the task's new fields, or `full` when the list would pass TASK_SPANS_MAX. Nothing is stored
 *  then: a longer list could not be read back, and no span is dropped to make room (one that has passed is still the
 *  person's, done or not). Both the merge and the single day pass through here, so this is the one place the cap holds. */
export type TaskSpansEdited =
  | { full: false; when: string | null; time: string | null; until: string | null; times: string | null; started: boolean; remindAt: string | null }
  | { full: true };

/** The task's fields after `edit`, for a task that has the list or is being given one (others are edited as plain
 *  fields). `times` null: it has one time at most and no list is
 *  stored. `started`: this edit gives it
 *  the list, so the time written on its line comes off. `remindAt` keeps its lead before the shown span. */
export function editTaskSpans(task: TaskTimeFields & { remindAt?: string | null }, edit: TaskSpanEdit, now: SpanNow): TaskSpansEdited {
  const had = decodeTaskSpans(task.times);
  const stored = taskSpans(task);
  const made = edit.times ? merge(edit.times.from, stored, edit.times.to) : editNext(stored, edit, now);
  // With neither a day nor a time a span says something only beside one with a day: the next time has no day.
  const hasDay = made.some((span) => span.date);
  const merged = sortTaskSpans(made).filter((span) => hasDay || span.start);
  if (merged.filter((span) => span.date).length > TASK_SPANS_MAX) return { full: true };
  // A list with no day left in it is no list: the task has one time at most again, and its line's time is its own.
  // One span under another id is a list writer's, added after the list emptied: fields alone would lose the id it merges by.
  const listed = merged.some((span) => span.date) && (had !== null || merged.length >= 2 || merged[0]!.id !== FIRST_SPAN_ID);
  const shown = mirrored(merged, now);
  let remindAt = task.remindAt ?? null;
  // A lead goes with the span it leads to, or to the next one; any other wall-clock reminder follows the shown span's own move.
  const anchor = leadSpan(stored, remindAt, now.dayStartHour);
  const was = anchor ?? mirrored(stored, now);
  const moved = was && merged.find((span) => span.id === was.id);
  const to = anchor && shown?.date && shown.start ? shown : moved;
  if (was && to && (anchor ? to.start : true)) remindAt = reminderAfterMove(remindAt, startOf(was), startOf(to), now.dayStartHour);
  return { full: false, ...spanFields(shown), times: listed ? encodeTaskSpans(merged) : null, started: listed && had === null, remindAt };
}
