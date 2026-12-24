// A group of Excalidraw elements → handwriting-page objects (strokes, shapes,
// text boxes, pictures). Pure: no note, no frontmatter, no upload — so the
// drawing import (excalidraw.ts) and a later `.excalidrawlib` import (each
// library item is one group of elements) use the same conversion.
//
// Only fields the page already has are written: ink shapes have no rotation
// and no groups, so a rotated rectangle / ellipse / diamond is drawn as the
// line along its rotated outline, never as an upright shape that is not what
// the drawing showed. What is left out or changed is named in `skipped`.
//
// An element comes from a file and may hold anything. Both entries (elementsToInk, pointsMade) take it through elementOf, the one check: the code
// after it relies on every number being a finite number and every word a string. A long string where a number belongs would otherwise be read again
// for every point of the element.
//
//   const page = elementsToInk(elements, files);   // scene → page units, fitted
//   pointsMade(element, "natural")                 // what converting one element costs, before doing it
//   page.strokes / page.shapes / page.boxes / page.images / page.skipped

import type { InkPoint, InkShape, InkStroke } from "../../lib/ink";
import { inkShapePolylines } from "@onden/markdown/ink";
import { PAGE_IMAGES_MAX_PER_PAGE, PAGE_IMAGE_MIN_SIDE } from "@onden/markdown/page-images";
import { PAGE_TEXT_MIN_WIDTH, type PageTextAlign } from "@onden/markdown/page-text";
import { MEDIA_TYPES, SAFE_DATA_IMAGE_SRC, isHexColor, normalizeHexColor } from "@onden/markdown";
import { bytesToHex } from "../../lib/hex";

export type ExcalidrawSkip = { type: string; count: number; reason: string };

export type ExcalidrawElement = {
  id?: string; type?: string; x?: number; y?: number; width?: number; height?: number; angle?: number;
  strokeColor?: string; backgroundColor?: string; fillStyle?: string; strokeWidth?: number; opacity?: number; isDeleted?: boolean;
  roundness?: unknown;
  points?: Array<[number, number]>; pressures?: number[]; simulatePressure?: boolean;
  text?: string; originalText?: string; fontSize?: number; textAlign?: string; containerId?: string | null;
  fileId?: string | null; updated?: number;
  strokeStyle?: string; startArrowhead?: string | null; endArrowhead?: string | null;
};
/** The drawing's `files` map: a picture's data by file id. */
export type ExcalidrawFiles = Record<string, { dataURL?: string; mimeType?: string } | undefined>;

export type PlacedTextBox = { id: string; x: number; y: number; w: number; text: string; size: number; color: string; align: PageTextAlign; updated_at: string };
/** A picture on the page; `base64`/`ext` are the file to store as media, `fileId` says which file (one file may be shown twice). */
export type PlacedImage = { id: string; fileId: string; x: number; y: number; w: number; h: number; alt: string; ext: string; base64: string; updated_at: string };
type ElementsOnPage = {
  strokes: InkStroke[];
  shapes: InkShape[];
  boxes: PlacedTextBox[];
  images: PlacedImage[];
  skipped: ExcalidrawSkip[];
};

/** Page width the drawing is fitted into (document units; handwriting notes use 1000). */
export const PAGE_WIDTH = 1000;
export const MARGIN = 24;
/** Time given to an element that carries none, so the same drawing converts to the same value (a re-import then finds it unchanged). */
const NO_TIME = "1970-01-01T00:00:00.000Z";

/** Distance between the points of a turned outline (scene units). */
const OUTLINE_STEP = 6;
/** Points of one turned outline at most: a huge shape is shrunk to the page, so the points come closer together again. */
const OUTLINE_POINTS_MAX = 4000;

