// A small picture of every sheet's page, kept while the document is open, so that a sheet flicked past or landed on shows
// its page, blurred, instead of nothing. A sheet only says where its preview goes and where it is (`PreviewSheet`); which
// previews are drawn, when, and which are let go is decided here.
//
// - A page on the screen with no preview is drawn at once, moving or not (a preview is cheap); only the sharp pictures of
//   the pages on the screen go before it (drawQueue.ts).
// - The other pages that have a sheet are filled in outward from the screen, one at a time with a gap between, only while
//   the view is still: a move takes back the draw in hand.
// - A sharp picture already drawn becomes the preview by being scaled down; the page is not drawn a second time.
// - All previews together stay inside PREVIEW_BUDGET_PIXELS; the ones farthest from the screen go first, and a page that
//   would only be dropped again is not drawn until the screen moves.
// - A page on two sheets (a file added to a note twice) is drawn once; the second sheet gets a copy of the picture.
// Draws go through the document's draw queue (drawQueue.ts), so no two pages paint at once.

import type { DrawTier } from "../../lib/ink";
import { createElement } from "../../lib/documentAccess";
import { releasePdfPage } from "../../lib/pdf";
import { onAppResume } from "../../lib/appResume";
import { PREVIEW_FILL_RANK, PREVIEW_ON_SCREEN_RANK, type DrawQueue } from "./drawQueue";
import type { PdfDocument, PdfPage } from "./usePdfDocument";
import type { ViewMotion } from "./viewMotion";
import { pixelsLost, releaseCanvas } from "./releaseCanvas";

/** Canvas pixels across a preview: about half a canvas pixel per CSS pixel of a page on a phone. */
const PREVIEW_WIDTH = 200;
/** All previews of a document together (32 MB): about 260 slides of 4:3, 140 upright A4 pages. */
const PREVIEW_BUDGET_PIXELS = 8_000_000;
/** Between two previews filled in while nothing moves, so that input gets a turn. */
const FILL_GAP_MS = 10;
/** A page's pixels before any has been measured: an upright A4 page. */
const GUESS_PIXELS = PREVIEW_WIDTH * 283;

export interface PreviewSheet {
  /** Where the sheet's page now is in the draw plan. */
  see(tier: DrawTier): void;
  release(): void;
}

export interface PagePreviews {
  /** A sheet of the page: its preview is put into `host` whenever there is one. */
  mount(pageNumber: number, host: HTMLElement): PreviewSheet;
  /** A sharp picture of the page was just drawn. */
  keep(pageNumber: number, picture: HTMLCanvasElement): void;
  destroy(): void;
}

interface Sheet { host: HTMLElement; tier: DrawTier; copy?: HTMLCanvasElement }

/** The preview being made. `urgent`: its page was on the screen when it was chosen. */
interface Current { page: number; urgent: boolean; withdraw: () => void }

