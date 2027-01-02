// What a delete would take with it from the journals: deleting a note deletes everything under it, the tasks of
// its lines included, so lib/data/nodeActions asks first when some of them are still ahead. It says which journal
// pages go; this file is loaded only for such a delete (lib/offlineWarmup keeps it for offline).
//
// Looked at: the task rows this device holds. A line typed offline has no row until it reaches the server.

import { dayNoteDate, taskBucket } from "@onden/markdown";
import type { ContentNode } from "./api";
import { taskShown } from "./taskShown";
import { subtreeIdsOf } from "./treeWalk";
import { displayTitle } from "./noteLabel";
import { t, tn } from "./i18n";
// Types only from lib/tasks: a value import of it here grows the boot JS past its budget (check-boot-bundle).
import type { TaskRow } from "./tasks";

/** How many task names the question spells out. */
const NAMED = 5;

/** The open tasks of `journals` (and of the pages under them) which are still ahead: to be done or due today or
 *  later, repeating, or with no day at all on the page of a day still to come. `today` is the workspace's day. */
function journalTasksAhead(journals: readonly ContentNode[], nodes: readonly ContentNode[], tasks: readonly TaskRow[], today: string): TaskRow[] {
  const inJournals = new Set<string>();
  const inDaysToCome = new Set<string>();
  for (const journal of journals) {
    const toCome = dayNoteDate(journal)! > today;
    for (const id of subtreeIdsOf(nodes, journal.id)) {
      inJournals.add(id);
      if (toCome) inDaysToCome.add(id);
    }
  }
  const ahead = (day: string | null | undefined, someday = false) => {
    const bucket = taskBucket({ status: "todo", when: day, someday }, today);
    return bucket === "today" || bucket === "upcoming" || bucket === "scheduled";
  };
  // Done or cancelled, by the calendar rule itself.
  const closed = (status: TaskRow["status"]) => taskBucket({ status, when: null }, today) === "done";
  return tasks.filter((task) => {
    if (!task.node_id || !inJournals.has(task.node_id) || closed(task.status)) return false;
    const when = taskShown(task).when;
    const undated = !when && !task.deadline && !task.someday;
    return ahead(when, task.someday) || ahead(task.deadline) || !!task.recur || (undated && inDaysToCome.has(task.node_id));
  });
}

/** What to ask before deleting these journal pages, and the word on the button that goes ahead. Null: nothing to ask. */
export function journalDeleteQuestion(journals: readonly ContentNode[], nodes: readonly ContentNode[], tasks: readonly TaskRow[], today: string): { message: string; confirmLabel: string } | null {
  const ahead = journalTasksAhead(journals, nodes, tasks, today);
  if (ahead.length === 0) return null;
  const names = ahead.filter((_, index) => index < NAMED).map((task) => t("“{title}”", { title: displayTitle(task.title) })).join(t(", "));
  return {
    message: tn(
      "The journal being deleted still has {n} task ahead: {names}. Deleting it deletes the task too.",
      "The journal being deleted still has {n} tasks ahead: {names}. Deleting it deletes them too.",
      ahead.length, { names: ahead.length > NAMED ? `${names}…` : names },
    ),
    confirmLabel: t("Delete anyway"),
  };
}
