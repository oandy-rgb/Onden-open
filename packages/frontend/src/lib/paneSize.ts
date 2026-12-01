// A pane's size class: how much room the page has, read from the pane's OWN box, not the window.
// Plan: docs/architecture/proposals/panes-as-pages-2026-11-16.md §3.2. Constants and pure functions only; the
// ResizeObserver lives in hooks/usePaneSize.ts. The numbers are the app's one breakpoint (lib/mediaQuery.ts
// BREAKPOINT_PX.mobile, 900): no new width is introduced, so a window with a single pane lays out as it always did.
import { BREAKPOINT_PX } from "./mediaQuery";

/** `phone`: the window is in its phone layout (≤900, one pane, the phone's own shell).
 *  `narrow`: a pane on a desktop window that is 900px or less wide (one column, tools folded into ⋯).
 *  `wide`: a pane wider than 900px (today's desktop layout). */
export type PaneSize = "phone" | "narrow" | "wide";

/** The class for a pane `widthPx` wide (its content box, what `@container` measures). `phoneShell` is the one
 *  fact that belongs to the window: the phone layout, whatever the pane's width is. A width that is not known
 *  yet (0, before layout) counts as `wide`: it is the layout the first paint has. */
export function paneSizeOf(widthPx: number, phoneShell: boolean): PaneSize {
  if (phoneShell) return "phone";
  if (!(widthPx > 0)) return "wide";
  return widthPx <= BREAKPOINT_PX.mobile ? "narrow" : "wide";
}
