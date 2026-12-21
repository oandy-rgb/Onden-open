import { encodeNotePages, insertPdfPages, pdfNoteShape, pdfTextAsBody, type NotePages, type PdfLine, type PdfLinesByPage } from "@onden/markdown/note-pages";
import { saveNotePages, type CreateNote } from "../data";
import { t } from "../i18n";
import { extractPdfPageTexts, extractPdfText, type PdfPageTextsResult, type PdfTextResult } from "./extractText";
import { addPdfPageLines } from "./pdfPageText";

// The one place a note is made from a PDF file: read its text, upload it, create the note in ONE request. Every door that
// makes a new note from a PDF ("＋ → 上傳檔案", the phone's file picker, and any later one) comes through here
// (guard: test/guards/fileIntake.guard.test.ts). Pages are lazy: pdf.js loads inside the extraction.
//
// The note (docs/architecture/proposals/pdf-pages-in-note-2026-11-16.md §0, §3):
//   - its pages are the PDF: `note_pages` lists one run of the file, every page;
//   - its tabs: 「PDF」 (the 手寫 tab, named when it is made and not renamed after) first, so the note opens on it, and a hidden
//     「內容」 record, so there is no 「內容」 tab until the person adds it back from 「＋」 — then it is empty, their own text;
//   - the text read from the file is the hidden `pdf_lines` (each page's lines with where they are) and `pdf_text` made from it
//     (`{ [pageKey]: text }`, pdfPageText.ts), never the body: search by meaning and the AI read it, publishing, export and embeds
//     do not see it. A page without text (a scan) has no entry yet: the 「手寫」 tab recognises it when it is open (ocr.ts).
// A PDF dropped INTO a note's text (or chosen from its `/` menu) still makes a note of the older shape (`pdf_url`, the text in
// the body) until that door puts the pages into the note itself (step 4 of the proposal): `inText`.

/** Said once when a PDF's text could not be read at all. A scanned PDF (no text layer) says nothing. */
export const PDF_TEXT_FAILED_MESSAGE = "The PDF was added, but its text could not be read, so search and AI cannot use it yet.";

/** The note's title: the file name without ".pdf". */
const pdfNoteTitle = (fileName: string): string => fileName.replace(/\.pdf$/i, "");

/** The older shape: `pdf_url`, the text in the body (a PDF dropped into a note's text, until step 4). */
function textNoteInput(file: { name: string }, url: string, text: string): CreateNote {
  return { title: pdfNoteTitle(file.name), markdown: pdfTextAsBody(text), attributes: [{ key: "pdf_url", value: url }] };
}

/** A note whose pages are the PDF at `url`, read as `read`. The shape is @onden/markdown's pdfNoteShape, the one the server's
 *  conversion of an older PDF note writes too (backend services/pdfPageConversion.ts). */
function pagesNoteInput(file: { name: string }, url: string, read: PdfPageTextsResult): CreateNote {
  const { pages, prefixes: [prefix] } = insertPdfPages(null, "end", [{ file: url, pages: "all" }])!;
  const shape = pdfNoteShape({ pages, pdfLines: pageLinesByKey(prefix!, read.lines, "all"), showContent: false });
  return { title: pdfNoteTitle(file.name), markdown: "", attributes: shape.attributes, views: shape.tabs };
}

const chosenPages = (chosen: "all" | readonly number[]) => {
  const wanted = chosen === "all" ? null : new Set(chosen);
  return (n: number) => !wanted || wanted.has(n);
};

/** `pdf_lines`' entries for the pages of a file put into a list under `prefix`: `<prefix>:<n>` → page n's lines, for the pages chosen
 *  that have text (a page without text has no entry, so the 「手寫」 tab recognises it, ocr.ts). */
const pageLinesByKey = (prefix: string, pageLines: readonly (readonly PdfLine[])[], chosen: "all" | readonly number[]): PdfLinesByPage => {
  const wanted = chosenPages(chosen);
  return Object.fromEntries(pageLines.flatMap((lines, i) => (lines.length > 0 && wanted(i + 1) ? [[`${prefix}:${i + 1}`, { source: "pdf" as const, lines: [...lines] }]] : [])));
};

