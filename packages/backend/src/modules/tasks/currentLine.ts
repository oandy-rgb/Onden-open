// A repeating task written as a line of a note: the line stands for the earliest occurrence of its chain still open, and
// when all are finished, the newest. The answer depends only on the occurrences' states, not on how they got there. This
// file owns that rule; whatever finishes or reopens an occurrence comes here, and nothing else decides where a line points.
//
//   moveLineOn   an occurrence was finished (done, cancelled, missed): its line goes to the current one.
//   takeLineBack an occurrence is open again: its line comes back from whichever later one it is on.
//   settleLines  lines left on a finished occurrence while a later one exists (saved before this rule walked the whole
//                chain, or two devices' changes merged) are moved on, at the note's next save or the scheduler's next run.
//
// Only the pointer (block_nodes.task_id) is written here, never the note's text.

import type { ActorCtx } from "../../types.js";
import { moveTaskLine, recordTaskLineMoved } from "../../services/blockNodes.js";
import { currentOccurrenceAfter, finishedRepeatingLines, linedOccurrenceAfter } from "../../services/tasksStore.js";
import { withEventTransaction } from "../../spine/eventTransaction.js";
import type { TaskStatus } from "@onden/markdown";
import { log } from "../../logger.js";

/** Move the line of finished task `taskId` on to the current occurrence, and return that occurrence (also when the line
 *  was there already, so the caller can put its box in step); null when there is none. In the caller's transaction. */
export async function moveLineOn(workspaceId: string, taskId: string): Promise<{ id: string; status: TaskStatus } | null> {
  const current = await currentOccurrenceAfter(workspaceId, taskId);
  if (current) await moveTaskLine(workspaceId, taskId, current.id);
  return current;
}

/** Task `taskId` is open again: its line comes back from a later occurrence. In the caller's transaction. */
export async function takeLineBack(workspaceId: string, taskId: string): Promise<void> {
  const lined = await linedOccurrenceAfter(workspaceId, taskId);
  if (lined) await moveTaskLine(workspaceId, lined, taskId);
}

/** Move on every line left behind, of one note or everywhere. */
export async function settleLines(of: { workspaceId: string; noteId: string } | "everywhere", actor: ActorCtx): Promise<void> {
  for (const { workspaceId, taskId } of await finishedRepeatingLines(of)) {
    // Asked before a transaction is opened: most such lines are where they belong (the end of their chain).
    if (!await currentOccurrenceAfter(workspaceId, taskId)) continue;
    const settle = () => withEventTransaction(workspaceId, async () => {
      const current = await currentOccurrenceAfter(workspaceId, taskId);
      if (!current || !await moveTaskLine(workspaceId, taskId, current.id)) return;
      await recordTaskLineMoved(workspaceId, taskId, current.id, actor);
    });
    // Inside a save, a failure is the save's; on the scheduler's pass, one bad line does not stop the others.
    if (of !== "everywhere") await settle();
    else await settle().catch((err) => log.error("tasks", `could not move the line of task ${taskId}`, { err }));
  }
}
