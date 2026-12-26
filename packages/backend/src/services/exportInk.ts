// A Markdown export carries drawings as pictures: the SVG the app, the embeds
// and the published site already draw (@onden/markdown/ink), written under
// attachments/ and embedded at the end of the note. The editable strokes and
// text boxes stay out of the Markdown, as they always did; the full backup
// carries them (services/backupArchive.ts). What a picture cannot hold inside
// it (pictures on a page, the PDF files of a note's page list) is linked after
// the text instead.
//
//   handwriting page   each page as a sheet on paper, text boxes on it (inkPages)
//   whiteboard note    its ink layer (`board_ink`), cropped to the strokes
//                      (inkToSvg): the strokes sit in board coordinates, not on
//                      a page; then any handwriting pages of the note itself
//   PDF note           each page's strokes and text boxes alone (inkOverlayToSvg);
//                      the PDF itself is not redrawn
//
// Like the app, it shows what a 手寫 tab holds only while the note has the tab. Placed stickers (`page_stickers`,
// placedSticker) are drawn with the pages they lie on, whose they are decided as for the text boxes.

import { HANDWRITING_LAYOUT, mediaRefs } from "@onden/markdown";
import { contentInkPageKeys, decodeInk, hasPdfHighlights, inkOverlayToSvg, inkPages, inkToSvg, keptHandwriting, pdfPageOfKey, placedStickersUnder, readPdfInk, type PictureHref } from "@onden/markdown/ink";
import { decodeNotePages } from "@onden/markdown/note-pages";
import { decodePageImages } from "@onden/markdown/page-images";
import { decodePageText, pageTextBoxes } from "@onden/markdown/page-text";
import { hasWhiteboardTab } from "./boardStore.js";
import { isCanvas } from "@onden/markdown/contract";

export type InkSvgFile = { name: string; svg: string };

type NoteInk = { id: string; node_type: string; collection_views: unknown };

const hasHandwritingTab = (views: unknown): boolean =>
  Array.isArray(views) && views.some((v) => !!v && typeof v === "object" && (v as { layout?: unknown }).layout === HANDWRITING_LAYOUT);

const value = (attributes: ReadonlyArray<{ key: string; value: string }>, key: string) => attributes.find((a) => a.key === key)?.value;

type Attributes = ReadonlyArray<{ key: string; value: string }>;

/** Whose each page key's text boxes and pictures are, the content's or the 手寫 tab's, and so which the person can see: the
 *  content's always, the tab's only while the note has the tab. On a handwriting page the content's keys are its own pages
 *  (contentInkPageKeys, as modules/handwriting/HandwritingPane reads it); on a PDF, the `pdf:<n>` keys. A note whose content
 *  has no pages of its own gives every key to the tab once it has stored one (`note_pages` or `note_ink`). */
function shownSurfaces(note: NoteInk, attributes: Attributes) {
  const pdf = value(attributes, "pdf_url") !== undefined;
  const views = note.collection_views;
  const tab = hasHandwritingTab(views);
  const contentKeys = pdf ? null : contentInkPageKeys(value(attributes, "ink_data"));
  const tabStored = value(attributes, "note_pages") !== undefined || value(attributes, "note_ink") !== undefined;
  const ofContent = (key: string) => (pdf ? pdfPageOfKey(key) !== null : contentKeys ? contentKeys.has(key) : !tabStored);
  return { pdf, tab, views, ofContent };
}

const pick = <T>(byKey: Record<string, T>, keep: (key: string) => boolean): Record<string, T> =>
  Object.fromEntries(Object.entries(byKey).filter(([key]) => keep(key)));

/** The pictures of a note's drawing, in reading order; none when it has
 *  none. Names are `ink-<note>-<n>.svg`, unique within `taken` (which this adds to). */