/** Tells the person (once) when extraction failed; "none" (a scan) is not a failure. */
function reportPdfText(status: PdfTextResult["status"], notify: (message: string) => void): void {
  if (status === "failed") notify(t(PDF_TEXT_FAILED_MESSAGE));
}

/** Uploads `file`, reads its text and creates the note. `create` is the door's own note creation
 *  (it adds parent / space); `notify` shows a plain message. Rejects only when the upload or the
 *  creation does: an unreadable PDF still becomes a note. */
export async function createPdfNote<Made>(
  file: File,
  { upload, create, notify, parentId, inText = false }: {
    upload: () => Promise<string>;
    create: (input: CreateNote) => Promise<Made>;
    notify: (message: string) => void;
    parentId?: string | null;
    /** The file was put into a note's text: the older shape (see above). */
    inText?: boolean;
  },
): Promise<Made> {
  const parent = parentId ? { parent_id: parentId } : {};
  // Read first, upload second: closing the page during the (slow) read leaves no uploaded file without a note.
  if (inText) {
    const result = await extractPdfText(file);
    const url = await upload();
    const made = await create({ ...textNoteInput(file, url, result.text), ...parent });
    reportPdfText(result.status, notify);
    return made;
  }
  const result = await extractPdfPageTexts(file);
  const url = await upload();
  const made = await create({ ...pagesNoteInput(file, url, result), ...parent });
  reportPdfText(result.status, notify);
  return made;
}

/** One PDF file to put into a note's pages, and which of its pages (numbers in the file; "all": every page). */
export type PdfFileChoice = { file: File; pages: "all" | readonly number[] };

/** Put the chosen pages of each file after the page `after` of note `nodeId` ("end": after the last), the files one after another
 *  in the order given (a PDF dropped on its 「手寫」 tab, or 「＋ 新增一頁 › PDF…」). `list` is the note's page list as this device
 *  has it (null: none yet) and `listValue` its stored text, the base the server merges the new list into, so a page another device
 *  added meanwhile stays; `inUse` the page keys the note's drawing holds. Every file is read and uploaded first; then the list is
 *  written once, then the text of the new pages is added to `pdf_text`. Rejects when an upload does (nothing is added; files
 *  already uploaded stay unclaimed, as for a note whose creation failed). Resolves the new list's stored text; null when `after`
 *  is no page of the list (nothing written). */
export async function addPdfsToNotePages(
  choices: readonly PdfFileChoice[],
  { nodeId, list, listValue, after, inUse, upload, notify }: {
    nodeId: string; list: NotePages | null; listValue: string | null; after: string | "end"; inUse: Iterable<string>;
    upload: (file: File) => Promise<string>; notify: (message: string) => void;
  },
): Promise<string | null> {
  const read: Array<{ url: string; result: PdfPageTextsResult }> = [];
  for (const { file } of choices) {
    const result = await extractPdfPageTexts(file);
    read.push({ url: await upload(file), result });
  }
  const inserted = insertPdfPages(list, after, choices.map((choice, i) => ({ file: read[i]!.url, pages: choice.pages })), inUse);
  if (!inserted) return null;
  const value = encodeNotePages(inserted.pages);
  // Awaited: the tab reads its pages again once this resolves, and must read the new list (also when no page has text to write).
  await saveNotePages(nodeId, value, listValue || null);
  const added: PdfLinesByPage = Object.assign({}, ...inserted.prefixes.map((prefix, i) => {
    return prefix ? pageLinesByKey(prefix, read[i]!.result.lines, choices[i]!.pages) : {};
  }));
  await addPdfPageLines(nodeId, added);
  if (read.some((r) => r.result.status === "failed")) reportPdfText("failed", notify);
  return value;
}

export { takePdfPageText } from "./pdfPageText";
