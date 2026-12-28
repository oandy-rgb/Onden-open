// Reading the PDF pages of the open note that have no text yet (lib/pdf/ocr.ts readMissingPageText): started when the 「手寫」 tab
// has its files open, at most OCR_PAGES_PER_RUN pages a run, stopped by 「停止」 or by leaving the note (the next opening goes on
// from the pages still to read). Also keeps the note's recognised lines (`pdf_lines` pages of source "ocr") for the text layer and
// the 「劃線」 tool of a scanned page (PdfPageBackground / PdfMarkLayer `scanLines`).
//
// Only where the note can be changed (`enabled`: not read-only, online — the lines are written to the server as they are read).
// tesseract.js loads only when a page has no text layer (lib/pdf/ocrEngine.ts, a lazy chunk).

import { useCallback, useEffect, useRef, useState } from "react";
import type { NotePageEntry, PdfLine, PdfLinesByPage } from "@onden/markdown/note-pages";
import { createElement } from "../../lib/documentAccess";
import type { LoadedPdf } from "../../components/pdf";
import { drawPdfPage, pageLinesOf, readMissingPageText, readPdfPageText, tesseractEngine, type OcrOutcome, type OcrProgress, type OcrTarget } from "../../lib/pdf";

/** A recognised page is drawn this many pixels wide at most (about 250 dpi for an A4 page): enough for small print, small enough for a
 *  phone's memory. */
const OCR_PICTURE_WIDTH = 2000;

/** What the person sees of the reading. */
export type ScanReading =
  | { state: "idle" }
  | { state: "reading"; progress: OcrProgress }
  | { state: "ended"; outcome: OcrOutcome["state"]; left: number }
  | { state: "failed" };

/** The note's pages that are a PDF's, with their open file, as reading targets. */
function targetsOf(entries: ReadonlyMap<string, NotePageEntry>, opened: Readonly<Record<string, LoadedPdf | null>>): OcrTarget[] {
  return [...entries.values()].flatMap((entry) => {
    const pdf = entry.pdf && opened[entry.pdf.file];
    if (!entry.pdf || !pdf) return [];
    const n = entry.pdf.page;
    return [{
      key: entry.key,
      readLines: async () => pageLinesOf(await pdf.doc.getPage(n)),
      picture: async () => {
        const page = await pdf.doc.getPage(n);
        const base = page.getViewport({ scale: 1 });
        const viewport = page.getViewport({ scale: Math.min(4, OCR_PICTURE_WIDTH / base.width) });
        const canvas = createElement("canvas");
        canvas.width = Math.round(viewport.width);
        canvas.height = Math.round(viewport.height);
        const context = canvas.getContext("2d");
        if (!context) throw new Error("no canvas");
        const { unshown } = await drawPdfPage(page, { canvasContext: context, canvas, viewport }).promise;
        return { picture: canvas, unshown, release: () => { canvas.width = 0; canvas.height = 0; } };
      },
    }];
  });
}

/** The recognised lines of each page (source "ocr" only: a page with a text layer draws the file's own). */
const scanLinesOf = (pages: PdfLinesByPage): Record<string, PdfLine[]> =>
  Object.fromEntries(Object.entries(pages).flatMap(([key, page]) => (page.source === "ocr" && page.lines.length > 0 ? [[key, page.lines]] : [])));

export function useScanReading(nodeId: string, entries: ReadonlyMap<string, NotePageEntry>, opened: Readonly<Record<string, LoadedPdf | null>>, { enabled, settled }: { enabled: boolean; settled: boolean }) {
  const [reading, setReading] = useState<ScanReading>({ state: "idle" });
  const [scanLines, setScanLines] = useState<Record<string, PdfLine[]>>({});
  const run = useRef<AbortController | null>(null);
  const inputs = useRef({ entries, opened });
  inputs.current = { entries, opened };

  const start = useCallback(async () => {
    run.current?.abort();
    const controller = new AbortController();
    run.current = controller;
    try {
      const outcome = await readMissingPageText(nodeId, targetsOf(inputs.current.entries, inputs.current.opened), {
        engine: tesseractEngine,
        signal: controller.signal,
        onProgress: (progress) => { if (!controller.signal.aborted && progress.total > 0) setReading({ state: "reading", progress }); },
        onPage: (key, page) => setScanLines((cur) => ({ ...cur, ...scanLinesOf({ [key]: page }) })),
      });
      if (run.current !== controller) return;
      // Nothing read this time — every page has text, or the note's text is already full (said once, the run that filled it): no bar.
      setReading(outcome.read === 0 && (outcome.state === "done" || outcome.state === "full") ? { state: "idle" } : { state: "ended", outcome: outcome.state, left: outcome.left });
    } catch {
      if (run.current === controller && !controller.signal.aborted) setReading({ state: "failed" });
    }
  }, [nodeId]);

  // The lines already stored, then the pages still to read.
  useEffect(() => {
    if (!settled) return;
    let off = false;
    readPdfPageText(nodeId).then((stored) => {
      if (off) return;
      setScanLines(scanLinesOf(stored.lines));
      if (enabled) void start();
    }, () => {});
    return () => { off = true; run.current?.abort(); run.current = null; };
  }, [nodeId, settled, enabled, start]);

  const stop = useCallback(() => {
    const controller = run.current;
    if (!controller) return;
    controller.abort();
    run.current = null;
    setReading((cur) => (cur.state === "reading" ? { state: "ended", outcome: "stopped", left: cur.progress.left } : cur));
  }, []);

  const dismiss = useCallback(() => setReading({ state: "idle" }), []);
  return { reading, scanLines, stop, more: start, dismiss };
}
