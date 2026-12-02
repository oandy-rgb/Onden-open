import { PAGE_TEXT_ATTRIBUTE, decodePageText, encodePageText, isPageTextReadOnly, type PageTextDoc } from "@onden/markdown/page-text";
import { savePageLayer } from "./pageLayerWriter";
import { takePageFromLayer } from "./pageLayerTake";

/** Save the text boxes of a note's pages (`page_text`, @onden/markdown/page-text)
 *  as one attribute write (savePageLayer). */
export function savePageText(nodeId: string, value: string, base: string | null): void {
  savePageLayer(nodeId, PAGE_TEXT_ATTRIBUTE, value, base);
}

/** Takes the text boxes of page `key` out of the note's `page_text` (a page deleted); resolves their undo (takePageFromLayer). */
export const takePageText = (nodeId: string, key: string): Promise<(() => void) | null> =>
  takePageFromLayer(nodeId, PAGE_TEXT_ATTRIBUTE, key, {
    decode: decodePageText, encode: (doc) => encodePageText(doc as PageTextDoc), readOnly: isPageTextReadOnly,
  });
