import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";

// A note's PDF pages (the 「手寫」 tab of a note whose pages are listed in note_pages) — 「劃線」, 「移除」, 「→ 卡片」 and a quoted
// area all write the note's own text (docs/architecture/proposals/pdf-highlights-as-excerpts-2026-11-17.md, C and 4.5):
//   * a highlight is an excerpt appended to the note, its source line naming the file and the page; the hidden 「內容」 tab
//     is shown, not asked about; offline it is queued like any note edit;
//   * a highlight that became a card (a child note) still marks the page; one still in the note can become a card;
//   * 「移除」 takes exactly that excerpt out, and its undo puts it back;
//   * a read-only member gets none of it.

const { apiMock, showContentTab } = vi.hoisted(() => ({ apiMock: vi.fn(), showContentTab: vi.fn(async () => true) }));
vi.mock("../lib/api", async (importOriginal) => ({ ...(await importOriginal<typeof import("../lib/api")>()), api: apiMock }));
vi.mock("../lib/localDb", () => ({
  getPendingWrites: vi.fn(async () => []),
  addPendingWrite: vi.fn(async () => null),
  upsertAttribute: vi.fn(async () => null),
  upsertNode: vi.fn(async () => null),
  removeNode: vi.fn(async () => null),
}));
vi.mock("../lib/contentTab", () => ({ showContentTab }));

import { excerptBlock, excerptBlockSpans } from "@onden/markdown";
import { usePdfMarks } from "../modules/handwriting/usePdfMarks";
import { addPendingWrite } from "../lib/localDb";
import { bindAccountStorage } from "../lib/accountStorage";
import { setLocalePref } from "../lib/i18n";
import { noWorkspaceData, type ContentNode } from "../lib/api";
import { getAppState, resetAppState } from "../lib/appStore";

bindAccountStorage("unit-test-account", "");

const FILE = "/api/media/0123456789abcdef0123456789abcdef.pdf";
const note = (id: string, title: string, markdown: string, parent_id: string | null = null) =>
  ({ id, title, markdown, slug: id, node_type: "content", source_type: "manual", parent_id }) as unknown as ContentNode;
const QUOTE = { exact: "the quoted sentence", prefix: "before", suffix: "after" };
const PAPER = { title: "Paper", url: FILE, feed: "", page: 3 };

let online = true;
const sent = () => apiMock.mock.calls.filter((c) => c[1]?.method && c[1].method !== "GET")
  .map((c) => ({ method: c[1].method as string, path: c[0] as string, body: JSON.parse(String(c[1].body)) }));
const queued = () => vi.mocked(addPendingWrite).mock.calls.map((c) => ({ method: c[0], path: c[1], body: JSON.parse(String(c[2])) }));
const bodyOf = (id: string) => getAppState().data.nodes.find((n) => n.id === id)?.markdown ?? "";
const setNodes = (nodes: ContentNode[]) => act(() => resetAppState({ data: { ...noWorkspaceData, nodes }, online }));

