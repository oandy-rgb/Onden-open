// Where an insert's text goes in a note's body. An insert that finished after the editor left its note has no caret
// in that note any more, so each edit here says for itself where the text goes. Pure text in, text out.
import { setTaskLine, taskAtLine, type TaskLine } from "./taskLines";

// Checkbox → task works on the items the renderer draws as boxes
// (lib/taskLines.ts): any list marker, inside quotes, never in a code block.
// A ticked box counts as already promoted, and an empty one has no title.

/** The unticked, non-empty task item on 0-based line `line`, if any. */
export function unconvertedTaskAt(markdown: string, line: number): TaskLine | null {
  const task = taskAtLine(markdown, line);
  return task && !task.checked && task.text ? task : null;
}

/** Add `text` as its own block at the end of `body`. */
export function appendBlock(body: string, text: string): string {
  return body.trim() ? `${body.trimEnd()}\n\n${text}` : text;
}

/** Tick the box on 0-based line `line` if it is still the unticked item
 *  `label`; otherwise leave `body` alone rather than guess. */
export function tickTaskAt(body: string, line: number, label: string): string {
  const task = unconvertedTaskAt(body, line);
  return task?.text === label ? setTaskLine(body, task, true) : body;
}