const SKIP_BAD_VALUE = "an element holds a value that is not a number";
const SKIP_ROTATED_FILL = "rotated shapes keep only their outline (the fill is dropped)";
const SKIP_FILL_COLOR = "a filled shape is tinted with its outline colour";
const SKIP_LINE_FILL = "a filled outline keeps only its line";
const SKIP_DASHED = "a dashed or dotted line becomes solid";
const SKIP_ARROWHEAD = "other arrowheads are drawn as plain arrows";
const SKIP_ROTATED_IMAGE = "rotated pictures are placed upright (position and size kept)";
const SKIP_ROTATED_TEXT = "rotated text is placed upright (position kept)";
const SKIP_NO_IMAGE_DATA = "the picture's data is not in the drawing";
const SKIP_IMAGE_TYPE = "this picture type can't be stored";
const SKIP_IMAGE_LIMIT = "a handwriting page holds a limited number of pictures";

const NUMBER_FIELDS = ["x", "y", "width", "height", "angle", "strokeWidth", "opacity", "fontSize", "updated"] as const;
const WORD_FIELDS = ["id", "type", "text", "originalText", "strokeColor", "backgroundColor", "fillStyle", "strokeStyle", "textAlign", "containerId", "fileId", "startArrowhead", "endArrowhead"] as const;
const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

/** The element as the rest of this module reads it, or null when something that must be a number is not a finite one. An absent (or null) number
 *  stays absent; a word that is not a string is left out, a null word stays (an arrow's "no head"). */
function elementOf(raw: ExcalidrawElement): ExcalidrawElement | null {
  const el: Record<string, unknown> = { ...raw };
  for (const key of NUMBER_FIELDS) {
    if (el[key] === null) delete el[key];
    else if (el[key] !== undefined && !finite(el[key])) return null;
  }
  for (const key of WORD_FIELDS) if (el[key] !== null && typeof el[key] !== "string") delete el[key];
  const { points, pressures } = el;
  if (points !== undefined && points !== null && !(Array.isArray(points) && points.every((p) => Array.isArray(p) && finite(p[0]) && finite(p[1])))) return null;
  if (pressures !== undefined && pressures !== null && !(Array.isArray(pressures) && pressures.every(finite))) return null;
  return el as ExcalidrawElement;
}

function rotate(x: number, y: number, cx: number, cy: number, angle: number): [number, number] {
  if (!angle) return [x, y];
  const cos = Math.cos(angle), sin = Math.sin(angle);
  return [cx + (x - cx) * cos - (y - cy) * sin, cy + (x - cx) * sin + (y - cy) * cos];
}

/** A line/arrow/freedraw element's points in scene coordinates: relative to
 *  x/y, rotated about the centre of their bounding box (points may be
 *  negative, so x + width/2 is not the centre — Excalidraw rotates about the
 *  points' bounds). */
function scenePoints(el: ExcalidrawElement): Array<[number, number]> {
  const x = el.x ?? 0, y = el.y ?? 0;
  const pts = el.points ?? [];
  if (!pts.length) return [];
  let left = Infinity, right = -Infinity, top = Infinity, bottom = -Infinity;
  for (const [px, py] of pts) { left = Math.min(left, px); right = Math.max(right, px); top = Math.min(top, py); bottom = Math.max(bottom, py); }
  const cx = x + (left + right) / 2, cy = y + (top + bottom) / 2;
  return pts.map(([px, py]) => rotate(x + px, y + py, cx, cy, el.angle ?? 0));
}

/** `color` blended toward the white page by `opacity` (0–100), as a hex; strokes
 *  carry no alpha. Colours are stored as for the light theme; dark mode inverts
 *  them at render time (lib/ink/color.ts), so nothing is inverted here. */
function blended(color: string, opacity: number | undefined): string {
  const alpha = typeof opacity === "number" && opacity >= 0 && opacity < 100 ? opacity / 100 : 1;
  const full = normalizeHexColor(color); // #rgb reads as #rrggbb; alpha forms stay as they are
  const hex = full !== null && isHexColor(full) ? full.slice(1) : undefined;
  if (alpha === 1 || !hex) return color;
  const mix = (i: number) => Math.round(parseInt(hex.slice(i, i + 2), 16) * alpha + 255 * (1 - alpha));
  return `#${bytesToHex([mix(0), mix(2), mix(4)])}`;
}
const colorOf = (el: ExcalidrawElement): string =>
  blended(el.strokeColor && el.strokeColor !== "transparent" ? el.strokeColor : "#1e1e1e", el.opacity);

