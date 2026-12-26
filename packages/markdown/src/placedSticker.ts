// A sticker PLACED on a page: what it is, how it is drawn, where it lands and how it turns back into strokes. The one module that knows; the page
// layer, the exports, the published site and the panel's thumbnails only call it. Pure: no DOM, no saving.
//
// It is one entry of a page's list (stored in `page_stickers`, pageImages.ts) with its own content, `art`, so it moves, turns, is deleted and undone as one object, the eraser
// (which only knows strokes) never cuts it, and it needs no upload: the vector content travels in the note, works offline and stays sharp at any size.
//
//   entry: { id, x, y, w, h, rot?, fx?, alt, updated_at, art }
//   art:   { v: 1, box: { w, h }, ink: { strokes, shapes }, texts: [...], images: [{ x, y, w, h, src, alt }], svg?, requires? }
//
//   - `box` is the art's own coordinate space; the entry's x/y/w/h (page units) say where and how big it is.
//   - `ink` and `texts` are the handwriting page's records, as a sticker of the library stores them (sticker.ts).
//   - `images` are pictures of the note (`/api/media/<id>`, nothing else), drawn under the lines.
//   - `svg` (no version writes it yet; for stickers shipped with the app) is one coloured SVG drawing filling the box. It is only ever shown as an
//     image (`data:` URL), where a browser runs no script and loads nothing outside it.
//   - `rot` turns it about its middle (degrees); `fx` is reserved for an effect and only kept.
//   - `requires` names what a reader must understand; an art this version cannot read (a newer `v`, an unknown name, over the limits) is drawn as a
//     grey box and kept as stored.
//
// Stickers placed before this was built are ordinary strokes and stay so.

import { asShape, asStroke, isRecord, type InkShape, type InkStroke } from "./inkFormat.js";
import { drawDocument, textMarkup, turnedAttr, type InkUnder } from "./inkSvg.js";
import { inkShapePolylines } from "./inkShapes.js";
import { MEDIA_URL_PREFIX } from "./mediaRefs.js";
import { decodePageImages, isPageImageSrc, isPageSticker, turnedBounds, PAGE_IMAGE_MIN_SIDE, type PageImage, type PageImagesDoc } from "./pageImages.js";
import { PAGE_TEXT_SIZES, readTextBoxFields, type PageTextBox } from "./pageText.js";
import { STICKER_LIMITS, canPlaceSticker, type StickerContent } from "./sticker.js";

const STICKER_ART_VERSION = 1;
/** A placed sticker's content may be this big as JSON; a larger one is not drawn. Twice a saved sticker's limit (pictures carry addresses here). */
const STICKER_ART_MAX_CHARS = STICKER_LIMITS.contentBytes * 2;
/** A tapped sticker takes at most this much of what is on screen, across and down, and its longer side at least this much of the width on screen
 *  (a small drawing is enlarged: it stays sharp, and there is something to take hold of). */
const STICKER_VIEW_RATIO = 0.6;
const STICKER_VIEW_MIN = 0.25;

type ArtPicture = { x: number; y: number; w: number; h: number; src: string; alt: string };
export type StickerArt = {
  v: number;
  box: { w: number; h: number };
  ink: { strokes: InkStroke[]; shapes: InkShape[] };
  texts: Array<Omit<PageTextBox, "id" | "updated_at">>;
  images: ArtPicture[];
  svg?: string;
  requires?: string[];
};

type Rect = { x: number; y: number; w: number; h: number };
type Placed = Rect & { rot?: number };

export { turnedBounds };

const finite = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n);
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

function readPicture(raw: unknown): ArtPicture | null {
  if (!isRecord(raw) || !isPageImageSrc(raw.src) || ![raw.x, raw.y, raw.w, raw.h].every(finite)) return null;
  return { x: raw.x as number, y: raw.y as number, w: raw.w as number, h: raw.h as number, src: raw.src, alt: typeof raw.alt === "string" ? raw.alt : "" };
}

