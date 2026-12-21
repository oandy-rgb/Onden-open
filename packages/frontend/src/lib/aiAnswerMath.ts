// The `$$` blocks of an AI's answer, tidied before the answer is drawn in the AI panel (AiAnswer).
// A model writes a display formula as
//
//   $$\begin{aligned}
//   a &= b
//   \end{aligned}$$
//
// with the formula on the fence's own line. remark-math (micromark-extension-math) wants each `$$` fence on a line of
// its own: the text after an opening `$$` is the block's "meta" (dropped, so `\begin{aligned}` vanishes), and a line
// that holds more than `$$` never closes the block, so it runs to the end of the answer and KaTeX paints all of that
// — the Chinese text, `**bold**` and later formulas — as one red error.
//
// Only the drawing of an AI's answer goes through this; the text that is copied, or put into a note, stays as the AI wrote it.
// The line reading is the one of fences.ts in @onden/markdown (`math: true`) — a `$$` run of up to three spaces' indent opens
// a block, a run at least as long closes it — but it reads only fences alone on their line, which is exactly what is broken
// here, so the `$$` reading below is its own (fences.ts points back here; change them together). The lines it adds carry the
// opening line's prefix (the indent of a list item's content, the `>` of a quote), so a formula inside a list item or a
// quote stays inside it.

import { drawnWikilinks, fenceScanner } from "@onden/markdown";