const isTransparent = (color: string | undefined) => !color || color === "transparent";
/** The inside is painted: a background colour with a fill style that paints one (hachure and cross-hatch become the one solid tint). */
const isFilled = (el: ExcalidrawElement) =>
  !isTransparent(el.backgroundColor) && ["solid", "hachure", "cross-hatch", undefined].includes(el.fillStyle);

/** Two short strokes for an arrow's head at the last point. */
function arrowHead(points: Array<[number, number]>, width: number): Array<Array<[number, number]>> {
  if (points.length < 2) return [];
  const [x2, y2] = points[points.length - 1]!, [x1, y1] = points[points.length - 2]!;
  const angle = Math.atan2(y2 - y1, x2 - x1), len = 12 + width * 3;
  return [-1, 1].map((side) => [[x2 - len * Math.cos(angle + side * 0.45), y2 - len * Math.sin(angle + side * 0.45)], [x2, y2]]);
}

/** An arrow's two ends: the head drawn there (none: no head), and whether the line is read backwards to reach it. */
const arrowEnds = (el: ExcalidrawElement) => [
  [el.startArrowhead, true],
  // a drawing from before the two fields has its one head at the end
  [el.endArrowhead === undefined ? "arrow" : el.endArrowhead, false],
] as const;

/** A picture's data URL (`<scheme>image/<type>;base64,<bytes>`) → the media file it holds, or why it can't be one. */
function imageFile(file: ExcalidrawFiles[string]): { ext: string; base64: string } | "missing" | "type" {
  const url = file?.dataURL;
  if (typeof url !== "string" || !SAFE_DATA_IMAGE_SRC.test(url) || !url.includes(",")) return "missing";
  const comma = url.indexOf(",");
  const [mimeText = "", ...params] = url.slice(url.indexOf(":") + 1, comma).split(";");
  const mime = (file?.mimeType ?? mimeText).toLowerCase();
  const ext = Object.keys(MEDIA_TYPES).find((e) => MEDIA_TYPES[e]!.mime === mime && e !== ".jpeg" && e !== ".jfif");
  if (!ext || !mime.startsWith("image/") || !params.some((p) => p.toLowerCase() === "base64")) return "type";
  return { ext, base64: url.slice(comma + 1).replace(/\s+/g, "") };
}

type Raw = { id: string; points: InkPoint[]; color: string; size: number; pressure: boolean };
type RawShape = { id: string; kind: InkShape["kind"]; x1: number; y1: number; x2: number; y2: number; color: string; size: number; fill: boolean };
type RawBox = { id: string; x: number; y: number; w: number; h: number; text: string; size: number; color: string; align: PageTextAlign; updated_at: string };
type RawImage = Omit<PlacedImage, "x" | "y" | "w" | "h"> & { x: number; y: number; w: number; h: number };

/** A time beyond what a Date holds (±8.64e15 ms) is no time. */
const timeOf = (el: ExcalidrawElement) => (el.updated !== undefined && Math.abs(el.updated) <= 8.64e15 ? new Date(el.updated).toISOString() : NO_TIME);

type Polyline = Array<[number, number]>;
/** Lines still to be made: how many points they will hold is known without making them. */
type PointLines = { count: number; make: () => Polyline[] };

/** A pen stroke is smoothed through its points, so a sparse polyline would round its corners off: points every few units along each
 *  edge keep the edges straight. */
function dense(corners: Polyline): { count: number; make: () => Polyline } {
  const edge = (i: number) => { const [ax, ay] = corners[i]!, [bx, by] = corners[i + 1] ?? corners[i]!; return Math.hypot(bx - ax, by - ay); };
  const step = Math.max(OUTLINE_STEP, corners.reduce((sum, _, i) => sum + edge(i), 0) / OUTLINE_POINTS_MAX);
  const steps = corners.map((_, i) => Math.max(1, Math.ceil(edge(i) / step)) || 0); // 0: an edge with no length to speak of (a NaN)
  return {
    count: steps.reduce((sum, n) => sum + n, corners.length ? 1 : 0),
    make: () => {
      const out = corners.flatMap(([px, py], i) => {
        const [qx, qy] = corners[i + 1] ?? [px, py];
        const n = steps[i]!;
        return Array.from({ length: n }, (_, k): [number, number] => [px + ((qx - px) * k) / n, py + ((qy - py) * k) / n]);
      });
      const last = corners.at(-1);
      if (last) out.push(last);
      return out;
    },
  };
}

