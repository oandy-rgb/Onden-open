/** A viewport point; `above`: the surface's bottom edge sits at `y` (the bubble over a selection);
 *  `lineTop`: the top of the line being typed in, which the surface stays clear of (usePopover). */
export type PopoverPoint = { x: number; y: number; above?: boolean; lineTop?: number };

/** A point under a text position in the editor. `lineTop` is required: a surface opened at the caret
 *  must stay off the line being typed in, so a caller cannot forget it. */
export type CaretPoint = PopoverPoint & { lineTop: number };

/** Gap between the caret's line and a surface opened under it. */
const CARET_GAP = 6;

/** The part of an editor view `caretPoint` reads (CodeMirror's `EditorView.coordsAtPos`). */
type CaretCoords = { coordsAtPos(pos: number): { left: number; top: number; bottom: number } | null };

/** Where a floating surface goes for the text position `pos`: just under that line, with the line's top
 *  as `lineTop` so the surface flips above it near the keyboard instead of covering what is typed.
 *  `null` when the line is not laid out (nothing to draw at). */
export function caretPoint(view: CaretCoords, pos: number): CaretPoint | null {
  const c = view.coordsAtPos(pos);
  return c ? { x: c.left, y: c.bottom + CARET_GAP, lineTop: c.top } : null;
}