/** A stored `art`, checked; null when this version cannot draw it. */
export function readStickerArt(raw: unknown): StickerArt | null {
  if (!isRecord(raw) || !isRecord(raw.box) || !finite(raw.box.w) || !finite(raw.box.h) || !(raw.box.w > 0) || !(raw.box.h > 0)) return null;
  if (!finite(raw.v) || raw.v > STICKER_ART_VERSION || list(raw.requires).length > 0) return null;
  const ink = isRecord(raw.ink) ? raw.ink : {};
  if (list(ink.strokes).length + list(ink.shapes).length > STICKER_LIMITS.strokes || JSON.stringify(raw).length > STICKER_ART_MAX_CHARS) return null;
  return {
    v: raw.v,
    box: { w: raw.box.w, h: raw.box.h },
    ink: {
      strokes: list(ink.strokes).map(asStroke).filter((s): s is InkStroke => s !== null),
      shapes: list(ink.shapes).map(asShape).filter((s): s is InkShape => s !== null),
    },
    texts: list(raw.texts).filter(isRecord).map((t) => readTextBoxFields(t)),
    images: list(raw.images).map(readPicture).filter((p): p is ArtPicture => p !== null),
    ...(typeof raw.svg === "string" && raw.svg.trimStart().startsWith("<svg") ? { svg: raw.svg } : {}),
  };
}

/** What a sticker of the library becomes on a page. `srcOf`: the address of one of its pictures (by the hash of its bytes), or null when this
 *  device does not have it; `missing` counts those, which are left out. Null when this version cannot place it or nothing is left to show. */
export function stickerArtOf(content: StickerContent, srcOf: (picture: { hash: string; type: string }) => string | null): { art: StickerArt; missing: number } | null {
  if (!canPlaceSticker(content)) return null;
  const images: ArtPicture[] = [];
  let missing = 0;
  for (const picture of content.images) {
    const src = srcOf(picture);
    if (src) images.push({ x: picture.x, y: picture.y, w: picture.w, h: picture.h, src, alt: picture.alt }); else missing++;
  }
  const { strokes, shapes } = content.ink;
  if (strokes.length + shapes.length + content.texts.length + images.length === 0 || !(content.box.w > 0) || !(content.box.h > 0)) return null;
  return { art: withWholeLines({ v: STICKER_ART_VERSION, box: { w: content.box.w, h: content.box.h }, ink: { strokes, shapes }, texts: content.texts, images }), missing };
}

/** The art with its box grown to hold its lines as wide as they are drawn: a saved box is measured along the middle of each line, and a
 *  picture of the art is cut off at the box. */
function withWholeLines(art: StickerArt): StickerArt {
  const drawn = drawDocument({ version: 1, erased: {}, page: { width: art.box.w }, strokes: art.ink.strokes, shapes: art.ink.shapes });
  if (!drawn) return art;
  const left = Math.max(0, Math.ceil(-drawn.bounds.minX)), top = Math.max(0, Math.ceil(-drawn.bounds.minY));
  const box = { w: left + Math.max(art.box.w, Math.ceil(drawn.bounds.maxX)), h: top + Math.max(art.box.h, Math.ceil(drawn.bounds.maxY)) };
  if (box.w === art.box.w && box.h === art.box.h) return art;
  const at = <T extends [number, number] | [number, number, number]>([x, y, ...rest]: T) => [x + left, y + top, ...rest] as T;
  return {
    ...art,
    box,
    ink: {
      strokes: art.ink.strokes.map((s) => ({ ...s, points: s.points.map(at) })),
      shapes: art.ink.shapes.map((s) => (s.start && s.end ? { ...s, start: at(s.start), end: at(s.end) } : s)),
    },
    texts: art.texts.map((t) => ({ ...t, x: t.x + left, y: t.y + top })),
    images: art.images.map((p) => ({ ...p, x: p.x + left, y: p.y + top })),
  };
}

// ── Drawing ──────────────────────────────────────────────────────────────────

const escapeAttr = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const n1 = (n: number) => n.toFixed(1);
const GREY_BOX = (x: number, y: number, w: number, h: number) => `<path d="M${n1(x)} ${n1(y)}h${n1(w)}v${n1(h)}h${n1(-w)}Z" fill="#8884" stroke="#888" stroke-width="1"/>`;
const image = (href: string, x: number, y: number, w: number, h: number) =>
  `<image href="${escapeAttr(href)}" x="${n1(x)}" y="${n1(y)}" width="${n1(w)}" height="${n1(h)}" preserveAspectRatio="xMidYMid meet"/>`;

/** How a picture's stored address is reached from where the drawing is shown; null: it cannot be, and a grey box stands for it. */
export type PictureHref = (src: string) => string | null;
type DrawOptions = { href?: PictureHref; color?: (color: string) => string };

