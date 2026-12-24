// @vitest-environment jsdom
// `![[note|ink=r1:3@x,y,w,h]]` where `r1:3` is a PDF page of the note's page list (note_pages): the quoted area is drawn
// as the PDF page's own picture of it (lib/pdf pdfRegionPicture, which needs pdf.js and is stood in for here) with the
// page's strokes (note_ink) over it — what 「引用」 of an area on a PDF page appends to the note's 「內容」.

import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, waitFor } from "@testing-library/react";
import { encodeInk, noteDoc, withPageDoc, blankPageRecord, emptyInkPages, type InkDocument } from "@onden/markdown/ink";
import { encodeNotePages } from "@onden/markdown/note-pages";
import type { ContentNode } from "../lib/api";

const { pictureOf } = vi.hoisted(() => ({ pictureOf: vi.fn() }));
vi.mock("../lib/pdf", async (importOriginal) => ({ ...(await importOriginal<typeof import("../lib/pdf")>()), pdfRegionPicture: pictureOf }));

const FILE = "/api/media/0123456789abcdef0123456789abcdef.pdf";
const stored = new Map<string, Record<string, string | null>>();
const { reads } = await import("../lib/data");
const fake = (async (id: string, keys: readonly string[]) =>
  Object.fromEntries(keys.map((k) => [k, stored.get(id)?.[k] ?? null]))) as typeof reads.notes.attributeValues;
const { resetDrawingCache } = await import("../lib/embedSources");
// The embed imports it on the first quoted PDF page; loaded here so that load is not inside a test's wait.
await import("../lib/pdf");
const { default: MarkdownRenderer } = await import("../components/MarkdownRenderer");

const paper = { id: "p1", title: "Paper", slug: "paper", markdown: "", node_type: "content" } as unknown as ContentNode;
const LIST = encodeNotePages({ version: 1, runs: [{ id: "r1", kind: "pdf", file: FILE, from: 1, to: null }] });
const stroke = { id: "s", color: "#1e1e1e", size: 4, toolId: "pen" as const, points: [[120, 120], [200, 160]] as Array<[number, number]> };

beforeEach(() => {
  resetDrawingCache();
  vi.spyOn(reads.notes, "attributeValues").mockImplementation(fake);
  stored.clear();
  pictureOf.mockReset();
  pictureOf.mockResolvedValue({ href: "data:image/png;base64,AAAA", page: { width: 1000, height: 1400 } });
});

describe("a quoted area of a PDF page of the note", () => {
  it("shows the page's picture of the area, even with nothing drawn on it", async () => {
    stored.set("p1", { note_pages: LIST });
    const { container } = render(<MarkdownRenderer nodes={[paper]} onNavigate={() => {}}>{"![[Paper|ink=r1:3@100,200,300,150]]"}</MarkdownRenderer>);
    await waitFor(() => expect(container.querySelector(".md-drawing-picture--region svg image")).not.toBeNull());
    expect(pictureOf).toHaveBeenCalledWith(FILE, 3, expect.objectContaining({ page: "r1:3", x: 100, y: 200, w: 300, h: 150 }));
    const image = container.querySelector(".md-drawing-picture svg image")!;
    expect(image.getAttribute("href")).toBe("data:image/png;base64,AAAA");
    expect(container.querySelector(".md-drawing-picture svg")!.getAttribute("viewBox")).toBe("100.0 200.0 300.0 150.0");
    expect(container.textContent).not.toContain("ink=");
  });

  it("draws the page's strokes over the picture", async () => {
    const doc: InkDocument = { version: 1, erased: {}, page: { width: 1000 }, strokes: [stroke] };
    const pages = withPageDoc({ ...emptyInkPages(), pages: { ...emptyInkPages().pages, "r1:3": blankPageRecord("r1:3") } }, "r1:3", doc);
    stored.set("p1", { note_pages: LIST, note_ink: encodeInk(noteDoc(pages)!) });
    const { container } = render(<MarkdownRenderer nodes={[paper]} onNavigate={() => {}}>{"![[Paper|ink=r1:3@100,100,300,200]]"}</MarkdownRenderer>);
    await waitFor(() => expect(container.querySelector(".md-drawing-picture--region svg path")).not.toBeNull());
    const svg = container.querySelector(".md-drawing-picture svg")!;
    // The picture under the strokes.
    expect(svg.firstElementChild?.tagName.toLowerCase()).toBe("image");
  });

  it("a page the list does not name, or a file that cannot be read: a sentence, not an empty frame", async () => {
    stored.set("p1", { note_pages: LIST });
    pictureOf.mockResolvedValue(null);
    const { container } = render(<MarkdownRenderer nodes={[paper]} onNavigate={() => {}}>{"![[Paper|ink=r1:3@100,100,300,200]]\n\n![[Paper|ink=zz:3@1,1,100,100]]"}</MarkdownRenderer>);
    await waitFor(() => expect(container.querySelectorAll(".md-embed-notice")).toHaveLength(2));
    expect(container.querySelector(".md-drawing-picture")).toBeNull();
  });
});
