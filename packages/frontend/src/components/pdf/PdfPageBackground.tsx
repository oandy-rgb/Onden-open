// One PDF page as the page book's background: pdf.js draws the page into a canvas, its text into a
// selectable layer, and its links into a layer of anchors. It is the shell's side of the book's
// `background` slot (pagebook/PageBook.tsx) — the book knows nothing of PDF.
//
// Only a page near the screen (`near`) or in the look-ahead of the scroll (`tier`, lib/ink/pageDrawPlan.ts)
// draws. A page near the screen has a sharp picture, the text layer and the links; a page only ahead has a
// cheap picture (half a canvas pixel per CSS pixel: drawn in about an eighth of the time, a twentieth of the pixels)
// that the sharp one replaces when the page comes near — the same swap a zoom makes. A page in neither lets
// go of its pixels, so a long PDF costs what is on the screen plus a bounded look-ahead. Pictures are
// drawn through the document's queue (drawQueue.ts): one at a time, the page on the screen first.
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

import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { pictureCanvasSize, pixelRatio, type DrawTier } from "../../lib/ink";
import { createElement } from "../../lib/documentAccess";
import { t } from "../../lib/i18n";
import { onAppResume } from "../../lib/appResume";
import { onDocument, onWindow } from "../../lib/globalEvents";
import { Link } from "../ui";
import { INK_PAGE_UNITS } from "@onden/markdown/ink";
import type { PdfLine } from "@onden/markdown/note-pages";
import { textContentOfLines } from "../../lib/pdf";
import { pageLinkBoxes, type PdfLinkBox } from "./pageLinks";
import { drawRank } from "./drawQueue";
import type { LoadedPdf, PdfPage } from "./usePdfDocument";
import "./PdfPageBackground.css";

/** A zoom burst (a wheel, a pinch) redraws once, this long after it stops. */
const REDRAW_DELAY_MS = 120;
/** A canvas within this fraction of the wanted pixel width is kept. */
const REDRAW_TOLERANCE = 0.05;
/** The text layer's glyph widths are measured at a scale; re-measure this long after a zoom settles. */
const TEXT_REMEASURE_DELAY_MS = 250;

export interface PdfPageBackgroundProps {
  pdf: LoadedPdf;
  pageNumber: number;
  /** The page's box in CSS px at the current zoom (PageContext.box). */
  box: { width: number; height: number };
  /** On or near the screen (PageContext.near): sharp picture, text and links. */
  near: boolean;
  /** Where the page is in the draw plan (PageContext.tier): `ahead` is worth a cheap picture. */
  tier: DrawTier;
  /** A link inside the document was followed. */
  onGoToPage: (pageNumber: number) => void;
  /** The page's recognised lines when the file has no text on it (a scan): its text layer is made of them. */
  scanLines?: readonly PdfLine[] | null;
}

/** While a text selection is being made the layer's `.endOfContent` covers the layer, so a drag
 *  across blank space keeps selecting instead of jumping (pdf.js's TextLayerBuilder does the same). */
function bindSelecting(container: HTMLElement, end: HTMLElement): () => void {
  const reset = () => {
    container.append(end);
    container.classList.remove("selecting");
  };
  const begin = () => container.classList.add("selecting");
  container.addEventListener("pointerdown", begin);
  const stops = [onDocument("pointerup", reset), onWindow("blur", reset), onDocument("keyup", reset)];
  return () => {
    container.removeEventListener("pointerdown", begin);
    for (const stop of stops) stop();
  };
}

type TextLayerHandle = InstanceType<LoadedPdf["core"]["TextLayer"]>;
type RenderTask = ReturnType<PdfPage["render"]>;

/** Signals for tests and diagnostics: the picture on the page and where its draw is (set on the element, no re-render). */
const mark = (el: HTMLElement | null, name: "picture" | "draw", value: string) => el?.setAttribute(`data-pdf-${name}`, value);