// `>` marks (a quote, or a quote inside a list item), then the indent after them, a list bullet or number when the
// formula is the item's first line, then the `$$` run and what follows it.
const OPENING = /^((?: *>(?: |(?=>))?)*)( *)((?:[-+*]|\d{1,9}[.)]) +)?(\${2,})(.*)$/;
const QUOTE_MARKS = /^(?: *>(?: |(?=>))?)*/;
// A run of `$` not escaped with a backslash.
const DOLLAR_RUN = /(?<!\\)\${2,}/g;
const LIST_ITEM = /^( *)([-+*]|\d{1,9}[.)])( +)(?=\S)/;
const ONLY_MARKS = /^[ >]*$/;
// What starts a block of its own (so ends the paragraph of a list item whose text it is less indented than).
const STARTS_BLOCK = /^ {0,3}(?:>|#+(?: |$)|`{3}|~{3}|\$\$|(?:[-+*]|\d{1,9}[.)])(?: |$))/;
// What is TeX and not words, behind a `$$`.
const TEX = /[\\&=^_{}]/;
const indentOf = (line: string) => line.replace(/^[ \t]*/, (lead) => " ".repeat(lead.replace(/\t/g, "    ").length)).length - line.trimStart().length;

/** An answer longer than this is drawn as written: the tidying is checked by reading the answer twice more, and that reading
 *  is not linear in the text. */
export const ANSWER_TIDY_MAX_CHARS = 12_000;

// A link put after the answer is still a link when the text before it ends all its `$$` blocks.
const MARK = "ONDEN-AFTER-THE-ANSWER";
const endsItsBlocks = (text: string) => drawnWikilinks(`${text}\n\n[[${MARK}]]`).some((link) => link.body === MARK);

/** `markdown` as it is drawn in the AI panel: every `$$` fence of a display formula on a line of its own (the formula of
 *  an opening line moves to the next line, a closing fence behind formula text, or in front of prose, is split off it),
 *  and a block that is never closed ends at its next blank line, so one bad formula does not swallow the rest of the answer.
 *  A block already well formed, a one-line `$$a=b$$`, code (fenced or inline) and a single `$` come back as they were.
 *
 *  The answer comes back as written when
 *  - it is longer than `ANSWER_TIDY_MAX_CHARS`;
 *  - as written it ends all its `$$` blocks and tidied it does not (read by the parser the panel draws with): the whole answer is checked;
 *  - a block is still being written: never closed, and no blank line after it (an answer that streams in). That block alone stays
 *    as written, the blocks before it are tidied. The end of the text is no blank line: `$$\begin{aligned}` and a line end, or only
 *    the indent and `>` of the next line, is a block that has just started, and so are blank lines only at the end of the answer:
 *    until text follows them the block reads as written, which is never redder than closing it early.
 *  `shortcut: false` reads every unclosed block to the end of the answer instead of using what an earlier one found (the same result,
 *  slower; the tests compare the two).
 *  Running it again on its own result changes nothing, in the cases tested (aiAnswerMath.test.ts, the property test). */
export function aiAnswerMath(markdown: string, shortcut = true): string {
  if (!markdown.includes("$$") || markdown.length > ANSWER_TIDY_MAX_CHARS) return markdown;
  const tidied = tidyAnswerFences(markdown, true, shortcut);
  if (tidied === null || tidied === markdown) return markdown;
  return endsItsBlocks(markdown) && !endsItsBlocks(tidied) ? markdown : tidied;
}

/** The lines of the opening fence being read: those after it keep its prefix, and are in its container while they carry
 *  `marks` quote marks and are indented `need` columns. */
type Block = { run: number; prefix: string; marks: number; need: number; rawAt: number; outAt: number; extra: number };

/** The `$$` fences of `markdown` moved onto lines of their own (see `aiAnswerMath`). A block that is never closed ends at its
 *  next blank line when `endUnclosed`, and stays as written when it is still being written; without `endUnclosed` there is
 *  no good way to tidy it, and the answer is given up (null). */
export function tidyAnswerFences(markdown: string, endUnclosed: boolean, shortcut = true): string | null {
  const eol = markdown.includes("\r\n") ? "\r\n" : "\n";
  // The end of the last line is no line of its own: an empty last element is not a blank line (the answer may go on from there).
  const endsWithEol = /\n$/.test(markdown);
  const lines = (endsWithEol ? markdown.replace(/\r?\n$/, "") : markdown).split(/\r?\n/);
  const inCode = fenceScanner({ container: true });
  const out: string[] = [];
  let open: Block | null = null;
  // Where the content of the latest list item starts (a column), 0 outside a list: a `$$` indented that far is the item's.
  let listAt = 0;

  // An ordered item that does not start at 1 cannot interrupt a paragraph: after a line of text it is text.
  const startsItem = (marker: string, blankBefore: boolean) => blankBefore || listAt > 0 || /^0*1[.)]$/.test(marker) || !/^\d/.test(marker);

  // Blocks like this one, from this line on, are never closed: a read to the end of the answer found no closing run. Without it
  // each of many unclosed blocks would read the rest of the answer again. It must give the result of reading on (aiAnswerMath.test.ts).
  const never: { at: { run: number; marks: number; need: number; from: number } | null } = { at: null };

  /** The block is not closed where the answer or its container ends (`at`): it ends at its next blank line, one that has a line
   *  after it, and the lines after that are read again; with none (it is still being written) it stays as written.
   *  Blank lines at the very end of the answer are not that line: they are the line end of the last line received (or an indent, a `>`
   *  of the next), and closing the block there would draw a formula that has only its first line, in red. The line to go on from. */
  const endBlock = (block: Block, at: number): number => {
    if (at === lines.length) never.at = { run: block.run, marks: block.marks, need: block.need, from: block.rawAt + 1 };
    let blank = block.outAt + 1;
    while (blank < out.length && !ONLY_MARKS.test(out[blank]!)) blank++;
    const rawBlank = block.rawAt + (blank - block.outAt) - block.extra;
    // Read from the answer itself, not from `out`: the shortcut below leaves `out` ending at the blank line.
    if (blank === out.length || (at === lines.length && lines.slice(rawBlank).every((line) => ONLY_MARKS.test(line)))) {
      out.splice(block.outAt, out.length - block.outAt, ...lines.slice(block.rawAt, at));
      return at;
    }
    out.splice(blank, out.length - blank, block.prefix + "$".repeat(block.run));
    return rawBlank;
  };

  for (let at = 0; at <= lines.length; at++) {
    if (open !== null && (at === lines.length || !contained(lines[at]!, open))) {
      if (!endUnclosed) return null;
      at = endBlock(open, at) - 1;
      open = null;
      continue;
    }
    if (at === lines.length) break;
    const line = lines[at]!;
    if (open !== null) {
      const close = closingRun(line, open.run, open.marks, ONLY_MARKS.test(lines[at - 1]!));
      if (!close) { out.push(line); continue; }
      const before = line.slice(0, close.index);
      const after = line.slice(close.index + close.text.length).trim();
      if (ONLY_MARKS.test(before) && after === "") out.push(line);
      else {
        if (!ONLY_MARKS.test(before)) out.push(before.trimEnd());
        out.push(open.prefix + close.text);
        if (after !== "") out.push(open.prefix + after);
      }
      open = null;
      continue;
    }
    if (inCode(line) !== "outside") { out.push(line); continue; }
    const blankBefore = at === 0 || lines[at - 1]!.trim() === "";
    const item = LIST_ITEM.exec(line);
    if (item && startsItem(item[2]!, blankBefore)) listAt = item[1]!.length + item[2]!.length + item[3]!.length;
    // A line less indented than the item ends it after a blank line, or when it starts a block of its own; plain text there goes on with the item's paragraph.
    else if (line.trim() !== "" && indentOf(line) < listAt && (blankBefore || STARTS_BLOCK.test(line))) listAt = 0;
    const m = OPENING.exec(line);
    // Text with a `$` after the run is a formula on one line (or prices), which remark-math reads as it stands.
    // Without a quote mark, an indent of four spaces is code unless a list item's content starts that far in.
    const [, quote = "", indent = "", bullet = "", run = "", tail = ""] = m ?? [];
    const fenceIndent = quote === "" && listAt > 0 && indent.length >= listAt ? indent.length - listAt : indent.length;
    if (!m || tail.includes("$") || fenceIndent > 3 || (bullet !== "" && !startsItem(bullet.trim(), blankBefore))) { out.push(line); continue; }
    const formula = tail.trim();
    // The lines after a bullet's `$$` belong to the item: indented as far as its text starts.
    const prefix = quote + indent + " ".repeat(bullet.length);
    const need = quote !== "" ? 0 : bullet !== "" ? prefix.length : listAt > 0 && indent.length >= listAt ? listAt : 0;
    open = { run: run.length, prefix, marks: (quote.match(/>/g) ?? []).length, need, rawAt: at, outAt: out.length, extra: formula === "" ? 0 : 1 };
    if (formula === "") out.push(line);
    else out.push(quote + indent + bullet + run, prefix + formula);
    const known = never.at;
    if (shortcut && known && known.marks === open.marks && known.need === open.need && open.run >= known.run && at >= known.from) {
      // Known never closed: read on only to its blank line.
      let blank = at + 1;
      while (blank < lines.length - 1 && !ONLY_MARKS.test(lines[blank]!)) blank++;
      out.push(...lines.slice(at + 1, blank + 1));
      if (!endUnclosed) return null;
      at = endBlock(open, lines.length) - 1;
      open = null;
    }
  }

  const text = out.join(eol) + (endsWithEol ? eol : "");
  return text === markdown ? markdown : text;
}

