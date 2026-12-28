// @vitest-environment node
// A page let go while it is being drawn: pdf.js then drops the page's pictures before the draw's promise ends, so a
// picture that could not be decoded was no longer there to be seen, and the page was written down as blank. Real pdf.js,
// without its decoder files (their address does not resolve here).
import { createCanvas } from "@napi-rs/canvas";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import { drawPdfPage, releasePdfPage } from "../lib/pdf/drawPage";
import { openPdf, type PdfJsCore } from "../lib/pdf/pdfjs";
import { scanPdf } from "./helpers/scanPdf.mjs";

const worker = join(fileURLToPath(import.meta.url), "..", "..", "..", "public", "pdf.worker.min.mjs");

describe("a page let go while it is being drawn", () => {
  it("still says its picture is missing, and is let go once drawn", async () => {
    pdfjs.GlobalWorkerOptions.workerSrc = pathToFileURL(worker).href;
    const opened = openPdf(pdfjs as unknown as PdfJsCore, scanPdf(["ccitt"]).buffer as ArrayBuffer);
    const page = await (await opened.promise).getPage(1);
    const canvas = createCanvas(100, 100);
    const task = drawPdfPage(page, { canvasContext: canvas.getContext("2d"), canvas, viewport: page.getViewport({ scale: 0.25 }) } as never);
    releasePdfPage(page);
    expect((await task.promise).unshown).toBe(true);
    expect([...page.objs]).toEqual([]);
    await opened.destroy();
  }, 60_000);
});
