// Which pages of a page book (a PDF's pages) are worth a picture before they reach the screen, and at
// what resolution. A heavy page takes longer to draw than the view takes to reach it (measured: a
// 1214 × 1571 px page, 1.3–1.5 s at full resolution, 0.1–0.2 s at half a canvas pixel per CSS pixel,
// docs/agents/decisions-canvas.md「PDF 捲動時的圖片」), so the pages the view is heading for get a cheap
// picture first and the sharp one when they are near.
//
//   onScreen  touches the view                            → sharp picture (cappedPixelRatio)
//   near      within half a view of it                    → sharp picture
//   ahead     the next pages in the scroll direction      → cheap picture (PREVIEW_PIXEL_RATIO)
//   far       everything else                             → none (pixels released, as before)
//
// The pictures of onScreen and near pages are what a view always needs (as before this existed). The
// cheap ones are admitted only while everything the book holds — those sharp pictures, one more sharp
// page for a redraw in progress (the old picture stays until the new one is done), and the cheap
// pictures — stays inside PICTURE_BUDGET_PIXELS. Ink canvases are not in this budget (they are the
// ink surfaces' own, and exist only while a pen is out).

import { cappedPixelRatio } from "./pageZoom";

/** Canvas pixels one book's picture canvases may hold at once, when something has to give way. Counted: the sharp
 *  pictures of the pages in reach, one more sharp page for a redraw in progress (the old picture stays until the new one is
 *  done), and the cheap pictures. On the owner's Galaxy Tab S9 with the panels closed (measured on it: a page 1117 × 1579
 *  CSS px = 2374 × 3355 canvas px, 8.0M, 32 MB) that is two sharp pages and a spare, 23.9M, plus three cheap pages of
 *  1.5M: 25.4M. The budget is set by the largest page this was worked out for, 1230 × 1740 CSS px (10.8M canvas px):
 *  32.4M for the same three, what this book could already hold, plus 1.6M for the cheap ones, 34M. No other figure in
 *  the repo applies (tileCache.ts's 96 MB is iOS Safari's total for tiles); it is not tested against a device's limits. When
 *  the pages in reach already pass it, no cheap picture is drawn: what is held is then what it was before. */
const PICTURE_BUDGET_PIXELS = 34_000_000;
/** Cheap pictures are drawn for at most this many pages ahead. */
const MAX_LOOKAHEAD_PAGES = 3;
/** Canvas pixels per CSS pixel of a cheap picture: a twentieth of the pixels at 2.25, about an eighth of the time to draw. At 1 the
 *  extra drawing made a steady scroll stutter more than before (frames over 34 ms: 25–30 % against 16 %); at 0.5 it does not
 *  (12–15 %). The sharp picture replaces it when the page comes near. */
const PREVIEW_PIXEL_RATIO = 0.5;
/** The view must move back this fraction of its height before the scroll direction is taken to have turned. */
const DIRECTION_TURN_FRACTION = 0.25;

type PictureKind = "sharp" | "cheap";
export type DrawTier = "onScreen" | "near" | "ahead" | "far";

/** A page in the scrolled content, CSS px. */
export interface DrawPage { key: string; top: number; height: number; width: number }

/** The canvas a page's picture is drawn into (the same size the PDF background allocates). */
export function pictureCanvasSize(box: { width: number; height: number }, devicePixelRatio: number, kind: PictureKind): { width: number; height: number } {
  const sharp = cappedPixelRatio(box.width, box.height, devicePixelRatio);
  const ratio = kind === "sharp" ? sharp : Math.min(PREVIEW_PIXEL_RATIO, sharp);
  return { width: Math.max(1, Math.round(box.width * ratio)), height: Math.max(1, Math.round(box.height * ratio)) };
}

const pixelsOf = (page: DrawPage, devicePixelRatio: number, kind: PictureKind) => {
  const { width, height } = pictureCanvasSize(page, devicePixelRatio, kind);
  return width * height;
};

/** Index range [from, to) of the pages (sorted by top) that overlap [a, b). */
function overlapping(pages: readonly DrawPage[], a: number, b: number): [number, number] {
  let lo = 0, hi = pages.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (pages[mid]!.top + pages[mid]!.height <= a) lo = mid + 1; else hi = mid; }
  const from = lo;
  hi = pages.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (pages[mid]!.top < b) lo = mid + 1; else hi = mid; }
  return [from, lo];
}

interface DrawPlanInput {
  /** Sorted by top. */
  pages: readonly DrawPage[];
  scrollTop: number;
  viewHeight: number;
  /** 1: the view is moving down the book. */
  direction: 1 | -1;
  devicePixelRatio: number;
}

/** The tier of every page that has one (a page not in the map is `far`). */
export function planDraw({ pages, scrollTop, viewHeight, direction, devicePixelRatio }: DrawPlanInput): Map<string, Exclude<DrawTier, "far">> {
  const plan = new Map<string, Exclude<DrawTier, "far">>();
  if (viewHeight <= 0 || pages.length === 0) return plan;
  const [viewFrom, viewTo] = overlapping(pages, scrollTop, scrollTop + viewHeight);
  const [nearFrom, nearTo] = overlapping(pages, scrollTop - viewHeight / 2, scrollTop + viewHeight * 1.5);
  let held = 0, biggest = 0;
  for (let i = nearFrom; i < nearTo; i++) {
    plan.set(pages[i]!.key, i >= viewFrom && i < viewTo ? "onScreen" : "near");
    const cost = pixelsOf(pages[i]!, devicePixelRatio, "sharp");
    held += cost;
    biggest = Math.max(biggest, cost);
  }
  held += biggest;
  const step = direction === 1 ? 1 : -1;
  let admitted = 0;
  for (let i = direction === 1 ? nearTo : nearFrom - 1; i >= 0 && i < pages.length && admitted < MAX_LOOKAHEAD_PAGES; i += step, admitted++) {
    held += pixelsOf(pages[i]!, devicePixelRatio, "cheap");
    if (held > PICTURE_BUDGET_PIXELS) break;
    plan.set(pages[i]!.key, "ahead");
  }
  return plan;
}

/** Which way the reader is going. Only the reader's own scrolling counts — a zoom, a jump to a page or a
 *  followed link moves the view by itself and keeps the direction — and it turns only once the view has
 *  come back a fraction of its height from the furthest point it reached, so a small step back
 *  does not move the look-ahead to the other side. It starts out heading down the book. */
export class ScrollDirection {
  direction: 1 | -1 = 1;
  private extreme = 0;
  private last = 0;

  /** The view is at `scrollTop`; `own` when the page book itself put it there. */
  update(scrollTop: number, viewHeight: number, own: boolean): 1 | -1 {
    if (own) { this.last = scrollTop; this.extreme = scrollTop; return this.direction; }
    this.last = scrollTop;
    const turn = Math.max(1, viewHeight * DIRECTION_TURN_FRACTION);
    if (this.direction === 1) {
      this.extreme = Math.max(this.extreme, scrollTop);
      if (this.extreme - scrollTop >= turn) { this.direction = -1; this.extreme = scrollTop; }
    } else {
      this.extreme = Math.min(this.extreme, scrollTop);
      if (scrollTop - this.extreme >= turn) { this.direction = 1; this.extreme = scrollTop; }
    }
    return this.direction;
  }
}
