// Folder import's drawing step: an Obsidian Excalidraw note (`*.excalidraw.md`)
// goes up as a drawing — its title, its own text as the body, the handwriting
// page (one ink_data codec, lib/ink/store.ts), the drawing's text as the page's
// text boxes (page_text) and its pictures as the page's pictures (page_images;
// each picture file travels as an image file of the request, and the page
// names it by that path until the server swaps in the stored address); the
// original file is not kept —
// instead of a Markdown note full of compressed text. What couldn't be drawn
// is reported per file; a drawing that can't be read goes up as Markdown, as
// before, and is listed.
import { encodeInk } from "@onden/markdown/ink";
import { t } from "../../lib/i18n";
import { INK_PAGE_KEY, encodePageText, type PageTextDoc } from "@onden/markdown/page-text";
import { decodeExcalidraw, isExcalidrawFile, type ExcalidrawSkip } from "./excalidraw";

/** A drawing as the import request carries it (backend modules/importers/routes.ts). */
export type DrawingImportFile = {
  path: string; content: string; kind: "drawing";
  title: string; ink_data: string;
  /** What the note's 「手寫」 tab is called, in the importing person's language. */
  tab_name: string;
  /** Encoded `page_text` / `page_images` values; "" = the drawing has none. A picture's `src` is the import path of its file (below). */
  page_text: string; page_images: string;
};
/** A picture file of a drawing, sent as an image of the same request (backend shared/images.ts stores it). */
type DrawingImageFile = { path: string; base64: string; kind: "image" };

export type DrawingReport = {
  drawings_converted: number;
  /** Elements not drawn, per file, with the reason. */
  drawing_skips: Array<ExcalidrawSkip & { path: string }>;
  /** Drawings whose data couldn't be read: imported as Markdown, as before. */
  drawings_unreadable: string[];
};

const emptyDrawingReport = (): DrawingReport => ({ drawings_converted: 0, drawing_skips: [], drawings_unreadable: [] });

/** The import path a drawing's picture file is sent under: beside the note, numbered in the order the drawing first shows
 *  each file. Not the Excalidraw file id: a skipped picture is listed to the person by this path (FolderImportSetting),
 *  and the id is a long hash nobody can match to a picture. */
const imagePath = (notePath: string, number: number, ext: string) =>
  `${notePath.replace(/\.md$/i, "")}.files/image-${number}${ext}`;

export function convertDrawings<F extends { path: string }>(files: F[]): { files: Array<F | DrawingImportFile | DrawingImageFile>; report: DrawingReport } {
  const report = emptyDrawingReport();
  const out: Array<F | DrawingImportFile | DrawingImageFile> = [];
  for (const file of files) {
    const content = "content" in file && typeof file.content === "string" ? file.content.replace(/^\uFEFF/, "") : null;
    if (content === null || !isExcalidrawFile(file.path, content)) { out.push(file); continue; }
    const drawing = decodeExcalidraw(file.path, content); // never throws: null when unreadable
    if (!drawing) { report.drawings_unreadable.push(file.path); out.push(file); continue; }
    report.drawings_converted += 1;
    report.drawing_skips.push(...drawing.skipped.map((skip) => ({ ...skip, path: file.path })));
    const pictureFiles = new Map<string, DrawingImageFile>();
    const pathOf = new Map<string, string>(); // Excalidraw file id → its import path (one file shown twice is one file)
    const images = drawing.images.map(({ id, fileId, x, y, w, h, alt, ext, base64, updated_at }) => {
      const path = pathOf.get(fileId) ?? imagePath(file.path, pathOf.size + 1, ext);
      pathOf.set(fileId, path);
      pictureFiles.set(path, { path, base64, kind: "image" });
      return { id, x, y, w, h, src: path, alt, updated_at };
    });
    const pageText: PageTextDoc = { v: 1, pages: drawing.boxes.length ? { [INK_PAGE_KEY]: { boxes: drawing.boxes.map((b) => ({ ...b })) } } : {} };
    out.push(...pictureFiles.values(), {
      path: file.path, content: drawing.body, kind: "drawing",
      title: drawing.title, ink_data: encodeInk(drawing.doc), tab_name: t("Handwriting"),
      page_text: drawing.boxes.length ? encodePageText(pageText) : "",
      // `src` is the file's import path until the server stores the file and swaps in its address.
      page_images: images.length ? JSON.stringify({ v: 1, pages: { [INK_PAGE_KEY]: { images } } }) : "",
    });
  }
  return { files: out, report };
}

export function mergeDrawingReports(a: Partial<DrawingReport>, b: Partial<DrawingReport>): DrawingReport {
  return {
    drawings_converted: (a.drawings_converted ?? 0) + (b.drawings_converted ?? 0),
    drawing_skips: [...a.drawing_skips ?? [], ...b.drawing_skips ?? []],
    drawings_unreadable: [...a.drawings_unreadable ?? [], ...b.drawings_unreadable ?? []],
  };
}