export function noteInkFiles(note: NoteInk, attributes: Attributes, taken: Set<string>, pictureHref: PictureHref = () => null): InkSvgFile[] {
  const { pdf, tab, views, ofContent } = shownSurfaces(note, attributes);
  const ink = value(attributes, "ink_data");
  const texts = decodePageText(value(attributes, "page_text"));
  const boxes = Object.fromEntries(Object.keys(texts.pages).map((key) => [key, pageTextBoxes(texts, key)]));
  const svgs: string[] = [];
  const contentBoxes = pick(boxes, ofContent);
  const tabBoxes = pick(boxes, (key) => !ofContent(key));
  const stuck = placedStickersUnder(value(attributes, "page_stickers"), pictureHref);
  const stickerPages = Object.keys(decodePageImages(value(attributes, "page_stickers")).pages).filter(stuck);
  const contentStickers = stickerPages.filter(ofContent);
  const tabStickers = stickerPages.filter((key) => !ofContent(key));
  const contentUnder = (key: string) => (ofContent(key) ? stuck(key) : null);
  if (pdf) {
    const units = readPdfInk(ink, value(attributes, "pdf_annotations")).units;
    const keys = new Set([...Object.keys(units?.pages ?? {}), ...Object.keys(contentBoxes), ...contentStickers]);
    const ordered = [...keys].sort((a, b) => (pdfPageOfKey(a) ?? 0) - (pdfPageOfKey(b) ?? 0));
    for (const key of ordered) {
      const page = units?.pages[key];
      const size = page?.size ?? { width: 1000, height: 1414 };
      const svg = inkOverlayToSvg({ size, doc: page?.doc ?? { version: 1, strokes: [], erased: {}, page: { width: size.width } } }, contentBoxes[key] ?? [], stuck(key));
      if (svg) svgs.push(svg);
    }
  } else {
    // A whiteboard: the board's layer (`board_ink`) comes before the note's own handwriting pages.
    const board = isCanvas(note) || hasWhiteboardTab(views) ? inkToSvg(value(attributes, "board_ink")) : null;
    if (board) svgs.push(board);
    svgs.push(...inkPages(ink, contentBoxes, contentUnder, contentStickers).map((page) => page.draw()));
  }
  // The strokes of a 手寫 tab (`note_ink`) follow whatever the note's content drew, but only while the note has the tab:
  // taking it away puts the strokes out of sight, and an export is what the person sees (a full backup keeps them).
  // Its pages are those stored, listed or stuck on (keptHandwriting): a page holding only a sticker has no strokes stored.
  if (tab) {
    const pages = keptHandwriting(value(attributes, "note_ink"), value(attributes, "note_pages"), tabStickers);
    svgs.push(...inkPages(pages, tabBoxes, (key) => (ofContent(key) ? null : stuck(key))).map((page) => page.draw()));
  }
  return svgs.map((svg, i) => {
    let name = `ink-${note.id.split("-")[0]}-${i + 1}.svg`;
    if (taken.has(name)) name = `ink-${note.id}-${i + 1}.svg`;
    taken.add(name);
    return { name, svg };
  });
}

/** Markdown links to the files a note's pages keep that its drawings cannot show: the pictures on its pages and the PDF
 *  files of its page list, without the ones `body` already names. Written into the text before its media are bundled, so
 *  they are copied (or counted as missing) like any link. */
export function noteFileLinks(note: NoteInk, attributes: Attributes, body: string): string[] {
  const { tab, ofContent } = shownSurfaces(note, attributes);
  const named = new Set(mediaRefs(body));
  const links: string[] = [];
  const add = (src: string, link: string) => {
    const [file] = mediaRefs(src);
    if (file === undefined || named.has(file)) return;
    named.add(file);
    links.push(link);
  };
  const shown = pick(decodePageImages(value(attributes, "page_images")).pages, (key) => tab || ofContent(key));
  for (const { images } of Object.values(shown)) {
    for (const image of images) add(image.src, `![${image.alt.replace(/[[\]\\\r\n]/g, " ")}](${image.src})`);
  }
  const list = decodeNotePages(value(attributes, "note_pages"));
  if (tab && list.ok) for (const run of list.pages.runs) if (run.kind === "pdf") add(run.file, `[PDF](${run.file})`);
  return links;
}

/** Whether the note's PDF holds highlights, which neither the pictures nor the text carry. */
export function noteHasHighlights(attributes: Attributes): boolean {
  if (value(attributes, "pdf_url") === undefined) return false;
  return hasPdfHighlights(readPdfInk(value(attributes, "ink_data"), value(attributes, "pdf_annotations")));
}

/** `markdown` with each picture embedded after its text, `up` being the way
 *  from the note's folder to the archive root ("./" or "../"). */
export function withInkEmbeds(markdown: string, files: ReadonlyArray<{ name: string }>, up: string): string {
  if (files.length === 0) return markdown;
  return `${markdown.trimEnd()}\n\n${files.map((f) => `![](${up}attachments/${f.name})`).join("\n\n")}\n`;
}
