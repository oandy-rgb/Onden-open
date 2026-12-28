// Reading the text of a note's PDF pages that have none yet: a page with its own text layer gets its lines from it; only a page with
// no text (a scan, a photo of a page) is recognised from its picture (text recognition, OCR). In the browser, page by page, each page
// written as soon as it is read (pdfPageText addPdfPageLines): stopping — the 「停止」 button, closing the note — loses at most the
// page being read, and the next run (the next time the note's 「手寫」 tab opens) starts from the pages still without an entry.
//
// Which pages are still to read: a page of the note's PDFs with no entry in `pdf_lines` and none in `pdf_text` (a note made before
// `pdf_lines` has text for its text pages). A page read with no text at all (a picture, a blank page) is stored with no lines, so it
// is not read again. A page drawn with a picture missing (drawPage.ts) is stored like any other when its words can still be read;
// with none it is not stored (the next run reads it) and is not counted as left: it says itself what is missing. At most `limit` pages a run: a long scan is read in parts, each started by the person (「繼續辨識」).
//
// The engine is given (an OcrEngine: tesseract.js in the app, ocrEngine.ts; a stand-in in tests) and made only when a page needs it,
// so a PDF with text never loads it. Handwriting is not recognised here (the AI looks at it, docs/agents/decisions-canvas.md).

import { INK_PAGE_UNITS } from "@onden/markdown/ink";
import type { PdfLine, PdfLinesByPage, PdfPageLines } from "@onden/markdown/note-pages";
import { PDF_TEXT_CHAR_LIMIT } from "@onden/markdown/contract";
import { addPdfPageLines, readPdfPageText, type StoredPdfPageText } from "./pdfPageText";

/** A line the engine recognised: its text, its box in the picture's pixels, its confidence (0–100). */
type OcrLine = { text: string; bbox: { x0: number; y0: number; x1: number; y1: number }; confidence: number };
/** What the engine read on one picture. */
export type OcrResult = { lines: OcrLine[]; confidence: number };
/** A picture of a page to recognise, `width` × `height` pixels (a canvas). */
export type OcrPicture = { width: number; height: number };

/** A text recogniser. `name` is stored with what it read (`engine` of a page's lines). */
export interface OcrEngine {
  readonly name: string;
  recognize(picture: OcrPicture): Promise<OcrResult>;
  /** Lets go of it (its worker). */
  close(): Promise<void>;
}

/** One page of the note to read: its key, its own text layer's lines (pdfjs, pageLinesOf), its picture for recognition. */
export type OcrTarget = {
  key: string;
  readLines(): Promise<PdfLine[]>;
  /** The page drawn for recognition; `release` lets go of its pixels; `unshown`: the picture is missing something. */
  picture(): Promise<{ picture: OcrPicture; release(): void; unshown?: boolean }>;
};

/** Where a run is, for the person: pages read so far and pages this run means to read; `left`: pages another run would go on to
 *  (not those passed over for a missing picture). */
export type OcrProgress = { done: number; total: number; left: number; recognising: boolean };
/** How a run ended: every page read ("done"), the run's limit reached with pages left ("more"), stopped ("stopped"), the note's
 *  text full (PDF_TEXT_CHAR_LIMIT, "full"). */
export type OcrOutcome = { state: "done" | "more" | "stopped" | "full"; read: number; left: number; lines: PdfLinesByPage };

/** At most this many pages a run before the person is asked to go on. */
export const OCR_PAGES_PER_RUN = 20;
/** A recognised line below this confidence (0–100) is left out: noise from a picture, a stain, a frame. */
const MIN_LINE_CONFIDENCE = 30;

/** The run prefix of a page key (`"pdf:3"` → `"pdf"`), or null when the key has none. */
function runPrefixOf(key: string): string | null {
  const colon = key.lastIndexOf(":");
  return colon > 0 ? key.slice(0, colon) : null;
}

/** Whether `stored.texts` already holds whole-run text under the page's run prefix (e.g. a server-converted PDF note whose
 *  `pdf_text` keeps the whole document under `"pdf"` while page keys are `"pdf:1"`, `"pdf:2"`, …). */
function hasWholeRunText(key: string, texts: Readonly<Record<string, string>>): boolean {
  const prefix = runPrefixOf(key);
  return prefix !== null && typeof texts[prefix] === "string" && texts[prefix]!.trim().length > 0;
}

/** Ends the `engine` of a page read since a picture that could not be shown stopped being read as a blank page. */
const CHECKED_PICTURE = " +checked";

/** A page recognition left with no lines before then: a scan whose picture could not be decoded was stored so, and is read
 *  once more (it is then stored with CHECKED_PICTURE, lines or not). */
function readBlankUnchecked(page: PdfPageLines | undefined): boolean {
  return page?.source === "ocr" && !page.unstored && page.lines.length === 0 && page.engine !== undefined && !page.engine.endsWith(CHECKED_PICTURE);
}

