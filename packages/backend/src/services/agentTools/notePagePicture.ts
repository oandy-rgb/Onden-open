// One page of a note as a picture, for a model to look at: the page (a PDF page drawn by PDFium, services/pdfRaster.ts, or a
// blank sheet) with what the person put on it drawn over it — the pictures and placed stickers (`page_images`, `page_stickers`), then the strokes and text boxes as
// the one SVG every other reader draws (@onden/markdown/ink inkOverlayToSvg, as services/exportInk.ts uses it), laid on with
// sharp. Nothing here draws a stroke itself.
//
// Which page is which is @onden/markdown/note-pages (notePagesOf, expandNotePages): `page` counts the note's pages from 1
// in the order the note shows them. A note made before the page list (`pdf_url`) keeps its strokes in `ink_data`; one with a
// list keeps them in `note_ink` under each page's key.
//
// Who may see it: a note the actor reads (readableAmong, the rule readableNote applies for getNode), and from it only media the actor may read (canReadMedia,
// as getAttachment): a page list or a picture naming another note's private file does not draw that file.
//
//   const picture = await notePagePicture(actor, workspaceId, nodeId, 2);
//   if (picture === null) → not found / not readable;  if (!picture.ok) → picture.reason;  else picture.bytes (PNG or WebP)

import sharp, { type OverlayOptions, type Sharp } from "sharp";
import { MEDIA_TYPES, MEDIA_URL_PREFIX, isMediaId } from "@onden/markdown";
import { NOTE_INK_ATTR, NOTE_PAGES_ATTR } from "@onden/markdown/contract";
import {
  INK_DATA_ATTR, INK_PAGE_RENDER_VERSION, INK_PAPER_COLOR, INK_PAGE_UNITS, blankPageRecord, decodeInk, emptyPageDoc, inkOverlayToSvg, notePages, placedStickersUnder,
  readPdfInk, type InkPageRecord,
} from "@onden/markdown/ink";
import { decodeNotePages, expandNotePages, notePagesOf, notePagesFiles, type NotePageEntry } from "@onden/markdown/note-pages";
import { PAGE_TEXT_ATTRIBUTE, decodePageText, pageTextBoxes } from "@onden/markdown/page-text";
import { PAGE_IMAGES_ATTRIBUTE, PAGE_STICKERS_ATTRIBUTE, decodePageImages, isPageSticker, pageImagesOf, type PageImage } from "@onden/markdown/page-images";
import { stickerPictureHref } from "../stickerPictures.js";
import type { ActorCtx } from "../../types.js";
import { sha256Hex } from "../../utils.js";
import { canReadMedia } from "../mediaAccess.js";
import { mediaFiles } from "../mediaFiles.js";
import { readableAmong } from "../readPolicy.js";
import { storedAttributesForJob } from "../attributeChange.js";
import { ATTACHMENT_MAX_BYTES } from "./getAttachment.js";
import { PdfRasterError, pdfPageCount, pdfPageTextLayer, rasterizePdfPage } from "../pdfRaster.js";
import { cachedPagePicture, keepPagePicture } from "../pagePictureCache.js";

/** The long edge of a page picture, in pixels: a page of handwriting and small print stays legible, and a model's image
 *  input (about 1.5 megapixels before it scales down) takes it without resizing much. */
export const NOTE_PAGE_MAX_EDGE = 1600;
/** A placed picture drawn larger than this on a side (several pages) is left out: resizing it would cost without showing. */
const PLACED_IMAGE_MAX_SIDE = NOTE_PAGE_MAX_EDGE * 4;
/** How long counting the pages of a note's files may take in all (a list may name up to 50 files). */
const PAGE_COUNT_BUDGET_MS = 30_000;
/** Bump when what a page picture shows changes: kept pictures are named by it (pagePictureCache.ts). */
const NOTE_PAGE_RENDER_VERSION = 2;

export type NotePagePictureFailure =
  /** The note has no page list (not a PDF note, not a note with pages). */
  | "no_pages"
  /** No such page: `pageCount` says how many there are. */
  | "page_out_of_range"
  /** The PDF file is gone, or the actor may not read it. */
  | "pdf_missing"
  | "pdf_unreadable"
  | "render_timeout"
  /** This host cannot draw PDFs (the browser app). */
  | "render_unavailable"
  /** The picture stays over ATTACHMENT_MAX_BYTES even as WebP. */
  | "too_large";

