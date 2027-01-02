// What a captured line means, read from its words. Everything here is optional
// and never blocks saving: a reading that finds nothing, or that cannot be
// carried out (no such tag, no such note), leaves the words as typed.
//
//   #tag             an existing tag is applied to the note (a #word with no
//                    such tag stays plain text — capture never makes a tag)
//   [[note name      the capture goes under that note (up to ]] or the end of
//                    the line; found with the note search)
//   a day word + words  (明天 交報告, next Friday call Sam) one line that names a
//                    day or a deadline becomes a task, read as in the Tasks quick-add; its
//                    title is the whole sentence, the day is only added to it
//
// Pure: the reference day is a parameter. The I/O (searching, applying,
// saving) belongs to QuickCapture.

import { TASK_TITLE_MAX, scanWikilinks, wikilinkTarget } from "@onden/markdown";
import { parseTaskInput, type ParsedTask } from "@onden/markdown/task-parse";

export type CaptureReading = {
  /** The text, trimmed. */
  text: string;
  /** `#paths` in the text, without the #, once each. */
  tagPaths: string[];
  /** The `[[…` token: what to search for and the exact text to take out when found. */
  link: { name: string; token: string } | null;
  /** Set when the text should be saved as a task instead of a note. */
  task: ParsedTask | null;
  /** The words that kept a dated line from being read whole; it stays a note. */
  unread: string | null;
};

export type CaptureReadOptions = {
  /** The workspace's day and clock (lib/localDate nowDateTimeId, split). */
  today: string;
  nowTime: string;
  locale: string;
  /** The tasks module is on: without it a dated line stays a note. */
  tasksOn: boolean;
};

/** The note a `[[…` names: a closed `[[note]]` (the markdown package's own scan,
 *  so an alias or anchor is read as everywhere else), else a half-typed `[[note`
 *  running to the end of its line, which is how it is typed on a phone. */
function linkIn(text: string): CaptureReading["link"] {
  const closed = scanWikilinks(text)[0];
  if (closed) {
    const name = wikilinkTarget(closed.body);
    return name ? { name, token: text.slice(closed.start, closed.end) } : null;
  }
  const open = text.indexOf("[[");
  if (open === -1) return null;
  const lineEnd = text.indexOf("\n", open);
  const token = lineEnd === -1 ? text.slice(open) : text.slice(open, lineEnd);
  const name = token.slice(2).trim();
  return name && !name.includes("]") ? { name, token } : null;
}

/** A captured line read as a task: the schedule is read from it, and its title stays the whole line, since a day
 *  word is often part of the sentence (「他說後天會到，我不信」). "" when the line is nothing but the schedule. */
export function taskFromLine(line: string, opts: { today: string; nowTime: string; locale: string }): ParsedTask {
  const parsed = parseTaskInput(line, opts);
  return { ...parsed, title: parsed.title ? line : "" };
}

export function readCapture(input: string, { today, nowTime, locale, tasksOn }: CaptureReadOptions): CaptureReading {
  const text = input.trim();
  const link = linkIn(text);
  const parsed = taskFromLine(text, { today, nowTime, locale });
  // One line, and no wish to file it under a note: a task when it names a day or a deadline, unless
  // part of that could not be read (never scheduled from half a sentence). A line too long for a task
  // title stays a note, so no word is cut.
  const oneLine = tasksOn && !link && !text.includes("\n");
  const unread = oneLine ? parsed.doubtful[0]?.text ?? null : null;
  const dated = parsed.when_date !== null || parsed.deadline !== null;
  const task = oneLine && !unread && dated && text.length <= TASK_TITLE_MAX && parsed.title ? parsed : null;
  return { text, tagPaths: [...new Set(parsed.tags)], link, task, unread };
}

/** The text with the `[[…` token taken out (once it has been honoured). */
export function withoutLink(text: string, token: string): string {
  return text.replace(token, "").replace(/[ \t]{2,}/g, " ").replace(/^[ \t]+|[ \t]+$/gm, "").trim();
}

/** The box as dictation last wrote it. `from`–`to` is the part still being
 *  recognised (with the space put before it), which the next result rewrites. */
export type Dictated = { text: string; from: number; to: number };

const spaced = (before: string, after: string) => before && after && !/\s$/.test(before) ? `${before} ${after}` : before + after;

/** Where the unfinished part of `last` is in `box` now, or null if it may have
 *  been touched. The words cannot say: the same ones may stand elsewhere. What
 *  the two texts share at both ends does, and it may read two ways (the same
 *  character typed or erased beside it). After typing alone, one reading that
 *  leaves the part whole is enough: what was typed stays either way. After an
 *  erasure both must. */
function unfinishedIn(box: string, { text, from, to }: Dictated): number | null {
  if (from === to) return null;
  const most = Math.min(text.length, box.length);
  let start = 0;
  while (start < most && text[start] === box[start]) start++;
  let end = 0;
  while (end < most && text[text.length - 1 - end] === box[box.length - 1 - end]) end++;
  const keptAt = (head: number, tail: number) =>
    to <= head ? from : from >= text.length - tail ? from + box.length - text.length : null;
  const at = keptAt(start, Math.min(end, most - start));
  const other = keptAt(Math.min(start, most - end), end);
  const onlyTyped = box.length >= text.length && start + end >= text.length;
  if (onlyTyped) return at ?? other;
  return at === other ? at : null;
}

/** The box after a speech result. `finals` (sentences finished since the last
 *  one) and `interim` take the place of the unfinished part; whatever else is
 *  in the box, typed meanwhile or earlier, stays. An unfinished part the person
 *  changed is theirs: the new words then go at the end. */
export function dictate(box: string, last: Dictated, finals: string, interim: string): Dictated {
  const at = unfinishedIn(box, last);
  const head = at === null ? box : box.slice(0, at);
  const tail = at === null ? "" : box.slice(at + last.to - last.from);
  const settled = spaced(head, finals);
  const whole = spaced(settled, interim);
  return { text: whole + tail, from: settled.length, to: whole.length };
}
