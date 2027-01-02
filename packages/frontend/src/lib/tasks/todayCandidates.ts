// 「待辦」 on the Tasks page: its three groups, and first 「可以排進今天的」, what it offers to put on today. Two kinds, one list:
// tasks whose day has passed and are still open (late), and open tasks whose deadline is today or
// tomorrow (or already past) but that have no time on today's timeline. Late ones come first, the
// longest-waiting on top; then by deadline. Pure; `today` is the workspace's, never the device's.

import { bucketTasks, deadlineIsSoon, isOpen, isOverdue, type TaskItem } from "./taskModel";

/** Rows the card lists before 「看全部」. */
export const CANDIDATES_SHOWN = 3;

/** A deadline this many days away (today = 0) or less puts a task on the card. */
const DEADLINE_CANDIDATE_DAYS = 1;

const byDay = (a: string | null, b: string | null) => (a === b ? 0 : a === null ? 1 : b === null ? -1 : a < b ? -1 : 1);

/** `tasks` that can go on today. `keep` are ids ticked a moment ago: they stay (struck through) until the tab changes;
 *  `waited` are those of them that were waiting on someone when ticked. */
export function todayCandidates(tasks: readonly TaskItem[], today: string, keep: ReadonlySet<string> = new Set(), waited: ReadonlySet<string> = new Set()): TaskItem[] {
  const late: TaskItem[] = [];
  const near: TaskItem[] = [];
  for (const task of tasks) {
    if (task.status === "cancelled" || (!isOpen(task.status) && !keep.has(task.id))) continue;
    // Late is the row's own rule (isOverdue); a task ticked a moment ago is judged as it was while open.
    if (isOverdue(task.status === "done" ? { ...task, status: waited.has(task.id) ? "waiting" : "todo" } : task, today)) late.push(task);
    else if (deadlineIsSoon(task.deadline, today, DEADLINE_CANDIDATE_DAYS) && !(task.whenDate === today && task.time)) near.push(task);
  }
  late.sort((a, b) => byDay(a.whenDate, b.whenDate) || byDay(a.deadline, b.deadline));
  near.sort((a, b) => byDay(a.deadline, b.deadline));
  return [...late, ...near];
}

/** The groups of 「待辦」, each task in one of them. A task with a day of today or later and no place here is on
 *  the calendar. One whose day has passed is not: it is offered for today, or (waiting on someone, so neither
 *  late nor to be offered) listed under 隨時, so no open task drops out of every list.
 *  隨時 is the tasks with no day, then those, then a later day's with no time, by day (業主 2026-12-13
 *  「直接放到隨時」): on the calendar those are only a count in that day's 「這天要做」. A task planned for several times
 *  is listed there too, once, with its next time: its sheet is where the times are arranged. */
export function todoGroups(tasks: readonly TaskItem[], today: string, keep: ReadonlySet<string> = new Set(), waited: ReadonlySet<string> = new Set()) {
  const buckets = bucketTasks(tasks, today, keep);
  const candidates = todayCandidates(tasks, today, keep, waited);
  const offered = new Set(candidates.map((task) => task.id));
  const passed = [...buckets.today.today, ...buckets.today.evening].filter((task) => task.whenDate !== today);
  const several = (task: TaskItem) => (task.spans?.length ?? 0) > 1;
  const later = [...buckets.today.today, ...buckets.today.evening].filter((task) => task.whenDate === today && several(task))
    .concat(buckets.upcoming.flatMap((day) => day.items.filter((task) => !task.time || several(task))));
  return {
    candidates,
    anytime: [...buckets.anytime, ...passed, ...later].filter((task) => !offered.has(task.id)),
    someday: buckets.someday.filter((task) => !offered.has(task.id)),
  };
}