type NotePagePicture =
  | {
    ok: true;
    bytes: Buffer;
    mime: string;
    width: number;
    height: number;
    /** 1-based, in the note's own page order. */
    page: number;
    pageCount: number;
    source: { kind: "pdf"; pdfPage: number } | { kind: "blank" };
    /** What the person added on the page (all drawn into the picture). */
    marks: { handwriting: boolean; textBoxes: number; pictures: number };
    /** The PDF page's own text layer ("" for a blank page or a scan): what a drawing with a substitute font may get wrong. */
    pdfText: string;
    /** Served from the kept pictures (not drawn again). */
    fromCache: boolean;
  }
  | { ok: false; reason: NotePagePictureFailure; pageCount?: number };

const PDF_URL_ATTR = "pdf_url";
const PNG = MEDIA_TYPES[".png"]!.mime;
const WEBP = MEDIA_TYPES[".webp"]!.mime;
const LEGACY_ANNOTATIONS_ATTR = "pdf_annotations";
const KEYS = [NOTE_PAGES_ATTR, PDF_URL_ATTR, NOTE_INK_ATTR, INK_DATA_ATTR, LEGACY_ANNOTATIONS_ATTR, PAGE_TEXT_ATTRIBUTE, PAGE_IMAGES_ATTRIBUTE, PAGE_STICKERS_ATTRIBUTE] as const;

/** Page counts of PDF files already opened, by media id (a media id's bytes never change). */
const pageCounts = new Map<string, number>();
const PAGE_COUNTS_KEPT = 500;

const mediaIdOf = (file: string): string | null => {
  const id = file.startsWith(MEDIA_URL_PREFIX) ? file.slice(MEDIA_URL_PREFIX.length) : "";
  return isMediaId(id) ? id : null;
};

/** The media id of `file` when `actor` may read it. */
async function readableMediaId(actor: ActorCtx, workspaceId: string, file: string): Promise<string | null> {
  const id = mediaIdOf(file);
  return id && (await canReadMedia(actor, id, workspaceId)) ? id : null;
}

/** The PDF file's bytes, when it exists and `actor` may read it. */
async function readablePdf(actor: ActorCtx, workspaceId: string, file: string): Promise<Buffer | null> {
  const id = await readableMediaId(actor, workspaceId, file);
  return id ? mediaFiles().read(id) : null;
}

async function countOf(actor: ActorCtx, workspaceId: string, file: string): Promise<number | NotePagePictureFailure> {
  const id = mediaIdOf(file);
  const known = id ? pageCounts.get(id) : undefined;
  if (known !== undefined && (await canReadMedia(actor, id!, workspaceId))) return known;
  const bytes = await readablePdf(actor, workspaceId, file);
  if (!bytes) return "pdf_missing";
  try {
    const count = await pdfPageCount(bytes);
    if (pageCounts.size >= PAGE_COUNTS_KEPT) pageCounts.delete(pageCounts.keys().next().value!);
    pageCounts.set(id!, count);
    return count;
  } catch (error) {
    if (error instanceof PdfRasterError) return error.code === "page_out_of_range" ? "pdf_unreadable" : error.code;
    throw error;
  }
}

/** The strokes of page `key`: in `note_ink` for a note with a page list, in the `ink_data` envelope for one made before. */
function inkRecordOf(attrs: Map<string, string>, key: string, listed: boolean): InkPageRecord | null {
  if (listed) {
    const decoded = decodeInk(attrs.get(NOTE_INK_ATTR));
    return decoded.kind === "page" ? notePages(decoded.doc).pages[key] ?? null : null;
  }
  return readPdfInk(attrs.get(INK_DATA_ATTR), attrs.get(LEGACY_ANNOTATIONS_ATTR)).units?.pages[key] ?? null;
}

