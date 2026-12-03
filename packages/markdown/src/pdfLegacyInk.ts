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

import { decodeInk, inkHasContent, type EraseInterval, type InkDocument, type InkEnvelope, type InkPoint, type InkShape, type InkShapeKind, type InkStroke } from "./inkFormat.js";
import { INK_PAGE_UNITS, currentUnits, legacyFingerprint, pdfPageOfKey, pdfPageRecord, type InkPages } from "./inkPages.js";
import { UNIFORM_TOOL_ID } from "./inkSvg.js";
import { pdfPageKey } from "./pageText.js";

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
    w: Math.max(1, ...strokes.flatMap((s) => s.points.map((p) => p.x))),
    h: Math.max(1, ...strokes.flatMap((s) => s.points.map((p) => p.y))),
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

