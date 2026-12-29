// A file added to a question, read on this device: the text of each page, and a PDF's own bytes (the server draws a page from
// them when the AI asks to see one). The server keeps both until the conversation is cleared (backend services/questionFiles.ts).
import { cutToUnits } from "@onden/markdown";
import { QUESTION_FILE_NAME_MAX, QUESTION_PDF_MAX_BYTES, QUESTION_TEXT_MAX_BYTES } from "@onden/markdown/contract";
import { extractPdfTextByPage } from "../../lib/pdf";
import { randomUUID } from "../../lib/uuid";

/** The text of a PDF that is sent: past this its pages are only looked at. Under the server's own cap. */
const PDF_TEXT_UNITS = 900_000;
const PAGES_MAX = 5_000;
/** A text file has no pages of its own: about this much of it is one. */
const TEXT_PAGE_UNITS = 6_000;

export type QuestionFile = { id: string; name: string; pages: string[]; pdf: File | null };

function textPages(text: string): string[] {
  const pages: string[] = [];
  for (let rest = text; rest;) {
    let page = cutToUnits(rest, TEXT_PAGE_UNITS);
    if (page.length < rest.length) page = page.slice(0, page.lastIndexOf("\n", page.length - 1) + 1 || page.length);
    pages.push(page);
    rest = rest.slice(page.length);
  }
  return pages;
}

/** The words of a text file, or null for anything else: UTF-8, UTF-16 with its mark, or Big5 (older files here). */
function decoded(bytes: Uint8Array): string | null {
  const mark = `${bytes[0]},${bytes[1]}`;
  for (const encoding of mark === "255,254" ? ["utf-16le"] : mark === "254,255" ? ["utf-16be"] : ["utf-8", "big5"]) {
    try {
      const text = new TextDecoder(encoding, { fatal: true }).decode(bytes);
      // eslint-disable-next-line no-control-regex -- control characters are what tells a program or a picture from text
      return /[\u0000-\u0008\u000e-\u001a]/.test(text) ? null : text;
    } catch { /* not this encoding */ }
  }
  return null;
}

/** Read a PDF or text file for a question. Null when it is neither, is damaged or locked, is empty or is too large. */
export async function readQuestionFile(file: File): Promise<QuestionFile | null> {
  if (file.size > QUESTION_PDF_MAX_BYTES) return null;
  const about = { id: randomUUID(), name: cutToUnits(file.name, QUESTION_FILE_NAME_MAX) || "file" };
  const bytes = new Uint8Array(await file.arrayBuffer());
  const start = new TextDecoder("latin1").decode(bytes.subarray(0, 1024));
  if (start.includes("%PDF-")) {
    const pages = await extractPdfTextByPage(file, PDF_TEXT_UNITS);
    return pages && pages.length <= PAGES_MAX ? { ...about, pages, pdf: file } : null;
  }
  const text = file.size <= QUESTION_TEXT_MAX_BYTES ? decoded(bytes) : null;
  return text?.trim() ? { ...about, pages: textPages(text), pdf: null } : null;
}
