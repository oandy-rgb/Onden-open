// Drawing a PDF page, saying whether all of it came out, and letting go of what was decoded to draw it. pdf.js draws a
// page without a picture it could not decode (its decoder not fetched, damaged data) and says so only in the console. The
// worker hands a picture that failed over as null (patches/pdfjs-dist+*.patch does it for stencil masks too, which pdf.js
// otherwise leaves out without a word), and page.cleanup() drops it: asked for while the page is being drawn, pdf.js does
// that before the draw's promise ends. So a page is drawn (when the answer matters) and let go only here, and one being
// drawn is let go after it was asked. Only the page's own pictures: one repeated through the file is kept by the document,
// which cannot tell which pages use it, and a page that is fine must not say it is not.
import type { PDFPageProxy } from "pdfjs-dist/legacy/build/pdf.mjs";
import { registerModuleState } from "../moduleState";

function hasUnshownImage(page: PDFPageProxy): boolean {
  for (const [id, data] of page.objs ?? []) if (data === null && /(img|mask)_/.test(String(id))) return true;
  return false;
}

/** Pages being drawn by drawPdfPage: how many draws, and whether the page is to be let go after them. */
let drawing = new WeakMap<PDFPageProxy, { draws: number; release: boolean }>();
registerModuleState({ name: "pdfDrawPage", scope: "page", clear: () => { drawing = new WeakMap(); } });

/** `page.cleanup()`, after the page's draws when it is being drawn. */
export function releasePdfPage(page: PDFPageProxy): void {
  const busy = drawing.get(page);
  if (busy) busy.release = true;
  else page.cleanup();
}

/** `page.render(params)` whose end says `unshown`: the drawn picture is missing something. */
export function drawPdfPage(page: PDFPageProxy, params: Parameters<PDFPageProxy["render"]>[0]): { promise: Promise<{ unshown: boolean }>; cancel(): void } {
  const task = page.render(params);
  const busy = drawing.get(page) ?? { draws: 0, release: false };
  busy.draws++;
  drawing.set(page, busy);
  const done = () => {
    if (--busy.draws > 0) return;
    drawing.delete(page);
    if (busy.release) page.cleanup();
  };
  const promise = task.promise.then(() => ({ unshown: hasUnshownImage(page) })).finally(done);
  return { promise, cancel: () => task.cancel() };
}
