// Which value a task shows while the person's own edit of it still waits to be sent: theirs, on top of whatever the
// server copy holds. One rule for every copy the page reads: the local database hands its rows out with the edits
// queued at that instant, lib/localDb lays them on before anyone gets the answer, and the first paint of a download
// does the same before the database has answered (data/bootPaint). Screens read the result and never overlay the queue.
// The local-DB worker must not load this module (types only): the reminder rule would put it over its bundle budget.
import type { TaskSpanEdit } from "@onden/markdown/task-spans";
import { reminderAfterMove } from "@onden/markdown/contract";
import type { NodeTask } from "./api";
import { targetIds, type TargetedWrite } from "./pendingWriteTargets";

/** The fields of a task a write may carry, under the names the server takes
 *  (docs/architecture/tasks-module.md). `null` clears one; a cleared flag is
 *  off. `due_date` is the older name of `when_date`. */
export type TaskFieldEdits = Partial<Pick<NodeTask, "title" | "status" | "due_date" | "when_date" | "deadline" | "recur" | "remind_at" | "time" | "until">> & {
  /** Its several times: the list as this device had it and as it left it (@onden/markdown taskSpans). */
  times?: TaskSpanEdit["times"];
  /** For a task planned more than once: what this change makes of its row, worked out as it was written (taskWriter).
   *  Local only, as `line_box`: the server makes its own. */
  shown?: Partial<Pick<NodeTask, "when_date" | "due_date" | "time" | "until" | "times" | "remind_at">>;
  evening?: boolean | null;
  someday?: boolean | null;
  recur_mode?: NodeTask["recur_mode"] | null;
  line_box?: boolean;
};

/** A patch as the task row holds it: the day under both its column names
 *  (the mirror keeps `due_date` beside `when_date`), "later" as someday,
 *  a cleared flag as off. What the server will answer for these changes. */
export function taskRowChanges(changes: TaskFieldEdits, previous: Pick<NodeTask, "when_date" | "due_date" | "time" | "until" | "times" | "remind_at"> | undefined,
  dayStartHour: number): Partial<NodeTask> {
  // `line_box` in a queued body says where the tick was pressed (lib/embedTasks.ts); it is no field of the task.
  const { when_date: when, status, evening, someday, recur_mode: mode, line_box: _, times, shown, ...rest } = changes;
  const next: Partial<NodeTask> = { ...rest };
  if (mode !== undefined) next.recur_mode = mode === "after" ? "after" : "fixed";
  if (when !== undefined) { next.when_date = when; next.due_date = when; }
  if (status !== undefined) next.status = status === "later" ? "todo" : status;
  if (evening !== undefined) next.evening = evening === true;
  if (someday !== undefined || status === "later") next.someday = someday === true || status === "later";
  // A task planned more than once is read from its list, so its day and time are only what the writer worked out.
  if (times || previous?.times) {
    delete next.time;
    delete next.until;
    delete next.when_date;
    delete next.due_date;
    return { ...next, ...shown };
  }
  // A wall-clock reminder goes with its task's day and time (the server applies the same rule, @onden/markdown reminderAfterMove).
  if (previous && changes.remind_at === undefined && (when !== undefined || changes.time !== undefined)) {
    const before = { when: previous.when_date ?? previous.due_date ?? null, time: previous.time ?? null };
    const moved = reminderAfterMove(previous.remind_at ?? null, before, {
      when: when !== undefined ? when : before.when, time: changes.time !== undefined ? changes.time : before.time,
    }, dayStartHour);
    if (moved !== (previous.remind_at ?? null)) next.remind_at = moved;
  }
  return next;
}

function fieldsOf(body: string | null): TaskFieldEdits | null {
  if (!body) return null;
  try {
    const fields: unknown = JSON.parse(body);
    return fields && typeof fields === "object" && !Array.isArray(fields) ? fields as TaskFieldEdits : null;
  } catch { return null; } // Invalid input stays queued for the server to classify.
}

/** `tasks` with the queued edits of this device laid over them, in replay order (`writes`: the active queue). Only the
 *  fields the person changed, only on rows that are there: a correction another tab saved to other fields stays, and a
 *  row that was removed or revoked is not brought back. Applying it twice changes nothing more. With no task edit
 *  queued, `tasks` itself is returned. */
export function projectPendingTaskEdits(tasks: NodeTask[], writes: (TargetedWrite & { body: string | null })[], dayStartHour: number): NodeTask[] {
  let byId: Map<string, NodeTask> | undefined;
  for (const write of writes) {
    if (write.method !== "PATCH") continue;
    const patch = fieldsOf(write.body);
    if (!patch) continue;
    for (const id of targetIds(write, "task")) {
      byId ??= new Map(tasks.map(task => [task.id, task]));
      const row = byId.get(id);
      if (row) byId.set(id, { ...row, ...taskRowChanges(patch, row, dayStartHour) });
    }
  }
  return byId ? [...byId.values()] : tasks;
}

/** What the local database sends beside task rows: the queue as read at the same instant, in replay order. */
export type QueuedTaskEdits = { writes: (TargetedWrite & { body: string | null })[]; dayStartHour?: number | null };

/** A database answer as the page gets it: its task rows with the queued edits on them. */
export function withQueuedTaskEdits<T extends { tasks: NodeTask[] }>(answer: T & { queued?: QueuedTaskEdits }): T {
  const { queued, ...rest } = answer;
  const plain = rest as unknown as T;
  return queued ? { ...plain, tasks: projectPendingTaskEdits(plain.tasks, queued.writes, queued.dayStartHour ?? 0) } : plain;
}
