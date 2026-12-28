// One PDF page as the page book's background: pdf.js draws the page into a canvas, its text into a
// selectable layer, and its links into a layer of anchors. It is the shell's side of the book's
// `background` slot (pagebook/PageBook.tsx) — the book knows nothing of PDF.
//
// Only a page on or near the screen (`near`, or `tier` from lib/ink/pageDrawPlan.ts) is given a sharp picture, the text layer
// and the links; every other page, and this one until its sharp picture is drawn, shows the document's preview of it
// (pagePreviews.ts). A page out of reach keeps its sharp picture, off the page, while the document has room for it (sharpPictures.ts), so a
// long PDF costs what is on the screen plus two budgets. Sharp pictures are drawn through the document's queue
// (drawQueue.ts): one at a time, the pages on the screen first, and none begun while the view is moving fast (viewMotion.ts).
//
// The text layer is laid by the document's text queue (textQueue.ts), never while the view moves and after those pictures.
//
// Zoom: the picture is CSS-stretched to the page box, so a zoom shows the old pixels at once and
// the page is drawn again at the new resolution once the zoom has settled (REDRAW_DELAY_MS), the new
// canvas swapped in only when it is finished — no white flash. The text layer and the links are laid
// out in percent and by the `--pdf-scale` custom property, so a zoom needs no redraw of them.
// Canvas pixels per CSS px follow cappedPixelRatio (the same cap the ink canvases use).
//
// A scanned page (no text layer in the file) whose text was recognised (lib/pdf/ocr.ts) gets the same text layer, built from its
// stored lines (`scanLines`, lib/pdf/pageLines.ts textContentOfLines) instead of the file's text: the same pdf.js TextLayer, so
// selecting, copying and 「劃線」 work on it as on any page.
//
// GEOMETRY: this fills the page sheet exactly (inset 0 of a sheet with no border or padding), the
// frame that stored highlights are measured against (lib/pdf/coords.ts).

import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { pictureCanvasSize, pixelRatio, type DrawTier } from "../../lib/ink";
import { createElement } from "../../lib/documentAccess";
import { t } from "../../lib/i18n";
import { onAppResume } from "../../lib/appResume";
import { Link } from "../ui";
import { INK_PAGE_UNITS } from "@onden/markdown/ink";
import type { PdfLine } from "@onden/markdown/note-pages";
import { drawPdfPage, textContentOfLines } from "../../lib/pdf";
import { pageLinkBoxes, type PdfLinkBox } from "./pageLinks";
import { drawRank, NOT_NOW } from "./drawQueue";
import { pixelsLost, releaseCanvas } from "./releaseCanvas";
import type { PreviewSheet } from "./pagePreviews";
import type { TextContent } from "./textQueue";
import type { LoadedPdf, PdfPage } from "./usePdfDocument";
import "./PdfPageBackground.css";

/** A zoom burst (a wheel, a pinch) redraws once, this long after it stops. */
const REDRAW_DELAY_MS = 120;
/** A canvas within this fraction of the wanted pixel width is kept. */
const REDRAW_TOLERANCE = 0.05;

export interface PdfPageBackgroundProps {
  pdf: LoadedPdf;
  pageNumber: number;
  /** The page's box in CSS px at the current zoom (PageContext.box). */
  box: { width: number; height: number };
  /** On or near the screen (PageContext.near): sharp picture, text and links. */
  near: boolean;
  /** Where the page is in the draw plan (PageContext.tier). */
  tier: DrawTier;
  /** How far the page is from the middle of the view, asked when the queue picks (PageContext.fromCentre). */
  fromCentre: () => number;
  /** A link inside the document was followed. */
  onGoToPage: (pageNumber: number) => void;
  /** The page's recognised lines when the file has no text on it (a scan): its text layer is made of them. */
  scanLines?: readonly PdfLine[] | null;
}

