import { ListChecks } from "lucide-react";
import { t, tn } from "../../lib/i18n";
import { calendarDayOf } from "@onden/markdown";
import { taskShown } from "../../lib/taskShown";
import { todayId, workspaceTimeZone } from "../../lib/localDate";
import { displayTitle } from "../../lib/noteLabel";
import { isOpen } from "../../lib/tasks";
import type { NoteFunctionEnv, NoteFunctionRow } from "../types";
import { deadlineLabel } from "./taskLabels";
import { openQuickAddTask } from "./openQuickAddTask";

/** The open tasks written in this note or added under it (NodeTask.node_id): how many and the nearest day, opening the
 *  Schedule page. 「新增任務」 for this note is in its ⋯ either way. */
export default function taskNoteFunctionRows({ node, tasks, tasksLoading, tasksUnreadable, canEdit, nav }: NoteFunctionEnv): NoteFunctionRow[] {
  const target = { id: node.id, title: displayTitle(node.title), spaceId: node.space_id };
  const mine = tasks.filter((task) => task.node_id === node.id && isOpen(task.status));
  const action = canEdit ? { label: t("Add task"), run: () => openQuickAddTask(target) } : undefined;
  // While the tasks are being read (or could not be), how many the note has is not known.
  const unread = tasksUnreadable ? t("Couldn't read the tasks kept on this device") : tasksLoading ? t("Loading…") : null;
  if (mine.length === 0) return action ? [{ id: "tasks", action, hint: unread ?? t("Add a task to this note") }] : [];
  // The 日程 page has no filter for one note yet: the row opens the page.
  const entry = unread ? { text: unread } : { text: taskSummary(mine), run: () => nav.setMode("tasks") };
  return [{ id: "tasks", related: { Icon: ListChecks, name: t("Tasks"), entries: [entry] }, action }];
}

/** A count and a nearest date require all the rows, unlike the details and actions. */
function taskSummary(mine: NoteFunctionEnv["tasks"]) {
  // The nearest day it is due: the deadline, else the day to do it.
  const dated = mine.flatMap((task) => { const day = calendarDayOf(task.deadline ?? taskShown(task).when, workspaceTimeZone()); return day ? [{ task, day }] : []; })
    .sort((a, b) => a.day.localeCompare(b.day));
  const count = tn("1 task", "{n} tasks", mine.length);
  return dated[0] ? t("{count}, nearest {due}", { count, due: deadlineLabel(dated[0].day, todayId(), t) }) : count;
}
