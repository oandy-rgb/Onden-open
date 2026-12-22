// Side by side: the right pane, the divider between the sides, the landing shown
// while something is dragged to the right (a phone has none: lib/splitViewStore `canSplit`)
// (docs/agents/decisions-ui.md, 視角＋並排). State is lib/splitViewStore.
import { lazyWithReload } from "../../lib/lazyWithReload";
// The workspace also renders the root and first pane in single-page mode.
import "./SplitView.css";

/** The right pane loads when a second side opens (it brings the page outlet with it). */
export const SplitControls = lazyWithReload(() => import("./SplitControls"));
export const SplitPages = lazyWithReload(() => import("./SplitPages"));
export { default as SplitDropHint } from "./SplitDropHint";
