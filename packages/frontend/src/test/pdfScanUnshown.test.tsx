// The 「手寫」 tab reading a scan whose picture cannot be decoded (its decoder not to be had): the page is drawn without
// it, and must not be written down as a page with no text.
import { renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { NotePageEntry } from "@onden/markdown/note-pages";
import type { LoadedPdf } from "../components/pdf";

const writes = vi.hoisted(() => [] as string[]);
vi.mock("../lib/data", async (original) => ({
  ...await original<typeof import("../lib/data")>(),
  reads: { notes: { attributeValues: async () => ({ pdf_lines: null, pdf_text: null }) } },
  propertyWriter: { set: async (_id: string, key: string) => { writes.push(key); } },
}));
const recognize = vi.hoisted(() => vi.fn(async () => ({ confidence: 0, lines: [] })));
vi.mock("../lib/pdf/ocrEngine", () => ({ OCR_ASSETS_PATH: "/ocr", tesseractEngine: async () => ({ name: "stand-in", recognize, close: async () => {} }) }));

const { useScanReading } = await import("../modules/handwriting/useScanReading");

describe("a scan whose picture cannot be shown", () => {
  afterEach(() => vi.restoreAllMocks());

  it("is not stored as a page with no text, and leaves no bar that cannot go", async () => {
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({} as never);
    const render = vi.fn(() => ({ promise: Promise.resolve(), cancel: () => {} }));
    const page = {
      getViewport: () => ({ width: 600, height: 800, transform: [1, 0, 0, -1, 0, 800] }),
      getTextContent: async () => ({ items: [], styles: {} }),
      render,
      objs: [["img_p0_1", null]],
    };
    const pdf = { doc: { getPage: async () => page } } as unknown as LoadedPdf;
    const entries = new Map([["r1:1", { key: "r1:1", pdf: { file: "f", page: 1 } } as NotePageEntry]]);
    const opened = { f: pdf };
    const view = renderHook(() => useScanReading("n1", entries, opened, { enabled: true, settled: true }));
    await vi.waitFor(() => expect(recognize).toHaveBeenCalled());
    await vi.waitFor(() => expect(view.result.current.reading).toEqual({ state: "idle" }));
    expect(render).toHaveBeenCalled();
    expect(writes).toEqual([]);
  });
});
