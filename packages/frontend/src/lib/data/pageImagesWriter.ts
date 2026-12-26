import { decodePageImages, encodePageImages, isPageImagesReadOnly, joinPagePictures, splitPagePictures, type PageImagesDoc } from "@onden/markdown/page-images";
import { PAGE_PICTURE_ATTRS } from "@onden/markdown/contract";
import { savePageLayer, savePageLayers } from "./pageLayerWriter";
import { reads } from "./reads";

/** Save the pictures and placed stickers on a note's pages, given as the one list the app works with (@onden/markdown
 *  joinPagePictures): `page_images` and `page_stickers`, whichever changed. Both at once go as one write (savePageLayers). */
export function savePageImages(nodeId: string, value: string, base: string | null, stored?: Readonly<Record<(typeof PAGE_PICTURE_ATTRS)[number], string | null>>): void {
  const next = splitPagePictures(value), was = splitPagePictures(base);
  const changed = PAGE_PICTURE_ATTRS.filter((key) => next[key] !== was[key])
    // `stored`: the attributes exactly as read, which the server can tell from its own without merging.
    .map((key) => ({ key, value: next[key], base: stored ? stored[key] : base === null ? null : was[key] }));
  if (changed.length === 1) void savePageLayer(nodeId, changed[0]!.key, changed[0]!.value, changed[0]!.base);
  else if (changed.length > 1) savePageLayers(nodeId, changed);
}

/** Takes the pictures and stickers of page `key` out of the note (a page deleted), in one save made from what is stored,
 *  so the server merges the removal into what another device stored meanwhile. Resolves what puts them back; null when the
 *  page holds none (or a value is a newer version's): nothing is written. Rejects when the values cannot be read. */
export async function takePageImages(nodeId: string, key: string): Promise<(() => void) | null> {
  const values = await reads.notes.attributeValues(nodeId, PAGE_PICTURE_ATTRS);
  const stored = joinPagePictures(values.page_images, values.page_stickers);
  if (isPageImagesReadOnly(stored)) return null;
  const doc: PageImagesDoc = decodePageImages(stored);
  const taken = doc.pages[key];
  if (taken === undefined) return null;
  const rest = { ...doc.pages };
  delete rest[key];
  const without = encodePageImages({ ...doc, pages: rest });
  savePageImages(nodeId, without, stored, values);
  return () => savePageImages(nodeId, encodePageImages({ ...doc, pages: { ...rest, [key]: taken } }), without);
}