export function PdfPageBackground({ pdf, pageNumber, box, near, tier, onGoToPage, scanLines }: PdfPageBackgroundProps) {
  /** The page object, with the document it came from: a page of another document is not this one's. */
  const [loaded, setLoaded] = useState<{ doc: LoadedPdf["doc"]; page: PdfPage } | null>(null);
  const page = loaded?.doc === pdf.doc ? loaded.page : null;
  /** Counts the pictures the browser took the pixels of: each asks the picture effect to draw again. */
  const [lostCount, setLostCount] = useState(0);
  const [picture, setPicture] = useState<"cheap" | "sharp" | null>(null);
  const [links, setLinks] = useState<PdfLinkBox[]>([]);
  const root = useRef<HTMLDivElement | null>(null);
  const canvasHost = useRef<HTMLDivElement | null>(null);
  const textHost = useRef<HTMLDivElement | null>(null);
  const shownCanvas = useRef<HTMLCanvasElement | null>(null);
  const textLayer = useRef<TextLayerHandle | null>(null);
  const base = useMemo(() => page?.getViewport({ scale: 1 }) ?? null, [page]);
  /** CSS px per PDF unit now. */
  const scale = base ? box.width / base.width : 0;
  const scaleRef = useRef(scale);
  scaleRef.current = scale;
  const tierRef = useRef(tier);
  tierRef.current = tier;
  const nearRef = useRef(near);
  nearRef.current = near;
  const loseRef = useRef<(canvas: HTMLCanvasElement) => void>(() => {});
  loseRef.current = (canvas) => {
    if (shownCanvas.current !== canvas) return;
    canvas.remove();
    canvas.width = 0;
    canvas.height = 0;
    shownCanvas.current = null;
    setPicture(null);
    mark(root.current, "picture", "");
    setLostCount((n) => n + 1);
  };
  const { width: boxWidth, height: boxHeight } = box;
  /** What a picture is wanted at: sharp near the screen, cheap only ahead, none far away. */
  const inReach = near || tier === "onScreen" || tier === "near";
  // A flick can skip the entire look-ahead. Finish the small picture first, even
  // if it began ahead of the screen; keep it visible during the sharp pass.
  const sharpSize = inReach && pictureCanvasSize(box, pixelRatio(), "sharp");
  const firstPass = sharpSize && sharpSize.width * sharpSize.height > 1_500_000 && !picture;
  const preview = picture === "cheap";
  const wanted = inReach && !firstPass ? "sharp" : inReach || tier === "ahead" ? "cheap" : null;
  // Forget the previous visit before rendering a far sheet. Its canvas is released below.
  if (wanted === null && picture !== null) setPicture(null);


  // The page object, once the page is first near.
  useEffect(() => {
    if (!wanted || page) return;
    let off = false;
    const doc = pdf.doc;
    doc.getPage(pageNumber).then((p) => { if (!off) setLoaded({ doc, page: p }); }, () => {});
    return () => { off = true; };
  }, [wanted, page, pdf.doc, pageNumber]);

  // The picture. A zoom, or a page coming near after a cheap picture, redraws it at the new resolution once that
  // has settled; the new canvas replaces the old only when it is finished.
  useEffect(() => {
    const host = canvasHost.current;
    if (!wanted || !page || !base || !host) return;
    const size = pictureCanvasSize({ width: boxWidth, height: boxHeight }, pixelRatio(), wanted === "sharp" ? "sharp" : "cheap");
    const marked = root.current;
    const shown = shownCanvas.current;
    if (shown && Math.abs(shown.width / size.width - 1) <= REDRAW_TOLERANCE) return;
    let cancelled = false;
    let withdraw = () => {};
    const timer = setTimeout(() => {
      mark(marked, "draw", "queued");
      // Its turn in the document's draw queue.
      withdraw = pdf.draws.enqueue(() => drawRank(tierRef.current, nearRef.current, shownCanvas.current !== null), () => {
        if (cancelled) return null;
        const canvas = createElement("canvas");
        canvas.width = size.width;
        canvas.height = size.height;
        const context = canvas.getContext("2d");
        if (!context) return null;
        const task: RenderTask = page.render({ canvasContext: context, canvas, viewport: page.getViewport({ scale: size.width / base.width }) });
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
        task.promise.then(() => {
          settled = true;
          if (cancelled) { canvas.width = 0; canvas.height = 0; return; }
          host.append(canvas);
          const old = shownCanvas.current;
          shownCanvas.current = canvas;
          if (old) { old.remove(); old.width = 0; old.height = 0; }
          mark(marked, "picture", wanted);
          setPicture(wanted);
          mark(marked, "draw", "");
        }, () => {
          // Cancelled by the next zoom or by a more wanted page, or a page pdf.js cannot draw: the old picture stays.
          settled = true;
          canvas.width = 0;
          canvas.height = 0;
        });
        return { promise: task.promise, cancel: () => { mark(marked, "draw", "queued"); task.cancel(); } };
      });
    }, shown && !preview ? REDRAW_DELAY_MS : 0);
    return () => {
      cancelled = true;
      clearTimeout(timer);
      withdraw();
      mark(marked, "draw", "");
    };
  }, [wanted, page, base, boxWidth, boxHeight, pdf.draws, lostCount, preview]);
  // Back in the app: a picture whose pixels went while it was away is no picture (an event may not have reached us in the
  // background), and what the queue holds is looked at again, the page on the screen first.
  useEffect(() => {
    if (!wanted) return;
    return onAppResume(() => {
      const shown = shownCanvas.current;
      if (shown && shown.getContext("2d")?.isContextLost?.()) loseRef.current(shown);
      pdf.draws.reconsider();
    });
  }, [wanted, pdf.draws]);
  // A page that came on the screen may now be more wanted than the one being drawn.
  useEffect(() => { pdf.draws.reconsider(); }, [tier, near, pdf.draws]);

  // Out of reach: let go of the pixels.
  useEffect(() => {
    if (wanted) return;
    const shown = shownCanvas.current;
    if (shown) { shown.remove(); shown.width = 0; shown.height = 0; shownCanvas.current = null; }
    mark(root.current, "picture", "");
    page?.cleanup();
  }, [wanted, page]);
  // The picture is of the document it was drawn from: when the document goes (or the view does) it goes too.
  useEffect(() => () => {
    const shown = shownCanvas.current;
    if (shown) { shown.remove(); shown.width = 0; shown.height = 0; shownCanvas.current = null; }
  }, [pdf.doc]);

  // The text, selectable, drawn once while the page is near.
  useEffect(() => {
    const container = textHost.current;
    if (!near || firstPass || !page || !container) return;
    let cancelled = false;
    let unbind = () => {};
    const layer = new pdf.core.TextLayer({
      textContentSource: scanLines?.length
        ? textContentOfLines(scanLines, page.getViewport({ scale: 1 }), INK_PAGE_UNITS) as unknown as Awaited<ReturnType<PdfPage["getTextContent"]>>
        : page.streamTextContent({ includeMarkedContent: true, disableNormalization: true }),
      container,
      viewport: page.getViewport({ scale: Math.max(0.1, scaleRef.current) }),
    });
    textLayer.current = layer;
    layer.render().then(() => {
      if (cancelled) return;
      const end = createElement("div");
      end.className = "endOfContent";
      container.append(end);
      unbind = bindSelecting(container, end);
    }, () => {});
    return () => {
      cancelled = true;
      unbind();
      layer.cancel();
      textLayer.current = null;
      container.replaceChildren();
      container.removeAttribute("style");
      container.removeAttribute("data-main-rotation");
      container.classList.remove("selecting");
    };
  }, [near, firstPass, page, pdf.core, scanLines]);
  useEffect(() => {
    const layer = textLayer.current;
    if (!layer || !page || !scale) return;
    const timer = setTimeout(() => layer.update({ viewport: page.getViewport({ scale }) }), TEXT_REMEASURE_DELAY_MS);
    return () => clearTimeout(timer);
  }, [page, scale, firstPass]);

  // The links, in percent of the page.
  useEffect(() => {
    if (!near || firstPass || !page || !base) {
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
  }, [near, firstPass, page, base, pdf.core]);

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
      <div ref={canvasHost} className="pdf-page-canvas" data-loading={`${pageNumber} · ${t("Loading…")}`} />
      <div ref={textHost} className="pdf-text-layer" {...(scanLines?.length ? { "data-pdf-text": "ocr" } : {})} />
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