/** A picture placed on the page, cut to the page: sharp only lays an image that lies inside the base. */
async function placedImage(bytes: Buffer, image: PageImage, scale: number, base: { width: number; height: number }): Promise<OverlayOptions | null> {
  const sized = { width: Math.max(1, Math.round(image.w * scale)), height: Math.max(1, Math.round(image.h * scale)) };
  if (sized.width > PLACED_IMAGE_MAX_SIDE || sized.height > PLACED_IMAGE_MAX_SIDE) return null;
  try {
    let drawn = await sharp(bytes).rotate().resize(sized.width, sized.height, { fit: "fill" }).png().toBuffer({ resolveWithObject: true });
    // A turned picture grows to the box around it, about the same middle.
    if (image.rot) drawn = await sharp(drawn.data).rotate(image.rot, { background: { r: 0, g: 0, b: 0, alpha: 0 } }).png().toBuffer({ resolveWithObject: true });
    const { width, height } = drawn.info;
    const left = Math.round((image.x + image.w / 2) * scale - width / 2), top = Math.round((image.y + image.h / 2) * scale - height / 2);
    const x0 = Math.max(0, left), y0 = Math.max(0, top);
    const x1 = Math.min(base.width, left + width), y1 = Math.min(base.height, top + height);
    if (x1 <= x0 || y1 <= y0) return null;
    const input = await sharp(drawn.data).extract({ left: x0 - left, top: y0 - top, width: x1 - x0, height: y1 - y0 }).png().toBuffer();
    return { input, left: x0, top: y0 };
  } catch {
    return null; // a picture that does not decode is left out, as the page shows a broken image
  }
}

/** A page's PNG as a model may be sent it: as it is, as WebP when it is over ATTACHMENT_MAX_BYTES, null when even that is. */
export async function pictureWithinCap(png: Buffer): Promise<{ bytes: Buffer; mime: string } | null> {
  if (png.length <= ATTACHMENT_MAX_BYTES) return { bytes: png, mime: PNG };
  const webp = await sharp(png).webp({ quality: 80 }).toBuffer();
  return webp.length <= ATTACHMENT_MAX_BYTES ? { bytes: webp, mime: WEBP } : null;
}

