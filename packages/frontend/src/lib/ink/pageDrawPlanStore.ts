// The page book's draw plan (pageDrawPlan.ts) as something its sheets subscribe to: the plan is worked
// out when the view scrolls or resizes or the pages change size, outside React, and a sheet re-renders
// only when its own tier changes — a scroll or a zoom step touches the few sheets
// whose tier changed, not every sheet of a 300-page book.

import { observeSize } from "./pageSurfaceEnv";
import { planDraw, type DrawPage, type DrawTier } from "./pageDrawPlan";

export class DrawPlanStore {
  private plan = new Map<string, Exclude<DrawTier, "far">>();
  private pages: readonly DrawPage[] = [];
  private scroller: HTMLElement | null = null;
  /** The scroller's height as of its last resize: asking for it on each scroll would lay the page out again. */
  private viewHeight = 0;
  private scrollTop = 0;
  private readonly listeners = new Set<() => void>();

  /** `useSyncExternalStore` pair: a sheet's tier. */
  readonly subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  tierOf = (key: string): DrawTier => this.plan.get(key) ?? "far";

  /** How far the middle of page `key` is from the middle of the view: 0 there, towards 1 the farther away. Not something
   *  a sheet subscribes to; asked by whoever is putting pages in order. */
  fromCentre = (key: string): number => {
    const page = this.pages.find((one) => one.key === key);
    if (!page) return 1 - Number.EPSILON;
    const away = Math.abs(page.top + page.height / 2 - (this.scrollTop + this.viewHeight / 2));
    return away / (away + Math.max(1, this.viewHeight));
  };

  /** The pages' places in the scrolled content (sorted by top), after each layout change. */
  setPages(pages: readonly DrawPage[]) { this.pages = pages; this.recompute(); }

  /** Follow `scroller` until the returned stop is called. */
  attach(scroller: HTMLElement): () => void {
    this.scroller = scroller;
    this.viewHeight = scroller.clientHeight;
    const onScroll = () => this.recompute();
    scroller.addEventListener("scroll", onScroll, { passive: true });
    const stopSize = observeSize(scroller, () => { this.viewHeight = scroller.clientHeight; this.recompute(); });
    this.recompute();
    return () => { scroller.removeEventListener("scroll", onScroll); stopSize(); this.scroller = null; };
  }

  private recompute() {
    const scrollTop = this.scroller?.scrollTop;
    if (scrollTop === undefined) return;
    this.scrollTop = scrollTop;
    const next = planDraw({ pages: this.pages, scrollTop, viewHeight: this.viewHeight });
    let changed = next.size !== this.plan.size;
    if (!changed) for (const [key, tier] of next) if (this.plan.get(key) !== tier) { changed = true; break; }
    if (!changed) return;
    this.plan = next;
    for (const listener of this.listeners) listener();
  }
}
