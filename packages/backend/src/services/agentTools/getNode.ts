import { z } from "zod";
import { q } from "../../db.js";
import { readableNote } from "./readableNote.js";
import { taskLinesShown } from "../taskLineDisplay.js";
import { shownTaskFieldsWithTwins } from "../tasksStore.js";
import { bodyMediaIds, describeAttachment, type NoteAttachment } from "./attachmentRefs.js";
import { NOTE_PAGES_ATTR, PDF_LINES_ATTR, PDF_TEXT_ATTR, isStrokeDataAttr } from "@onden/markdown/contract";
import { notePagesOf, summarizeNotePages } from "@onden/markdown/note-pages";
import { pdfTextPageCount } from "../pdfText.js";
import type { AgentTool } from "./types.js";
import { notePdfForAi } from "../noteTextForAi.js";
import { readableBy, regionQuotesOf } from "../regionQuotes.js";
import { liveTagNodeSql } from "../../spine/nodeSql.js";

// Read-only fetch by id OR slug. Includes attributes + tags so an agent can
// reason about a node without a follow-up call. A caller only resolves nodes
// it may read (its spaces; a token: its read scope) — otherwise null,
// indistinguishable from not-found, so it can't probe other spaces.

const Args = z.object({
  id: z.string().uuid().optional().describe("The note's id. Give id or slug."),
  slug: z.string().min(1).max(200).optional().describe("The note's slug, instead of id."),
}).refine(
  (v) => v.id !== undefined || v.slug !== undefined,
  { message: "must provide id or slug" },
);

type GetNodeResult = {
  id: string;
  slug: string;
  title: string;
  node_type: string;
  markdown: string;
  created_at: string;
  updated_at: string;
  tags: Array<{ id: string; title: string }>;
  attributes: Array<{ key: string; value: string; value_type: string }>;
  /** Files the body references; fetch one with getAttachment({ nodeId, ref }). */
  attachments: NoteAttachment[];
  /** Set only for a PDF note: where the file's text is (services/pdfNoteSummary.ts). */
  pdf_note?: string;
  /** The text extracted from the note's PDF pages, a page per line; only for a note that has it (the hidden `pdf_text`). */
  pdf_text?: string;
  /** The quoted areas of PDF pages its text embeds (`![[筆記|ink=頁@x,y,w,h]]`), each with the text inside it (services/regionQuotes.ts);
   *  only when there are any. `embed` is the embed as written in `markdown`. */
  region_quotes?: Array<{ embed: string; text: string }>;
} | null;

export const getNodeTool: AgentTool<z.infer<typeof Args>, GetNodeResult> = {
  name: "getNode",
  access: "read",
  description:
    "Fetch a single node by id or slug, including its tags, attributes and attachments (files the body references; getAttachment fetches them). " +
    "A note whose pages are a PDF has the text extracted from it in pdf_text (pdf_note says where a PDF note's text is). " +
    "An embed that quotes an area of a PDF page (![[note|ink=page@x,y,w,h]]) is a picture; the text inside that area is in region_quotes. " +
    "Drawing data (handwriting strokes, placed stickers, a whiteboard's pen layer, a PDF's marks) is not in the attributes: it is megabytes of stroke JSON that no tool reads or edits. " +
    "Returns null if not found or soft-deleted. To edit the body later, keep " +
    "the returned markdown and pass it unchanged as updateNode's base_markdown.",
  inputSchema: Args,
  async handler(args, { workspaceId, actor }) {
    // Read authorization (space membership; a token: its read scope) decides which row is picked, before any
    // other choice: out-of-scope rows are simply absent — same as not-found, no oracle.
    const found = await readableNote(actor, workspaceId, args);
    if (!found) return null;
    // A task line shows its task's status, as every reader does (services/taskLineDisplay.ts). Only the box changes, so the text is
    // still a valid base_markdown: the edit is three-way and a line the agent leaves alone keeps what is stored.
    const node = { ...found, markdown: await taskLinesShown(workspaceId, found.id, found.markdown) };

    const [tagsRes, attrsRes] = await Promise.all([
      q<{ id: string; title: string }>(
        `SELECT t.id, t.title
         FROM node_tags nt
         JOIN content_nodes t ON t.id = nt.tag_id
           AND ${liveTagNodeSql("t")}
         WHERE nt.node_id = $1`,
        [node.id],
      ),
      q<{ key: string; value: string; value_type: string }>(
        `SELECT key, value, value_type
         FROM node_attributes
         WHERE node_id = $1
         ORDER BY key ASC`,
        [node.id],
      ),
    ]);

    // a task line two devices each made, read as one task with its twin's (services/tasksStore.ts): its fields as every reader reads them
    const shown = await shownTaskFieldsWithTwins(workspaceId, node.id);
    if (shown) {
      const own = new Map(attrsRes.rows.map((a) => [a.key, a] as const));
      for (const [key, value] of shown) {
        if (value === null) own.delete(key);
        else own.set(key, { key, value, value_type: own.get(key)?.value_type ?? "text" });
      }
      attrsRes.rows = [...own.values()].sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
    }
    // The same reading of a note's PDF as the harness's note blocks (services/noteTextForAi.ts).
    const pdf = notePdfForAi(attrsRes.rows, node.markdown);
    const [quotes] = await regionQuotesOf(workspaceId, readableBy(workspaceId, actor), [{ noteId: node.id, markdown: node.markdown ?? "" }]);
    return {
      ...node,
      ...(pdf.summary ? { pdf_note: pdf.summary } : {}),
      ...(pdf.text ? { pdf_text: pdf.text } : {}),
      ...(quotes?.length ? { region_quotes: quotes.map((quote) => ({ embed: (node.markdown ?? "").slice(quote.start, quote.end), text: quote.text })) } : {}),
      tags: tagsRes.rows,
      // Drawing data (handwriting, the stickers on it, the board's pen layer, a note's 手寫 tab, a PDF's older marks) is megabytes of stroke JSON an agent can
      // neither read nor edit through this tool; any note may carry it now, so it never goes into the tool output.
      attributes: agentVisibleAttributes(attrsRes.rows),
      attachments: await Promise.all(bodyMediaIds(node.markdown ?? "").map(describeAttachment)),
    };
  },
};

/** The attributes a tool is shown. Drawing data and the PDF's text (and its lines with where they are) are left out; the list of pages is told as a sentence
 *  ("5 pages: blank, PDF 1-3, blank") — also for a note made before it, whose `pdf_url` is one run of every page. */
function agentVisibleAttributes(rows: Array<{ key: string; value: string; value_type: string }>): Array<{ key: string; value: string; value_type: string }> {
  const byKey = new Map(rows.map((a) => [a.key, a.value]));
  const pages = notePagesOf({ note_pages: byKey.get(NOTE_PAGES_ATTR), pdf_url: byKey.get("pdf_url") });
  const out = rows.filter((a) => !isStrokeDataAttr(a.key) && a.key !== "pdf_annotations" && a.key !== NOTE_PAGES_ATTR && a.key !== PDF_TEXT_ATTR && a.key !== PDF_LINES_ATTR);
  if (pages) out.push({ key: NOTE_PAGES_ATTR, value: summarizeNotePages(pages), value_type: "text" });
  const texts = pdfTextPageCount(byKey.get(PDF_TEXT_ATTR));
  if (texts > 0) out.push({ key: PDF_TEXT_ATTR, value: `text of ${texts} page${texts === 1 ? "" : "s"}`, value_type: "text" });
  return out;
}
