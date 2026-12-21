import { beforeEach, describe, expect, it, vi } from "vitest";

// Putting PDF pages into a note's pages (lib/pdf/pdfNote addPdfsToNotePages): every file is read and uploaded first, then the list is
// written once from the base the device has (the server merges it into what another device added meanwhile); then the new pages'
// lines join the note's pdf_lines and their text its pdf_text.

const calls = vi.hoisted(() => ({ listSettled: Promise.resolve() as Promise<void>, order: [] as string[], lists: [] as Array<[string, string, string | null]>, texts: [] as string[], storedText: null as string | null }));
vi.mock("../lib/data", async (original) => ({
  ...await original<typeof import("../lib/data")>(),
  saveNotePages: (nodeId: string, value: string, base: string | null) => { calls.order.push("list"); calls.lists.push([nodeId, value, base]); return calls.listSettled; },
  reads: { notes: { attributeValues: async () => ({ pdf_text: calls.storedText }) } },
  propertyWriter: { set: async (_id: string, key: string, value: string) => { calls.order.push(key); calls.texts.push(value); } },
}));
const pageTexts = vi.hoisted(() => ({ result: { status: "text", pages: ["one", "", "three"] } as { status: string; pages: string[] } }));
// The stand-in read's lines are its page texts, one line a page (the real read gives both).
vi.mock("../lib/pdf/extractText", async (original) => ({ ...await original<typeof import("../lib/pdf/extractText")>(), extractPdfPageTexts: async () => ({
  ...pageTexts.result, lines: pageTexts.result.pages.map((text) => (text.trim() ? [{ text, box: [50, 60, 400, 12] }] : [])),
}) }));

const { addPdfsToNotePages } = await import("../lib/pdf/pdfNote");
const file = new File(["%PDF"], "b.pdf", { type: "application/pdf" });
const existing = { version: 1 as const, runs: [{ id: "r1", kind: "pdf" as const, file: "/api/media/a.pdf", from: 1, to: null }] };

beforeEach(() => { calls.listSettled = Promise.resolve(); calls.order = []; calls.lists = []; calls.texts = []; calls.storedText = null; pageTexts.result = { status: "text", pages: ["one", "", "three"] }; });

describe("a PDF added to a note's pages", () => {
  it("goes after the last page, written from the device's base, then its text joins the stored text", async () => {
    calls.storedText = JSON.stringify({ "r1:1": "first file" });
    const value = (await addPdfsToNotePages([{ file, pages: "all" }], { nodeId: "n1", list: existing, listValue: JSON.stringify(existing), after: "end", inUse: [], upload: async () => "/api/media/b.pdf", notify: vi.fn() }))!;
    expect(calls.order).toEqual(["list", "pdf_lines", "pdf_text"]);
    const [nodeId, written, base] = calls.lists[0]!;
    expect([nodeId, base]).toEqual(["n1", JSON.stringify(existing)]);
    expect(written).toBe(value);
    const runs = (JSON.parse(written) as typeof existing).runs;
    expect(runs.map((r) => r.file)).toEqual(["/api/media/a.pdf", "/api/media/b.pdf"]);
    const prefix = runs[1]!.id;
    expect(JSON.parse(calls.texts[1]!)).toEqual({ "r1:1": "first file", [`${prefix}:1`]: "one", [`${prefix}:3`]: "three" });
    // The lines, with where they are, for the new pages only (the first file's page was read before pdf_lines).
    expect(JSON.parse(calls.texts[0]!)).toEqual({ [`${prefix}:1`]: { source: "pdf", lines: [{ text: "one", box: [50, 60, 400, 12] }] }, [`${prefix}:3`]: { source: "pdf", lines: [{ text: "three", box: [50, 60, 400, 12] }] } });
  });

  it("a scan writes the list and no text; a failed upload writes nothing", async () => {
    pageTexts.result = { status: "none", pages: [""] };
    await addPdfsToNotePages([{ file, pages: "all" }], { nodeId: "n1", list: null, listValue: null, after: "end", inUse: [], upload: async () => "/api/media/s.pdf", notify: vi.fn() });
    expect(calls.order).toEqual(["list"]);
    expect(calls.lists[0]![2]).toBeNull();
    calls.order = [];
    await expect(addPdfsToNotePages([{ file, pages: "all" }], { nodeId: "n1", list: null, listValue: null, after: "end", inUse: [], upload: async () => { throw new Error("offline"); }, notify: vi.fn() })).rejects.toThrow();
    expect(calls.order).toEqual([]);
  });

  it("resolves only once the list's save has settled, also when no page has text (the tab reads its pages again right after)", async () => {
    pageTexts.result = { status: "none", pages: [""] };
    let settle!: () => void;
    calls.listSettled = new Promise<void>((resolve) => { settle = resolve; });
    let done = false;
    const adding = addPdfsToNotePages([{ file, pages: "all" }], { nodeId: "n1", list: null, listValue: null, after: "end", inUse: [], upload: async () => "/api/media/s.pdf", notify: vi.fn() })
      .then(() => { done = true; });
    await new Promise((r) => setTimeout(r, 20));
    expect(calls.order).toEqual(["list"]);
    expect(done).toBe(false);
    settle();
    await adding;
    expect(done).toBe(true);
  });

  it("several files after a page in the middle of a run: one list write, files in order, only the chosen pages and their text", async () => {
    const two = new File(["%PDF"], "c.pdf", { type: "application/pdf" });
    const uploads: string[] = [];
    const fixed = { version: 1 as const, runs: [{ id: "r1", kind: "pdf" as const, file: "/api/media/a.pdf", from: 1, to: 4 }] };
    const value = (await addPdfsToNotePages([{ file, pages: "all" }, { file: two, pages: [3, 1] }], {
      nodeId: "n1", list: fixed, listValue: JSON.stringify(fixed), after: "r1:2", inUse: [],
      upload: async (f) => { uploads.push(f.name); return `/api/media/${f.name}`; }, notify: vi.fn(),
    }))!;
    expect(uploads).toEqual(["b.pdf", "c.pdf"]);
    expect(calls.order).toEqual(["list", "pdf_lines", "pdf_text"]);
    const runs = (JSON.parse(value) as { runs: Array<{ id: string; file: string; from: number; to: number | null; keyPrefix?: string }> }).runs;
    expect(runs.map((r) => [r.file, r.from, r.to])).toEqual([
      ["/api/media/a.pdf", 1, 2], ["/api/media/b.pdf", 1, null], ["/api/media/c.pdf", 1, 1], ["/api/media/c.pdf", 3, 3], ["/api/media/a.pdf", 3, 4],
    ]);
    const [, b, c] = runs;
    // Page 2 of c.pdf was not chosen: its text is not kept.
    expect(JSON.parse(calls.texts[1]!)).toEqual({ [`${b!.id}:1`]: "one", [`${b!.id}:3`]: "three", [`${c!.id}:1`]: "one", [`${c!.id}:3`]: "three" });
  });

  it("negative control: a page that is no longer in the list adds nothing (after the uploads, before any write)", async () => {
    const value = await addPdfsToNotePages([{ file, pages: "all" }], { nodeId: "n1", list: existing, listValue: JSON.stringify(existing), after: "gone", inUse: [], upload: async () => "/api/media/b.pdf", notify: vi.fn() });
    expect(value).toBeNull();
    expect(calls.order).toEqual([]);
  });
});
