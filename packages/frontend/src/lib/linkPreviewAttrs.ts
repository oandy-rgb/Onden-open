import { footnoteKey } from "@onden/markdown/footnotes";
import type { NotePreviewTarget, PreviewTarget } from "./editorLinkFollow";

// A drawn [[link]] says which note it opens (and a footnote number which footnote) on the element itself, so the hover preview (components/LinkHoverPreview)
// reads the target MarkdownRenderer already resolved instead of resolving the label a second time. Also how a preview
// window hears that something under it scrolled (watchScrolls).

const NOTE = "data-link-note", HEADING = "data-link-heading", BLOCK = "data-link-block", AT = "data-link-at";
const FOOTNOTE = "data-link-footnote";
/** Where a second text is drawn inside the note: an embed, a step of a ```steps figure. */
const OTHER_TEXT = "[data-embed], .md-steps";
/** The selector of a drawn link that has a preview: one that leads to a note, or a footnote number. */
export const LINK_PREVIEW_SELECTOR = `[${NOTE}], [${FOOTNOTE}]`;

/** A footnote number's attributes, from the address the reader gave it (`#…fn-label`). */
export function footnoteRefAttrs(href: string): Record<string, string> {
  const label = /#(?:user-content-)?fn-(.+)$/.exec(href)?.[1];
  return label === undefined ? {} : { [FOOTNOTE]: footnoteKey(label) };
}

export function linkPreviewAttrs(t: { noteId: string; heading?: string; blockId?: string; at?: number | null }): Record<string, string> {
  return {
    [NOTE]: t.noteId,
    ...(t.heading !== undefined && { [HEADING]: t.heading }),
    ...(t.blockId !== undefined && { [BLOCK]: t.blockId }),
    ...(t.at !== undefined && t.at !== null && { [AT]: String(t.at) }),
  };
}

/** The note whose text is being read: its footnote numbers preview from `text`. */
export type ReadNote = { id?: string; text: string };

/** What a drawn link element previews while `note` is being read (the inverse of linkPreviewAttrs and
 *  footnoteRefAttrs). Nothing for a link to `note` itself, nor for a footnote number drawn inside an embed or a step:
 *  it belongs to that text, not to `note`'s. */
export function previewTargetOfElement(el: Element, note: ReadNote): PreviewTarget | null {
  const footnote = el.getAttribute(FOOTNOTE);
  if (footnote !== null) return el.closest(OTHER_TEXT) ? null : { noteId: note.id ?? null, footnote, text: note.text };
  const noteId = el.getAttribute(NOTE);
  if (!noteId || noteId === note.id) return null;
  const heading = el.getAttribute(HEADING), blockId = el.getAttribute(BLOCK), at = el.getAttribute(AT);
  return { noteId, ...(heading !== null && { heading }), ...(blockId !== null && { blockId }), ...(at !== null && { at: Number(at) }) } satisfies NotePreviewTarget;
}

/** Calls `onScroll` with the element that scrolled, for any scroll in the page: the note column, the reading view,
 *  another preview window. `scroll` does not bubble, so it is heard while it is captured on the way down. */
export function watchScrolls(onScroll: (scrolled: EventTarget | null) => void): () => void {
  const heard = (e: Event) => onScroll(e.target);
  window.addEventListener("scroll", heard, { capture: true, passive: true });
  return () => window.removeEventListener("scroll", heard, { capture: true });
}
