// Where a `![[…]]` embed gets its text and drawing: the data layer (store,
// one read for a slim note, the local mirror while a save is queued). Split
// from lib/embeds.ts, which is pure resolution and also loaded by the
// published site; only embedDom (the app) imports this file.
import { loadEdgeCovers, stickerCoverOf } from "./stickerCover";
import { formatInkRegion, inkRegionToSvg, noteHandwriting, pageHandwriting, placedStickerMarkup, placedStickersUnder, wholeInkToSvg, type InkRegion, type InkRegionPicture, type NoteHandwritingSource } from "@onden/markdown/ink";
import { INK_DATA_ATTR, NOTE_INK_ATTR, NOTE_PAGES_ATTR, PAGE_LAYER_ATTRS } from "@onden/markdown/contract";
import { joinPagePictures } from "@onden/markdown/page-images";
import type { PageImage } from "@onden/markdown/page-images";
import type { WikilinkNode } from "./wikilinks";
import { reads } from "./data";
import { drawingChangeSerial } from "./drawingChanges";
import { mediaSrc } from "@onden/markdown";
import { decodeNotePages, parsePdfPageKey } from "@onden/markdown/note-pages";
import { ApiError, getApiBase, nodeNeedsBody } from "./api";
import type { SourceNode } from "./embeds";
import { registerModuleState } from "./moduleState";
import { getBoardMembershipRows, getNode } from "./appStore";
import { holdsCards } from "./whiteboardNote";

const RELOAD_MS = 2000;

export type EmbedSource = { ok: true; markdown: string } | { ok: false; reason: "notFound" | "forbidden" | "unavailable" };

const bodies = new Map<string, { at: number; done: Promise<EmbedSource> }>();

/** The embedded note's Markdown. `forbidden`: the server refused (the reader
 *  may not read it); `notFound`: it is gone; `unavailable`: the read failed
 *  for another reason (offline) — the caller shows a link. */
export function embedSource(node: WikilinkNode): Promise<EmbedSource> {
  const row = node as SourceNode;
  if (typeof row.markdown === "string" && !nodeNeedsBody(row)) return Promise.resolve({ ok: true, markdown: row.markdown });
  const now = Date.now();
  const recent = bodies.get(node.id);
  if (recent && now - recent.at < RELOAD_MS) return recent.done;
  const done = reads.notes.full(node.id).then(
    (full): EmbedSource => ({ ok: true, markdown: full.markdown ?? "" }),
    (error): EmbedSource => {
      if (error instanceof ApiError && error.status === 403) return { ok: false, reason: "forbidden" };
      if (error instanceof ApiError && error.status === 404) return { ok: false, reason: "notFound" };
      return { ok: false, reason: "unavailable" };
    },
  );
  bodies.set(node.id, { at: now, done });
  return done;
}

// ── Drawings ───────────────────────────────────────────────────────────────
// A drawing's stored ink_data value is read once per RELOAD_MS (reads.notes.attributeValues, as
// lib/ink/store does: the server, or the local mirror while a save is queued or offline), shared
// by every picture of it: a note drawn in the editor and the split preview at once costs one
// request, and the whole-drawing picture and each quoted region (`![[drawing|ink=…]]`) of one
// drawing come from the same read. A picture is cached per stored value and redrawn only when it
// changed. A change announced here (lib/drawingChanges: a local save, or a sync from another device) makes the next read fresh.

type Drawn = { raw: string | null; svg: string | null };
const drawn = new Map<string, Drawn>();
/** `stored`: what says which handwriting the note has (@onden/markdown noteHandwriting; its tab records come from the note's
 *  row). `pages`/`pagesInk`: its page list and the strokes of those pages, whose PDF pages an area can quote. */
type DrawingValues = { stored: NoteHandwritingSource; text: string | null; images: string | null; pages: string | null; pagesInk: string | null };
const pending = new Map<string, { at: number; serial: number; done: Promise<DrawingValues> }>();
/** The last picture of each quoted area. `complete`: false for one with a hole in it, which is drawn again when next asked for. */
const regions = new Map<string, { version: string; picture: InkRegionPicture; complete: boolean }>();

/** The note's stored handwriting (and the text boxes and pictures laid on its pages). */
function drawingValues(nodeId: string): Promise<DrawingValues> {
  const now = Date.now();
  const recent = pending.get(nodeId);
  const serial = drawingChangeSerial(nodeId);
  // Shared by every picture of this note while it is fresh and no change was announced since it was read: N
  // quoted areas of one drawing cost one read per change, not N.
  if (recent && now - recent.at < RELOAD_MS && recent.serial === serial) return recent.done;
  const done = reads.notes.attributeValues(nodeId, [INK_DATA_ATTR, "pdf_url", ...PAGE_LAYER_ATTRS, NOTE_PAGES_ATTR, NOTE_INK_ATTR] as const)
    .then(({ ink_data, pdf_url, page_text, page_images, page_stickers, note_pages, note_ink }): DrawingValues => ({
      stored: { ink_data, pdf_url, note_pages, note_ink, views: getNode(nodeId)?.collection_views, board: holdsCards(getNode(nodeId), getBoardMembershipRows(), nodeId) },
      text: page_text, images: joinPagePictures(page_images, page_stickers), pages: note_pages, pagesInk: note_ink,
    }));
  pending.set(nodeId, { at: now, serial, done });
  done.catch(() => pending.delete(nodeId));
  return done;
}

