// A query holding only excluded words (`-java`) finds nothing, as on the server
// (textSearch.ts): no source after it may read it as text to look for.
import { describe, it, expect, vi, beforeEach } from "vitest";
import { noWorkspaceData, type ContentNode } from "../lib/api";
import { resetAppState } from "../lib/appStore";

const apiMock = vi.fn();
const localMock = vi.fn(async (_query: string) => [{ id: "java", snippet: null }]);
vi.mock("../lib/api", async (original) => ({ ...await original<typeof import("../lib/api")>(), api: (...args: unknown[]) => apiMock(...args) }));
vi.mock("../lib/localDb", () => ({ searchNodes: (query: string) => localMock(query), bodiesDownloaded: vi.fn(async () => true) }));
await import("../modules"); // registers the modules' shell features
const { reads } = await import("../lib/data");

const note = (id: string, title: string): ContentNode => ({ id, title, slug: id, markdown: "about java", source_type: "manual", node_type: "content", hidden: false } as unknown as ContentNode);

describe.each(["-java", "-about -java", '-"about java"'])("only excluded words: %s", (query) => {
  beforeEach(() => {
    apiMock.mockReset(); localMock.mockClear(); vi.restoreAllMocks();
    resetAppState({ data: { ...noWorkspaceData, nodes: [note("java", "java")], workspace: { ...noWorkspaceData.workspace, modules: ["semantic"] } } });
    apiMock.mockImplementation(async (path: string) => (path.startsWith("/api/semantic/search") ? [{ id: "java" }] : []));
  });

  it("finds nothing online: no typo or meaning match stands in", async () => {
    expect((await reads.notes.search(query)).rows).toEqual([]);
  });

  it("finds nothing offline: the device's index is not asked for the word", async () => {
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    expect((await reads.notes.search(query)).rows).toEqual([]);
  });
});

// `or` alone has no word to look for and no excluded word either: the other sources still answer it.
describe.each(["or", "OR"])("only the connective: %s", (query) => {
  beforeEach(() => {
    apiMock.mockReset(); localMock.mockClear(); vi.restoreAllMocks();
    localMock.mockImplementation(async () => [{ id: "oracle", snippet: null }]);
    resetAppState({ data: { ...noWorkspaceData, nodes: [note("oracle", "Oracle"), note("or", "OR")] } });
    apiMock.mockResolvedValue([]);
  });

  it("online: the typo match still finds the titles", async () => {
    expect((await reads.notes.search(query)).rows.map((row) => row.id).sort()).toEqual(["or", "oracle"]);
  });

  it("offline: the device's index is still asked", async () => {
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    expect((await reads.notes.search(query)).rows.map((row) => row.id)).toEqual(["oracle"]);
  });
});
