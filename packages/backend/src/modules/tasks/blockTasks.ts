// Task lines (docs/architecture/block-nodes.md, B4): a task list item whose
// own `{…}` carries the reserved #task tag —
//
//   - [ ] 寫下三個想培養的習慣 {task}
//
// — is a task. The line is a block node; its task is an ordinary task node
// (a hidden child of the note: the tasks tag + _task_status), linked by
// block_nodes.task_id, so Tasks, due dates, recurrence, reminders and sync
// treat it like any other task. The TASK is the truth of its status, title and
// time (docs/architecture/proposals/own-node-transport-2026-11-22.md §2.14, 甲):
// a note's text is one unit, so the line a save carries along unchanged may be
// an old copy (another node reopened the task; this node then saved another
// paragraph). So a save writes to the task only what it changed IN the line —
// against the line as the stored body had it before the save (TaskLine.was) —
// and every reader shows the task's box (services/taskLineDisplay.ts). On every
// save of the note (blockNodes.syncBlockNodes calls it):
//
//   - a new task line makes its task (open, or done when already ticked);
//   - ticking the box completes the task (a recurring one mints its next
//     occurrence, as completing it in Tasks does); unticking reopens it;
//   - the line's text is the task's title; a time at its start (`15:00–16:00`)
//     is the task's time and end, not part of the title. On a task planned
//     more than once it changes the next time and then comes off the line (@onden/markdown taskSpanEdit);
//   - a line the save did not change writes nothing (its box, title and time
//     stay the task's, whatever the copy in the text says);
//   - removing `{task}` or the line trashes the task; putting it back
//     restores it, due date and all (block nodes keep their data, 已決定 1) — a line put back with no time at its start
//     clears the task's time, unless it is planned more than once or repeats (the next one's line may never have had it);
//   - two devices each made a task for one new line (two anchors at one
//     paragraph; the text shows one row): the other row's task (its twin) is
//     read as one with the kept task, each field the later write of the two
//     (services/tasksStore.ts; the owner's (a), 2026-11-22). The save
//     that ends the two heads writes the pair down on the twin task as it puts
//     it in the trash (`TWIN_OF_KEY`).
//
// The other way — a status changed in Tasks ticks the box — is lines.ts.

import { TWIN_OF_KEY, presentNoteIdSql } from "../../spine/taskIdentity.js";
import { q } from "../../db.js";
import type { ActorCtx } from "../../types.js";
import { createTaskNode, taskRowById } from "../../services/tasksStore.js";
import { updateTask, type TaskPatch } from "./update.js";
import { settleLines } from "./currentLine.js";
import { taskLineChanged } from "../../services/taskLineHook.js";
import { trashNode, undeleteNode } from "../../services/nodeTrash.js";
import type { TaskLine } from "../../services/taskSeam.js";
import { madeUuid } from "../../services/madeIds.js";
import { recordAttributeChange } from "../../services/attributeChange.js";

import { TASK_TITLE_MAX, cutToUnits, parseLineTime } from "@onden/markdown";
import { awaitsItsDay } from "./lineBox.js";
import { namingNotesFollow } from "../../services/spaces.js";
import { localDayId } from "../../localDay.js";

// A standalone task being placed into a note (placement.ts) is written into the
// note as a new task line; the line's save must link THAT task rather than make
// a new one. placeTask names the line (note + `^id`) before the note is saved,
// inside the same transaction, and releases the name after.
const adopting = new Map<string, string>();

/** For the note's next save: the line `^ref` of `noteId` belongs to task
 *  `taskId`. Returns the release; call it once the note is saved. */
export function adoptTaskForLine(noteId: string, ref: string, taskId: string): () => void {
  const key = `${noteId}:${ref}`;
  adopting.set(key, taskId);
  return () => { adopting.delete(key); };
}

/** Bring the note's line-made tasks in step with its task lines. Call in the
 *  note's write transaction, after its block nodes are synced. */
