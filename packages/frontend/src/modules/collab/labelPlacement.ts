// Where another person's name may sit: pure geometry on boxes measured on the page (cursors.ts measures them), so it is tested
// without a browser's layout.

type Box = { left: number; right: number; top: number; bottom: number };

/** How far to the left of the reader's caret the words they are typing run (px) and how far to the right the next ones are. */
const TYPING_REACH = { left: 240, right: 40 };

/** Whether a name label at `label` would cover the words around the reader's caret at `mine` (their line, a stretch either side). */
export function labelCovers(mine: Box, label: Box): boolean {
  const near = { left: mine.left - TYPING_REACH.left, right: mine.right + TYPING_REACH.right, top: mine.top, bottom: mine.bottom };
  return label.left < near.right && label.right > near.left && label.top < near.bottom && label.bottom > near.top;
}
