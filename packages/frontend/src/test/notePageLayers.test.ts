import { beforeEach, describe, expect, it, vi } from "vitest";
import { encodePageText, decodePageText } from "@onden/markdown/page-text";
import { encodePageImages, decodePageImages } from "@onden/markdown/page-images";

// Deleting a page takes it out of the note's other layers (modules/handwriting/pageLayers removePageFromLayers): its text boxes,
// pictures and PDF text (its lines with where they are, `pdf_lines`, and the text made from them, `pdf_text`), each through its own writer (lib/data takePageText / takePageImages over the one page-layer write,
// lib/pdf takePdfPageText) and only when the layer holds the page; the undo puts back what it took.

const calls = vi.hoisted(() => ({
  stored: {} as Record<string, string | null>,
  text: [] as Array<[string, string | null]>,
  images: [] as Array<[string, string | null]>,
  props: [] as Array<[string, string]>,
  bases: [] as Array<string | null | undefined>,
  readFails: false,
}));
const reader = async (_id: string, keys: readonly string[]) => {
  if (calls.readFails) throw new Error("offline");
  return Object.fromEntries(keys.map((k) => [k, calls.stored[k] ?? null]));
};
vi.mock("../lib/data/reads", async (original) => {
  const real = await original<typeof import("../lib/data/reads")>();
  return { ...real, reads: { ...real.reads, notes: { ...real.reads.notes, attributeValues: reader } } };
});
vi.mock("../lib/data/pageLayerWriter", () => ({
  savePageLayer: (_id: string, key: string, value: string, base: string | null) => { (key === "page_text" ? calls.text : calls.images).push([value, base]); },
}));
vi.mock("../lib/data", async (original) => {
  const real = await original<typeof import("../lib/data")>();
  return {
    ...real,
    reads: { ...real.reads, notes: { ...real.reads.notes, attributeValues: reader } },
    propertyWriter: { ...real.propertyWriter, set: async (_id: string, key: string, value: string, opts?: { base?: string | null }) => { calls.props.push([key, value]); calls.bases.push(opts?.base); calls.stored[key] = value; } },
  };
});

const { removePageFromLayers } = await import("../modules/handwriting/pageLayers");

const box = (id: string) => ({ id, x: 10, y: 20, text: "hi", size: 16, color: "#1e1e1e", align: "left" as const, updated_at: "" });
const picture = (id: string) => ({ id, x: 0, y: 0, w: 100, h: 80, src: "/api/media/p.png", alt: "" });
const textOf = (pages: Record<string, string[]>) => encodePageText({ v: 1, pages: Object.fromEntries(Object.entries(pages).map(([k, ids]) => [k, { boxes: ids.map(box) }])) } as never);
const imagesOf = (pages: Record<string, string[]>) => encodePageImages({ v: 1, pages: Object.fromEntries(Object.entries(pages).map(([k, ids]) => [k, { images: ids.map(picture) }])) } as never);

beforeEach(() => { calls.stored = {}; calls.text = []; calls.images = []; calls.props = []; calls.bases = []; calls.readFails = false; });

describe("a deleted page leaves the note's other layers", () => {
  it("its text boxes, pictures and PDF text go (from the stored value as base); other pages stay; undo puts them back", async () => {
    calls.stored = {
      page_text: textOf({ "r1:2": ["t1"], b1: ["t2"] }),
      page_images: imagesOf({ "r1:2": ["i1"] }),
      pdf_text: JSON.stringify({ "r1:1": "one", "r1:2": "two" }),
    };
    const stored = { ...calls.stored };
    const undo = await removePageFromLayers("n1", "r1:2");
    expect(Object.keys(decodePageText(calls.text[0]![0]).pages)).toEqual(["b1"]);
    expect(calls.text[0]![1]).toBe(stored.page_text);
    expect(Object.keys(decodePageImages(calls.images[0]![0]).pages)).toEqual([]);
    expect(calls.images[0]![1]).toBe(stored.page_images);
    expect(calls.props).toEqual([["pdf_text", JSON.stringify({ "r1:1": "one" })]]);
    // What the write was made from goes with it: the server merges it page by page with another device's (#3424).
    expect(calls.bases).toEqual([stored.pdf_text]);

    undo!();
    await vi.waitFor(() => expect(calls.props).toHaveLength(2));
    expect(decodePageText(calls.text[1]![0]).pages["r1:2"]!.boxes.map((b) => b.id)).toEqual(["t1"]);
    expect(calls.text[1]![1]).toBe(calls.text[0]![0]);
    expect(decodePageImages(calls.images[1]![0]).pages["r1:2"]!.images.map((i) => i.id)).toEqual(["i1"]);
    expect(JSON.parse(calls.props[1]![1])).toEqual({ "r1:1": "one", "r1:2": "two" });
  });

  it("negative controls: a layer that does not hold the page is not written; nothing held = no undo; a failed read writes nothing", async () => {
    calls.stored = { page_text: textOf({ b1: ["t2"] }), pdf_text: JSON.stringify({ "r1:1": "one" }) };
    expect(await removePageFromLayers("n1", "r1:2")).toBeNull();
    expect([calls.text, calls.images, calls.props]).toEqual([[], [], []]);

    calls.readFails = true;
    await expect(removePageFromLayers("n1", "r1:1")).rejects.toThrow();
    expect([calls.text, calls.images, calls.props]).toEqual([[], [], []]);
  });

  it("a page's recognised or read lines (pdf_lines) leave with it and its text; undo puts both back, other pages untouched", async () => {
    const lines = { "r1:1": { source: "pdf", lines: [{ text: "one", box: [1, 2, 3, 4] }] }, "r1:2": { source: "ocr", engine: "e", confidence: 80, lines: [{ text: "two", box: [5, 6, 7, 8] }] } };
    calls.stored = { pdf_lines: JSON.stringify(lines), pdf_text: JSON.stringify({ "r1:1": "one", "r1:2": "two" }) };
    const undo = await removePageFromLayers("n1", "r1:2");
    expect(calls.props.map(([key]) => key)).toEqual(["pdf_lines", "pdf_text"]);
    expect(JSON.parse(calls.props[0]![1])).toEqual({ "r1:1": lines["r1:1"] });
    expect(JSON.parse(calls.props[1]![1])).toEqual({ "r1:1": "one" });
    // Another page recognised meanwhile stays when the undo puts this one back.
    calls.stored.pdf_lines = JSON.stringify({ "r1:1": lines["r1:1"], "r1:3": { source: "ocr", lines: [] } });
    undo!();
    await vi.waitFor(() => expect(calls.props).toHaveLength(4));
    expect(JSON.parse(calls.props[2]![1])).toEqual({ "r1:1": lines["r1:1"], "r1:3": { source: "ocr", lines: [] }, "r1:2": lines["r1:2"] });
    expect(JSON.parse(calls.props[3]![1])).toEqual({ "r1:1": "one", "r1:2": "two" });
  });

  it("a page read with no text (lines but no pdf_text entry) is still taken out of pdf_lines, and only there", async () => {
    calls.stored = { pdf_lines: JSON.stringify({ "r1:2": { source: "ocr", lines: [] } }) };
    expect(await removePageFromLayers("n1", "r1:2")).not.toBeNull();
    expect(calls.props).toEqual([["pdf_lines", "{}"]]);
  });

  it("a layer written by a newer version is never saved over: it keeps the page", async () => {
    calls.stored = { page_text: JSON.stringify({ v: 99, pages: { "r1:2": { boxes: [box("t1")] } } }) };
    expect(await removePageFromLayers("n1", "r1:2")).toBeNull();
    expect(calls.text).toEqual([]);
  });
});