// A drawing the server keeps (a published page, a picture carried by an embed) holds no picture's bytes: who may see a picture
// changes after it is drawn. It names the file instead, and fillPendingPictures puts it in, or a grey box, each time it is served.
const PENDING = "onden-sticker:";
export const pendingPictureHref: PictureHref = (src) => (isPageImageSrc(src) ? src.replace(MEDIA_URL_PREFIX, PENDING) : null);
const PENDING_IMAGE = /<image href="onden-sticker:([^"]+)" x="([^"]+)" y="([^"]+)" width="([^"]+)" height="([^"]+)" preserveAspectRatio="xMidYMid meet"\/>/g;
/** The media files a kept drawing names. */
export const pendingPicturesIn = (svg: string): string[] => [...new Set([...svg.matchAll(PENDING_IMAGE)].map((m) => m[1]!))];
/** The drawing with each named file as `urlOf` gives it (null: a grey box). */
export const fillPendingPictures = (svg: string, urlOf: (filename: string) => string | null): string =>
  svg.replace(PENDING_IMAGE, (_all, file: string, x: string, y: string, w: string, h: string) => {
    const url = urlOf(file);
    return url ? image(url, Number(x), Number(y), Number(w), Number(h)) : GREY_BOX(Number(x), Number(y), Number(w), Number(h));
  });

/** The art's content in its own coordinates: pictures, then lines, then words (the order of a page). */
function artMarkup(art: StickerArt, { href = (src) => src, color = (c) => c }: DrawOptions): string {
  if (art.svg) return image(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(art.svg)}`, 0, 0, art.box.w, art.box.h);
  const pictures = art.images.map((p) => { const url = href(p.src); return url ? image(url, p.x, p.y, p.w, p.h) : GREY_BOX(p.x, p.y, p.w, p.h); }).join("");
  const drawn = drawDocument({
    version: 1, erased: {}, page: { width: art.box.w },
    strokes: art.ink.strokes.map((s) => ({ ...s, color: color(s.color) })),
    shapes: art.ink.shapes.map((s) => ({ ...s, color: color(s.color) })),
  });
  return pictures + (drawn?.body ?? "") + art.texts.filter((t) => t.text.trim() !== "").map((t) => textMarkup({ ...t, color: color(t.color) })).join("");
}

/** The art as a picture of its own (the page layer's and the panel's `<img>`). */
export function stickerArtSvg(art: StickerArt, options: DrawOptions = {}): string {
  const w = Math.max(1, art.box.w), h = Math.max(1, art.box.h);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${n1(w)}" height="${n1(h)}" viewBox="0 0 ${n1(w)} ${n1(h)}" preserveAspectRatio="xMidYMid meet" overflow="visible">${artMarkup(art, options)}</svg>`;
}

/** One placed sticker as markup in page coordinates (turned as it is); a grey box when its art cannot be read. */
export function placedStickerMarkup(entry: PageImage, href?: PictureHref): string {
  const art = readStickerArt(entry.art);
  const body = art
    ? `<svg x="${n1(entry.x)}" y="${n1(entry.y)}" width="${n1(entry.w)}" height="${n1(entry.h)}" viewBox="0 0 ${n1(art.box.w)} ${n1(art.box.h)}" preserveAspectRatio="xMidYMid meet" overflow="visible">${artMarkup(art, { href })}</svg>`
    : GREY_BOX(entry.x, entry.y, entry.w, entry.h);
  const turned = turnedAttr(entry);
  return turned ? `<g${turned}>${body}</g>` : body;
}

/** The placed stickers of each page of a stored `page_stickers` value, as the layer under its strokes (inkSvg InkUnder). */
export function placedStickersUnder(stored: string | PageImagesDoc | null | undefined, href?: PictureHref): (pageKey: string) => InkUnder | null {
  const doc = typeof stored === "object" && stored ? stored : decodePageImages(stored);
  return (pageKey) => {
    const stickers = (doc.pages[pageKey]?.images ?? []).filter(isPageSticker);
    if (stickers.length === 0) return null;
    const boxes = stickers.map(turnedBounds);
    return {
      body: stickers.map((s) => placedStickerMarkup(s, href)).join(""),
      bounds: boxes.reduce((a, b) => ({ minX: Math.min(a.minX, b.minX), minY: Math.min(a.minY, b.minY), maxX: Math.max(a.maxX, b.maxX), maxY: Math.max(a.maxY, b.maxY) })),
    };
  };
}

// ── Placing ──────────────────────────────────────────────────────────────────

/** Where a tapped sticker of `box` lands: in the middle of `visible` (the part of the page on screen, in page units), at its own size or one that
 *  suits that part, on the page, and stepped aside from a sticker already in that spot (`taken`). */
