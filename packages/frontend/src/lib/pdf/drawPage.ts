// Drawing a PDF page and saying whether all of it came out. pdf.js draws a page without a picture it could not decode (its
// decoder not fetched, damaged data) and says so only in the console. The worker hands a picture that failed over as null
// (patches/pdfjs-dist+*.patch does it for stencil masks too, which pdf.js otherwise leaves out without a word), and it can
// be asked only after the page was drawn and before page.cleanup(), so it is asked here. Only the page's own pictures: one
// repeated through the file is kept by the document, which cannot tell which pages use it, and a page that is fine must
// not say it is not.
import type { PDFPageProxy } from "pdfjs-dist/legacy/build/pdf.mjs";

function hasUnshownImage(page: PDFPageProxy): boolean {
  for (const [id, data] of page.objs ?? []) if (data === null && /(img|mask)_/.test(String(id))) return true;
  return false;
}

/** `page.render(params)` whose end says `unshown`: the drawn picture is missing something. */
export function drawPdfPage(page: PDFPageProxy, params: Parameters<PDFPageProxy["render"]>[0]): { promise: Promise<{ unshown: boolean }>; cancel(): void } {
  const task = page.render(params);
  return { promise: task.promise.then(() => ({ unshown: hasUnshownImage(page) })), cancel: () => task.cancel() };
}
