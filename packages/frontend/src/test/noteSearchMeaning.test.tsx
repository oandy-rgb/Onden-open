// The one note search adds notes near the query's meaning, only when semantic search is on and the
// device is online, always after the exact matches (lib/data/noteSearch.ts).
import { describe, it, expect, vi, beforeEach } from "vitest";
import { noWorkspaceData, type ContentNode } from "../lib/api";
import { resetAppState } from "../lib/appStore";

const apiMock = vi.fn();
vi.mock("../lib/api", async (original) => ({ ...await original<typeof import("../lib/api")>(), api: (...args: unknown[]) => apiMock(...args) }));
vi.mock("../lib/localDb", () => ({ searchNodes: vi.fn(async () => []), bodiesDownloaded: vi.fn(async () => true) }));
await import("../modules"); // registers the modules' shell features
const { reads } = await import("../lib/data");

const note = (id: string, title: string): ContentNode => ({ id, title, slug: id, markdown: "", source_type: "manual", node_type: "content", hidden: false } as unknown as ContentNode);
const nodes = [note("exact", "Cats"), note("near", "Felines"), note("far", "Taxes")];

function workspace(modules: string[] | undefined) {
  resetAppState({ data: { ...noWorkspaceData, nodes, workspace: { ...noWorkspaceData.workspace, modules } } });
}
/** The server's text search answers `exact`; the meaning route answers `meaning`. */
function server(exact: unknown[], meaning: unknown[] | Error) {
  apiMock.mockImplementation(async (path: string) => {
    if (path.startsWith("/api/semantic/search")) { if (meaning instanceof Error) throw meaning; return meaning; }
    return exact;
  });
}
const exactRow = { id: "exact", title: "Cats", node_type: "content", snippet: null };

describe("search by meaning in the one note search", () => {
  beforeEach(() => { apiMock.mockReset(); vi.restoreAllMocks(); });

  it("adds notes near the meaning after the exact matches, without repeating one", async () => {
    workspace(["semantic"]);
    server([exactRow], [{ id: "exact", title: "Cats", distance: 0 }, { id: "near", title: "Felines", distance: 0.1 }]);
    const out = await reads.notes.search("cats");
    expect(out.rows.map((r) => r.id)).toEqual(["exact", "near"]);
    expect(out.rows[1]).toMatchObject({ title: "Felines", node_type: "content", snippet: null });
  });

  it("says the list may be cut off when a meaning match had no room left", async () => {
    workspace(["semantic"]);
    const exact = Array.from({ length: 29 }, (_, i) => ({ ...exactRow, id: `x${i}` }));
    server(exact, [{ id: "near", title: "Felines", distance: 0.1 }]);
    expect(await reads.notes.search("cats")).toMatchObject({ capped: false });
    server(exact, [{ id: "near", title: "Felines", distance: 0.1 }, { id: "far", title: "Taxes", distance: 0.2 }]);
    const out = await reads.notes.search("cats");
    expect(out.rows).toHaveLength(30);
    expect(out.capped).toBe(true);
  });

  it("with nothing exact, the meaning matches are the answer", async () => {
    workspace(["semantic"]);
    server([], [{ id: "near", title: "Felines", distance: 0.1 }]);
    expect((await reads.notes.search("kittens")).rows.map((r) => r.id)).toEqual(["near"]);
  });

  it("asks for none while semantic search is off, unknown to an older server, or the query has a filter", async () => {
    server([exactRow], [{ id: "near", title: "Felines", distance: 0.1 }]);
    for (const [modules, query] of [[["rss"], "cats"], [undefined, "cats"], [["semantic"], "cats #pets"], [["semantic"], "cats status:open"]] as const) {
      workspace(modules as string[] | undefined);
      apiMock.mockClear();
      await reads.notes.search(query);
      expect(apiMock.mock.calls.some(([path]) => String(path).startsWith("/api/semantic/search"))).toBe(false);
    }
  });

  // The exact answer has no floor; only the model-costing meaning search does (SEMANTIC_QUERY_MIN_GRAPHEMES, shared with the server route).
  it("one grapheme (an emoji, an Extension B character, a letter with an accent) asks the exact search and not the meaning search; two do both", async () => {
    workspace(["semantic"]);
    server([exactRow], [{ id: "near", title: "Felines", distance: 0.1 }]);
    for (const query of ["筆", "😀", "\u{20000}", "e\u0301"]) {
      apiMock.mockClear();
      await reads.notes.search(query);
      const paths = apiMock.mock.calls.map(([path]) => String(path));
      expect(paths.some((path) => path.startsWith("/api/nodes/search")), query).toBe(true);
      expect(paths.some((path) => path.startsWith("/api/semantic/search")), query).toBe(false);
    }
    apiMock.mockClear();
    await reads.notes.search("筆記");
    expect(apiMock.mock.calls.some(([path]) => String(path).startsWith("/api/semantic/search"))).toBe(true);
  });

  it("a note this device does not have is not listed, and a failing meaning search costs only its own rows", async () => {
    workspace(["semantic"]);
    server([exactRow], [{ id: "unknown", title: "Gone", distance: 0.1 }]);
    expect((await reads.notes.search("cats")).rows.map((r) => r.id)).toEqual(["exact"]);
    server([exactRow], new Error("model unavailable"));
    expect((await reads.notes.search("cats")).rows.map((r) => r.id)).toEqual(["exact"]);
  });

  it("offline there is no meaning search", async () => {
    workspace(["semantic"]);
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    await reads.notes.search("cats");
    expect(apiMock).not.toHaveBeenCalled();
  });

  it("a meaning search that is slow does not hold the exact matches back", async () => {
    workspace(["semantic"]);
    apiMock.mockImplementation((path: string) => path.startsWith("/api/semantic/search") ? new Promise(() => {}) : Promise.resolve([exactRow]));
    vi.useFakeTimers();
    try {
      let rows: unknown = null;
      void reads.notes.search("cats").then((out) => { rows = out.rows; });
      await vi.advanceTimersByTimeAsync(3_000);
      expect(rows).toEqual([exactRow]);
    } finally { vi.useRealTimers(); }
  });
});
