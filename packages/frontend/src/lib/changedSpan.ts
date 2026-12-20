/** The one span that differs between two texts, as a change that turns `from` into `to`: the common start and the common end are
 *  left alone, so a caret and an undo history map through it instead of collapsing to a whole-text replace. */
export function changedSpan(from: string, to: string): { from: number; to: number; insert: string } {
  let start = 0;
  const limit = Math.min(from.length, to.length);
  while (start < limit && from.charCodeAt(start) === to.charCodeAt(start)) start++;
  let end = 0;
  while (end < limit - start && from.charCodeAt(from.length - 1 - end) === to.charCodeAt(to.length - 1 - end)) end++;
  return { from: start, to: from.length - end, insert: to.slice(start, to.length - end) };
}
