// What a note's task lines show when the note is READ: the box of each line linked to a task (`- [ ] milk {task}`, block_nodes.task_id) is
// its task's status (docs/architecture/proposals/own-node-transport-2026-11-22.md §2.14, 甲: the task is the truth). A note's text is one unit,
// so two nodes merging it may keep an old box while the task, its own unit, has the newer status; every reader that turns the text into what a
// person sees (the export, the website, an AI's read; the editor does the same from its own copy of the tasks: frontend lib/editorCheckboxes.ts)
// reads it through here. Read-time only: the stored text is never rewritten here. Only the box: the text keeps its length, so every offset
// measured on it (anchors, the site's paragraph marks, a deck's page ranges) stays true.
//
// Two steps, in this order, each in one place: first the text the note SHOWS (services/shownBody.ts: shownMarkdownSql / shownBodiesOf /
// shownBlocksOf; while its body holds two heads, their merge), then the boxes, here. The lines are found on that same text, by the anchors
// measured on it (shownBlocksOf), so a task line only the other head has gets its box too (docs/decisions/sync-merge-is-join.md point 4).
//
//   const md = await taskLinesShown(workspaceId, noteId, row.markdown);   // row.markdown: `${SHOWN_MARKDOWN_OF_N} AS markdown`
//
// Lines stay as written when the tasks module is off here (a box is then plain Markdown and ticks on its own), for a task in the trash, and for
// a cancelled task (cancelling never moves the box: modules/tasks/lines.ts).
import { parseBlocks } from "@onden/markdown";
import { taskStatusBox, withTaskBoxes } from "@onden/markdown/contract";
import { deriveChangeSet } from "./blockAnchors/index.js";
import { shownBlocksOf } from "./shownBody.js";
import { taskSeam } from "./taskSeam.js";
import { noteTaskLineStatuses } from "./tasksStore.js";

/** `markdown` (the text note `noteId` shows, or an unsaved copy of it: the anchors are carried over the difference) with each task line's
 *  box showing its task's status. In the caller's transaction when there is one. */
export async function taskLinesShown(workspaceId: string, noteId: string, markdown: string): Promise<string> {
  if (!markdown.includes("[")) return markdown;
  const seam = taskSeam();
  if (!seam || !(await seam.linesAreTasks(workspaceId))) return markdown;
  const statusOf = await noteTaskLineStatuses(workspaceId, noteId);
  if (statusOf.size === 0) return markdown;
  const view = await shownBlocksOf(workspaceId, noteId);
  if (!view) return markdown;
  const anchors = view.anchors.filter((a) => statusOf.has(a.id));
  if (anchors.length === 0) return markdown;
  // The anchors were measured on the text the note shows; an unsaved copy (the export of what the editor shows) has them carried over the difference.
  const changes = view.markdown === markdown ? null : deriveChangeSet(view.markdown, markdown);
  const at = anchors.map((a) => ({ id: a.id, from: changes ? changes.mapPos(a.from, 1) : a.from }));
  const boxes = parseBlocks(markdown, at).flatMap((b) => {
    const checked = b.ref && b.checkbox ? taskStatusBox(statusOf.get(b.ref)) : null;
    return checked === null ? [] : [{ at: b.checkbox!.at, checked }];
  });
  return withTaskBoxes(markdown, boxes);
}
