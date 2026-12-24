import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { usePageTextDrag } from "../../hooks/usePageTextDrag";
import { useDismiss } from "../../hooks/useEscapeKey";
import { itemsOfLines, locateQuote, quoteBetween, textItemsOf, type PageQuote, type PageRect, type PageTextItem } from "../../lib/pdf";
import type { PdfLine } from "@onden/markdown/note-pages";
import { fingerSurface } from "../../lib/ink";
import { useT } from "../../lib/i18n";
import { classNames } from "../../lib/utils";
import { Pressable } from "../ui";
import type { LoadedPdf } from "./usePdfDocument";
import "./PdfMarkLayer.css";

// The highlights of one PDF page of a note (the 「劃線」 tool): each is an excerpt in the note's text (or in a child note it
// became), and its marks are found again on the page's text each time the page is read (lib/pdf/locateQuote) — nothing
// about where it is is stored. A highlight whose passage cannot be found on the page has no mark. A scanned page (no text in the
// file) is read from its recognised lines (`scanLines`, lib/pdf/ocr.ts): the same finding and picking, over those lines.
//
// With the tool on, a drag over the text picks a passage (a pen, the mouse, and a finger unless fingers only scroll);
// letting go offers 「劃線」. A tap on a mark offers what can be done with that highlight (「移除」, 「→ 卡片」). With the tool
// off the marks are only shown and take no pointer, so the pen draws over them.

/** A highlight of this page: an excerpt, and what may be done with it here (absent: not here). */
export type PdfPageMark = { key: string; quote: PageQuote; remove?: () => void; toCard?: () => void };

type Props = {
  pdf: LoadedPdf;
  pageNumber: number;
  pageSize: { width: number; height: number };
  /** The page is near the screen: its text is read only then. */
  near: boolean;
  /** The 「劃線」 tool is selected. */
  active: boolean;
  /** "Only scroll" for fingers (lib/ink/inputPolicy). */
  stylusOnly: boolean;
  marks: readonly PdfPageMark[];
  /** Write the picked passage as a highlight; absent where the note cannot be changed. */
  onHighlight?: (quote: Required<PageQuote>) => void;
  onPenSeen?: () => void;
  /** The page's recognised lines when the file has no text on it (a scan). */
  scanLines?: readonly PdfLine[] | null;
};

const pct = (n: number, of: number) => `${(n / of) * 100}%`;

/** The page's text runs, read once while the page is near and something needs them; a page whose file has no text runs is read
 *  from its recognised lines (`scanLines`) when it has them. */
function usePageText(pdf: LoadedPdf, pageNumber: number, unitsWide: number, wanted: boolean, scanLines: readonly PdfLine[] | null | undefined): PageTextItem[] | null {
  const own = useOwnPageText(pdf, pageNumber, unitsWide, wanted);
  return useMemo(() => (own && own.length === 0 && scanLines?.length ? itemsOfLines(scanLines) : own), [own, scanLines]);
}

function useOwnPageText(pdf: LoadedPdf, pageNumber: number, unitsWide: number, wanted: boolean): PageTextItem[] | null {
  const [read, setRead] = useState<{ doc: LoadedPdf["doc"]; items: PageTextItem[] } | null>(null);
  const items = read?.doc === pdf.doc ? read.items : null;
  useEffect(() => {
    if (!wanted || items) return;
    let off = false;
    const doc = pdf.doc;
    void (async () => {
      try {
        const page = await doc.getPage(pageNumber);
        const content = await page.getTextContent();
        if (!off) setRead({ doc, items: textItemsOf(content, page.getViewport({ scale: 1 }), unitsWide) });
      } catch {
        if (!off) setRead({ doc, items: [] }); // a page pdf.js cannot read has no text to mark
      }
    })();
    return () => { off = true; };
  }, [wanted, items, pdf.doc, pageNumber, unitsWide]);
  return items;
}

