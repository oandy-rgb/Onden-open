// The highlights of a note's PDF pages, and what can be done with them (docs/architecture/proposals/
// pdf-highlights-as-excerpts-2026-11-17.md, design C and 4.5). A highlight is an excerpt — a quote whose source line links
// the PDF file and its page — in the note's own text; once it became a card it is in a child note, and still marks the page.
// What this note and its child notes hold on this device is what is drawn (no server index yet).
//
//   highlight(file, page, quote) — 「劃線」: the passage as an excerpt at the end of the note's text, the 「內容」 tab shown
//                                  if it was hidden (not asked: the owner's decision 4.5); queued offline like any edit
//   addRegion(embed)             — a quoted area of a page, appended the same way
//   marksOf(file, page)          — the page's highlights, each with 「移除」 (takes the excerpt out, with an undo) and, for one
//                                  still in this note, 「→ 卡片」 (the block into a child note: hooks/useBlockChildNote)
// None of it is offered where the note cannot be changed (`readOnly`).

import { useMemo } from "react";
import { excerptBlockSpans, parseExcerpts, sameExcerpt, type Excerpt, type ExcerptSource } from "@onden/markdown";
import { isNote } from "@onden/markdown/contract";
import { addToast, useAllNodes } from "../../lib/appStore";
import { nodeIndexOf } from "../../lib/nodeIndex";
import { nodeNeedsBody } from "../../lib/api";
import { noteBodyEdits, savedFor, writeAckMessage, writeErrors, type BodyEditResult } from "../../lib/data";
import { t } from "../../lib/i18n";
import { useBlockChildNote } from "../../hooks/useBlockChildNote";
import { confirmDialog } from "../../components/ConfirmDialog";
import type { PdfPageMark } from "../../components/pdf";
import type { PageQuote } from "../../lib/pdf";

/** An excerpt of a PDF page in a note, and where its block is in that note's text. */
type Block = Excerpt & { noteId: string; from: number; to: number };

/** Every PDF-page excerpt of `markdown` with its place, whether or not the server has given it an anchor yet (one written
 *  offline has none): each excerpt-shaped block read as one, by its own place. */
function pageExcerptsOf(noteId: string, markdown: string): Block[] {
  const spans = excerptBlockSpans(markdown);
  return parseExcerpts(markdown, spans.map((span, i) => ({ id: String(i), ...span })))
    .flatMap((e) => (e.page === undefined ? [] : [{ ...e, noteId, ...spans[Number(e.id)]! }]));
}

const NO_VIEW = { current: null };

/** The 「內容」 tab of the note shown again when it was hidden: what was just added is there to see. */
async function revealContent(noteId: string): Promise<void> {
  try {
    const { showContentTab } = await import("../../lib/contentTab");
    await showContentTab(noteId);
  } catch {
    // Offline before the tabs were ever read, or refused (the writer said why): the text is saved all the same.
  }
}

/** Say where it went, with one undo step that takes exactly that text out again. */
function told(result: BodyEditResult, saved: string, queued: string): void {
  addToast(writeAckMessage(result, saved, queued), savedFor(result) ? "success" : "info", {
    label: t("Undo"),
    onClick: () => void result.undo().then((done) => {
      if (!done) addToast(t("That text was edited since, so it was left in place."), "info");
    }).catch((e) => writeErrors.report(e, addToast)),
  });
}

export function usePdfMarks(nodeId: string, readOnly: boolean) {
  const nodes = useAllNodes();
  const own = nodeIndexOf(nodes).get(nodeId);
  const title = own?.title ?? "";
  const { movePart } = useBlockChildNote({ viewRef: NO_VIEW, nodeKey: nodeId, readOnly, confirmDialog });

  // This note's excerpts, and its child notes' (a highlight that became a card), as read on this device.
  const blocks = useMemo(() => {
    const holders = nodes.filter((n) => (n.id === nodeId || (n.parent_id === nodeId && isNote(n))) && !n.deleted_at && !nodeNeedsBody(n));
    return holders.flatMap((n) => pageExcerptsOf(n.id, n.markdown ?? ""));
  }, [nodes, nodeId]);

  const remove = (block: Block) => {
    void noteBodyEdits.cutFromNote(block.noteId, { from: block.from, to: block.to, text: (nodeIndexOf(nodes).get(block.noteId)?.markdown ?? "").slice(block.from, block.to) })
      .then((r) => told(r, t("Mark removed."), t("Mark removed on this device. It will sync when the server is reachable.")))
      .catch((e) => writeErrors.report(e, addToast));
  };

  const marksOf = (file: string, page: number): PdfPageMark[] => blocks
    .filter((b) => b.page === page && sameExcerpt({ url: b.url, exact: "" }, { url: file, exact: "" }))
    .map((b) => {
      const text = (nodeIndexOf(nodes).get(b.noteId)?.markdown ?? "").slice(b.from, b.to);
      return {
        key: `${b.noteId}:${b.from}`,
        quote: { exact: b.exact, prefix: b.prefix, suffix: b.suffix },
        ...(readOnly ? {} : { remove: () => remove(b) }),
        // Still in this note: it can become a card (a child note). The block moves; the mark stays (it is drawn from the child too).
        ...(readOnly || b.noteId !== nodeId ? {} : { toCard: () => void movePart({ from: b.from, to: b.to, text, ref: null }) }),
      };
    });

  const highlight = (file: string, page: number, quote: Required<PageQuote>) => {
    if (readOnly) return;
    const source: ExcerptSource = { title, url: file, feed: t("Page {n}", { n: page }), page };
    void noteBodyEdits.appendExcerpt(nodeId, quote, source).then((r) => {
      told(r, t("Marked. It is in this note's 「Content」."), t("Marked on this device. It will sync when the server is reachable."));
      void revealContent(nodeId);
    }).catch((e) => writeErrors.report(e, addToast));
  };

  const addRegion = (embed: string) => {
    if (readOnly) return;
    void noteBodyEdits.appendToNote(nodeId, embed).then((r) => {
      told(r, t("Added to this note's 「Content」."), t("Added on this device. It will sync when the server is reachable."));
      void revealContent(nodeId);
    }).catch((e) => writeErrors.report(e, addToast));
  };

  return { title, nodes, marksOf, highlight, addRegion };
}