/** Page `page` (1-based) of note `nodeId` as a picture, or null when the actor cannot read the note (same as not found). */
export async function notePagePicture(actor: ActorCtx, workspaceId: string, nodeId: string, page: number): Promise<NotePagePicture | null> {
  // The read rule of getNode (readableNote uses the same readableAmong), without reading the note's text: none of it is shown.
  if (!(await readableAmong(actor, workspaceId, [nodeId])).has(nodeId)) return null;
  const attrs = new Map((await storedAttributesForJob(workspaceId, nodeId, KEYS)).map((r) => [r.key, r.value ?? ""]));
  const pages = notePagesOf({ note_pages: attrs.get(NOTE_PAGES_ATTR), pdf_url: attrs.get(PDF_URL_ATTR) });
  if (!pages) return { ok: false, reason: "no_pages" };
  const listed = decodeNotePages(attrs.get(NOTE_PAGES_ATTR)).ok;

  // A run to the end of its file needs the file's page count to know where the next page starts.
  const counts = new Map<string, number>();
  const countUntil = Date.now() + PAGE_COUNT_BUDGET_MS;
  for (const file of notePagesFiles(pages)) {
    if (!pages.runs.some((r) => r.kind === "pdf" && r.file === file && r.to === null)) continue;
    if (Date.now() > countUntil) return { ok: false, reason: "render_timeout" };
    const count = await countOf(actor, workspaceId, file);
    if (typeof count !== "number") return { ok: false, reason: count };
    counts.set(file, count);
  }
  const { entries } = expandNotePages(pages, (file) => counts.get(file) ?? null);
  const entry: NotePageEntry | undefined = Number.isInteger(page) && page >= 1 ? entries[page - 1] : undefined;
  if (!entry) return { ok: false, reason: "page_out_of_range", pageCount: entries.length };

  // The PDF is checked here, before the kept pictures: a picture someone allowed kept must not answer someone who may not read
  // the file. A run cut to a page range (`to` a number) asks nothing about the file above.
  if (entry.pdf && !(await readableMediaId(actor, workspaceId, entry.pdf.file))) return { ok: false, reason: "pdf_missing" };

  const record = inkRecordOf(attrs, entry.key, listed);
  const texts = pageTextBoxes(decodePageText(attrs.get(PAGE_TEXT_ATTRIBUTE)), entry.key);
  const images: PageImage[] = [];
  for (const image of pageImagesOf(decodePageImages(attrs.get(PAGE_IMAGES_ATTRIBUTE)), entry.key)) {
    if (await readableMediaId(actor, workspaceId, image.src)) images.push(image);
  }
  // Placed stickers carry their own lines; a picture inside one is read like any picture of the page.
  const stored = attrs.get(PAGE_STICKERS_ATTRIBUTE);
  const stuck = placedStickersUnder(stored, await stickerPictureHref([stored], async (name) => canReadMedia(actor, name, workspaceId)))(entry.key);
  const stickers = pageImagesOf(decodePageImages(stored), entry.key).filter(isPageSticker).length;
  const marks = { handwriting: !!(record?.doc.strokes?.length || record?.doc.shapes?.length), textBoxes: texts.filter((t) => t.text.trim()).length, pictures: images.length + stickers };
  const source = entry.pdf ? { kind: "pdf" as const, pdfPage: entry.pdf.page } : { kind: "blank" as const };
  const answer = { page, pageCount: entries.length, source, marks };

  const hash = sha256Hex(JSON.stringify({
    v: NOTE_PAGE_RENDER_VERSION, ink: INK_PAGE_RENDER_VERSION, edge: NOTE_PAGE_MAX_EDGE,
    file: entry.pdf ? mediaIdOf(entry.pdf.file) : null, pdfPage: entry.pdf?.page ?? null,
    record: record ? { size: record.size, doc: record.doc } : null, texts, images, stickers: stuck?.body,
  }));
  const rasterFailure = (error: unknown): NotePagePicture => {
    if (!(error instanceof PdfRasterError)) throw error;
    return error.code === "page_out_of_range" ? { ok: false, reason: "page_out_of_range", pageCount: entries.length } : { ok: false, reason: error.code };
  };
  const pdfBytes = () => mediaFiles().read(mediaIdOf(entry.pdf!.file)!); // readable: checked above
  const kept = await cachedPagePicture(hash);
  if (kept) {
    const meta = await sharp(kept.bytes).metadata();
    let pdfText = "";
    if (entry.pdf) {
      const bytes = await pdfBytes();
      if (!bytes) return { ok: false, reason: "pdf_missing" };
      try { pdfText = await pdfPageTextLayer(bytes, entry.pdf.page); } catch (error) { return rasterFailure(error); }
    }
    return { ok: true, bytes: kept.bytes, mime: kept.mime, width: meta.width ?? 0, height: meta.height ?? 0, ...answer, pdfText, fromCache: true };
  }

  // The base: the PDF page, or a sheet of paper the size of the blank page.
  let base: Sharp, width: number, height: number, size: { width: number; height: number };
  let pdfText = "";
  if (entry.pdf) {
    const bytes = await pdfBytes();
    if (!bytes) return { ok: false, reason: "pdf_missing" };
    let raster;
    try {
      raster = await rasterizePdfPage(bytes, entry.pdf.page, NOTE_PAGE_MAX_EDGE);
    } catch (error) {
      return rasterFailure(error);
    }
    ({ width, height, text: pdfText } = raster);
    base = sharp(raster.png);
    size = record?.size ?? { width: INK_PAGE_UNITS, height: INK_PAGE_UNITS * (height / width) };
  } else {
    size = (record ?? blankPageRecord(entry.key)).size;
    const scale = NOTE_PAGE_MAX_EDGE / Math.max(size.width, size.height);
    width = Math.max(1, Math.round(size.width * scale));
    height = Math.max(1, Math.round(size.height * scale));
    base = sharp({ create: { width, height, channels: 3, background: INK_PAPER_COLOR } });
  }
  const scale = width / size.width;

  // Pictures under the strokes, in list order (pageImages.ts); then strokes and text boxes as one SVG.
  const layers: OverlayOptions[] = [];
  for (const image of images) {
    const bytes = await mediaFiles().read(mediaIdOf(image.src)!);
    const placed = bytes ? await placedImage(bytes, image, scale, { width, height }) : null;
    if (placed) layers.push(placed);
  }
  const svg = inkOverlayToSvg({ size, doc: record?.doc ?? emptyPageDoc() }, texts, stuck);
  if (svg) {
    layers.push({ input: await sharp(Buffer.from(svg), { density: Math.max(1, Math.min(2400, 72 * scale)) }).resize(width, height, { fit: "fill" }).png().toBuffer(), left: 0, top: 0 });
  }
  const composed = layers.length > 0 ? sharp(await base.png().toBuffer()).composite(layers) : base;
  const picture = await pictureWithinCap(await composed.png({ compressionLevel: 9 }).toBuffer());
  if (!picture) return { ok: false, reason: "too_large" };
  const { bytes, mime } = picture;
  await keepPagePicture(hash, bytes, mime);
  return { ok: true, bytes, mime, width, height, ...answer, pdfText, fromCache: false };
}