/** Signals for tests and diagnostics: the picture on the page and where its draw is (set on the element, no re-render). */
const mark = (el: HTMLElement | null, name: "picture" | "draw", value: string) => el?.setAttribute(`data-pdf-${name}`, value);

export function PdfPageBackground({ pdf, pageNumber, box, near, tier, fromCentre, onGoToPage, scanLines }: PdfPageBackgroundProps) {
  /** The page object, with the document it came from: a page of another document is not this one's. */
  const [loaded, setLoaded] = useState<{ doc: LoadedPdf["doc"]; page: PdfPage } | null>(null);
  const page = loaded?.doc === pdf.doc ? loaded.page : null;
  /** Counts the pictures the browser took the pixels of: each asks the picture effect to draw again. */
  const [lostCount, setLostCount] = useState(0);
  const [links, setLinks] = useState<PdfLinkBox[]>([]);
  /** The drawn picture is missing something (lib/pdf/drawPage): the page says so. */
  const [unshown, setUnshown] = useState(false);
  const root = useRef<HTMLDivElement | null>(null);
  const canvasHost = useRef<HTMLDivElement | null>(null);
  const textHost = useRef<HTMLDivElement | null>(null);
  const previewHost = useRef<HTMLDivElement | null>(null);
  const shownCanvas = useRef<HTMLCanvasElement | null>(null);
  const base = useMemo(() => page?.getViewport({ scale: 1 }) ?? null, [page]);
  /** CSS px per PDF unit now. */
  const scale = base ? box.width / base.width : 0;
  const scaleRef = useRef(scale);
  scaleRef.current = scale;
  const tierRef = useRef(tier);
  tierRef.current = tier;
  const nearRef = useRef(near);
  nearRef.current = near;
  const fromCentreRef = useRef(fromCentre);
  fromCentreRef.current = fromCentre;
  /** Says to the document that the picture on this page is gone. */
  const forget = useRef(() => {});
  const drop = useRef(() => {});
  drop.current = () => {
    const shown = shownCanvas.current;
    if (!shown) return;
    forget.current();
    releaseCanvas(shown);
    shownCanvas.current = null;
    mark(root.current, "picture", "");
  };
  const loseRef = useRef<(canvas: HTMLCanvasElement) => void>(() => {});
  loseRef.current = (canvas) => {
    if (shownCanvas.current !== canvas) return;
    drop.current();
    setLostCount((n) => n + 1);
  };
  const { width: boxWidth, height: boxHeight } = box;
  /** Whether a sharp picture is wanted. */
  const wanted = near || tier === "onScreen" || tier === "near";
  const wantedRef = useRef(wanted);
  wantedRef.current = wanted;

  // The preview's place, and where this page is, for the document's previews.
  const preview = useRef<PreviewSheet | null>(null);
  useEffect(() => {
    const sheet = pdf.previews.mount(pageNumber, previewHost.current!);
    preview.current = sheet;
    return () => sheet.release();
  }, [pdf.previews, pageNumber]);
  // A page in use by this sheet is never "far", so what was decoded for it is not let go under it.
  const previewTier = near && tier === "far" ? "near" : tier;
  useEffect(() => { preview.current?.see(previewTier); }, [pdf.previews, pageNumber, previewTier]);

  // The page object, once the page is first near.
  useEffect(() => {
    if (!wanted || page) return;
    let off = false;
    const doc = pdf.doc;
    doc.getPage(pageNumber).then((p) => { if (!off) setLoaded({ doc, page: p }); }, () => {});
    return () => { off = true; };
  }, [wanted, page, pdf.doc, pageNumber]);

  // The sharp picture. A zoom redraws it at the new resolution once that has settled; the new canvas replaces the old only
  // when it is finished.
  useEffect(() => {
    const host = canvasHost.current;
    if (!wanted || !page || !base || !host) return;
    const size = pictureCanvasSize({ width: boxWidth, height: boxHeight }, pixelRatio());
    const marked = root.current;
    const shown = shownCanvas.current;
    if (shown && Math.abs(shown.width / size.width - 1) <= REDRAW_TOLERANCE) return;
    let cancelled = false;
    let withdraw = () => {};
    const timer = setTimeout(() => {
      mark(marked, "draw", "queued");
      // Its turn in the document's draw queue.
      withdraw = pdf.draws.enqueue(() => (pdf.motion.fast() ? NOT_NOW : drawRank(tierRef.current, nearRef.current, shownCanvas.current !== null, fromCentreRef.current())), () => {
        if (cancelled) return null;
        const canvas = createElement("canvas");
        canvas.width = size.width;
        canvas.height = size.height;
        const context = canvas.getContext("2d");
        if (!context) return null;
        const task = drawPdfPage(page, { canvasContext: context, canvas, viewport: page.getViewport({ scale: size.width / base.width }) });
        mark(marked, "draw", "drawing");
        // The browser may take a canvas's pixels (the app in the background, the graphics process restarting): the canvas
        // stays, its size too, and it is blank. Then there is no picture, whatever was drawn before. Watched from the
        // start: a canvas lost while it is still being drawn is not one to show when the draw ends.
        let settled = false;
        const lose = () => {
          if (shownCanvas.current === canvas) loseRef.current(canvas);
          else if (!settled) { task.cancel(); setLostCount((n) => n + 1); } // drawn again, through the queue
        };
        canvas.addEventListener("contextlost", lose);
        canvas.addEventListener("contextrestored", lose);
        task.promise.then(({ unshown: missing }) => {
          settled = true;
          // Finished as its page went out of reach: nothing to put on it.
          if (cancelled || !wantedRef.current) { releaseCanvas(canvas); return; }
          host.append(canvas);
          setUnshown(missing);
          const old = shownCanvas.current;
          shownCanvas.current = canvas;
          if (old) { forget.current(); releaseCanvas(old); }
          forget.current = pdf.pictures.hold({ pixels: canvas.width * canvas.height, wanted: () => wantedRef.current, fromCentre: () => fromCentreRef.current(), release: () => drop.current() });
          mark(marked, "picture", "sharp");
          pdf.previews.keep(pageNumber, canvas);
          mark(marked, "draw", "");
        }, () => {
          // Cancelled by the next zoom or by a more wanted page, or a page pdf.js cannot draw: the old picture stays.
          settled = true;
          releaseCanvas(canvas);
        });
        return { promise: task.promise, cancel: () => { mark(marked, "draw", "queued"); task.cancel(); } };
      });
    }, shown ? REDRAW_DELAY_MS : 0);
    return () => {
      cancelled = true;
      clearTimeout(timer);
      withdraw();
      mark(marked, "draw", "");
    };
  }, [wanted, page, base, boxWidth, boxHeight, pdf.draws, pdf.motion, pdf.previews, pdf.pictures, pageNumber, lostCount]);
  // Back in the app: a picture whose pixels went while it was away is no picture (an event may not have reached us in the
  // background), and what the queue holds is looked at again, the page on the screen first.
  useEffect(() => {
    if (!wanted) return;
    return onAppResume(() => {
      const shown = shownCanvas.current;
      if (shown && pixelsLost(shown)) loseRef.current(shown);
      pdf.draws.reconsider();
    });
  }, [wanted, pdf.draws]);
  // A page that came on the screen may now be more wanted than the one being drawn.
  useEffect(() => { pdf.draws.reconsider(); }, [tier, near, pdf.draws]);

  // Out of reach: the picture comes off the page (a canvas left there is still composited as the view scrolls) and is the
  // document's to keep or let go; what was decoded to draw it goes now. Back in reach: it goes on again before the next
  // frame, unless the browser took its pixels meanwhile.
  useLayoutEffect(() => {
    const shown = shownCanvas.current;
    if (wanted) {
      if (!shown) return;
      if (pixelsLost(shown)) { loseRef.current(shown); return; }
      canvasHost.current?.append(shown);
      mark(root.current, "picture", "sharp");
      return;
    }
    shown?.remove();
    mark(root.current, "picture", "");
    pdf.pictures.trim();
    page?.cleanup();
  }, [wanted, page, pdf.pictures]);
  // The picture is of the document it was drawn from: when the document goes (or the view does) it goes too.
  useEffect(() => () => drop.current(), [pdf.doc]);

  // The text, selectable, while the page is near. The text queue decides when it is laid and when it goes.
  useEffect(() => {
    const host = textHost.current;
    if (!near || !page || !host) return;
    return pdf.text.lay({
      host,
      of: scanLines?.length ? scanLines : page,
      content: async () => scanLines?.length
        ? textContentOfLines(scanLines, page.getViewport({ scale: 1 }), INK_PAGE_UNITS) as unknown as TextContent
        : page.getTextContent({ includeMarkedContent: true, disableNormalization: true }),
      viewport: () => page.getViewport({ scale: Math.max(0.1, scaleRef.current) }),
      priority: () => drawRank(tierRef.current, nearRef.current, false, fromCentreRef.current()),
    });
  }, [near, page, pdf.text, scanLines]);

  // The links, in percent of the page.
  useEffect(() => {
    if (!near || !page || !base) {
      if (!near) setLinks((cur) => (cur.length === 0 ? cur : []));
      return;
    }
    let off = false;
    page.getAnnotations({ intent: "display" }).then((annotations) => {
      if (off) return;
      setLinks(pageLinkBoxes(
        annotations,
        base,
        (rect) => [...base.convertToViewportPoint(rect[0]!, rect[1]!), ...base.convertToViewportPoint(rect[2]!, rect[3]!)],
        (url) => pdf.core.createValidAbsoluteUrl(url, undefined, { addDefaultProtocol: true })?.href ?? null,
      ));
    }, () => {});
    return () => { off = true; };
  }, [near, page, base, pdf.core]);

  const goTo = async (dest: unknown) => {
    try {
      const explicit = typeof dest === "string" ? await pdf.doc.getDestination(dest) : dest;
      const target: unknown = Array.isArray(explicit) ? explicit[0] : null;
      const index = typeof target === "number" ? target : target && typeof target === "object" ? await pdf.doc.getPageIndex(target as Parameters<typeof pdf.doc.getPageIndex>[0]) : null;
      if (index !== null) onGoToPage(index + 1);
    } catch {
      // A destination that does not resolve goes nowhere.
    }
  };

  return (
    <div ref={root} className="pdf-page-bg" data-pdf-page={pageNumber} data-pdf-tier={tier} style={{ "--pdf-scale": String(scale || 1) } as CSSProperties}>
      <div ref={previewHost} className="pdf-page-preview" />
      <div ref={canvasHost} className="pdf-page-canvas" data-loading={`${pageNumber} · ${t("Loading…")}`} />
      <div ref={textHost} className="pdf-text-layer" {...(scanLines?.length ? { "data-pdf-text": "ocr" } : {})} />
      {unshown && <p className="pdf-page-unshown" role="status">{t("Part of this page cannot be shown. If you are offline, open the file again once connected.")}</p>}
      {links.length > 0 && (
        <div className="pdf-link-layer">
          {links.map((link, i) => (
            <Link
              key={i}
              className="pdf-link"
              style={{ "--pdf-link-left": `${link.left}%`, "--pdf-link-top": `${link.top}%`, "--pdf-link-width": `${link.width}%`, "--pdf-link-height": `${link.height}%` } as CSSProperties}
              {...(link.href
                ? { href: link.href, target: "_blank", rel: "noopener noreferrer" }
                : { href: "#", onClick: (e: { preventDefault(): void }) => { e.preventDefault(); void goTo(link.dest); } })}
            />
          ))}
        </div>
      )}
    </div>
  );
}
