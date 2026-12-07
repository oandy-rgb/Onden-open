import printCss from "../styles/print-export.css?raw";

/** The exported HTML with the print page style added. The printed page gets this; the HTML download does not
 *  (print-export.css says why). The style goes last in <head> so it wins over the site's own rules. */
export function withPrintStyle(html: string): string {
  const style = `<style id="print-export">${printCss}</style>`;
  return html.includes("</head>") ? html.replace("</head>", () => `${style}\n</head>`) : `${style}${html}`;
}

const FRAME_ID = "note-export-print";

/** Print `html` (a whole document) from a hidden frame inside this page: the system's print dialog shows only that
 *  document, and "save as PDF" there is the PDF export. A frame, not a new window: Samsung Internet's installed web app
 *  crashes the whole browser when a window opened with window.open prints (measured on a Galaxy Tab S9, 2026-12-07),
 *  and a frame needs no pop-up permission. The frame waits for its pictures before printing and stays until the print
 *  dialog closes (or the next print replaces it), since some browsers read it after print() returns. */
export function printInPage(html: string): void {
  document.getElementById(FRAME_ID)?.remove();
  const frame = document.createElement("iframe");
  frame.id = FRAME_ID;
  frame.setAttribute("aria-hidden", "true");
  frame.tabIndex = -1;
  frame.style.cssText = "position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden";
  document.body.appendChild(frame);
  const view = frame.contentWindow;
  const doc = frame.contentDocument;
  if (!view || !doc) { frame.remove(); throw new Error("print frame unavailable"); }
  view.addEventListener("afterprint", () => { setTimeout(() => frame.remove(), 0); }, { once: true });
  view.addEventListener("load", () => { view.focus(); view.print(); }, { once: true });
  doc.open();
  doc.write(html);
  doc.close();
}
