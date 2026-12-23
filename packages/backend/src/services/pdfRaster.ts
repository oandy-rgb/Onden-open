// One page of a PDF file as a PNG, drawn by PDFium (WebAssembly, through `@embedpdf/pdfium`; the engine and its fallback
// fonts are pdfRasterWorker.ts). The owner chose EmbedPDF on 2026-12-24:
// https://github.com/oandy-rgb/Onden/pull/2498#issuecomment-8002366961
// WebAssembly needs no compiler and no system library, so `npm ci` is the whole install on every host.
//
// PDFium draws synchronously, so a slow or hostile file would hold the whole server: every page is drawn in its own worker
// thread, which is terminated when RENDER_TIMEOUT_MS passes (the caller gets `render_timeout`), and at most
// MAX_PARALLEL_RENDERS are drawn at once, with at most MAX_WAITING_RENDERS behind them (each holds its file in memory).
// PDFium's WebAssembly memory may not grow past MAX_RENDER_MEMORY_BYTES (its own ceiling is 2 GB): a file that needs more
// is `pdf_unreadable`.
//
//   const page = await rasterizePdfPage(bytes, 3, 1600);   // page 3 (1-based), long edge at most 1600 px
//   page.pageCount; page.width; page.height; page.png; page.text;

import { Worker } from "node:worker_threads";
import sharp from "sharp";
import { CodedStatusError } from "../statusError.js";
import { onBeforePoolEnd } from "../dbClose.js";
import { WORKER_SOURCE, engineFiles } from "./pdfRasterWorker.js";

/** How long one page may take to draw (opening the file included). */
const RENDER_TIMEOUT_MS = 15_000;
/** Pages drawn at the same time; the rest wait their turn. */
const MAX_PARALLEL_RENDERS = 2;
/** Calls that may wait for their turn; one more is refused at once (`render_timeout`: try again). */
const MAX_WAITING_RENDERS = 8;
/** The most memory one drawing's WebAssembly may hold. */
const MAX_RENDER_MEMORY_BYTES = 512 * 1024 * 1024;

/** Why a page could not be drawn. `pdf_unreadable`: the file is not a PDF PDFium can open (or is password-locked);
 *  `page_out_of_range`: the file has no such page; `render_timeout`: it took longer than RENDER_TIMEOUT_MS;
 *  `render_unavailable`: this host cannot run the drawing component (the browser app, or a file of the component is missing). */
type PdfRasterFailure = "pdf_unreadable" | "page_out_of_range" | "render_timeout" | "render_unavailable";

export class PdfRasterError extends CodedStatusError {
  constructor(readonly code: PdfRasterFailure) { super(422, code, code); }
}

/** `text`: what the page says as the file's own text layer has it ("" for a scan). */
type PdfPageRaster = { pageCount: number; width: number; height: number; png: Buffer; text: string };

let running = 0;
const waiting: Array<() => void> = [];
async function turn<T>(job: () => Promise<T>): Promise<T> {
  if (running >= MAX_PARALLEL_RENDERS) {
    if (waiting.length >= MAX_WAITING_RENDERS) throw new PdfRasterError("render_timeout");
    await new Promise<void>((resolve) => waiting.push(resolve)); // woken with the finished call's slot, so `running` stays
  } else running++;
  try { return await job(); } finally {
    const next = waiting.shift();
    if (next) next(); else running--;
  }
}

/** Pages being drawn now, each with the way to end it. Closing the server ends them (render_unavailable): a drawing outliving
 *  the process would only be thrown away. */
const drawing = new Set<(reply: WorkerReply) => void>();
onBeforePoolEnd("pdf-raster", {
  pending: () => drawing.size,
  drain: async () => { for (const end of [...drawing]) end({ ok: false, code: "render_unavailable" }); },
});

type WorkerReply =
  | { ok: true; pageCount: number; width: number; height: number; pixels: Uint8Array | null; text: string }
  | { ok: false; code: PdfRasterFailure };

function inWorker(bytes: Buffer, page: number, maxEdge: number, timeoutMs: number, maxMemory: number): Promise<WorkerReply> {
  const files = engineFiles();
  if (!files) return Promise.resolve({ ok: false, code: "render_unavailable" });
  return new Promise((resolve) => {
    let worker: Worker;
    try {
      // A copy: the worker gets the bytes, the caller keeps its buffer.
      worker = new Worker(WORKER_SOURCE, { eval: true, workerData: { files, bytes: new Uint8Array(bytes), page, maxEdge, maxMemory } });
    } catch {
      resolve({ ok: false, code: "render_unavailable" });
      return;
    }
    let settled = false;
    const done = (reply: WorkerReply) => {
      if (settled) return;
      settled = true;
      drawing.delete(done);
      clearTimeout(timer);
      void worker.terminate();
      resolve(reply);
    };
    drawing.add(done);
    const timer = setTimeout(() => done({ ok: false, code: "render_timeout" }), timeoutMs);
    worker.once("message", (reply: WorkerReply) => done(reply));
    worker.once("error", () => done({ ok: false, code: "pdf_unreadable" }));
    worker.once("exit", () => done({ ok: false, code: "pdf_unreadable" }));
  });
}

async function ask(bytes: Buffer, page: number, maxEdge: number, limits: { timeoutMs?: number; maxMemory?: number } = {}) {
  const reply = await turn(() => inWorker(bytes, page, maxEdge, limits.timeoutMs ?? RENDER_TIMEOUT_MS, limits.maxMemory ?? MAX_RENDER_MEMORY_BYTES));
  if (!reply.ok) throw new PdfRasterError(reply.code);
  return reply;
}

/** Page `page` (1-based) of the PDF `bytes`, its long edge `maxEdge` px. Throws PdfRasterError. `limits` is for tests. */
export async function rasterizePdfPage(bytes: Buffer, page: number, maxEdge: number, limits: { timeoutMs?: number; maxMemory?: number } = {}): Promise<PdfPageRaster> {
  const { pageCount, width, height, pixels, text } = await ask(bytes, page, maxEdge, limits);
  const png = await sharp(pixels!, { raw: { width, height, channels: 4 } }).removeAlpha().png().toBuffer();
  return { pageCount, width, height, png, text };
}

/** The text of page `page` (1-based) without drawing it. Throws PdfRasterError. */
export async function pdfPageTextLayer(bytes: Buffer, page: number): Promise<string> {
  return (await ask(bytes, page, 0)).text;
}

/** How many pages the PDF `bytes` has. Throws PdfRasterError. */
export async function pdfPageCount(bytes: Buffer, timeoutMs = RENDER_TIMEOUT_MS): Promise<number> {
  return (await ask(bytes, 0, 0, { timeoutMs })).pageCount;
}
