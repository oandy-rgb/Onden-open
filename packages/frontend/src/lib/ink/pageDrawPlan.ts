// Which pages of a page book (a PDF's pages) are on the screen or close enough to be worth a sharp picture, and the size of
// that picture. A heavy page takes longer to draw than the view takes to reach it, so what a sheet shows before then is the
// document's small preview of it (components/pdf/pagePreviews.ts), not something planned here.
//
//   onScreen  touches the view                            → sharp picture (cappedPixelRatio)
//   near      within half a view of it                    → sharp picture
//   far       everything else                             → none begun (components/pdf/sharpPictures.ts says which stay)

import { cappedPixelRatio } from "./pageZoom";

export type DrawTier = "onScreen" | "near" | "far";

/** A page in the scrolled content, CSS px. */
export interface DrawPage { key: string; top: number; height: number; width: number }

/** The canvas a page's sharp picture is drawn into. */
export function pictureCanvasSize(box: { width: number; height: number }, devicePixelRatio: number): { width: number; height: number } {
  const ratio = cappedPixelRatio(box.width, box.height, devicePixelRatio);
  return { width: Math.max(1, Math.round(box.width * ratio)), height: Math.max(1, Math.round(box.height * ratio)) };
}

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
}

/** The tier of every page that has one (a page not in the map is `far`). */
export function planDraw({ pages, scrollTop, viewHeight }: DrawPlanInput): Map<string, Exclude<DrawTier, "far">> {
  const plan = new Map<string, Exclude<DrawTier, "far">>();
  if (viewHeight <= 0 || pages.length === 0) return plan;
  const [viewFrom, viewTo] = overlapping(pages, scrollTop, scrollTop + viewHeight);
  const [nearFrom, nearTo] = overlapping(pages, scrollTop - viewHeight / 2, scrollTop + viewHeight * 1.5);
  for (let i = nearFrom; i < nearTo; i++) plan.set(pages[i]!.key, i >= viewFrom && i < viewTo ? "onScreen" : "near");
  return plan;
}
