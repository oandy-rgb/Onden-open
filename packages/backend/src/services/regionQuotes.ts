// The text inside each quoted area of a PDF page that a note embeds (`![[筆記|ink=頁@x,y,w,h]]`, @onden/markdown inkRegion.ts): read
// from the quoted note's `pdf_lines` (its pages' lines with where they are, written by the app, frontend lib/pdf/pdfPageText.ts) with
// the shared rule (@onden/markdown/note-pages pdfAreaText). What reads a note for someone — an agent's note (getNode, the AI panel's
// note block), search, the exports — comes here, so a quoted area is never "a picture with nothing said about it".
//
// An embed names its note as a link does (title, slug, alias, or `onden://node/<id>`). Only notes the caller says
// the reader may see are looked at (`mayRead`: readPolicy readableAmong for a person, the notes an AI may be sent for an AI's note block);
// an embed of any other note, of a page without lines, or of an area with no text in it has no quote.

import { embedMatches } from "@onden/markdown";
import { pdfAreaText } from "@onden/markdown/note-pages";
import type { ActorCtx } from "../types.js";
import { pdfLinesOf } from "./pdfText.js";
import { readableAmong } from "./readPolicy.js";
import { wikilinkTargets } from "./wikilinkEdges.js";

/** Which of `ids` (live notes) the reader may see the text of. */
type MayRead = (ids: string[]) => Promise<ReadonlySet<string>>;
/** MayRead for a person (or an agent acting for one): the notes `actor` may read. */
export const readableBy = (workspaceId: string, actor: ActorCtx): MayRead => (ids) => readableAmong(actor, workspaceId, ids);

/** One quoted area of a PDF page in a note's text: where the embed is (`[start, end)` of the text), the note and page it quotes, and
 *  the text inside the area. */
type RegionQuote = { start: number; end: number; noteId: string; page: string; text: string };

/** The quoted areas in each of `notes` (by index: the note's id and the text read) that have text, of notes `mayRead` lets through. An
 *  embed's target names a note by the app's link rule (wikilinkEdges.ts wikilinkTargets: title, slug, alias or `onden://node/<id>`,
 *  as written in that note); a target naming more than one note quotes none. One read of the lines for all the notes together.
 *    const [quotes] = await regionQuotesOf(workspaceId, readableBy(workspaceId, actor), [{ noteId: note.id, markdown: note.markdown }]); */
export async function regionQuotesOf(workspaceId: string, mayRead: MayRead, notes: ReadonlyArray<{ noteId: string; markdown: string }>): Promise<RegionQuote[][]> {
  const found = notes.map(({ markdown }) => embedMatches(markdown).filter((m) => m.inkRegion && m.target && !m.blockId && !m.heading));
  if (found.every((matches) => matches.length === 0)) return notes.map(() => []);
  const named = await Promise.all(notes.map(({ noteId }, i) => (found[i]!.length === 0 ? new Map<string, string[]>()
    : wikilinkTargets(workspaceId, noteId, [...new Set(found[i]!.map((m) => m.target!))]))));
  const targetOf = (i: number, target: string): string | null => { const ids = named[i]!.get(target); return ids?.length === 1 ? ids[0]! : null; };
  const wanted = [...new Set(found.flatMap((matches, i) => matches.map((m) => targetOf(i, m.target!)).filter((id): id is string => id !== null)))];
  const readable = wanted.length === 0 ? new Set<string>() : await mayRead(wanted);
  const linesOf = await pdfLinesOf(workspaceId, wanted.filter((id) => readable.has(id)));
  return found.map((matches, i) => matches.flatMap((m) => {
    const noteId = targetOf(i, m.target!);
    const pages = noteId ? linesOf.get(noteId) : undefined;
    const region = m.inkRegion!;
    const text = pages ? pdfAreaText(pages[region.page], region) : "";
    return text ? [{ start: m.start, end: m.end, noteId: noteId!, page: region.page, text }] : [];
  }));
}

/** The words that introduce a quoted area's text where it is written beside the embed (withRegionQuoteText). */
export const REGION_QUOTE_LABEL = "引用內容：";

/** `markdown` with each quoted area's text written on the line after its embed (`引用內容：…`), for a reader that is not editing the
 *  note (an agent's note block, a search index). Never saved. */
export function withRegionQuoteText(markdown: string, quotes: readonly RegionQuote[]): string {
  let out = markdown;
  for (const quote of [...quotes].sort((a, b) => b.end - a.end)) {
    out = `${out.slice(0, quote.end)}\n${REGION_QUOTE_LABEL}${quote.text.replace(/\n/g, " / ")}${out.slice(quote.end)}`;
  }
  return out;
}
