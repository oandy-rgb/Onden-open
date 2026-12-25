// The older form of a PDF note's drawing (the `ink_data` envelope's per-page `pages` and its `drawing` / `shape` records) read as pages in
// PAGE UNITS: what the browser shows for a note an older app saved, and what the server's PDF page conversion moves into `note_ink`
// (backend services/pdfPageConversion.ts), so both read it the same way. The writing half (page units → the older fields) stays in the
// frontend's lib/pdf/pageUnits.ts, which re-exports these.
//
// Reading the older form (pagesFromLegacy), per drawing record:
//   units = (record placement in the capture viewport + stroke point × frame
//            scale) × 1000 / capture-viewport width
// — the record's `boundingRect` carries the viewport it was captured in
// (`width`/`height`), `content.frame` the px box its points are local to (a
// record without one: recordFrame). A stroke keeps its id (drawingStrokeId),
// pressure, tool and erased intervals; its size scales like its points. A
// stroke that named no tool (saved before pressure was kept) was drawn as a
// constant-width line and stays one: tool "uniform". A shape record becomes an
// InkShape at the same units, a box shape inset by half its line width (as the
// engine always drew it). Text and area records are not drawings and are left
// alone. Strokes that only `pages[n]` holds (the record is gone) are kept as
// stored: they have no placement to convert.

import { decodeInk, encodeInk, inkHasContent, isInkReadOnly, type EraseInterval, type InkDocument, type InkEnvelope, type InkPoint, type InkShape, type InkShapeKind, type InkStroke } from "./inkFormat.js";
import { INK_PAGE_UNITS, currentUnits, legacyFingerprint, noteDoc, notePages, pdfPageOfKey, pdfPageRecord, type InkPages } from "./inkPages.js";
import { UNIFORM_TOOL_ID } from "./inkSvg.js";
import { INK_PAGE_KEY, pdfPageKey } from "./pageText.js";
import { highest } from "./appendAll.js";

/** One freehand polyline of a drawing record, in capture-frame-local px (`p`: pen pressure, when the pen reported it). */
export interface PdfRecordStroke {
  points: Array<{ x: number; y: number; p?: number }>;
  color: string;
  width: number;
  toolId?: string;
}

/** The fields of a highlight record (the envelope's `annotations`; the older `pdf_annotations`) that the reading uses. The frontend's
 *  PdfHighlightRecord (lib/pdf/coords.ts) is one. */
export interface PdfInkRecord {
  id: string;
  type?: string;
  content?: {
    strokes?: PdfRecordStroke[];
    frame?: { w: number; h: number };
    shape?: { shapeType: InkShapeKind; strokeColor?: string; strokeWidth?: number; fill?: string; startPoint?: { x: number; y: number }; endPoint?: { x: number; y: number } };
  };
  position?: { boundingRect?: { x1: number; y1: number; x2: number; y2: number; width: number; height: number; pageNumber?: number } };
}

/** A PDF note's drawing state: its ink_data envelope, with the highlight
 *  records it carries. Envelopes saved before annotations moved in (W20) have
 *  none; their records still live in the legacy `pdf_annotations` attribute,
 *  read here and folded in — it is never written again, so the next save
 *  carries them in the envelope. */
export function decodePdfInk<A extends PdfInkRecord = PdfInkRecord>(inkRaw: string | null | undefined, legacyAnnotationsRaw: string | null | undefined): InkEnvelope<A> {
  const decoded = decodeInk<A>(inkRaw);
  const doc: InkEnvelope<A> = decoded.kind === "pdf" ? decoded.doc : { version: 1, pages: {} };
  if (doc.annotations) return doc;
  let legacy: unknown = null;
  if (legacyAnnotationsRaw) { try { legacy = JSON.parse(legacyAnnotationsRaw); } catch { /* unreadable: none */ } }
  return { ...doc, annotations: Array.isArray(legacy) ? legacy as A[] : [] };
}

/** stored stroke shape → ink. `groupId` is the highlight id; strokes within
 *  one drawing gesture get suffixed ids so each remains individually
 *  diffable. */