export async function syncBlockTasks(opts: {
  workspaceId: string; noteId: string; actor: ActorCtx; lines: TaskLine[]; twins: ReadonlyMap<string, string>;
}): Promise<void> {
  const { workspaceId, noteId, actor, lines, twins } = opts;
  // A line left on a finished occurrence moves on first, so what this save changes in it reaches the current one.
  await settleLines({ workspaceId, noteId }, actor);
  const linked = new Map((await q<{ id: string; task_id: string; deleted: boolean; detached: boolean; note_title?: string; note_slug?: string }>(
    `SELECT b.id::text, b.task_id::text, t.deleted_at IS NOT NULL AS deleted, ${presentNoteIdSql("b.detached_note_id")} IS NOT NULL AS detached, n.title AS note_title, n.slug AS note_slug
       FROM block_nodes b JOIN content_nodes t ON t.id = b.task_id JOIN content_nodes n ON n.id = b.note_id
      WHERE b.workspace_id = $1 AND b.note_id = $2`, [workspaceId, noteId],
  )).rows.map((row) => [row.id, row]));
  if (!lines.length && !linked.size) return;
  const today = localDayId();

  const current = new Set<string>();
  for (const line of lines) {
    current.add(line.blockId);
    // The text may start with the time it happens: `15:00–16:00 跟組員討論`.
    const { time, until, rest } = parseLineTime(line.title.trim());
    const title = cutToUnits(rest.trim(), TASK_TITLE_MAX) || "…";
    let link = linked.get(line.blockId);
    const adopted = link ? undefined : adopting.get(`${noteId}:${line.ref}`);
    if (adopted) {
      await q("UPDATE block_nodes SET task_id = $2 WHERE id = $1", [line.blockId, adopted]);
      link = { id: line.blockId, task_id: adopted, deleted: false, detached: false };
    }
    if (!link) {
      const taskId = madeUuid();
      await createTaskNode({ followNamingNotes: namingNotesFollow, workspaceId, actor, hostId: noteId, id: taskId, title, time, until, uiContext: "block.task.create" });
      await q("UPDATE block_nodes SET task_id = $2 WHERE id = $1", [line.blockId, taskId]);
      if (line.checked) await updateTask(actor, taskId, { status: "done" }, { fromLine: true });
      continue;
    }
    if (link.deleted) await undeleteNode(actor, workspaceId, link.task_id);
    const task = await taskRowById(workspaceId, link.task_id);
    if (!task) continue;
    // What this save changed in the line. A line just linked (adopted), brought back with its task, or whose former text holds no task line is all new.
    const fresh = adopted || link.deleted || !line.was;
    const textChanged = fresh || line.was!.title !== line.title;
    const boxChanged = fresh || line.was!.checked !== line.checked;
    const patch: TaskPatch = {};
    if (textChanged && task.title !== title) patch.title = title;
    // Only a time this save changed at the start of the line changes the task's. A line can lack the time its task has (the
    // next of a repeat that was planned more than once), so a line with no time says so only when this save took the time
    // off it, or when it is put back without one and its task does not repeat: then the time had been on the line. A task
    // planned more than once has no time on its line, and the time coming off it (as its list starts, or below) changes
    // nothing either.
    // A line put back is new: `was` is only the words of the last save, which may have changed while its tag was off.
    const before = fresh ? null : parseLineTime(line.was!.title.trim());
    const changed = !before || before.time !== time || before.until !== until;
    const hadItsTime = before !== null || (link.deleted && !task.recur);
    const typed = changed && (time !== null || (hadItsTime && !task.times));
    // A list is told what was typed even when the stored fields already spell it: they can spell a time that has passed.
    if (textChanged && typed && (task.times || task.time !== time)) patch.time = time;
    if (textChanged && typed && (task.times || task.until !== until)) patch.until = until;
    if (boxChanged && line.checked && task.status !== "done" && task.status !== "cancelled") {
      if (!awaitsItsDay({ title: link.note_title, slug: link.note_slug }, task, today)) patch.status = "done";
      else await taskLineChanged({ workspaceId, taskId: link.task_id, actor, status: task.status }); // the tick is taken back out of the text
    }
    if (boxChanged && !line.checked && task.status === "done") patch.status = "todo";
    const apply = async (change: TaskPatch) => {
      if (Object.keys(change).length) await updateTask(actor, link.task_id, change, { fromLine: true });
    };
    const { status, ...written } = patch;
    const stated = status ? { status } : {};
    if (!task.times) {
      await apply(written);
      await apply(stated);
    } else {
      // A task planned more than once has no time on its line: one written there comes off, so the line never holds an
      // old copy to be read again when it is put back. The status goes between: after the line is cleared, as finishing
      // moves the line on; before the time, which is then the ticked occurrence's own and not what the next is made from.
      const { time: start, until: end, ...words } = written;
      await apply(words);
      if (textChanged && typed && time !== null) await taskLineChanged({ workspaceId, taskId: link.task_id, actor, time: { time: null, until: null } });
      await apply(stated);
      await apply({ ...(start !== undefined ? { time: start } : {}), ...(end !== undefined ? { until: end } : {}) });
    }
  }
  // A line that is no longer a task line (tag or line removed): its task
  // goes to the trash with its data, and comes back with the line. A paragraph standing alone as a
  // note (detached_note_id) has no line here on purpose: its task stays, due date and all.
  for (const [blockId, link] of linked) {
    if (current.has(blockId) || link.deleted || link.detached) continue;
    // a twin row (blockNodes.ts): the pair, written down with the trash, in the same write
    const kept = linked.get(twins.get(blockId) ?? "")?.task_id;
    if (kept && kept !== link.task_id) {
      await recordAttributeChange({
        workspaceId, nodeId: link.task_id, key: TWIN_OF_KEY, actor, next: { value: kept }, rule: "always",
        authority: { kind: "node", nodeId: link.task_id, op: "set_attribute" }, uiContext: "block.task.twin",
      });
    }
    await trashNode(actor, workspaceId, link.task_id, { uiContext: "block.task.removed" });
  }
}
