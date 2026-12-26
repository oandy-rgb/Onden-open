import { z } from "zod";
import { notePagePicture, type NotePagePictureFailure } from "./notePagePicture.js";
import { pdfPageTextForAi } from "../noteTextForAi.js";
import type { AgentTool } from "./types.js";

// Look at one page of a note (a PDF note, or a note whose pages are listed in `note_pages`): the page drawn as a picture with
// the person's handwriting, text boxes and pictures on it (notePagePicture.ts). The model asks for the page it needs;
// nothing sends every page up front. Who may see it is the note's read rule (as getNode) and the media owner rule (as
// getAttachment), both applied by notePagePicture: an unreadable note is null, indistinguishable from not-found.

const Args = z.object({
  nodeId: z.string().uuid().describe("The id of the note that holds the pages."),
  page: z.number().int().min(1).max(20_000).describe("The page to look at, counting the note's pages from 1 in the order the note shows them (getNode's note_pages attribute lists them)."),
});

type PageInfo = {
  page: number;
  page_count: number;
  /** `pdf` with the page's number in the PDF file, or `blank` (a page the person added). */
  source: { kind: "pdf"; pdf_page: number } | { kind: "blank" };
  handwriting: boolean;
  text_boxes: number;
  pictures: number;
  mime: string;
  width: number;
  height: number;
};

type GetNotePageResult =
  | null
  | { error: NotePagePictureFailure; message: string; page_count?: number }
  | (PageInfo & { summary: string; page_text?: string; data_base64: string });

/** What each failure tells the model, in a sentence it can pass on. */
const FAILURE_TEXT: Record<NotePagePictureFailure, string> = {
  no_pages: "This note has no pages to look at (it is not a PDF note and has no page list).",
  page_out_of_range: "The note has no such page.",
  pdf_missing: "The PDF file of this page is missing or not readable here.",
  pdf_unreadable: "The PDF file could not be opened (damaged, or locked with a password).",
  render_timeout: "Drawing this page took too long and was stopped, or too many pages were being drawn at once. Try once more; if it fails again, the page is too complex to draw here.",
  render_unavailable: "This Onden cannot draw PDF pages (the app that runs in the browser does not have the component, or a file of it is missing on the server).",
  too_large: "This page's picture is too large to return.",
};

const summaryOf = (info: PageInfo): string => {
  const from = info.source.kind === "pdf" ? `page ${info.source.pdf_page} of the PDF file` : "a blank page the person added";
  const marks = [info.handwriting ? "handwriting" : "", info.text_boxes ? `${info.text_boxes} text box${info.text_boxes === 1 ? "" : "es"}` : "", info.pictures ? `${info.pictures} picture${info.pictures === 1 ? "" : "s"}` : ""].filter(Boolean);
  return `Page ${info.page} of ${info.page_count}: ${from}; ${marks.length ? `with ${marks.join(", ")} drawn on it` : "nothing written on it"}.`;
};

export const getNotePage: AgentTool<z.infer<typeof Args>, GetNotePageResult> = {
  name: "getNotePage",
  access: "read",
  description:
    "Look at one page of a PDF note (or a note with pages) as a picture, with the person's handwriting, text boxes and pictures drawn on it. " +
    "Use it when a question needs a figure, a table, a diagram or handwriting that the extracted text (getNode's pdf_text) does not carry. " +
    "Ask for one page at a time, by its number in the note (1 = first page). Returns a line saying which page it is (and whether it comes from the PDF " +
    "or is a blank page) plus the picture, plus the PDF page's own text when the file has any. The picture may draw some characters " +
    "wrong (a font the file does not carry is substituted): where the picture's words and that text differ, the text is right. " +
    "A scanned page has no text; that is normal. Returns null if the note is not found or not readable. Errors: no_pages, page_out_of_range (with page_count), " +
    "pdf_missing, pdf_unreadable, render_timeout, render_unavailable, too_large.",
  inputSchema: Args,
  async handler({ nodeId, page }, { workspaceId, actor }) {
    const picture = await notePagePicture(actor, workspaceId, nodeId, page);
    if (!picture) return null;
    if (!picture.ok) return { error: picture.reason, message: FAILURE_TEXT[picture.reason], ...(picture.pageCount !== undefined ? { page_count: picture.pageCount } : {}) };
    const info: PageInfo = {
      page: picture.page, page_count: picture.pageCount,
      source: picture.source.kind === "pdf" ? { kind: "pdf", pdf_page: picture.source.pdfPage } : { kind: "blank" },
      handwriting: picture.marks.handwriting, text_boxes: picture.marks.textBoxes, pictures: picture.marks.pictures,
      mime: picture.mime, width: picture.width, height: picture.height,
    };
    const pageText = pdfPageTextForAi(picture.pdfText);
    return { ...info, summary: summaryOf(info), ...(pageText ? { page_text: pageText } : {}), data_base64: picture.bytes.toString("base64") };
  },
  // Over MCP (and to the AI panel's model, agentRuntime/api/tools.ts) the picture is an image block, not base64 inside JSON text.
  mcpContent(result) {
    if (!result) return [{ type: "text", text: "null" }];
    if ("error" in result) return [{ type: "text", text: JSON.stringify(result, null, 2) }];
    const { data_base64, summary, page_text, ...info } = result;
    return [
      { type: "text", text: `${summary}\n${JSON.stringify(info)}` },
      ...(page_text ? [{ type: "text" as const, text: page_text }] : []),
      { type: "image", data: data_base64, mimeType: info.mime },
    ];
  },
};

