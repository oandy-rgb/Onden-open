// Putting a task on a day without an hour: a narrow week column, a month cell. Apart from
// dayTaskWrites (which the first screen imports) because only the calendar needs it.

import { addToast, getAppState } from "../../../lib/appStore";
import { t } from "../../../lib/i18n";
import { dayIdLabel } from "../../../lib/timeLabels";
import { planTaskOn, writeTaskFields } from "./dayTaskWrites";

/** Moves a planned task to another day: the time of day stays, only the date changes. The line
 *  stays in whatever note it is in. Tells it with a 「復原」 that puts the old day back; false when the task is
 *  done, gone, already there, or the write was refused. */
const taskRow = (id: string) => getAppState().data.tasks.find((row) => row.id === id);

export async function moveTaskToDay(id: string, date: string): Promise<boolean> {
  const task = taskRow(id);
  if (!task || task.status === "done" || (task.when_date === date && !task.someday)) return false;
  const before = { when_date: task.when_date ?? null, someday: task.someday ? true : null };
  if (!(await writeTaskFields(id, { when_date: date, someday: null }))) return false;
  addToast(t("Moved to {date}", { date: dayIdLabel(date, "medium") }), "success", { label: t("Undo"), onClick: () => { void writeTaskFields(id, before); } });
  return true;
}

/** A task let go on a day: one that already has a day moves there (time kept, with 復原); one with none
 *  (anytime, someday) is planned for it. A done task stays where it was (its day is a record). */
export async function putTaskOnDay(id: string, date: string): Promise<boolean> {
  const task = taskRow(id);
  if (!task || task.status === "done") return false;
  return task.when_date ? moveTaskToDay(id, date) : planTaskOn(id, date);
}