/** The note's handwriting as an SVG string; null when the note has none
 *  (@onden/markdown noteHandwriting), or nothing is drawn on it. */
export function drawingSvg(nodeId: string): Promise<string | null> {
  return drawingValues(nodeId).then(async ({ stored, images }) => {
    const ink = noteHandwriting(stored);
    const raw = ink === null ? null : `${ink}\u0000${images}`;
    const cached = drawn.get(nodeId);
    if (cached && cached.raw === raw) return cached.svg;
    if (ink) await loadEdgeCovers(images);
    const svg = ink ? wholeInkToSvg(ink, placedStickersUnder(images, Object.assign((src: string) => src, { cover: stickerCoverOf }))) : null;
    drawn.set(nodeId, { raw, svg });
    return svg;
  });
}

/** What there is to show of a quoted area. `picture`: the picture, or why there is none (the page is gone, nothing is drawn
 *  there now, the rectangle is off the page). Where it could not be read or drawn now, the last picture of it, or null when
 *  there was none. `whole`: false when that, or a hole in the picture, makes it worth asking again. */
type RegionAnswer = { picture: InkRegionPicture | null; whole: boolean };

/** The part of one page of the note's drawing inside `region` (`![[drawing|ink=…]]`). Never rejects. */
export function drawingRegion(nodeId: string, region: InkRegion): Promise<RegionAnswer> {
  const key = regionKey(nodeId, region);
  const serial = drawingChangeSerial(nodeId);
  return drawingValues(nodeId).then(async ({ stored, text, images, pages, pagesInk }): Promise<RegionAnswer> => {
    const pdf = pdfPageOf(pages, region.page);
    const ink = pdf ? null : pageHandwriting(stored, region.page);
    const version = `${ink}\u0000${text}\u0000${images}\u0000${pdf ? `${pages}\u0000${pagesInk}` : ""}`;
    const cached = regions.get(key);
    if (cached?.complete && cached.version === version) return { picture: cached.picture, whole: true };
    await loadEdgeCovers(images);
    const imageSrc = (src: string) => mediaSrc(src, { apiBase: getApiBase() });
    const stickerSrc = Object.assign((src: string) => imageSrc(src), { cover: stickerCoverOf });
    const layers = { text, images, withImages: true, imageSrc, sticker: (s: PageImage) => placedStickerMarkup(s, stickerSrc) };
    let picture: InkRegionPicture;
    let complete = true;
    if (pdf) {
      // A PDF page of the note: the page's own picture of the area, its strokes (note_ink) over it.
      const { pdfRegionPicture } = await import("./pdf");
      const drawn = await pdfRegionPicture(pdf.file, pdf.page, region);
      complete = !drawn?.unshown;
      picture = drawn ? inkRegionToSvg(pagesInk, region, { ...layers, backdrop: { href: drawn.href, at: region, page: drawn.page } }) : { kind: "page" };
    } else picture = inkRegionToSvg(ink, region, layers);
    // A slow PDF page may come back after a later change was drawn: that one stays the last.
    if (serial === drawingChangeSerial(nodeId)) regions.set(key, { version, picture, complete });
    return { picture, whole: complete };
  }).catch(() => ({ picture: lastDrawingRegion(nodeId, region), whole: false }));
}

/** The picture `drawingRegion` last gave for this area, to show at once while it is asked again; null when there is none. */
export function lastDrawingRegion(nodeId: string, region: InkRegion): InkRegionPicture | null {
  return regions.get(regionKey(nodeId, region))?.picture ?? null;
}
const regionKey = (nodeId: string, region: InkRegion) => `${nodeId}|${formatInkRegion(region)}`;

/** The file and page number of the PDF page `key` of a note's page list, or null when the list names no such page. */
function pdfPageOf(list: string | null, key: string): { file: string; page: number } | null {
  const at = parsePdfPageKey(key);
  const decoded = at ? decodeNotePages(list) : null;
  if (!at || !decoded?.ok) return null;
  const run = decoded.pages.runs.find((r) => r.kind === "pdf" && (r.keyPrefix ?? r.id) === at.prefix && at.page >= r.from && (r.to === null || at.page <= r.to));
  return run?.kind === "pdf" ? { file: run.file, page: at.page } : null;
}

/** Forget cached drawings (tests). */
export function resetDrawingCache(): void {
  drawn.clear();
  pending.clear();
  regions.clear();
  bodies.clear();
}
registerModuleState({ name: "embedSources", scope: "workspace", clear: resetDrawingCache });
