// The editor's note for a line ending in two or more `{…}` (`{子標籤} {複習}`).
//
// Only the LAST group is the line's tags; the ones before it are text. Which
// `{…}` counts is @onden/markdown's answer (blockTagSlot), asked again with the
// last group taken off to find the one before it, so this file never says what
// a tag group looks like.

import { blockTagSlot } from "@onden/markdown";

export type TagGroupsHint = {
  /** From the first group's `{` to the last one's `}`: [from, to). */
  from: number;
  to: number;
  /** The text there now. */
  written: string;
  /** The same entries, in the same order, as one group. */
  merged: string;
};

/** The groups ending the caret's line, when it is the block's tag line and two or
 *  more of them hold something. `inLiteral` is the editor's code-and-formula
 *  judgment (lib/editorCompletion popupBlockedAt), given a position in a group. */
export function tagGroupsHintAt(doc: string, caret: number, inLiteral: (pos: number) => boolean = () => false): TagGroupsHint | null {
  const lineStart = doc.lastIndexOf("\n", caret - 1) + 1;
  const newline = doc.indexOf("\n", caret);
  const lineEnd = newline === -1 ? doc.length : newline;
  // Two groups need two `}`: a cheap way out before the whole body is parsed on a keystroke.
  const line = doc.slice(caret === 0 ? 0 : lineStart, lineEnd);
  if (line.indexOf("}") === line.lastIndexOf("}")) return null;
  const last = blockTagSlot(doc, caret)?.braces;
  if (!last || last.from < lineStart || last.to > lineEnd || inLiteral(last.from + 1)) return null;
  const groups = [last];
  let rest = doc;
  for (;;) {
    const cut = groups[0]!;
    const before = rest.slice(0, cut.from).trimEnd();
    if (!before.endsWith("}")) break;
    const shorter = before + rest.slice(cut.to);
    const earlier = blockTagSlot(shorter, before.length)?.braces;
    if (!earlier || earlier.to !== before.length || earlier.from < lineStart || inLiteral(earlier.from + 1)) break;
    groups.unshift(earlier);
    rest = shorter;
  }
  const entries = groups.map((g) => doc.slice(g.from + 1, g.to - 1).trim()).filter(Boolean);
  if (entries.length < 2) return null;
  const from = groups[0]!.from;
  return { from, to: last.to, written: doc.slice(from, last.to), merged: `{${entries.join(", ")}}` };
}
