// 「這則筆記有哪些手寫頁、能不能讓別處看到」: the one answer. Where the pages are stored is known only here:
//   · `ink_data`, the older notebook (the whole drawing; a PDF's envelope there is not the note's handwriting);
//   · `note_pages` + `note_ink`: handwriting of the note only when it opens on its 「手寫」 tab. A 「手寫」 tab beside a note's
//     text is that note's scratch paper. A whiteboard with cards and no stored record is the first tab. A list with a PDF anywhere in it is a PDF note: none of its pages count, blank
//     pages in front of the PDF included. Strokes of a page no longer in the list are not handed on.
// Two questions, one drawing value each (the form inkPages / inkToSvg / inkRegionToSvg / decodeInk read):
//   · `noteHandwriting`: what may leave the note's own editor. The published site asks only this, for a note's own page,
//     a whole embed and a quoted area alike; so do the app's whole embed, review cards, and the question before a tab
//     change would make pages public. When in doubt it answers no.
//   · `pageHandwriting`: a quoted area shown inside the app, to someone who may already read the note: any listed blank page.
// And what of that drawing the published site can draw (`siteRegionPicture`, `siteShowsHandwriting`): the publish step and
// the question before a change both ask here.

import { highest } from "./appendAll.js";
import { byPinThenName, CONTENT_LAYOUT, HANDWRITING_LAYOUT, NOTE_INK_ATTR } from "./sharedContract.js";
import { decodeInk, encodeInk } from "./inkFormat.js";
import { decodePageImages, encodePageImages } from "./pageImages.js";
import { INK_PAGE_KEY, decodePageText, encodePageText } from "./pageText.js";
import { inkRegionToSvg, inkToSvg, type InkRegionLayers, type InkRegionPicture } from "./inkSvg.js";
import { placedStickersUnder } from "./placedSticker.js";
import type { InkRegion } from "./inkRegion.js";
import { blankPageRecord, inkPageOrder, noteDoc, notePages, type InkPages } from "./inkPages.js";
import { decodeNotePages, pagedNoteShape, type PageRun, type PdfNoteShape } from "./notePages.js";

/** A note's stored attributes that hold handwriting, and its tab records (`collection_views`). */
export type NoteHandwritingSource = {
  ink_data?: string | null;
  note_ink?: string | null;
  note_pages?: string | null;
  pdf_url?: string | null;
  views?: readonly unknown[] | null;
  /** The note's whiteboard holds cards (or the note is of the retired board kind): without a record of its own, its tab
   *  stands before every stored one (lib/viewTabs). */
  board?: boolean;
};

type TabRecord = { layout?: unknown; name?: unknown; pin_order?: unknown; layout_config?: { hidden?: unknown; opens_first?: unknown } | null };

/** The note opens on its 「手寫」 tab: the first tab that shows, in the tab row's order (lib/viewTabs). Without a 「內容」
 *  record 「內容」 is the built-in first tab; a whiteboard that opens first opens instead. */
export function opensOnHandwriting(views: readonly unknown[] | null | undefined, board: boolean | undefined): boolean {
  const records = (views ?? []).filter((v): v is TabRecord => !!v && typeof v === "object");
  if (!records.some((v) => v.layout === CONTENT_LAYOUT)) return false;
  if (board && !records.some((v) => v.layout === "canvas")) return false;
  const shown = records.filter((v) => v.layout_config?.hidden !== true);
  if (shown.some((v) => v.layout_config?.opens_first === true)) return false;
  return shown.sort(byPinThenName)[0]?.layout === HANDWRITING_LAYOUT;
}

const blankKeys = (runs: readonly PageRun[]): string[] => runs.flatMap((run) => (run.kind === "blank" ? [run.id] : []));

/** The pages `keys` of `note_ink` as one drawing (a listed page nothing was drawn on is a blank sheet). Null for no pages. */
function drawingOfPages(noteInk: string | null | undefined, keys: readonly string[]): string | null {
  if (keys.length === 0) return null;
  const decoded = decodeInk(noteInk);
  const stored = notePages(decoded.kind === "page" ? decoded.doc : null);
  const pages: InkPages = {
    version: 1,
    pages: Object.fromEntries(keys.map((key) => [key, stored.pages[key] ?? blankPageRecord(key)])),
    order: [...keys],
    carrier: true,
  };
  return encodeInk(noteDoc(pages)!);
}

/** Every page the 「手寫」 tab holds something on or lists, as one drawing over `note_ink`, for an export: the blank pages `note_pages`
 *  lists (as the site draws them), every page `note_ink` stores, and `also` (pages something else lies on: a sticker put where
 *  nothing was ever drawn). Listed pages first. A PDF's `note_ink` envelope is given back as it is. */
