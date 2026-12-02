import { PAGE_IMAGES_ATTRIBUTE, decodePageImages, encodePageImages, isPageImagesReadOnly, type PageImagesDoc } from "@onden/markdown/page-images";
import { savePageLayer } from "./pageLayerWriter";
import { takePageFromLayer } from "./pageLayerTake";

/** Save the pictures on a note's pages (`page_images`, @onden/markdown/page-images)
 *  as one attribute write (savePageLayer). */
export function savePageImages(nodeId: string, value: string, base: string | null): void {
  savePageLayer(nodeId, PAGE_IMAGES_ATTRIBUTE, value, base);
}

/** Takes the pictures of page `key` out of the note's `page_images` (a page deleted); resolves their undo (takePageFromLayer). */
export const takePageImages = (nodeId: string, key: string): Promise<(() => void) | null> =>
  takePageFromLayer(nodeId, PAGE_IMAGES_ATTRIBUTE, key, {
    decode: decodePageImages, encode: (doc) => encodePageImages(doc as PageImagesDoc), readOnly: isPageImagesReadOnly,
  });