export function drawingStrokesToInk(groupId: string, strokes: readonly PdfRecordStroke[]): InkStroke[] {
  return strokes.map((s, i) => ({
    id: drawingStrokeId(groupId, i, strokes.length),
    points: s.points.map((p): InkPoint => (p.p === undefined ? [p.x, p.y] : [p.x, p.y, p.p])),
    color: s.color,
    size: s.width,
    toolId: s.toolId ?? "pen",
  }));
}

/** The stored id of stroke `index` of a drawing with `count` strokes. */
export function drawingStrokeId(groupId: string, index: number, count: number): string {
  return count === 1 ? groupId : `${groupId}:${index}`;
}

/** Page height / width when nothing on a page says (A4). */
const DEFAULT_RATIO = Math.SQRT2;

const finite = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n);
const isDirected = (kind: string) => kind === "line" || kind === "arrow";
const isInk = (a: PdfInkRecord) => a.type === "drawing" || a.type === "shape";
const pageOf = (a: PdfInkRecord) => a.position?.boundingRect?.pageNumber;

/** The record's capture frame (px). Older records carry none: recover it from
 *  the stroke extents, as the renderer always did. */
export function recordFrame(record: PdfInkRecord): { w: number; h: number } {
  const stored = record.content?.frame;
  if (stored) return stored;
  const strokes = record.content?.strokes ?? [];
  return {
    w: highest(1, strokes.flatMap((s) => s.points.map((p) => p.x))),
    h: highest(1, strokes.flatMap((s) => s.points.map((p) => p.y))),
  };
}

export const emptyPageDoc = (): InkDocument => ({ version: 1, strokes: [], erased: {}, page: { width: INK_PAGE_UNITS } });

// ── Older form → page units ────────────────────────────────────────────────

/** A placed record's geometry: its capture rect (px) and the units per px. */
function placement(record: PdfInkRecord) {
  const r = record.position?.boundingRect;
  if (!r || !finite(r.x1) || !finite(r.y1) || !finite(r.x2) || !finite(r.y2) || !finite(r.width) || r.width <= 0 || !finite(r.height) || r.height <= 0) return null;
  const width = r.x2 - r.x1, height = r.y2 - r.y1;
  if (!(width > 0) || !(height > 0)) return null;
  return { left: r.x1, top: r.y1, width, height, k: INK_PAGE_UNITS / r.width, ratio: r.height / r.width };
}

function strokesOfRecord(record: PdfInkRecord): InkStroke[] {
  const stored = record.content?.strokes ?? [];
  const at = placement(record);
  if (stored.length === 0 || !at) return [];
  const frame = recordFrame(record);
  const sx = at.width / frame.w, sy = at.height / frame.h;
  return drawingStrokesToInk(record.id, stored).map((s, i) => ({
    ...s,
    toolId: stored[i]!.toolId === undefined ? UNIFORM_TOOL_ID : s.toolId,
    size: s.size * sx * at.k,
    points: s.points.map((p) => {
      const x = (at.left + p[0] * sx) * at.k, y = (at.top + p[1] * sy) * at.k;
      return p.length >= 3 ? [x, y, p[2]!] : [x, y];
    }),
  }));
}

function shapeOfRecord(record: PdfInkRecord): InkShape | null {
  const data = record.content?.shape;
  const at = placement(record);
  if (!data || !at) return null;
  const width = finite(data.strokeWidth) ? data.strokeWidth : 2;
  const from = data.startPoint, to = data.endPoint;
  const directed = isDirected(data.shapeType) && from && to;
  const inset = Math.min(width / 2, at.width / 2, at.height / 2);
  const point = (x: number, y: number): [number, number] => [x * at.k, y * at.k];
  return {
    id: record.id,
    kind: data.shapeType,
    start: directed ? point(at.left + from.x * at.width, at.top + from.y * at.height) : point(at.left + inset, at.top + inset),
    end: directed ? point(at.left + to.x * at.width, at.top + to.y * at.height) : point(at.left + at.width - inset, at.top + at.height - inset),
    color: data.strokeColor ?? "#315f8f",
    size: width * at.k,
    ...(data.fill === "solid" ? { fill: "solid" as const } : {}),
  };
}