export function keptHandwriting(noteInk: string | null | undefined, notePagesValue: string | null | undefined, also: readonly string[]): string | null {
  const list = decodeNotePages(notePagesValue);
  const decoded = decodeInk(noteInk);
  if (decoded.kind === "pdf") return noteInk ?? null;
  const stored = decoded.kind === "page" ? inkPageOrder(notePages(decoded.doc)) : [];
  const keys = new Set([...(list.ok ? blankKeys(list.pages.runs) : []), ...stored, ...also]);
  return drawingOfPages(noteInk, [...keys]);
}

/** The note's own handwriting that others may be shown, or null. */
export function noteHandwriting(source: NoteHandwritingSource): string | null {
  if (source.pdf_url != null) return null;
  if (source.ink_data != null) return source.ink_data;
  if (!opensOnHandwriting(source.views, source.board)) return null;
  const list = decodeNotePages(source.note_pages);
  if (!list.ok || list.pages.runs.some((run) => run.kind === "pdf")) return null;
  return drawingOfPages(source.note_ink, blankKeys(list.pages.runs));
}

/** In the app only (never the site): the drawing a quoted area of page `key` is cut from, or null when no page has that key. */
export function pageHandwriting(source: NoteHandwritingSource, key: string): string | null {
  const list = decodeNotePages(source.note_pages);
  if (list.ok && blankKeys(list.pages.runs).includes(key)) return drawingOfPages(source.note_ink, [key]);
  return source.pdf_url != null ? null : source.ink_data ?? null;
}

/** A quoted area of a note's own drawing as the published site draws it: strokes, shapes and the text boxes of the page
 *  (`pageText`: the stored `page_text`), and its placed stickers (`stickers`: the stored `page_stickers` and how one is drawn, which
 *  carries its own lines). Never its ordinary pictures: an SVG shown as an image loads no other file. */
export function siteRegionPicture(
  drawing: string, region: InkRegion, pageText: string | null | undefined, stickers?: Pick<InkRegionLayers, "images" | "sticker">,
): InkRegionPicture {
  return inkRegionToSvg(drawing, region, { text: pageText, ...stickers });
}

/** Whether the published site could draw anything of `drawing`: whole (a note's own page and a whole embed draw strokes,
 *  shapes and the placed stickers of `pageStickers`), or any page of it quoted entire. */
export function siteShowsHandwriting(drawing: string, pageText: string | null | undefined, pageStickers: string | null | undefined): boolean {
  if (inkToSvg(drawing) !== null) return true;
  const decoded = decodeInk(drawing);
  if (decoded.kind !== "page") return false;
  const stuck = placedStickersUnder(pageStickers);
  return Object.keys(notePages(decoded.doc).pages).some((page) => stuck(page) !== null
    || siteRegionPicture(drawing, { page, x: 0, y: 0, w: 1e7, h: 1e7 }, pageText).kind === "picture");
}

/** The one page of a note made from a drawing. Fixed, not minted: the same file imported again must give the same values
 *  (the importer compares them to know nothing changed). */
const DRAWING_PAGE = "drawing";

/** A drawing stored the older way (`ink_data`, its text boxes and pictures under the key `page`) as a note with that one
 *  page: the attributes to set (`page_text` / `page_images` only when the drawing has some) and the note's tabs, 「手寫」
 *  first. Null when `ink_data` is not a drawing that can be read. */
export function drawingAsPagedNote({ inkData, pageText, pageImages, tabName, showContent }: {
  inkData: string; pageText?: string; pageImages?: string; tabName: string; showContent: boolean;
}): { tabs: PdfNoteShape["tabs"]; attributes: Array<{ key: string; value: string }> } | null {
  const decoded = decodeInk(inkData);
  if (decoded.kind !== "page") return null;
  const first = notePages(decoded.doc).pages[INK_PAGE_KEY]!;
  const boxes = decodePageText(pageText).pages[INK_PAGE_KEY]?.boxes ?? [];
  const images = decodePageImages(pageImages).pages[INK_PAGE_KEY]?.images ?? [];
  // Tall enough for what is laid on it (a box's own height is its text's; one line is allowed for).
  const height = Math.ceil(highest(first.size.height, [...images.map((i) => i.y + i.h), ...boxes.map((b) => b.y + b.size * 2)]));
  const page = { ...first, key: DRAWING_PAGE, size: { ...first.size, height } };
  const shape = pagedNoteShape({ tabName, pages: { version: 1, runs: [{ id: DRAWING_PAGE, kind: "blank" }] }, showContent });
  return {
    tabs: shape.tabs,
    attributes: [
      ...shape.attributes,
      { key: NOTE_INK_ATTR, value: encodeInk(noteDoc({ version: 1, carrier: true, order: [DRAWING_PAGE], pages: { [DRAWING_PAGE]: page } })!) },
      ...(boxes.length ? [{ key: "page_text", value: encodePageText({ v: 1, pages: { [DRAWING_PAGE]: { boxes } } }) }] : []),
      ...(images.length ? [{ key: "page_images", value: encodePageImages({ v: 1, pages: { [DRAWING_PAGE]: { images } } }) }] : []),
    ],
  };
}
