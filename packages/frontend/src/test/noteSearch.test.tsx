import { describe, it, expect, vi, beforeEach } from "vitest";
import { render } from "@testing-library/react";
import { SnippetText } from "../components/SnippetText";
import { ApiError, noWorkspaceData, type ContentNode, type Tag } from "../lib/api";
import { resetAppState } from "../lib/appStore";

const apiMock = vi.fn();
const localMock = vi.fn();
const downloadedMock = vi.fn(async () => true);
vi.mock("../lib/api", async (original) => ({ ...await original<typeof import("../lib/api")>(), api: (...args: unknown[]) => apiMock(...args) }));
vi.mock("../lib/localDb", () => ({ searchNodes: (...args: unknown[]) => localMock(...args), bodiesDownloaded: () => downloadedMock() }));
const { reads } = await import("../lib/data");
const searchNotes = reads.notes.search;


const nodes = [
  { id: "a", title: "Alpha", node_type: "content", hidden: false, markdown: "alpha notes", class_tag_ids: [], label_tag_ids: ["book"], updated_at: "2026-01-02" },
  { id: "t", title: "A task row", node_type: "content", hidden: true, markdown: "", class_tag_ids: [], label_tag_ids: [], updated_at: "2026-01-01" },
  { id: "k", title: "Kafka streams", node_type: "content", hidden: false, markdown: "log processing", class_tag_ids: [], label_tag_ids: ["book"], updated_at: "2026-01-03" },
  { id: "b", title: "Bravo", node_type: "content", hidden: false, markdown: "", class_tag_ids: [], label_tag_ids: ["sub"], updated_at: "2026-01-04" },
] as unknown as ContentNode[];
const tags = [
  { id: "book", name: "Book" },
  { id: "sub", name: "Novel", parent_id: "book" },
] as unknown as Tag[];

function setOnline(online: boolean) { vi.spyOn(navigator, "onLine", "get").mockReturnValue(online); }

