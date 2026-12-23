// What a finished touch means as a horizontal swipe: the one reading of it (an article in the reader, the
// calendar's week, month and day). Only a clearly horizontal, quick flick counts, so scrolling (mostly
// vertical) and a long-press or drag that selects text are never taken for one.

/** A touch gesture's start and end, in client pixels and ms. */
export type TouchPoint = { x: number; y: number; t: number };

/** The least horizontal travel, in px, that counts as a swipe. */
const SWIPE_MIN_DX = 60;

/** "next" (swipe left), "prev" (swipe right), or null: at least SWIPE_MIN_DX across, more than twice as far
 *  across as down, within 800 ms. A gesture that left a text selection behind is a selection, not a swipe. */
export function swipeIntent(start: TouchPoint, end: TouchPoint, opts: { selecting?: boolean } = {}): "next" | "prev" | null {
  if (opts.selecting) return null;
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  if (Math.abs(dx) < SWIPE_MIN_DX) return null;
  if (Math.abs(dx) <= 2 * Math.abs(dy)) return null;
  if (end.t - start.t > 800) return null;
  return dx < 0 ? "next" : "prev";
}
