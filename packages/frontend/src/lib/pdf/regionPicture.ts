// A quoted area of a PDF page (`![[筆記|ink=r1:3@x,y,w,h]]`) as a picture: the part of the page inside the area, drawn by
// pdf.js and cut out, for the embed to lay the page's strokes over (lib/embedSources drawingRegion). pdf.js loads only when
// such an embed is shown. The area is in page units (1000 wide); the picture is drawn about twice as wide as the area is
// shown at most, and never larger than MAX_PIXELS.

import { createElement } from "../documentAccess";
import { t } from "../i18n";
import { loadPdfCore, openPdf } from "./pdfjs";
import { drawPdfPage } from "./drawPage";

const TARGET_WIDTH_PX = 1200;
const MAX_PIXELS = 16_000_000;

/** The part of page `pageNumber` of `file` inside `area` (page units, the page `unitsWide` wide) as an image address, with
 *  the page's size in units; null when the file or the page cannot be read. */
export async function pdfRegionPicture(file: string, pageNumber: number, area: { x: number; y: number; w: number; h: number }, unitsWide = 1000): Promise<{ href: string; page: { width: number; height: number }; unshown?: boolean } | null> {
  let task: { destroy(): Promise<void> } | null = null;
  let release = () => {};
  try {
    const core = await loadPdfCore();
    // The copy kept on this device when there is one, after the server's say (lib/pdfCopies); a refusal draws nothing.
    const { attachmentContent } = await import("../pdfCopies");
    const content = await attachmentContent(file);
    release = content.release;
    const { source } = content;
    const opened = openPdf(core, typeof source === "string" ? source : await source.arrayBuffer());
    task = opened;
    const doc = await opened.promise;
    const page = await doc.getPage(pageNumber);
    const base = page.getViewport({ scale: 1 });
    const units = unitsWide / base.width; // units per PDF point
    const pageHeight = base.height * units;
    // CSS-free pixels per unit: the area about TARGET_WIDTH_PX wide, the whole page within MAX_PIXELS.
    let perUnit = TARGET_WIDTH_PX / Math.max(1, area.w);
    perUnit = Math.min(perUnit, Math.sqrt(MAX_PIXELS / (unitsWide * pageHeight)));
    const canvas = createElement("canvas");
    canvas.width = Math.max(1, Math.round(area.w * perUnit));
    canvas.height = Math.max(1, Math.round(area.h * perUnit));
    const context = canvas.getContext("2d");
    if (!context) return null;
    // Only the area is drawn: the page shifted so the area's corner is at the canvas's.
    const scale = perUnit * units;
    const { unshown } = await drawPdfPage(page, { canvasContext: context, canvas, viewport: page.getViewport({ scale }), transform: [1, 0, 0, 1, -area.x * perUnit, -area.y * perUnit] }).promise;
    if (unshown) {
      // Said on the picture itself, along its bottom edge so what did come out stays readable; the strokes laid over it still show.
      context.resetTransform();
      context.fillStyle = "gray";
      context.font = `${Math.max(12, Math.round(canvas.width / 28))}px sans-serif`;
      context.textAlign = "center";
      context.textBaseline = "bottom";
      context.fillText(t("Some pictures cannot be shown. Reopen the file online."), canvas.width / 2, canvas.height, canvas.width * 0.94);
    }
    const href = canvas.toDataURL(); // PNG, the format every browser writes
    canvas.width = 0;
    canvas.height = 0;
    return { href, page: { width: unitsWide, height: pageHeight }, ...(unshown && { unshown }) };
  } catch {
    return null;
  } finally {
    void task?.destroy().catch(() => null);
    release();
  }
}