/** Is `line` still inside the list item or quote the block opened in? A blank line ends a quote, not a list item. */
function contained(line: string, block: Block): boolean {
  if (line.trim() === "") return block.marks === 0;
  if (block.marks > 0) return ((QUOTE_MARKS.exec(line)![0].match(/>/g) ?? []).length) >= block.marks;
  return indentOf(line) >= block.need;
}

/** The run of at least `run` `$` that ends a block, on `line`: the only run on it (a line with a second run, as in `$$x$$ 後`,
 *  is a formula of its own that remark-math reads as it stands), with no single `$` in front of it and an even number behind it, not escaped with a backslash, not in inline code, and either
 *  behind some text (`\end{aligned}$$`) or in front of words (`$$ 所以…`): a `$$` in front of TeX, after a blank line, is the next formula's opening. */
function closingRun(line: string, run: number, marks: number, afterBlank: boolean): { index: number; text: string } | null {
  const runs = [...line.matchAll(DOLLAR_RUN)];
  if (runs.length !== 1 || runs[0]![0].length < run) return null;
  const { index, 0: text } = runs[0]!;
  const lead = line.slice(0, index);
  // Single `$` before the run are the formula's own or prose; behind it they must pair up (`$$ 其中 $x$ 是…`: inline math in the prose).
  const single = (part: string) => part.replace(/\\\$/g, "").split("$").length - 1;
  if (single(lead) > 0 || single(line.slice(index + text.length)) % 2 === 1) return null;
  // In front of the run, only the block's own quote marks: `> $$` in a block that is not in a quote is a line of its text.
  if (ONLY_MARKS.test(lead) && (lead.match(/>/g) ?? []).length !== marks) return null;
  if (afterBlank && ONLY_MARKS.test(lead) && TEX.test(line.slice(index + text.length))) return null;
  if (/`[^`]*$/.test(lead)) return null;
  return { index, text };
}
