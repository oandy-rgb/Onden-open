import type { PreviewTarget } from "./editorLinkFollow";

// A drawn [[link]] says which note it opens on the element itself, so the hover preview (components/LinkHoverPreview)
// reads the target MarkdownRenderer already resolved instead of resolving the label a second time. Also how a preview
// window hears that something under it scrolled (watchScrolls).

const NOTE = "data-link-note", HEADING = "data-link-heading", BLOCK = "data-link-block", AT = "data-link-at";
/** The selector of a drawn link that leads to a note. */
export const LINK_PREVIEW_SELECTOR = `[${NOTE}]`;

export function linkPreviewAttrs(t: { noteId: string; heading?: string; blockId?: string; at?: number | null }): Record<string, string> {
  return {
    [NOTE]: t.noteId,
    ...(t.heading !== undefined && { [HEADING]: t.heading }),
    ...(t.blockId !== undefined && { [BLOCK]: t.blockId }),
    ...(t.at !== undefined && t.at !== null && { [AT]: String(t.at) }),
  };
}

/** What a drawn link element leads to (the inverse of linkPreviewAttrs). */
export function previewTargetOfElement(el: Element): PreviewTarget | null {
  const noteId = el.getAttribute(NOTE);
  if (!noteId) return null;
  const heading = el.getAttribute(HEADING), blockId = el.getAttribute(BLOCK), at = el.getAttribute(AT);
  return { noteId, ...(heading !== null && { heading }), ...(blockId !== null && { blockId }), ...(at !== null && { at: Number(at) }) };
}

/** Calls `onScroll` with the element that scrolled, for any scroll in the page: the note column, the reading view,
 *  another preview window. `scroll` does not bubble, so it is heard while it is captured on the way down. */
export function watchScrolls(onScroll: (scrolled: EventTarget | null) => void): () => void {
  const heard = (e: Event) => onScroll(e.target);
  window.addEventListener("scroll", heard, { capture: true, passive: true });
  return () => window.removeEventListener("scroll", heard, { capture: true });
}
