import { z } from "zod";
import { pageTextForAi } from "../noteTextForAi.js";
import { PdfRasterError, rasterizePdfPage } from "../pdfRaster.js";
import { questionFilePage } from "../questionFileReads.js";
import { NOTE_PAGE_MAX_EDGE, pictureWithinCap } from "./notePagePicture.js";
import type { AgentTool } from "./types.js";

// One page of a file the person added to their question in the AI panel (services/questionFileReads.ts). Only the session that
// answers a question of that conversation reaches it: any other caller, and any other file, gets null.

const Args = z.object({
  fileId: z.string().uuid().describe("The file's id, as the question gives it."),
  page: z.number().int().min(1).max(20_000).describe("The page to read, counting from 1."),
});

type Result =
  | null
  | { error: "page_out_of_range"; page_count: number }
  | { name: string; page: number; page_count: number; page_text?: string; picture?: { mime: string; width: number; height: number; data_base64: string }; no_picture?: string };

export const getQuestionFile: AgentTool<z.infer<typeof Args>, Result> = {
  name: "getQuestionFile",
  access: "read",
  description:
    "Read one page of a file the person added to their question in the AI panel: the page's text and, for a PDF, a picture of the page. " +
    "Use it for the pages the question does not show in full, and for a figure, a table or a scanned page. The question lists the files with their " +
    "fileId and page count; it works only while answering that question. Where the picture's words and the text differ, the text is right. " +
    "Returns null for any other file. Error: page_out_of_range (with page_count).",
  inputSchema: Args,
  async handler({ fileId, page }, { workspaceId, actor }) {
    const file = await questionFilePage(workspaceId, fileId, page, { actor });
    if (!file) return null;
    if (page > file.pageCount) return { error: "page_out_of_range", page_count: file.pageCount };
    const about = { name: file.name, page, page_count: file.pageCount };
    const withText = (text: string) => (text ? { page_text: pageTextForAi(text, "this page of the file") } : {});
    if (!file.pdf) return { ...about, ...withText(file.text ?? "") };
    try {
      const drawn = await rasterizePdfPage(file.pdf, page, NOTE_PAGE_MAX_EDGE);
      const picture = await pictureWithinCap(drawn.png);
      return {
        ...about, ...withText(file.text || drawn.text),
        ...(picture ? { picture: { mime: picture.mime, width: drawn.width, height: drawn.height, data_base64: picture.bytes.toString("base64") } } : { no_picture: "too_large" }),
      };
    } catch (error) {
      if (!(error instanceof PdfRasterError)) throw error;
      return { ...about, ...withText(file.text ?? ""), no_picture: error.code };
    }
  },
  mcpContent(result) {
    if (!result || "error" in result) return [{ type: "text", text: JSON.stringify(result) }];
    const { picture, page_text, ...about } = result;
    return [
      { type: "text", text: JSON.stringify(about) },
      ...(page_text ? [{ type: "text" as const, text: page_text }] : []),
      ...(picture ? [{ type: "image" as const, data: picture.data_base64, mimeType: picture.mime }] : []),
    ];
  },
};
