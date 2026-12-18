import { useMemo } from "react";
import type { PageImagesSource } from "../lib/pageImages";
import type { PageTextSource } from "../lib/pageText";

// The text boxes (`page_text`) and pictures (`page_images`) of a note's pages, handed to a page surface (components/InkNodeView,
// components/PdfNodeView) as the `{ nodeId, initial }` sources its layer controllers are made from (lib/pageText,
// lib/pageImages). Every surface that shows a note's pages — the 「內容」 tab of a handwriting or PDF note (OverviewEditor) and the
// 「手寫」 tab (modules/handwriting) — reads the two values with its other attributes (PAGE_LAYER_ATTRS, one read) and turns them
// into sources here, so the layers are wired one way everywhere.
//
// A source changes only when the note or a stored value changes: the controllers are made once per note (the surface is remounted
// per note by its key), and a value read again after a version is put back from History reaches them through the host's remount.

/** The two attributes a page surface reads beside its drawing (with lib/ink loadInkAttributes). Read only: they are written by
 *  their writers alone (lib/data pageTextWriter, pageImagesWriter; guards page-text / page-images). */
export const PAGE_LAYER_ATTRS = ["page_text", "page_images"] as const;

/** What was read for one note: its id and the two stored values (null when the note has none yet). */
type StoredPageLayers = { nodeId: string; pageText: string | null; pageImages: string | null };

/** The sources a page surface takes (`pageText`, `pageImages` props); both undefined while nothing is loaded (no layers shown). */
export function usePageLayerSources(stored: StoredPageLayers | null): { pageText: PageTextSource | undefined; pageImages: PageImagesSource | undefined } {
  const nodeId = stored?.nodeId;
  const text = stored?.pageText ?? null;
  const images = stored?.pageImages ?? null;
  const pageText = useMemo(() => (nodeId ? { nodeId, initial: text } : undefined), [nodeId, text]);
  const pageImages = useMemo(() => (nodeId ? { nodeId, initial: images } : undefined), [nodeId, images]);
  return { pageText, pageImages };
}
