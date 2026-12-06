// The checkbox a `{task}` line needs (docs/agents/decisions-ui.md 「永遠是成品：勾選框」): the server reads a
// task's done/open from the box, so a line that gets the task tag gets a box in the same edit. One rule for the
// editor (tag applied, typed `}`) and the server (a task ticked or timed in Tasks whose line has none yet).
//
//   text {task}        → - [ ] text {task}
//   a                  → - [ ] a {task}
//   b                    - [ ] b {task}          one task per line: a paragraph's tag counts only on its LAST line,
//   c {task}             - [ ] c {task}          so a tag written once for the whole paragraph is written on each line
//   a                  → - [ ] a {task}         a last line that is only the tag: the lines above take it, it goes
//   {task}
//   - text / 1. text   → - [ ] text / 1. [ ] text   (indent stays)
//   heading, quote → `{ refused }` (the person is told why; no tag is written for it)
//   table, code, a line that already has a box → null (nothing to do)
//
// A multi-line paragraph's `{a, b}` is meant for the whole paragraph, so every line gets the same `{a, b}`.

import { blockTagSlot } from "./blocks.js";

const MARKER = /^(?:[-*+]|\d{1,9}[.)])[ \t]+/;
const hasBox = (text: string): boolean => ["[ ]", "[x]", "[X]"].some((box) => text.startsWith(box));

/** Replace `[from, to)` of the text with `insert`. Changes of one edit never overlap and are listed in order. */
type TextChange = { from: number; to: number; insert: string };

/** What gives the block a box: `changes` apply together as one edit and `markdown` is the text with them applied;
 *  `tasks` is how many lines become a task by it (more than one for a paragraph of several lines). */
type TaskBoxEdit = { changes: TextChange[]; tasks: number; markdown: string };

function edited(markdown: string, changes: TextChange[], tasks: number): TaskBoxEdit {
  let out = "";
  let at = 0;
  for (const change of changes) {
    out += markdown.slice(at, change.from) + change.insert;
    at = change.to;
  }
  return { changes, tasks, markdown: out + markdown.slice(at) };
}

/** What making the block holding `offset` a task takes: the edit that gives it its box(es); `{ refused }` when the
 *  block is a heading or a quote, which have no line a box can sit on; null when there is nothing to do (no block, a
 *  table, code, a paragraph with no `{…}` to copy, a box already there). The first change of an edit is the first
 *  line's box, so its place is known without reading the rest. */
export function taskBoxEdit(markdown: string, offset: number): TaskBoxEdit | { refused: "heading" | "quote" } | null {
  const slot = blockTagSlot(markdown, offset);
  if (!slot) return null;
  if (slot.kind === "heading" || slot.kind === "quote") return { refused: slot.kind };
  if (slot.kind === "listItem") {
    const rest = markdown.slice(slot.start);
    const marker = MARKER.exec(rest);
    if (!marker || hasBox(rest.slice(marker[0].length))) return null;
    const at = slot.start + marker[0].length;
    return edited(markdown, [{ from: at, to: at, insert: "[ ] " }], 1);
  }
  if (slot.kind !== "paragraph") return null;
  const lineStart = markdown.lastIndexOf("\n", slot.start - 1) + 1;
  const indent = markdown.slice(lineStart, slot.start);
  if (indent.trim() !== "") return null; // a paragraph inside a quote or list item: its marks are not ours to repeat
  const end = slot.start + markdown.slice(slot.start, slot.end).trimEnd().length;
  const text = markdown.slice(slot.start, end);
  if (!text.includes("\n")) return edited(markdown, [{ from: slot.start, to: slot.start, insert: "- [ ] " }], 1);

  // Several lines: the `{…}` is on the last one.
  if (!slot.braces) return null;
  const tagText = markdown.slice(slot.braces.from, slot.braces.to);
  const lines: { from: number; to: number }[] = [];
  for (let from = slot.start; from <= end;) {
    const nl = markdown.indexOf("\n", from);
    const to = nl === -1 || nl > end ? end : nl;
    lines.push({ from, to });
    from = to + 1;
  }
  const changes: TextChange[] = [];
  let tasks = 0;
  const last = lines[lines.length - 1];
  // `{task}` alone on the last line (Enter, then the tag): it is the paragraph's tag, so the lines above take it and
  // the tag line itself goes, together with the line break before it.
  const tagLineOnly = lines.length > 1 && markdown.slice(last.from, slot.braces.from).trim() === "";
  const tasked = tagLineOnly ? lines.slice(0, -1) : lines;
  tasked.forEach((line, i) => {
    const raw = markdown.slice(line.from, line.to);
    const content = raw.trim();
    if (content === "") return;
    const eol = raw.endsWith("\r") ? 1 : 0; // a \r\n file keeps its line ends
    const lead = raw.length - raw.trimStart().length;
    // A line already written as `[ ] …` needs only the list mark, not a second box.
    const box = `${i === 0 ? "" : indent}- ${hasBox(content) ? "" : "[ ] "}`;
    tasks++;
    if (!tagLineOnly && i === lines.length - 1) {
      changes.push({ from: line.from, to: line.from + lead, insert: box });
    } else {
      // The line's words, then the same tag; the trailing blanks and a hard break's `\` are not kept.
      const words = content.replace(/\\$/, "").trimEnd();
      changes.push({ from: line.from, to: line.to - eol, insert: `${box}${words} ${tagText}` });
    }
  });
  if (tagLineOnly) {
    const before = tasked[tasked.length - 1];
    const eol = markdown.slice(before.from, before.to).endsWith("\r") ? 1 : 0;
    changes.push({ from: before.to - eol, to: last.to, insert: "" });
    return tasks > 0 ? edited(markdown, changes, tasks) : null;
  }
  return tasks > 1 ? edited(markdown, changes, tasks) : null;
}