export default function PdfMarkLayer({ pdf, pageNumber, pageSize, near, active, stylusOnly, marks, onHighlight, onPenSeen, scanLines }: Props) {
  const t = useT();
  const rootRef = useRef<HTMLDivElement | null>(null);
  const items = usePageText(pdf, pageNumber, pageSize.width, near && (active || marks.length > 0), scanLines);
  const placed = useMemo(() => (items ? marks.flatMap((mark) => {
    const rects = locateQuote(items, mark.quote);
    return rects ? [{ mark, rects }] : [];
  }) : []), [items, marks]);
  const [picked, setPicked] = useState<(Required<PageQuote> & { rects: PageRect[] }) | null>(null);
  const [chosen, setChosen] = useState<string | null>(null);
  const shownChoice = placed.find((p) => p.mark.key === chosen) ?? null;
  useEffect(() => { if (!active) { setPicked(null); setChosen(null); } }, [active]);
  useDismiss(() => { setPicked(null); setChosen(null); }, active && (picked !== null || shownChoice !== null));

  const pick = (from: { x: number; y: number }, to: { x: number; y: number }) => { setChosen(null); setPicked(items ? quoteBetween(items, from, to) : null); };
  const { handlers, dragging, fingerDrags } = usePageTextDrag({
    rootRef, pageSize, stylusOnly, onPenSeen,
    onDrag: pick, onDone: pick,
    onTap: (at) => {
      setPicked(null);
      const hit = placed.find((p) => p.rects.some((r) => at.x >= r.x && at.x <= r.x + r.w && at.y >= r.y - 4 && at.y <= r.y + r.h + 4));
      setChosen(hit && (hit.mark.remove || hit.mark.toCard) ? hit.mark.key : null);
    },
  });

  const barAt = picked && !dragging ? picked.rects[picked.rects.length - 1]! : shownChoice ? shownChoice.rects[shownChoice.rects.length - 1]! : null;
  const nearBottom = barAt ? barAt.y + barAt.h > pageSize.height * 0.9 : false;
  const done = () => { setPicked(null); setChosen(null); };

  if (!near) return null;
  return (
    <div ref={rootRef} className={classNames("pdf-mark-layer", active && "pdf-mark-layer--active")} data-pdf-mark-page={pageNumber}>
      {placed.flatMap(({ mark, rects }) => rects.map((r, i) => (
        <div key={`${mark.key}:${i}`} className={classNames("pdf-mark", mark.key === chosen && "pdf-mark--chosen")} style={{ "--ml": pct(r.x, pageSize.width), "--mt": pct(r.y, pageSize.height), "--mw": pct(r.w, pageSize.width), "--mh": pct(r.h, pageSize.height) } as CSSProperties} data-pdf-mark="" aria-hidden="true" />
      )))}
      {picked?.rects.map((r, i) => <div key={`picked:${i}`} className="pdf-mark pdf-mark--picked" style={{ "--ml": pct(r.x, pageSize.width), "--mt": pct(r.y, pageSize.height), "--mw": pct(r.w, pageSize.width), "--mh": pct(r.h, pageSize.height) } as CSSProperties} aria-hidden="true" />)}
      {active && (
        <div className={classNames("pdf-mark-capture", fingerDrags && "pdf-mark-capture--finger")} data-pdf-mark-capture="" ref={fingerSurface} {...handlers} />
      )}
      {active && barAt && (
        <div className={classNames("pdf-mark-bar", nearBottom && "pdf-mark-bar--above")} data-page-control="" role="toolbar" aria-label={t("Mark")}
          style={{ "--ml": pct(barAt.x, pageSize.width), "--mt": pct(barAt.y + barAt.h, pageSize.height), "--mb": pct(pageSize.height - barAt.y, pageSize.height) } as CSSProperties}
          onPointerDown={(e) => e.stopPropagation()}>
          {picked && onHighlight && <Pressable type="button" className="pdf-mark-action pdf-mark-action--main" onClick={() => { onHighlight(picked); done(); }}>{t("Mark")}</Pressable>}
          {!picked && shownChoice?.mark.toCard && <Pressable type="button" className="pdf-mark-action" onClick={() => { shownChoice.mark.toCard!(); done(); }}>{t("→ Card")}</Pressable>}
          {!picked && shownChoice?.mark.remove && <Pressable type="button" className="pdf-mark-action" onClick={() => { shownChoice.mark.remove!(); done(); }}>{t("Remove")}</Pressable>}
          <Pressable type="button" className="pdf-mark-action" onClick={done}>{t("Cancel")}</Pressable>
        </div>
      )}
    </div>
  );
}
