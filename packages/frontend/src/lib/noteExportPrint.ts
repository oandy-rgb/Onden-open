import { mediaRefs } from "@onden/markdown";
import printCss from "../styles/print-export.css?raw";
import { reads, WriteActionError } from "./data";
import { t } from "./i18n";
import { localPlatform } from "./storagePersist";

/** The exported HTML with the print page style added. The printed page gets this; the HTML download does not
 *  (print-export.css says why). The style goes last in <head> so it wins over the site's own rules. */
export function withPrintStyle(html: string): string {
  const style = `<style id="print-export">${printCss}</style>`;
  return html.includes("</head>") ? html.replace("</head>", () => `${style}\n</head>`) : `${style}${html}`;
}

const FRAME_ID = "note-export-print";

/** How long the frame may take to load the document and its pictures before we give up and say so. */
const LOAD_LIMIT_MS = 30_000;

/** `html` with its uploaded pictures written into it. The print frame cannot fetch them itself: a frame rewritten with
 *  open() is not served by the page's service worker, which is how the browser app answers `/api/media/`. A picture
 *  this page cannot get either keeps its address. */
async function withPictures(html: string): Promise<string> {
  const parsed = new DOMParser().parseFromString(html, "text/html");
  const pictures = Array.from(parsed.querySelectorAll("img"), (img) => ({ img, id: mediaRefs(img.getAttribute("src") ?? "")[0] }))
    .filter((picture) => picture.id !== undefined);
  if (pictures.length === 0) return html;
  await Promise.all(pictures.map(async ({ img, id }) => {
    const blob = await reads.notes.mediaBlob(id!);
    if (blob) img.setAttribute("src", await dataUrl(blob));
  }));
  return `<!doctype html>\n${parsed.documentElement.outerHTML}`;
}

const dataUrl = (blob: Blob) => new Promise<string>((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(reader.result as string);
  reader.onerror = () => reject(reader.error);
  reader.readAsDataURL(blob);
});

/** Print `html` (a whole document) from a hidden frame inside this page: the system's print dialog shows only that
 *  document, and "save as PDF" there is the PDF export. A frame, not a new window: Samsung Internet's installed web app
 *  crashes the whole browser when a window opened with window.open prints (measured on a Galaxy Tab S9, 2026-12-07),
 *  and a frame needs no pop-up permission. The frame waits for its pictures before printing and stays until the print
 *  dialog closes (or the next print replaces it), since some browsers read it after print() returns.
 *
 *  Resolves true once print() has been called, false when a later print replaced this one before it got there.
 *  Rejects with words for the person when printing cannot happen. A browser that ignores print() says nothing, so
 *  that case cannot be told apart from a printed page. */
export async function printInPage(html: string): Promise<boolean> {
  // The Android app's WebView has a print() that does nothing.
  if (localPlatform() === "android") throw new WriteActionError(t("This app cannot print or save as PDF."));
  const refused = (cause?: unknown) =>
    new WriteActionError(t("Could not open the print window. Try again, or export HTML and print it from your browser."), { cause });
  document.getElementById(FRAME_ID)?.remove();
  const frame = document.createElement("iframe");
  frame.id = FRAME_ID;
  frame.setAttribute("aria-hidden", "true");
  frame.tabIndex = -1;
  frame.style.cssText = "position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden";
  document.body.appendChild(frame);
  const view = frame.contentWindow;
  const doc = frame.contentDocument;
  if (!view || !doc) { frame.remove(); throw refused(); }
  return new Promise((resolve, reject) => {
    const fail = (cause?: unknown) => { frame.remove(); reject(refused(cause)); };
    const late = setTimeout(() => { if (frame.isConnected) fail(); else resolve(false); }, LOAD_LIMIT_MS);
    void withPictures(html).then((page) => {
      // A later print took this frame's place, or the limit above already gave up on it.
      if (!frame.isConnected) { clearTimeout(late); resolve(false); return; }
      // open() removes every listener on the frame's window, so listen only after it.
      doc.open();
      view.addEventListener("afterprint", () => { setTimeout(() => frame.remove(), 0); }, { once: true });
      view.addEventListener("load", () => {
        clearTimeout(late);
        try { view.focus(); view.print(); resolve(true); } catch (cause) { fail(cause); }
      }, { once: true });
      doc.write(page);
      doc.close();
    }).catch((cause: unknown) => { clearTimeout(late); fail(cause); });
  });
}
