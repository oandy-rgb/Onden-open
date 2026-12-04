// What a task line's box shows in the app (docs/architecture/proposals/own-node-transport-2026-11-22.md §2.14, 甲: the task is
// the truth): a line of a note linked to a task (`- [ ] milk {task}`, its anchor is the task row's `block_ref`) shows its TASK's
// status, not the character in the text — two devices merging the text may keep an old box while the task, its own unit, has the
// newer one. Every surface that draws a note's boxes reads it from here, from the same task rows (lib/taskRefs): the editor
// (lib/editorCheckboxes.ts), the preview and a board card (components/MarkdownRenderer.tsx). The server's exports and the site do
// the same from its tables (backend services/taskLineDisplay.ts); the status → box rule is @onden/markdown taskStatusBox.
//
//   const tasks = lineTasksOf(useTaskRefs(), noteId);
//   const { markdown, taskIds } = taskBoxesShown(text, anchorSpansOf(noteId, text), tasks);
//   // draw `markdown`; the Nth drawn box (document order, lib/taskLines) is task taskIds[N]'s, or the text's when null
//
// Read-time only: the text is never rewritten here, and only the box character changes (the length stays, so every offset stays true).
import { taskStatusBox, withTaskBoxes } from "@onden/markdown/contract";
import { taskLines } from "./taskLines";
import type { TaskRef } from "./taskRefs";

/** The task of each task line of one note, by the id of the line's anchor (a task row's `block_ref`). Empty: every box is its text's. */
export type LineTasks = ReadonlyMap<string, { taskId: string; status: string }>;
export const NO_LINE_TASKS: LineTasks = new Map();

/** The tasks that are lines of note `noteId`, by their line's anchor. */
export function lineTasksOf(tasks: readonly TaskRef[], noteId: string | null | undefined): LineTasks {
  if (!noteId) return NO_LINE_TASKS;
  const out = new Map<string, { taskId: string; status: string }>();
  for (const t of tasks) if (t.task.hostId === noteId && t.task.blockRef) out.set(t.task.blockRef, { taskId: t.id, status: t.task.status });
  return out.size === 0 ? NO_LINE_TASKS : out;
}

/** The task whose line is `lineFrom`..`lineTo` (an anchor of `tasks` starts on it), with the box it shows; null when the line is no
 *  known task's, or its task shows the written box (cancelled). */
export function taskOfLine(
  anchors: Iterable<{ id: string; from: number }>, tasks: LineTasks, lineFrom: number, lineTo: number,
): { taskId: string; checked: boolean } | null {
  if (tasks.size === 0) return null;
  for (const a of anchors) {
    const task = tasks.get(a.id);
    if (!task || a.from < lineFrom || a.from > lineTo) continue;
    const checked = taskStatusBox(task.status);
    return checked === null ? null : { taskId: task.taskId, checked };
  }
  return null;
}

/** `markdown` with each task line's box showing its task, and the task of each drawn box (document order, as lib/taskLines counts
 *  them; null: the box is the text's). Same length as `markdown`. */
export function taskBoxesShown(
  markdown: string, anchors: ReadonlyArray<{ id: string; from: number }> | undefined, tasks: LineTasks,
): { markdown: string; taskIds: ReadonlyArray<string | null> } {
  if (tasks.size === 0 || !anchors || anchors.length === 0 || !markdown.includes("[")) return { markdown, taskIds: [] };
  const boxes: Array<{ at: number; checked: boolean }> = [];
  const taskIds = taskLines(markdown).map((line) => {
    const from = markdown.lastIndexOf("\n", line.markOffset) + 1;
    const end = markdown.indexOf("\n", line.markOffset);
    const task = taskOfLine(anchors, tasks, from, end === -1 ? markdown.length : end);
    if (!task) return null;
    boxes.push({ at: line.markOffset, checked: task.checked });
    return task.taskId;
  });
  return { markdown: boxes.length === 0 ? markdown : withTaskBoxes(markdown, boxes), taskIds };
}
