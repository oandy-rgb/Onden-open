/** Which heading the reader is in: the last one whose top is at or above
 *  `viewTop + slack`. -1 before the first heading. */
export function activeHeadingIndex(tops: readonly number[], viewTop: number, slack = 80): number {
  let active = -1;
  tops.forEach((top, i) => { if (top <= viewTop + slack) active = i; });
  return active;
}
