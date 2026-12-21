// The other things a note keeps under a page's key, beside its strokes (`note_ink`, which the page book saves itself): the text
// boxes (`page_text`), the pictures (`page_images`) and the text read from a PDF page (`pdf_lines`, its lines with where they are —
// read from the file or recognised on a scan — and `pdf_text`, the text made from them). Deleting a page takes the page
// out of all of them (docs/architecture/proposals/pdf-pages-in-note-2026-11-16.md 6.1, L1); its undo puts back what it took.
// Each layer is changed by its own writer, and only when it holds the page (lib/data takePageText / takePageImages, lib/pdf
// takePdfPageText, which takes the page out of `pdf_lines` and `pdf_text` together).

import { takePageImages, takePageText } from "../../lib/data";
import { takePdfPageText } from "../../lib/pdf";

/** Takes page `key` out of the note's text boxes, pictures and PDF text. Resolves what puts back exactly what it took (null when no
 *  layer held the page). Rejects when a layer could not be read; what the others took is then put back. */
export async function removePageFromLayers(nodeId: string, key: string): Promise<(() => void) | null> {
  const results = await Promise.allSettled([takePageText(nodeId, key), takePageImages(nodeId, key), takePdfPageText(nodeId, key)]);
  const undo = results.flatMap((r) => (r.status === "fulfilled" && r.value ? [r.value] : []));
  const failed = results.find((r): r is PromiseRejectedResult => r.status === "rejected");
  if (failed) { undo.forEach((put) => put()); throw failed.reason; }
  return undo.length > 0 ? () => undo.forEach((put) => put()) : null;
}