export function createPagePreviews(doc: Pick<PdfDocument, "getPage">, draws: DrawQueue, motion: Pick<ViewMotion, "moving" | "subscribe">): PagePreviews {
  const held = new Map<number, HTMLCanvasElement>();
  const sheets = new Map<number, Set<Sheet>>();
  const failed = new Set<number>();
  /** Drawn and at once dropped for want of room: not drawn again while the screen stays where it is. */
  const noRoom = new Set<number>();
  /** The pages on the screen, the last to come on last; `focus` keeps the last ones there were, what "far" is measured from. */
  const shown = new Set<number>();
  let focus: number[] = [1];
  let current: Current | null = null;
  let gap: ReturnType<typeof setTimeout> | undefined;
  let scheduled = false;
  let destroyed = false;
  let stopResume: (() => void) | null = null;

  const distance = (page: number) => Math.min(...focus.map((on) => Math.abs(on - page)));
  const onScreen = (page: number) => shown.has(page);
  const inUse = (page: number) => [...(sheets.get(page) ?? [])].some((sheet) => sheet.tier !== "far");
  const area = (canvas: HTMLCanvasElement | undefined) => (canvas ? canvas.width * canvas.height : 0);
  const pixels = () => {
    let n = 0;
    for (const canvas of held.values()) n += area(canvas);
    for (const set of sheets.values()) for (const sheet of set) n += area(sheet.copy);
    return n;
  };
  const farthest = () => {
    let at: number | null = null;
    for (const page of held.keys()) if (!onScreen(page) && (at === null || distance(page) > distance(at))) at = page;
    return at;
  };
  const lacks = (page: number) => sheets.has(page) && !held.has(page) && !failed.has(page) && !noRoom.has(page);

  /** The next page to draw: one on the screen (the last to come on first: it stays longest), else the nearest without a
   *  preview while there is room for it. */
  const pick = (): number | null => {
    for (const page of [...shown].reverse()) if (lacks(page)) return page;
    let biggest = 0;
    for (const canvas of held.values()) biggest = Math.max(biggest, area(canvas));
    const full = pixels() + (biggest || GUESS_PIXELS) > PREVIEW_BUDGET_PIXELS;
    const last = farthest();
    let best: number | null = null;
    // Sheets come in page order: of two as near, the later page is the one ahead.
    for (const page of sheets.keys()) if (lacks(page) && (best === null || distance(page) <= distance(best))) best = page;
    return best === null || (full && (last === null || distance(best) >= distance(last))) ? null : best;
  };

  const blank = (width: number, height: number) => {
    const canvas = createElement("canvas");
    canvas.width = width;
    canvas.height = Math.max(1, Math.round(height));
    return canvas;
  };

  /** Puts the page's preview on each of its sheets. */
  const show = (page: number) => {
    const canvas = held.get(page);
    if (!canvas) return;
    [...(sheets.get(page) ?? [])].forEach((sheet, i) => {
      if (i === 0 && sheet.copy) { releaseCanvas(sheet.copy); sheet.copy = undefined; }
      if (i > 0 && !sheet.copy) {
        sheet.copy = blank(canvas.width, canvas.height);
        sheet.copy.getContext("2d")?.drawImage(canvas, 0, 0);
      }
      const picture = sheet.copy ?? canvas;
      if (picture.parentNode !== sheet.host) sheet.host.append(picture);
    });
  };

  const forget = (page: number) => {
    const canvas = held.get(page);
    if (!canvas) return;
    held.delete(page);
    releaseCanvas(canvas);
    for (const sheet of sheets.get(page) ?? []) if (sheet.copy) { releaseCanvas(sheet.copy); sheet.copy = undefined; }
  };

  const drop = () => {
    clearTimeout(gap);
    current?.withdraw();
    current = null;
  };

  const add = (page: number, canvas: HTMLCanvasElement) => {
    held.set(page, canvas);
    show(page);
    // Back in the app: a canvas whose pixels went while it was away may never have said so.
    stopResume ??= onAppResume(() => {
      for (const [n, c] of held) if (pixelsLost(c)) forget(n);
      soon();
    });
    while (pixels() > PREVIEW_BUDGET_PIXELS) {
      const out = farthest();
      if (out === null) break;
      if (out === page) noRoom.add(page);
      forget(out);
    }
  };

  const queue = (mine: Current, page: PdfPage) => {
    const fail = () => {
      if (current !== mine) return;
      failed.add(mine.page);
      drop();
      soon();
    };
    mine.withdraw = draws.enqueue(
      () => (mine.urgent || onScreen(mine.page) ? PREVIEW_ON_SCREEN_RANK : PREVIEW_FILL_RANK),
      () => {
        const base = page.getViewport({ scale: 1 });
        const scale = PREVIEW_WIDTH / base.width;
        const canvas = blank(PREVIEW_WIDTH, base.height * scale);
        const context = canvas.getContext("2d");
        if (!context) { fail(); return null; }
        const task = page.render({ canvasContext: context, canvas, viewport: page.getViewport({ scale }) });
        // The browser may take the canvas's pixels, while it is being drawn too: then there is no preview.
        const lose = () => {
          if (held.get(mine.page) === canvas) forget(mine.page);
          else if (current === mine) drop();
          soon();
        };
        canvas.addEventListener("contextlost", lose);
        canvas.addEventListener("contextrestored", lose);
        task.promise.then(() => {
          if (current !== mine) { releaseCanvas(canvas); return; }
          current = null;
          add(mine.page, canvas);
          // A page no sheet is using lets go of what was decoded to draw it.
          if (!inUse(mine.page)) releasePdfPage(page);
          soon();
        }, (error: unknown) => {
          releaseCanvas(canvas);
          // Taken back to let a more wanted page through: the queue starts it again.
          if ((error as { name?: string } | null)?.name !== "RenderingCancelledException") fail();
        });
        return { promise: task.promise, cancel: () => task.cancel(), givenUp: fail };
      },
    );
  };

  const pump = () => {
    if (destroyed) return;
    const next = pick();
    if (current) {
      const onto = next !== null && next !== current.page && onScreen(next);
      if (onScreen(current.page)) { draws.reconsider(); return; }
      // A draw begun for a page on the screen is left to finish while the view moves on: during a flick none would ever
      // be done otherwise. Once still, or for a fill, a page on the screen comes first; a move takes a fill back.
      if (onto && !(current.urgent && motion.moving())) drop();
      else if (!current.urgent && motion.moving()) { drop(); return; }
      else { draws.reconsider(); return; }
    }
    if (next === null || (motion.moving() && !onScreen(next))) return;
    const mine: Current = { page: next, urgent: onScreen(next), withdraw: () => {} };
    current = mine;
    const start = () => doc.getPage(mine.page).then(
      (page) => { if (current === mine) queue(mine, page); },
      () => { if (current !== mine) return; failed.add(mine.page); drop(); soon(); },
    );
    clearTimeout(gap);
    if (onScreen(next)) void start(); else gap = setTimeout(start, FILL_GAP_MS);
  };

  /** Once per batch of changes: a scroll moves several sheets at once. */
  function soon() {
    if (scheduled) return;
    scheduled = true;
    queueMicrotask(() => { scheduled = false; pump(); });
  }

  /** A sheet of `page` changed where it is, came or went. */
  const moved = (page: number) => {
    const on = [...(sheets.get(page) ?? [])].some((sheet) => sheet.tier === "onScreen");
    if (on !== shown.has(page)) {
      if (on) shown.add(page);
      else shown.delete(page);
      if (shown.size) { focus = [...shown]; noRoom.clear(); }
    }
    soon();
  };

  motion.subscribe(soon);

  return {
    mount(page, host) {
      const sheet: Sheet = { host, tier: "far" };
      const set = sheets.get(page) ?? new Set<Sheet>();
      sheets.set(page, set.add(sheet));
      show(page);
      soon();
      return {
        see(tier) { sheet.tier = tier; moved(page); },
        release() {
          if (!set.delete(sheet)) return;
          if (sheet.copy) releaseCanvas(sheet.copy);
          const canvas = held.get(page);
          if (canvas?.parentNode === host) canvas.remove();
          if (set.size === 0) sheets.delete(page);
          else show(page);
          moved(page);
        },
      };
    },
    keep(page, picture) {
      if (destroyed || held.has(page) || !picture.width) return;
      const canvas = blank(PREVIEW_WIDTH, (PREVIEW_WIDTH * picture.height) / picture.width);
      const context = canvas.getContext("2d");
      if (!context) return;
      context.drawImage(picture, 0, 0, canvas.width, canvas.height);
      if (current?.page === page) drop();
      add(page, canvas);
      soon();
    },
    destroy() {
      destroyed = true;
      drop();
      stopResume?.();
      for (const page of [...held.keys()]) forget(page);
    },
  };
}