beforeEach(() => {
  localStorage.clear();
  online = true;
  showContentTab.mockClear();
  vi.mocked(addPendingWrite).mockClear();
  resetAppState({ data: { ...noWorkspaceData, nodes: [note("pdf-note", "Paper", "My own words.\n")] }, online: true });
  apiMock.mockReset();
  apiMock.mockImplementation(async (path: string, init?: RequestInit) => {
    if (init?.method && init.method !== "GET") {
      if (!online) throw new TypeError("Failed to fetch");
      const body = JSON.parse(String(init.body ?? "{}"));
      if (path.endsWith("/block-to-child")) return { note: { markdown: "moved" }, child_id: "child", event_id: "e1", rewritten: [], left: [] };
      if (path.startsWith("/api/nodes/")) {
        const id = path.split("/").pop()!;
        return { ...note(id, getAppState().data.nodes.find((n) => n.id === id)?.title ?? "x", body.markdown ?? ""), ...body };
      }
      return {};
    }
    return {};
  });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe("「劃線」 on a PDF page of a note", () => {
  it("appends the passage as an excerpt naming the file and the page, and shows the hidden 「內容」 without asking", async () => {
    const { result } = renderHook(() => usePdfMarks("pdf-note", false));
    act(() => result.current.highlight(FILE, 3, QUOTE));
    await waitFor(() => expect(sent()).toHaveLength(1));
    const [patch] = sent();
    expect(patch).toMatchObject({ method: "PATCH", path: "/api/nodes/pdf-note" });
    expect(patch!.body.base_markdown).toBe("My own words.\n");
    expect(patch!.body.markdown).toBe(`My own words.\n\n${excerptBlock(QUOTE, PAPER)}\n`);
    expect(patch!.body.markdown).toContain(`${FILE}#page=3:~:text=before-,the%20quoted%20sentence,-after`);
    await waitFor(() => expect(showContentTab).toHaveBeenCalledWith("pdf-note"));
  });

  it("stores the page number, not the words of the language the app is in", async () => {
    setLocalePref("zh-TW");
    try {
      const { result } = renderHook(() => usePdfMarks("pdf-note", false));
      act(() => result.current.highlight(FILE, 3, QUOTE));
      await waitFor(() => expect(sent()).toHaveLength(1));
      expect(sent()[0]!.body.markdown).toContain(" · p. 3\n");
    } finally { setLocalePref("en"); }
  });

  it("offline, the highlight is queued with its base and the note shows it at once", async () => {
    online = false;
    act(() => resetAppState({ data: getAppState().data, online: false }));
    const { result } = renderHook(() => usePdfMarks("pdf-note", false));
    act(() => result.current.highlight(FILE, 3, QUOTE));
    await waitFor(() => expect(queued().some((w) => w.path === "/api/nodes/pdf-note")).toBe(true));
    const write = queued().find((w) => w.path === "/api/nodes/pdf-note")!;
    expect(write.body.base_markdown).toBe("My own words.\n");
    expect(bodyOf("pdf-note")).toContain("> the quoted sentence");
  });

  it("a read-only member writes nothing and is offered no 「移除」 or 「→ 卡片」", async () => {
    setNodes([note("pdf-note", "Paper", `${excerptBlock(QUOTE, PAPER)}\n`)]);
    const { result } = renderHook(() => usePdfMarks("pdf-note", true));
    act(() => result.current.highlight(FILE, 3, QUOTE));
    act(() => result.current.addRegion("![[Paper|ink=r1:3@1,2,300,200]]"));
    await new Promise((r) => setTimeout(r, 30));
    expect(sent()).toEqual([]);
    const [mark] = result.current.marksOf(FILE, 3);
    expect(mark).toMatchObject({ quote: QUOTE });
    expect(mark!.remove).toBeUndefined();
    expect(mark!.toCard).toBeUndefined();
  });
});

describe("the page's marks", () => {
  it("are the note's excerpts of that file and page, and those of its child notes (a highlight made a card)", () => {
    const own = excerptBlock(QUOTE, PAPER);
    const other = excerptBlock({ exact: "another page" }, { ...PAPER, page: 4 });
    const card = excerptBlock({ exact: "now a card" }, PAPER);
    const web = excerptBlock({ exact: "a web page" }, { title: "Web", url: "https://x.test/a", feed: "" });
    setNodes([note("pdf-note", "Paper", `${own}\n\n${other}\n\n${web}\n\n![[Now a card]]\n`), note("child", "Now a card", `${card}\n`, "pdf-note"), note("elsewhere", "E", `${card}\n`)]);
    const { result } = renderHook(() => usePdfMarks("pdf-note", false));
    const marks = result.current.marksOf(FILE, 3);
    expect(marks.map((m) => m.quote.exact)).toEqual(["the quoted sentence", "now a card"]);
    // Still in the note: it can become a card. Already a card: it can only be removed.
    expect(marks[0]!.toCard).toBeTypeOf("function");
    expect(marks[1]!.toCard).toBeUndefined();
    expect(marks[1]!.remove).toBeTypeOf("function");
    expect(result.current.marksOf(FILE, 4).map((m) => m.quote.exact)).toEqual(["another page"]);
  });

  it("「→ 卡片」 moves that block into a child note (the server's one operation), by its place in the saved text", async () => {
    const block = excerptBlock(QUOTE, PAPER);
    const markdown = `Intro.\n\n${block}\n`;
    setNodes([note("pdf-note", "Paper", markdown)]);
    const { result } = renderHook(() => usePdfMarks("pdf-note", false));
    act(() => result.current.marksOf(FILE, 3)[0]!.toCard!());
    await waitFor(() => expect(sent().some((s) => s.path.endsWith("/block-to-child"))).toBe(true));
    const move = sent().find((s) => s.path.endsWith("/block-to-child"))!;
    expect(move.path).toBe("/api/nodes/pdf-note/block-to-child");
    expect(move.body.selection).toEqual({ from: markdown.indexOf("> the quoted"), to: markdown.indexOf("> the quoted") + block.length, text: block });
  });

  it("「移除」 takes exactly that excerpt out, keeping the rest; its undo puts it back", async () => {
    const block = excerptBlock(QUOTE, PAPER);
    setNodes([note("pdf-note", "Paper", `Intro.\n\n${block}\n\nMy thought after it.\n`)]);
    const { result } = renderHook(() => usePdfMarks("pdf-note", false));
    act(() => result.current.marksOf(FILE, 3)[0]!.remove!());
    await waitFor(() => expect(sent()).toHaveLength(1));
    expect(sent()[0]!.body.markdown).toBe("Intro.\n\nMy thought after it.\n");
    expect(excerptBlockSpans(bodyOf("pdf-note"))).toEqual([]);
    // The undo is the toast's action.
    const toast = getAppState().toasts?.at?.(-1) as { action?: { onClick: () => void } } | undefined;
    act(() => toast?.action?.onClick());
    await waitFor(() => expect(sent()).toHaveLength(2));
    expect(sent()[1]!.body.markdown).toBe(`Intro.\n\n${block}\n\nMy thought after it.\n`);
  });

  it("a quoted area of a page is appended to the note's text the same way", async () => {
    const { result } = renderHook(() => usePdfMarks("pdf-note", false));
    act(() => result.current.addRegion("![[Paper|ink=r1:3@10,20,300,200]]"));
    await waitFor(() => expect(sent()).toHaveLength(1));
    expect(sent()[0]!.body.markdown).toBe("My own words.\n\n![[Paper|ink=r1:3@10,20,300,200]]\n");
    await waitFor(() => expect(showContentTab).toHaveBeenCalledWith("pdf-note"));
  });
});