const copyIntervals = (iv: EraseInterval[]): EraseInterval[] => iv.map((x): EraseInterval => [x[0], x[1]]);

/** The pages of the older fields, in page units (see the header). */
export function pagesFromLegacy(env: InkEnvelope<PdfInkRecord>): InkPages {
  const numbers = new Set<number>(Object.keys(env.pages).map(Number));
  for (const a of env.annotations ?? []) if (isInk(a) && finite(pageOf(a))) numbers.add(pageOf(a)!);
  const out: InkPages = { version: 1, pages: {} };
  for (const n of [...numbers].sort((a, b) => a - b)) {
    const legacy = env.pages[n];
    const doc = emptyPageDoc();
    const shapes: InkShape[] = [];
    const seen = new Set<string>();
    let ratio: number | null = null;
    for (const record of env.annotations ?? []) {
      if (pageOf(record) !== n || !isInk(record)) continue;
      ratio ??= placement(record)?.ratio ?? null;
      if (record.type === "shape") {
        const shape = shapeOfRecord(record);
        if (shape && !seen.has(shape.id)) { seen.add(shape.id); shapes.push(shape); }
        continue;
      }
      for (const s of strokesOfRecord(record)) {
        if (seen.has(s.id)) continue;
        seen.add(s.id);
        doc.strokes.push(s);
      }
    }
    // What only pages[n] holds (its record is gone) has no placement: as stored.
    for (const s of legacy?.strokes ?? []) {
      if (seen.has(s.id)) continue;
      seen.add(s.id);
      doc.strokes.push(s);
    }
    for (const s of legacy?.shapes ?? []) {
      if (seen.has(s.id)) continue;
      seen.add(s.id);
      shapes.push(s);
    }
    for (const s of doc.strokes) {
      const iv = legacy?.erased[s.id];
      if (iv?.length) doc.erased[s.id] = copyIntervals(iv);
    }
    if (shapes.length > 0) doc.shapes = shapes;
    if (inkHasContent(doc)) out.pages[pdfPageKey(n)] = pdfPageRecord(n, doc, ratio ?? DEFAULT_RATIO);
  }
  return out;
}

/** The envelope with `units` that describe its older fields: as is when they
 *  already do, converted from the older fields otherwise (a note saved before
 *  this format, or edited since by an older app). Pages of other kinds in a
 *  stale `units` are kept. The older fields are never changed. */
export function withUnits<A extends PdfInkRecord>(env: InkEnvelope<A>): InkEnvelope<A> {
  if (currentUnits(env)) return env;
  const carried = Object.entries(env.units?.pages ?? {}).filter(([key]) => pdfPageOfKey(key) === null);
  const derived = pagesFromLegacy(env);
  return {
    ...env,
    units: { ...env.units, version: 1, pages: { ...Object.fromEntries(carried), ...derived.pages } },
    unitsFrom: legacyFingerprint(env),
  };
}

/** A PDF note's stored drawing: its envelope with the pages in page units. */
export function readPdfInk<A extends PdfInkRecord = PdfInkRecord>(inkRaw: string | null | undefined, legacyAnnotationsRaw: string | null | undefined): InkEnvelope<A> {
  return withUnits(decodePdfInk<A>(inkRaw, legacyAnnotationsRaw));
}


// ── The envelope as a notebook's pages (`note_ink`) ────────────────────────
// A PDF note of the older shape keeps its drawing in `ink_data` as this envelope; one of the newer shape keeps the same pages in
// `note_ink` (@onden/markdown/note-pages). What moves is `units` (withUnits): the strokes are not changed.

/** Why an envelope's pages cannot be taken into a notebook as they are. */
export type PdfInkPagesRefusal = "ink_unreadable" | "ink_not_pdf" | "ink_requires_newer" | "has_highlights";
export type PdfInkPagesReading = { ok: true; units: InkPages | null; fromOlderFields: boolean } | { ok: false; reason: PdfInkPagesRefusal };

const isDrawingRecord = (record: unknown): boolean => {
  const type = (record as { type?: unknown } | null)?.type;
  return type === "drawing" || type === "shape";
};