export function stickerPlaceRect(box: { w: number; h: number }, visible: Rect, page: { width: number; height: number }, taken: readonly Rect[] = []): Rect {
  const fits = Math.min((visible.w * STICKER_VIEW_RATIO) / box.w, (visible.h * STICKER_VIEW_RATIO) / box.h, page.width / box.w, page.height / box.h);
  const k = Math.min(fits, Math.max(1, (visible.w * STICKER_VIEW_MIN) / Math.max(box.w, box.h)));
  const w = Math.max(PAGE_IMAGE_MIN_SIDE, box.w * k), h = Math.max(PAGE_IMAGE_MIN_SIDE, box.h * k);
  const onPage = (x: number, y: number) => ({ x: Math.round(Math.max(0, Math.min(page.width - w, x))), y: Math.round(Math.max(0, Math.min(page.height - h, y))), w, h });
  const step = Math.max(12, Math.min(visible.w, visible.h) * 0.08);
  const at = onPage(visible.x + (visible.w - w) / 2, visible.y + (visible.h - h) / 2);
  const free = (r: Rect) => !taken.some((t) => Math.abs(t.x + t.w / 2 - (r.x + r.w / 2)) < step / 2 && Math.abs(t.y + t.h / 2 - (r.y + r.h / 2)) < step / 2);
  // Down and right of the middle, then up and left: several taps in a row never lie exactly on each other.
  for (let i = 0; i <= 2 * taken.length; i++) {
    const n = i % 2 === 0 ? i / 2 : -(i + 1) / 2;
    const next = onPage(at.x + n * step, at.y + n * step);
    if (free(next)) return next;
  }
  return at;
}

// ── Turning into strokes ─────────────────────────────────────────────────────

/** Whether 「拆成筆跡」 can be offered: lines or words that are not one drawn picture. */
export const canSplitSticker = (art: StickerArt): boolean => !art.svg && art.ink.strokes.length + art.ink.shapes.length + art.texts.length > 0;

/** A placed sticker as the page's own strokes, shapes, text boxes and pictures where it lies (`newId` for each stroke and shape). A turned shape
 *  becomes the lines it is drawn with (a page shape cannot be turned, so a turned filled one keeps only its outline), and a text box stays upright
 *  around the turned spot. */
export function splitSticker(entry: Placed, art: StickerArt, newId: () => string): {
  ink: { strokes: InkStroke[]; shapes: InkShape[] };
  texts: StickerArt["texts"];
  pictures: Array<ArtPicture & { rot?: number }>;
} {
  const k = Math.min(entry.w / art.box.w, entry.h / art.box.h);
  const a = ((entry.rot ?? 0) * Math.PI) / 180, cos = Math.cos(a), sin = Math.sin(a);
  const round = (n: number) => Math.round(n * 100) / 100;
  const at = (x: number, y: number): [number, number] => {
    const dx = (x - art.box.w / 2) * k, dy = (y - art.box.h / 2) * k;
    return [round(entry.x + entry.w / 2 + dx * cos - dy * sin), round(entry.y + entry.h / 2 + dx * sin + dy * cos)];
  };
  const size = (s: number) => Math.max(0.5, round(s * k));
  const strokes: InkStroke[] = art.ink.strokes.map((s) => ({
    ...s, id: newId(), size: size(s.size),
    points: s.points.map((p) => (p.length > 2 ? [...at(p[0], p[1]), p[2]!] : at(p[0], p[1])) as InkStroke["points"][number]),
  }));
  const shapes: InkShape[] = [];
  for (const shape of art.ink.shapes) {
    const lines = entry.rot ? inkShapePolylines(shape) : null;
    if (lines) for (const line of lines) strokes.push({ id: newId(), toolId: "uniform", color: shape.color, size: size(shape.size), points: line.map(([x, y]) => at(x, y)) });
    else if (shape.start && shape.end) shapes.push({ ...shape, id: newId(), size: size(shape.size), start: at(shape.start[0], shape.start[1]), end: at(shape.end[0], shape.end[1]) });
  }
  const sizes = Object.values(PAGE_TEXT_SIZES);
  const texts = art.texts.map((box) => {
    const [cx, cy] = at(box.x + box.w / 2, box.y + box.size / 2);
    const font = sizes.reduce((best, s) => (Math.abs(s - box.size * k) < Math.abs(best - box.size * k) ? s : best));
    return { ...box, size: font, w: round(box.w * k), x: round(cx - (box.w * k) / 2), y: Math.max(0, round(cy - font / 2)) };
  });
  const pictures = art.images.map((p) => {
    const [cx, cy] = at(p.x + p.w / 2, p.y + p.h / 2);
    return { ...p, w: round(p.w * k), h: round(p.h * k), x: round(cx - (p.w * k) / 2), y: round(cy - (p.h * k) / 2), ...(entry.rot ? { rot: entry.rot } : {}) };
  });
  return { ink: { strokes, shapes }, texts, pictures };
}
