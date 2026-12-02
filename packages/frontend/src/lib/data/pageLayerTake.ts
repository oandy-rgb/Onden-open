// Deleting a page takes it out of the layers kept per page key (`page_text`, `page_images`) through the one page-layer write
// (pageLayerWriter savePageLayer). Each layer's entry names its key and codec (pageTextWriter takePageText, pageImagesWriter
// takePageImages).
import { reads } from "./reads";
import { savePageLayer } from "./pageLayerWriter";

/** A layer kept per page key (`page_text`, `page_images`): how to read and write its stored value. */
interface PageLayerCodec<Page> {
  decode(raw: string | null): { pages: Record<string, Page> };
  encode(doc: { pages: Record<string, Page> }): string;
  /** Written by a newer version: never saved over. */
  readOnly(raw: string | null): boolean;
}

/** Takes page `key` out of the layer `key` of note `nodeId` (a page deleted): one save made from the stored value as its base, so
 *  the server merges the removal into what another device stored meanwhile. Resolves what puts the page's items back (a save made
 *  from the value this one wrote); null when the layer does not hold the page (or is a newer version's): nothing is written.
 *  Rejects when the value cannot be read (nothing written). */
export async function takePageFromLayer<Page>(nodeId: string, attr: string, key: string, codec: PageLayerCodec<Page>): Promise<(() => void) | null> {
  const stored = (await reads.notes.attributeValues(nodeId, [attr] as const))[attr];
  if (codec.readOnly(stored)) return null;
  const doc = codec.decode(stored);
  const taken = doc.pages[key];
  if (taken === undefined) return null;
  const rest = { ...doc.pages };
  delete rest[key];
  const without = codec.encode({ ...doc, pages: rest });
  void savePageLayer(nodeId, attr, without, stored);
  return () => void savePageLayer(nodeId, attr, codec.encode({ ...doc, pages: { ...rest, [key]: taken } }), without);
}
