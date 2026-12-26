/** The one span that differs between two texts, as a change that turns `from` into `to`: the common start and the common end are
 *  left alone, so a caret and an undo history map through it instead of collapsing to a whole-text replace. Neither end of the
 *  span is inside a character made of two UTF-16 units: such a change, moved over another one there, leaves half a character. */
export function changedSpan(from: string, to: string): { from: number; to: number; insert: string } {
  let start = 0;
  const limit = Math.min(from.length, to.length);
  while (start < limit && from.charCodeAt(start) === to.charCodeAt(start)) start++;
  if ((from.charCodeAt(start - 1) & 0xfc00) === 0xd800) start--; // the common start ends on a first half
  let end = 0;
  while (end < limit - start && from.charCodeAt(from.length - 1 - end) === to.charCodeAt(to.length - 1 - end)) end++;
  if ((from.charCodeAt(from.length - end) & 0xfc00) === 0xdc00) end--; // the common end starts on a second half
  return { from: start, to: from.length - end, insert: to.slice(start, to.length - end) };
}