/** Whether the envelope holds text or area highlights: the records that are not strokes. */
export const hasPdfHighlights = (env: { annotations?: readonly unknown[] }): boolean => (env.annotations ?? []).some((record) => !isDrawingRecord(record));

/** The strokes of a PDF note's envelope as the app shows them, as pages in page units (null: no page has a stroke), or why they cannot
 *  be carried over whole: a value that is not an envelope, one a newer app saved (`requires`), or one with text / area highlights (a
 *  notebook page has no place for them). The server's PDF page conversion and the restore of a drawing version from before it both read
 *  an envelope with this, so the two carry the same strokes; the restore drill counts strokes with it too. */
export function pdfInkAsPages(inkRaw: string | null | undefined, legacyAnnotationsRaw: string | null | undefined): PdfInkPagesReading {
  if (inkRaw != null && inkRaw.trim() !== "") {
    try { JSON.parse(inkRaw); } catch { return { ok: false, reason: "ink_unreadable" }; }
    const decoded = decodeInk(inkRaw);
    if (decoded.kind === "page") return { ok: false, reason: "ink_not_pdf" };
    if (decoded.kind !== "pdf") return { ok: false, reason: "ink_unreadable" };
  }
  const env = decodePdfInk(inkRaw, legacyAnnotationsRaw);
  if (isInkReadOnly(env)) return { ok: false, reason: "ink_requires_newer" };
  if (hasPdfHighlights(env)) return { ok: false, reason: "has_highlights" };
  const units = withUnits(env).units;
  const pages = units && Object.keys(units.pages).length > 0 ? units : null;
  return { ok: true, units: pages, fromOlderFields: pages !== null && currentUnits(env) === null };
}

/** A notebook (`note_ink`) whose PDF pages (`pdf:<n>`) are those of `pdf` and whose other pages are those of `noteInkRaw` (none: no
 *  other page), as stored: a notebook with a carrier first page, as the conversion writes it. A PDF page `pdf` does not have is left
 *  without strokes. null when `noteInkRaw` is not a notebook this version may save (unreadable, or a newer app's: `requires`), so it is
 *  never replaced by one that drops what it could not read. */
export function notebookWithPdfPages(noteInkRaw: string | null | undefined, pdf: InkPages | null): string | null {
  let current: InkPages = { version: 1, pages: {}, carrier: true };
  if (noteInkRaw != null && noteInkRaw !== "") {
    const decoded = decodeInk(noteInkRaw);
    if (decoded.kind !== "page" || isInkReadOnly(decoded.doc)) return null;
    current = notePages(decoded.doc);
  }
  // A carrier `page` is not a page (noteDoc stores a new one); a real first page is one of the other pages.
  const others = Object.entries(current.pages).filter(([key]) => pdfPageOfKey(key) === null && !(current.carrier && key === INK_PAGE_KEY));
  const ofPdf = Object.entries(pdf?.pages ?? {}).filter(([key]) => pdfPageOfKey(key) !== null);
  return encodeInk(noteDoc({ ...current, pages: Object.fromEntries([...others, ...ofPdf]), carrier: true })!);
}

/** The strokes and shapes a stored drawing holds, as the app reads it: a page or notebook (`ink_data`, `board_ink`, `note_ink`), or a PDF
 *  note's drawing — its envelope with the legacy highlight records folded in (`legacyAnnotationsRaw`: pass it only for a PDF note; with
 *  no envelope, the records alone are its drawing). Erased parts still count (they are still stored). 0 for a value that is no drawing. */
export function storedStrokeCount(inkRaw: string | null | undefined, legacyAnnotationsRaw?: string | null): number {
  const decoded = decodeInk(inkRaw);
  const pdf = decoded.kind === "pdf" || (decoded.kind === "none" && !!legacyAnnotationsRaw);
  const pages = decoded.kind === "page" ? notePages(decoded.doc) : pdf ? withUnits(decodePdfInk(inkRaw, legacyAnnotationsRaw)).units : null;
  return Object.values(pages?.pages ?? {}).reduce((n, page) => n + page.doc.strokes.length + (page.doc.shapes?.length ?? 0), 0);
}