describe("searchNotes", () => {
  beforeEach(() => {
    apiMock.mockReset(); localMock.mockReset(); downloadedMock.mockClear(); vi.restoreAllMocks();
    resetAppState({ data: { ...noWorkspaceData, nodes, tags } });
  });

  it("asks the server first", async () => {
    apiMock.mockResolvedValue([{ id: "a", title: "Alpha", node_type: "content", snippet: { text: "alpha", ranges: [[0, 2]] } }]);
    const out = await searchNotes("al");
    expect(out).toMatchObject({ offline: false, fieldFilterSkipped: false });
    expect(out.rows).toHaveLength(1);
    expect(localMock).not.toHaveBeenCalled();
  });

  it("falls back to the local index when the request fails for a retryable reason (hidden notes stay findable)", async () => {
    apiMock.mockRejectedValue(new TypeError("Failed to fetch"));
    localMock.mockResolvedValue([{ id: "a", snippet: { text: "Alpha", ranges: [[0, 2]] } }, { id: "t", snippet: null }, { id: "gone", snippet: null }]);
    const out = await searchNotes("al");
    expect(out.offline).toBe(true);
    expect(out.rows).toEqual([
      { id: "a", title: "Alpha", node_type: "content", snippet: { text: "Alpha", ranges: [[0, 2]] } },
      { id: "t", title: "A task row", node_type: "content", snippet: null },
    ]);
  });

  it("a one-character query is the server's too, whatever its length in UTF-16 units: this device's index is not asked while online", async () => {
    for (const query of ["書", "a", "7", "😀", "\u{20000}"]) {
      apiMock.mockReset(); localMock.mockReset();
      apiMock.mockResolvedValue([{ id: "k", title: "Kafka streams", node_type: "content", snippet: null }]);
      const out = await searchNotes(query);
      expect(apiMock, query).toHaveBeenCalledTimes(1);
      expect(String(apiMock.mock.calls[0]![0]), query).toBe(`/api/nodes/search?q=${encodeURIComponent(query)}`);
      expect(localMock, query).not.toHaveBeenCalled();
      expect(out, query).toMatchObject({ offline: false, bodiesMayBeMissing: false, rows: [{ id: "k" }] });
    }
  });

  it("a pasted text is searched by its first 200 characters, never cut inside a character", async () => {
    apiMock.mockResolvedValue([]);
    await searchNotes("筆".repeat(199) + "😀" + "x".repeat(50));
    const asked = decodeURIComponent(String(apiMock.mock.calls[0]![0]).replace("/api/nodes/search?q=", ""));
    expect(asked).toBe("筆".repeat(199));
  });

  it("offline, one character: this device's index answers, and says the list may be incomplete while bodies are missing", async () => {
    setOnline(false);
    localMock.mockResolvedValue([]);
    downloadedMock.mockResolvedValue(false);
    expect(await searchNotes("書")).toMatchObject({ offline: true, bodiesMayBeMissing: true, rows: [] });
    downloadedMock.mockResolvedValue(true);
    expect(await searchNotes("書")).toMatchObject({ offline: true, bodiesMayBeMissing: false });
  });

  it("offline, a filters-only query never reads bodies, so it never claims they may be missing", async () => {
    setOnline(false);
    downloadedMock.mockResolvedValue(false);
    expect(await searchNotes("#book")).toMatchObject({ offline: true, bodiesMayBeMissing: false });
  });

  it("says a list may be cut off when this device's index stopped at its own limit, even with few rows left", async () => {
    setOnline(false);
    // 50 hits is where the index stops; only one of them is a loaded note.
    localMock.mockResolvedValue([{ id: "a", snippet: null }, ...Array.from({ length: 49 }, (_, i) => ({ id: `gone${i}`, snippet: null }))]);
    expect(await searchNotes("al", { all: true })).toMatchObject({ capped: true, rows: [{ id: "a" }] });
    localMock.mockResolvedValue([{ id: "a", snippet: null }]);
    expect(await searchNotes("al", { all: true })).toMatchObject({ capped: false });
  });

  it("the typo-tolerant match after a cut-off index keeps saying the list may be cut off", async () => {
    setOnline(false);
    localMock.mockResolvedValue(Array.from({ length: 50 }, (_, i) => ({ id: `gone${i}`, snippet: null })));
    expect(await searchNotes("Alphq")).toMatchObject({ capped: true, rows: [{ id: "a" }] });
  });

  it("does not turn a permanent refusal into a local answer", async () => {
    apiMock.mockRejectedValue(new ApiError(403, "{}"));
    await expect(searchNotes("al")).rejects.toThrow();
    expect(localMock).not.toHaveBeenCalled();
  });

  it("goes straight to the local index while offline", async () => {
    setOnline(false);
    localMock.mockResolvedValue([{ id: "k", snippet: null }]);
    const out = await searchNotes("kafka");
    expect(apiMock).not.toHaveBeenCalled();
    expect(out).toMatchObject({ offline: true, rows: [{ id: "k" }] });
  });

  it("finds a mistyped title from the server's empty answer, and offline too", async () => {
    apiMock.mockResolvedValue([]);
    expect((await searchNotes("kafak streams")).rows.map((r) => r.id)).toEqual(["k"]);
    setOnline(false);
    localMock.mockResolvedValue([]);
    const out = await searchNotes("kafak streams");
    expect(out.offline).toBe(true);
    expect(out.rows.map((r) => r.id)).toEqual(["k"]);
  });

  it("offline, #tag keeps the notes under that tag (child tags count) and the text still matches", async () => {
    setOnline(false);
    localMock.mockResolvedValue([{ id: "a", snippet: null }, { id: "b", snippet: null }, { id: "t", snippet: null }]);
    expect(localMock).not.toHaveBeenCalled();
    const out = await searchNotes("a #book");
    // The index is told which notes carry the tag, so its row limit cannot crowd them out.
    expect(localMock).toHaveBeenCalledWith("a", ["a", "k", "b"]);
    expect(out.rows.map((r) => r.id)).toEqual(["a", "b"]);
    expect(out.fieldFilterSkipped).toBe(false);
  });

  it("offline, a query of only #tag lists that tag's notes, newest first; an unknown tag lists none", async () => {
    setOnline(false);
    expect((await searchNotes("#book")).rows.map((r) => r.id)).toEqual(["b", "k", "a"]);
    expect((await searchNotes("#nothing")).rows).toEqual([]);
  });

  it("offline, key:value cannot be applied: the outcome says so", async () => {
    setOnline(false);
    localMock.mockResolvedValue([{ id: "k", snippet: null }]);
    const out = await searchNotes("kafka status:reading");
    expect(localMock).toHaveBeenCalledWith("kafka");
    expect(out).toMatchObject({ offline: true, fieldFilterSkipped: true });
    expect((await searchNotes("status:reading")).rows).toEqual([]);
  });
});

describe("SnippetText", () => {
  it("renders only the ranges as marks; markup in the text stays text", () => {
    const text = "a hit <img src=x onerror=alert(1)> <mark>no</mark>";
    const { container } = render(<SnippetText snippet={{ text, ranges: [[2, 5]] }} markClassName="hl" />);
    expect(container.querySelectorAll("mark.hl")).toHaveLength(1);
    expect(container.querySelectorAll("mark")).toHaveLength(1);
    expect(container.querySelector("img")).toBeNull();
    expect(container.textContent).toBe(text);
  });

  it("skips an out-of-order or out-of-bounds range instead of repeating text", () => {
    const { container } = render(<SnippetText snippet={{ text: "abcdef", ranges: [[2, 4], [1, 3], [5, 99]] }} />);
    expect(container.textContent).toBe("abcdef");
    expect([...container.querySelectorAll("mark")].map((m) => m.textContent)).toEqual(["cd"]);
  });
});

describe("searchNotes on a connection that never answers", () => {
  beforeEach(() => {
    apiMock.mockReset(); localMock.mockReset(); vi.restoreAllMocks();
    resetAppState({ data: { ...noWorkspaceData, nodes, tags } });
  });

  it("gives up on the server and answers from this device", async () => {
    vi.useFakeTimers();
    try {
      setOnline(true);
      apiMock.mockImplementation(() => new Promise(() => {}));
      localMock.mockResolvedValue([{ id: "a", snippet: null }]);
      let outcome: unknown = null;
      void searchNotes("alpha").then((o) => { outcome = o; });
      await vi.advanceTimersByTimeAsync(20_000);
      expect(outcome).toMatchObject({ offline: true, rows: [{ id: "a" }] });
    } finally { vi.useRealTimers(); }
  });
});
