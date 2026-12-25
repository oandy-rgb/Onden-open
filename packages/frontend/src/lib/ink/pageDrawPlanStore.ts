// The page book's draw plan (pageDrawPlan.ts) as something its sheets subscribe to: the plan is worked
// out when the view scrolls or resizes or the pages change size, outside React, and a sheet re-renders
// only when its own tier changes — a turn of the scroll direction or a zoom step touches the few sheets
// whose tier changed, not every sheet of a 300-page book.

import { observeSize } from "./pageSurfaceEnv";
import { pixelRatio } from "../pageEnvironment";
import { ScrollDirection, planDraw, type DrawPage, type DrawTier } from "./pageDrawPlan";

export class DrawPlanStore {
  private plan = new Map<string, Exclude<DrawTier, "far">>();
  private pages: readonly DrawPage[] = [];
  private scroller: HTMLElement | null = null;
  /** The scroller's height as of its last resize: asking for it on each scroll would lay the page out again. */
  private viewHeight = 0;
  private readonly direction = new ScrollDirection();
  /** The scroll position the book itself set last; the scroll event that follows it is not the reader's. */
  private ownTop: number | null = null;
  private readonly listeners = new Set<() => void>();

  /** `useSyncExternalStore` pair: a sheet's tier. */
  readonly subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  tierOf = (key: string): DrawTier => this.plan.get(key) ?? "far";

  /** The pages' places in the scrolled content (sorted by top), after each layout change. */
  setPages(pages: readonly DrawPage[]) { this.pages = pages; this.recompute(); }

  /** Follow `scroller` until the returned stop is called. */
  attach(scroller: HTMLElement): () => void {
    this.scroller = scroller;
    this.viewHeight = scroller.clientHeight;
    const onScroll = () => {
      const top = scroller.scrollTop;
      const own = this.ownTop !== null && Math.abs(top - this.ownTop) < 1;
      this.ownTop = null;
      this.direction.update(top, this.viewHeight, own);
      this.recompute(top);
    };
    scroller.addEventListener("scroll", onScroll, { passive: true });
    const stopSize = observeSize(scroller, () => { this.viewHeight = scroller.clientHeight; this.recompute(); });
    this.recompute();
    return () => { scroller.removeEventListener("scroll", onScroll); stopSize(); this.scroller = null; };
  }

  /** Call right after the book sets the scroll position itself (a zoom keeping its anchor, a jump to a page). */
  noteOwnMove() { if (this.scroller) this.ownTop = this.scroller.scrollTop; }

  private recompute(scrollTop = this.scroller?.scrollTop) {
    if (scrollTop === undefined) return;
    const next = planDraw({
      pages: this.pages,
      scrollTop,
      viewHeight: this.viewHeight,
      direction: this.direction.direction,
      devicePixelRatio: pixelRatio(),
    });
    let changed = next.size !== this.plan.size;
    if (!changed) for (const [key, tier] of next) if (this.plan.get(key) !== tier) { changed = true; break; }
    if (!changed) return;
    this.plan = next;
    for (const listener of this.listeners) listener();
  }
}