/** The pages of `targets` still without text in `stored`. */
function pagesToRead(targets: readonly OcrTarget[], stored: StoredPdfPageText): OcrTarget[] {
  return targets.filter((t) => (!(t.key in stored.lines) || readBlankUnchecked(stored.lines[t.key])) && !(t.key in stored.texts) && !hasWholeRunText(t.key, stored.texts));
}

/** The engine's lines on a `picture` as page lines (page units: INK_PAGE_UNITS wide, the picture is the whole page). */
function ocrLinesToPage(result: OcrResult, picture: OcrPicture): PdfLine[] {
  const k = picture.width > 0 ? INK_PAGE_UNITS / picture.width : 1;
  return result.lines.flatMap((line) => {
    // Chinese is recognised a character at a time, with a space between characters: no space between two Han characters.
    const text = line.text.replace(/\s+/g, " ").replace(/(?<=[\p{Script=Han}\u3000-\u303f\uff00-\uffef]) (?=[\p{Script=Han}\u3000-\u303f\uff00-\uffef])/gu, "").trim();
    if (!text || line.confidence < MIN_LINE_CONFIDENCE) return [];
    const { x0, y0, x1, y1 } = line.bbox;
    return [{ text, box: [x0 * k, y0 * k, Math.max(0, x1 - x0) * k, Math.max(0, y1 - y0) * k] as [number, number, number, number] }];
  });
}

/** Reads the pages of note `nodeId` among `targets` that have no text yet, at most `limit`, writing each as it is read. A page
 *  whose picture is missing something and shows no words is passed over and does not count.
 *  `engine` makes the recogniser (called once, only when a page has no text layer); `signal` stops between pages (and drops the page
 *  being read); `onPage` hears of each page written. Resolves how it ended and the lines it wrote; rejects when the note's text cannot be read or written (what was written
 *  before stays). The engine is closed before it resolves. */
export async function readMissingPageText(nodeId: string, targets: readonly OcrTarget[], { engine: makeEngine, limit = OCR_PAGES_PER_RUN, signal, onProgress, onPage }: {
  engine: () => Promise<OcrEngine>;
  limit?: number;
  signal?: AbortSignal;
  onProgress?: (progress: OcrProgress) => void;
  /** A page was written (as kept). */
  onPage?: (key: string, page: PdfPageLines) => void;
}): Promise<OcrOutcome> {
  const stored = await readPdfPageText(nodeId, { fallback: false });
  const pending = pagesToRead(targets, stored);
  // A note that already holds as much text as it may reads nothing (nothing it read could be kept); the run ended quietly.
  const held = Object.values(stored.texts).reduce((total, text) => total + text.length, 0);
  const run = held >= PDF_TEXT_CHAR_LIMIT ? [] : pending;
  const total = Math.min(run.length, limit);
  if (run.length === 0 && pending.length > 0) return { state: "full", read: 0, left: pending.length, lines: {} };
  const written: PdfLinesByPage = {};
  let engine: OcrEngine | null = null;
  let read = 0;
  /** Pages still to read that were set aside unread because the note's text filled (addPdfPageLines `unreadIfFull`). */
  let setAside = 0;
  /** Pages drawn with a picture missing and no words to read: not stored, and nothing another run can be asked to do. */
  let passed = 0;
  const left = () => pending.length - read - setAside - passed;
  const end = (state: OcrOutcome["state"]): OcrOutcome => ({ state, read, left: left(), lines: written });
  try {
    for (const target of run) {
      if (read >= limit) break;
      if (signal?.aborted) return end("stopped");
      onProgress?.({ done: read, total, left: left(), recognising: false });
      let page: PdfPageLines;
      const own = await target.readLines();
      if (own.length > 0) page = { source: "pdf", lines: own };
      else {
        onProgress?.({ done: read, total, left: left(), recognising: true });
        const { picture, release, unshown } = await target.picture();
        try {
          if (signal?.aborted) return end("stopped");
          engine ??= await makeEngine();
          const result = await engine.recognize(picture);
          const lines = ocrLinesToPage(result, picture);
          if (unshown && lines.length === 0) { passed++; continue; }
          page = { source: "ocr", engine: `${engine.name}${CHECKED_PICTURE}`, confidence: result.confidence, lines };
        } finally {
          release();
        }
      }
      if (signal?.aborted) return end("stopped");
      // Every page still to read after this one (in this run or a later one): if this page fills the note, nothing of them could be kept,
      // so they are set aside in the same write and no later opening reads (or starts the engine for) any of them.
      const rest = pending.slice(pending.indexOf(target) + 1).map((p) => p.key);
      const { added, full } = await addPdfPageLines(nodeId, { [target.key]: page }, { unreadIfFull: rest });
      Object.assign(written, added);
      if (added[target.key]?.lines.length) onPage?.(target.key, added[target.key]!);
      read++;
      if (full) { setAside = rest.length; return end("full"); }
    }
    onProgress?.({ done: read, total, left: left(), recognising: false });
    return end(left() > 0 ? "more" : "done");
  } finally {
    await engine?.close().catch(() => undefined);
  }
}
