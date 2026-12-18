import { NOTE_PAGES_ATTR } from "@onden/markdown/contract";
import { decodeNotePages } from "@onden/markdown/note-pages";

/** Whether a note's pages (`note_pages`) include a PDF's. */
const hasPdfPages = (notePages: string | undefined): boolean => {
  const decoded = decodeNotePages(notePages);
  return decoded.ok && decoded.pages.runs.some((run) => run.kind === "pdf");
};

/** One sentence for a PDF note (null for any other note): how much of the file is readable here, so a model does
 *  not guess at a file it cannot open. Two shapes (docs/architecture/proposals/pdf-pages-in-note-2026-11-16.md):
 *  a note made before the PDF became the note's pages (`pdf_url`) holds the extracted text in its body; a note whose
 *  pages are listed in `note_pages` holds it in `pdf_text` (getNode returns it as `pdf_text`), and its body is the
 *  person's own writing. `pdfText` is that text as one string ("" for none). */
export function pdfNoteSummary(attributes: ReadonlyArray<{ key: string; value?: string }>, markdown: string | null, pdfText = ""): string | null {
  if (attributes.some((a) => a.key === "pdf_url")) {
    const chars = (markdown ?? "").trim().length;
    return chars > 0
      ? `This note is a PDF file. Its body holds ${chars} characters of text extracted from it (page pictures and handwriting on it are not available).`
      : "This note is a PDF file, but no text could be extracted from it (a scan or pictures only), and the file itself cannot be opened by this tool.";
  }
  if (!hasPdfPages(attributes.find((a) => a.key === NOTE_PAGES_ATTR)?.value)) return null;
  const chars = pdfText.trim().length;
  return chars > 0
    ? `This note's pages are a PDF file. The ${chars} characters of text extracted from it are in pdf_text; the body is the person's own writing (page pictures and handwriting are not available).`
    : "This note's pages are a PDF file, but no text could be extracted from it (a scan or pictures only), and the file itself cannot be opened by this tool.";
}
