import { describe, expect, it, vi } from "vitest";
import {
  PDF_TEXT_CHAR_LIMIT,
  clampForEmbedding,
  extractPdfPageTexts,
  extractPdfText,
  joinPages,
  pageItemsToText,
  type PdfTextItemLike,
} from "../lib/pdf/extractText";

const getDocument = vi.fn();
vi.mock("../lib/pdf/pdfjs", () => ({ loadPdfCore: async () => ({}), openPdf: (_core: unknown, source: unknown) => getDocument(source) }));

/** A loading task as pdf.js 6 gives it: only the task can close the document and its worker, the document has no destroy. */
function loadingTask(promise: Promise<unknown>) {
  const task = { promise, destroy: vi.fn(async () => undefined) };
  getDocument.mockReturnValue(task);
  return task;
}
const file = new Blob(["%PDF"]);

describe("pageItemsToText", () => {
  it("joins runs on a line and breaks on hasEOL", () => {
    const items: PdfTextItemLike[] = [
      { str: "Attention" },
      { str: " is all you" },
      { str: " need", hasEOL: true },
      { str: "Ashish Vaswani", hasEOL: true },
    ];
    expect(pageItemsToText(items)).toBe("Attention is all you need\nAshish Vaswani");
  });

  it("skips marked-content markers (no str)", () => {
    const items: PdfTextItemLike[] = [
      { str: "Hello" },
      {}, // TextMarkedContent
      { str: " world", hasEOL: true },
    ];
    expect(pageItemsToText(items)).toBe("Hello world");
  });

  it("squashes excess whitespace and blank lines", () => {
    const items: PdfTextItemLike[] = [
      { str: "a   b", hasEOL: true },
      { str: "", hasEOL: true },
      { str: "", hasEOL: true },
      { str: "c" },
    ];
    expect(pageItemsToText(items)).toBe("a b\n\nc");
  });
});

describe("joinPages", () => {
  it("joins non-empty pages with a blank line, dropping empty ones", () => {
    expect(joinPages(["page one", "", "  ", "page two"])).toBe("page one\n\npage two");
  });
});

describe("clampForEmbedding", () => {
  it("returns text unchanged under the limit", () => {
    expect(clampForEmbedding("short", 100)).toBe("short");
  });

  it("clamps long text on a paragraph boundary", () => {
    const para = "x".repeat(70);
    const text = `${para}\n\n${"y".repeat(70)}`;
    const out = clampForEmbedding(text, 100);
    expect(out).toBe(para);
    expect(out.length).toBeLessThanOrEqual(100);
  });

  it("hard-cuts when no paragraph break is near the limit", () => {
    const text = "z".repeat(200);
    expect(clampForEmbedding(text, 100)).toHaveLength(100);
  });

  it("has a sane default limit", () => {
    expect(PDF_TEXT_CHAR_LIMIT).toBeGreaterThan(10_000);
  });
});

describe("reading a PDF's text", () => {
  const page = (n: number) => ({
    getViewport: () => ({ width: 100, convertToViewportPoint: (x: number, y: number) => [x, y] }),
    getTextContent: async () => ({ items: [{ str: `page ${n}`, hasEOL: true, transform: [1, 0, 0, 1, 0, 0], width: 10, height: 10 }] }),
  });
  const readers = [["the whole text", extractPdfText], ["page by page", extractPdfPageTexts]] as const;

  it("walks every page", async () => {
    loadingTask(Promise.resolve({ numPages: 2, getPage: async (n: number) => page(n) }));
    expect(await extractPdfText(file)).toEqual({ status: "text", text: "page 1\n\npage 2" });
  });

  it.each(readers)("closes the document after reading %s", async (_name, read) => {
    const task = loadingTask(Promise.resolve({ numPages: 1, getPage: async (n: number) => page(n) }));
    expect((await read(file)).status).toBe("text");
    expect(task.destroy).toHaveBeenCalledTimes(1);
  });

  it.each(readers)("closes it when the file does not open (reading %s)", async (_name, read) => {
    const refused = Promise.reject(new Error("password"));
    refused.catch(() => undefined);
    const task = loadingTask(refused);
    expect((await read(file)).status).toBe("failed");
    expect(task.destroy).toHaveBeenCalledTimes(1);
  });

  it.each(readers)("closes it when a page cannot be read (reading %s)", async (_name, read) => {
    const task = loadingTask(Promise.resolve({ numPages: 1, getPage: async () => { throw new Error("damaged"); } }));
    expect((await read(file)).status).toBe("failed");
    expect(task.destroy).toHaveBeenCalledTimes(1);
  });
});