const boxKindOf = (el: ExcalidrawElement): InkShape["kind"] | null =>
  el.type === "rectangle" ? (el.roundness ? "roundedRectangle" : "rectangle") : el.type === "ellipse" || el.type === "diamond" ? el.type : null;
const boxOf = (el: ExcalidrawElement) => {
  const x = el.x ?? 0, y = el.y ?? 0, w = el.width ?? 0, h = el.height ?? 0;
  return Number.isFinite(x + y + w + h) && (w !== 0 || h !== 0) ? { x, y, w, h } : null;
};

/** The pen lines an element is drawn as, chosen by its `type` alone: a freehand line, a line or arrow (with its heads after it), or the turned
 *  outline of a box shape (the same polyline an upright one draws). Null for everything else — an upright shape, text, a picture, or an element
 *  with too little to draw. The conversion and pointsMade both ask here, so what is judged before the work is what the work makes. */
function penLines(el: ExcalidrawElement, fit: "page" | "natural"): PointLines | null {
  if (el.type === "freedraw") {
    const pts = scenePoints(el);
    return pts.length ? { count: pts.length, make: () => [pts] } : null;
  }
  if (el.type === "line" || el.type === "arrow") {
    const pts = scenePoints(el);
    if (pts.length < 2) return null;
    // An icon's polygon is a line with sharp corners: kept sharp and thin for a sticker (the drawing import draws it as before).
    const body = fit === "natural" && !el.roundness && pts.length > 2 ? dense(pts) : { count: pts.length, make: () => pts };
    const ends = el.type === "arrow" ? arrowEnds(el).filter(([kind]) => kind).length : 0;
    return {
      count: body.count + ends * 4, // each head is two strokes of two points
      make: () => [body.make(), ...(el.type === "arrow" ? arrowEnds(el).flatMap(([kind, reversed]) => (kind ? arrowHead(reversed ? [...pts].reverse() : pts, el.strokeWidth ?? 2) : [])) : [])],
    };
  }
  const kind = boxKindOf(el), box = el.angle ? boxOf(el) : null;
  if (!kind || !box) return null;
  const { x, y, w, h } = box, cx = x + w / 2, cy = y + h / 2;
  const outline = dense((inkShapePolylines({ kind, start: [x, y], end: [x + w, y + h], size: 1 }) ?? []).flat());
  return { count: outline.count, make: () => [outline.make().map(([px, py]) => rotate(px, py, cx, cy, el.angle!))] };
}

/** How many points converting an element makes (1 for one that is drawn without a pen line), found without making them. */
export function pointsMade(raw: ExcalidrawElement, fit: "page" | "natural"): number {
  const el = raw.isDeleted ? null : elementOf(raw);
  return el ? penLines(el, fit)?.count ?? 1 : 0;
}

/** The elements as page objects, moved to the page's top-left margin and
 *  shrunk (never enlarged) to the page width; sizes scale with it.
 *  `fit: "natural"` is a library item on its way to being a sticker: the drawing's own size and position (it is measured and scaled where it is
 *  placed), a line with sharp corners keeps them and is as thin as a shape's, and a line whose fill is lost is named in `skipped`.
 *  `files` holds the pictures' data. Deleted elements are ignored. */
