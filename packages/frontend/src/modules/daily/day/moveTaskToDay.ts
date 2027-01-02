// Putting a task on a day without an hour: a narrow week column, a month cell. Apart from
// dayTaskWrites (which the first screen imports) because only the calendar needs it.

import { formatLineTime } from "@onden/markdown";
import type { TimeSlot } from "./timelineSlots";
import { addToast, getTask } from "../../../lib/appStore";
import { t } from "../../../lib/i18n";
import { dayIdLabel } from "../../../lib/timeLabels";
import { decodeTaskSpans, putSpan, type PlannedSpan } from "@onden/markdown/task-spans";
import { taskOfBlock } from "./dayItemText";
import { planTaskOn, writeTaskFields } from "./dayTaskWrites";

/** Moves a planned task to another day: the time of day stays, only the date changes. The line
 *  stays in whatever note it is in. Tells it with a 「復原」 that puts the old day back; false when the task is
 *  done, gone, already there, or the write was refused. */
const taskRow = (id: string) => getTask(id);

export async function moveTaskToDay(key: string, date: string): Promise<boolean> {
  const { id, span } = taskOfBlock(key);
  const task = taskRow(id);
  const spans = task && decodeTaskSpans(task.times);
  const one = span ? spans?.find((s) => s.id === span) : undefined;
  if (task && spans && one) {
    // One of several times was carried: only that one moves.
    if (task.status === "done" || one.date === date) return false;
    const to = putSpan(spans, one.id, date, one.start ?? null, one.end ?? null);
    if (!(await writeTaskFields(id, { times: { from: spans, to } }))) return false;
    addToast(t("Moved to {date}", { date: dayIdLabel(date, "medium") }), "success", { label: t("Undo"), onClick: () => { void writeTaskFields(id, { times: { from: to, to: spans } }); } });
    return true;
  }
  if (!task || task.status === "done" || (!task.times && task.when_date === date && !task.someday)) return false;
  const before = { when_date: task.when_date ?? null, someday: task.someday ? true : null };
  if (!(await writeTaskFields(id, { when_date: date, someday: null }))) return false;
  // Listed: the day alone would add a time instead of taking the change back.
  const back = spans ? { times: { from: decodeTaskSpans(taskRow(id)?.times) ?? spans, to: spans }, someday: before.someday } : before;
  addToast(t("Moved to {date}", { date: dayIdLabel(date, "medium") }), "success", { label: t("Undo"), onClick: () => { void writeTaskFields(id, back); } });
  return true;
}

/** A task let go on a day: one that already has a day moves there (time kept, with 復原); one with none
 *  (anytime, someday) is planned for it. A done task stays where it was (its day is a record). */
export async function putTaskOnDay(key: string, date: string): Promise<boolean> {
  const { id, span } = taskOfBlock(key);
  const task = taskRow(id);
  if (!task || task.status === "done") return false;
  return task.when_date || task.times ? moveTaskToDay(span ? key : id, date) : planTaskOn(id, date);
}

/** Moves one of a listed task's times (the others stay), with a 「復原」. */
export async function scheduleSpan(id: string, spans: PlannedSpan[], spanId: string, date: string, slot: TimeSlot): Promise<boolean> {
  const to = putSpan(spans, spanId, date, slot.time, slot.until);
  if (!(await writeTaskFields(id, { times: { from: spans, to } }))) return false;
  addToast(t("Planned for {time}", { time: formatLineTime(slot.time, slot.until) }), "success", {
    label: t("Undo"),
    onClick: () => { void writeTaskFields(id, { times: { from: to, to: spans } }); },
  });
  return true;
}
