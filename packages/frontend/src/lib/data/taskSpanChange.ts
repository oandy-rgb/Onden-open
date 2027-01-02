// A change to the times of a task planned more than once, with the row it makes, so the screen and the queue show it
// before the server answers. Loaded by taskWriter when such a task is first changed: not part of the first download.

import { editTaskSpans } from "@onden/markdown/task-spans-edit";
import type { NodeTask } from "../api";
import type { TaskFieldEdits } from "../pendingTaskProjection";
import { deviceSpanNow } from "../taskShown";

export function withShownSpans(changes: TaskFieldEdits, previous: NodeTask | undefined): TaskFieldEdits {
  const { times, when_date: when, time, until } = changes;
  const made = editTaskSpans(
    { when: previous?.when_date ?? previous?.due_date ?? null, time: previous?.time ?? null, until: previous?.until ?? null, times: previous?.times, remindAt: previous?.remind_at },
    { times, when, time, until }, deviceSpanNow(),
  );
  // One more than the list holds: nothing to show, the server refuses it (task_times_full) and the write says why.
  if (made.full) return changes;
  const remind = changes.remind_at === undefined ? { remind_at: made.remindAt } : {};
  return { ...changes, shown: { when_date: made.when, due_date: made.when, time: made.time, until: made.until, times: made.times, ...remind } };
}