export function elementsToInk(input: readonly ExcalidrawElement[], files: ExcalidrawFiles = {}, { fit = "page" }: { fit?: "page" | "natural" } = {}): ElementsOnPage {
  const strokes: Raw[] = [], shapes: RawShape[] = [], boxes: RawBox[] = [], images: RawImage[] = [];
  const skipped = new Map<string, Map<string, number>>();
  const skip = (type: string, reason: string) => {
    const reasons = skipped.get(type) ?? new Map<string, number>();
    reasons.set(reason, (reasons.get(reason) ?? 0) + 1);
    skipped.set(type, reasons);
  };

  const elements = input.filter((raw) => raw && typeof raw === "object" && !raw.isDeleted).flatMap((raw) => {
    const el = elementOf(raw);
    if (!el) skip(typeof raw.type === "string" ? raw.type : "unknown", SKIP_BAD_VALUE);
    return el ? [el] : [];
  });
  const byId = new Map(elements.flatMap((el) => (el.id ? [[el.id, el] as const] : [])));

  for (const el of elements) {
    const id = el.id ?? `el-${strokes.length + shapes.length + boxes.length + images.length}`;
    const width = el.strokeWidth ?? 2;
    const type = el.type ?? "unknown";
    if ((el.strokeStyle === "dashed" || el.strokeStyle === "dotted") && type !== "text" && type !== "image" && type !== "frame") skip(type, SKIP_DASHED);
    if (type === "freedraw") {
      const pts = penLines(el, fit)?.make()[0];
      if (!pts) { skip("freedraw", "no points"); continue; }
      const pressures = !el.simulatePressure && el.pressures?.length === pts.length ? el.pressures : null;
      strokes.push({ id, color: colorOf(el), pressure: !!pressures,
        // Excalidraw draws freehand at strokeWidth × 4.25 (perfect-freehand); the
        // pen's outline is 1 + size × 1.2 with real pressure, `size` without.
        size: pressures ? (width * 4.25 - 1) / 1.2 : width * 4.25,
        points: pts.map(([x, y], i) => (pressures ? [x, y, pressures[i]!] : [x, y]) as InkPoint) });
    } else if (type === "line" || type === "arrow") {
      const lines = penLines(el, fit);
      if (!lines) { skip(type, "fewer than two points"); continue; }
      if (fit === "natural" && isFilled(el)) skip(type, SKIP_LINE_FILL);
      if (type === "arrow" && arrowEnds(el).some(([kind]) => kind && kind !== "arrow")) skip(type, SKIP_ARROWHEAD);
      const [body, ...heads] = lines.make() as [Polyline, ...Polyline[]];
      const size = fit === "page" && body.length > 2 ? width * 4.25 : width * 1.5;
      strokes.push({ id, color: colorOf(el), size, pressure: false, points: body });
      heads.forEach((head, i) => strokes.push({ id: `${id}-head${i}`, color: colorOf(el), size, pressure: false, points: head }));
    } else if (type === "rectangle" || type === "ellipse" || type === "diamond") {
      const box = boxOf(el);
      if (!box) { skip(type, "no size"); continue; }
      const { x, y, w, h } = box, kind = boxKindOf(el)!;
      const color = colorOf(el), size = width * 1.5, filled = isFilled(el);
      if (filled && !isTransparent(el.backgroundColor) && el.backgroundColor?.toLowerCase() !== el.strokeColor?.toLowerCase()) skip(type, SKIP_FILL_COLOR);
      if (el.angle) {
        // No rotation on an ink shape: the outline is drawn turned, as a line.
        if (filled) skip(type, SKIP_ROTATED_FILL);
        strokes.push({ id, color, size, pressure: false, points: penLines(el, fit)!.make()[0]! });
      } else {
        shapes.push({ id, kind, x1: x, y1: y, x2: x + w, y2: y + h, color, size, fill: filled });
      }
    } else if (type === "text") {
      const text = (el.text ?? el.originalText ?? "").trim();
      if (!text) { skip("text", "no text"); continue; }
      if (el.angle) skip("text", SKIP_ROTATED_TEXT);
      const size = el.fontSize && el.fontSize > 0 ? el.fontSize : 20;
      const lines = text.split("\n").length;
      let w = el.width ?? 0, h = el.height ?? size * 1.25 * lines, x = el.x ?? 0, y = el.y ?? 0;
      const container = el.containerId ? byId.get(el.containerId) : undefined;
      let align: PageTextAlign = el.textAlign === "center" || el.textAlign === "right" ? el.textAlign : "left";
      if (container && container.type !== "arrow" && container.x !== undefined && container.y !== undefined) {
        // A label inside a shape sits in its middle.
        const box = { cx: (container.x ?? 0) + (container.width ?? 0) / 2, cy: (container.y ?? 0) + (container.height ?? 0) / 2 };
        x = box.cx - w / 2; y = box.cy - h / 2; align = "center";
      }
      // Onden's text is drawn in another font: give the box room, so a line does not wrap by a hair.
      const room = Math.max(8, w * 0.2);
      boxes.push({ id, x: x - (align === "center" ? room / 2 : align === "right" ? room : 0), y, w: Math.max(PAGE_TEXT_MIN_WIDTH, w + room), h,
        text, size, color: colorOf(el), align, updated_at: timeOf(el) });
    } else if (type === "image") {
      const fileId = el.fileId ?? "";
      const file = fileId ? imageFile(files[fileId]) : "missing";
      if (file === "missing") { skip("image", SKIP_NO_IMAGE_DATA); continue; }
      if (file === "type") { skip("image", SKIP_IMAGE_TYPE); continue; }
      if (images.length >= PAGE_IMAGES_MAX_PER_PAGE) { skip("image", SKIP_IMAGE_LIMIT); continue; }
      if (el.angle) skip("image", SKIP_ROTATED_IMAGE);
      images.push({ id, fileId, x: el.x ?? 0, y: el.y ?? 0, w: el.width ?? PAGE_IMAGE_MIN_SIDE, h: el.height ?? PAGE_IMAGE_MIN_SIDE,
        alt: "", ext: file.ext, base64: file.base64, updated_at: timeOf(el) });
    } else if (type === "frame") {
      skip("frame", "frames only group elements; nothing to draw");
    } else {
      skip(type, "this shape isn't converted to handwriting (kept in the original drawing)");
    }
  }

  // Fit onto the page.
  let minX = Infinity, minY = Infinity, maxX = -Infinity;
  const reach = (x1: number, y1: number, x2: number) => { minX = Math.min(minX, x1); minY = Math.min(minY, y1); maxX = Math.max(maxX, x2); };
  for (const s of strokes) for (const [x, y] of s.points) reach(x, y, x);
  for (const s of shapes) reach(Math.min(s.x1, s.x2), Math.min(s.y1, s.y2), Math.max(s.x1, s.x2));
  for (const b of boxes) reach(b.x, b.y, b.x + b.w);
  for (const i of images) reach(i.x, i.y, i.x + i.w);
  const toPage = fit === "page";
  const scale = toPage && Number.isFinite(minX) && maxX - minX > PAGE_WIDTH - 2 * MARGIN ? (PAGE_WIDTH - 2 * MARGIN) / (maxX - minX) : 1;
  const round = (n: number) => Math.round(n * 100) / 100;
  const origin = toPage ? { x: minX, y: minY, margin: MARGIN } : { x: 0, y: 0, margin: 0 };
  const px = (x: number) => round((x - origin.x) * scale + origin.margin), py = (y: number) => round((y - origin.y) * scale + origin.margin);

  return {
    strokes: strokes.map((s) => ({
      id: s.id, color: s.color, toolId: "pen", size: round(Math.max(0.5, s.size * scale)),
      points: s.points.map((p) => (p.length === 3 ? [px(p[0]), py(p[1]), round(p[2]!)] : [px(p[0]), py(p[1])]) as InkPoint),
    })),
    shapes: shapes.map((s) => ({
      id: s.id, kind: s.kind, start: [px(s.x1), py(s.y1)], end: [px(s.x2), py(s.y2)], color: s.color, size: round(Math.max(0.5, s.size * scale)),
      ...(s.fill ? { fill: "solid" as const } : {}),
    })),
    boxes: boxes.map((b) => ({ id: b.id, x: px(b.x), y: py(b.y), w: round(b.w * scale), text: b.text, size: round(b.size * scale), color: b.color, align: b.align, updated_at: b.updated_at })),
    images: images.map((i) => ({ ...i, x: px(i.x), y: py(i.y), w: round(Math.max(PAGE_IMAGE_MIN_SIDE, i.w * scale)), h: round(Math.max(PAGE_IMAGE_MIN_SIDE, i.h * scale)) })),
    skipped: [...skipped].flatMap(([type, reasons]) => [...reasons].map(([reason, count]) => ({ type, count, reason }))),
  };
}
