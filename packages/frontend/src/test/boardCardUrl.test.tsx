// The address of a note's whiteboard while a card on it is picked or the empty board is clicked:
// the card is not a page of its own, so the address keeps the note the board belongs to.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";
import { useState } from "react";
import { useWorkspaceFocus } from "../hooks/useWorkspaceFocus";
import { readLocation, useUrlSync } from "../hooks/useUrlLocation";
import type { NodeLens } from "../lib/nodeLens";
import { noWorkspaceData, type Canvas, type ContentNode } from "../lib/api";
import { bindAccountStorage } from "../lib/accountStorage";
import { resetAppState, setSelectedId } from "../lib/appStore";
import { resetOwnerViews } from "../lib/ownerViews";

vi.mock("../lib/localDb", async (original) => ({ ...await original<typeof import("../lib/localDb")>(), getPendingWrites: vi.fn(async () => []) }));
vi.mock("../lib/api", async (original) => ({ ...await original<typeof import("../lib/api")>(), api: vi.fn(async () => ({ views: [] })) }));

const node = (id: string, extra: Partial<ContentNode> = {}) => ({ id, title: id, node_type: "content", parent_id: null, hidden: false, markdown: "", ...extra }) as ContentNode;
const board: Canvas = { id: "w9", title: "w9", created_at: "", updated_at: "", data: { nodes: [{ nodeId: "w9", x: 0, y: 0 }, { nodeId: "card", x: 100, y: 0 }] } } as unknown as Canvas;

const selectCanvas = vi.fn(async () => {});

function useScreen() {
  const initial = readLocation({ view: "notes", nodeId: null, lens: "editor" });
  const [mode, setMode] = useState<"notes">("notes");
  const [notesView, setNotesView] = useState<NodeLens>(initial.lens);
  const [viewTab, setViewTab] = useState<string | null>(initial.viewTab ?? null);
  const ui = { mode, setMode: vi.fn(), notesView, setNotesView, viewTab, setViewTab, setOverviewMobileTab: vi.fn() };
  const focus = useWorkspaceFocus({
    ui: ui as never, initialLocation: initial,
    boards: { selectCanvas: selectCanvas as never, createCanvas: vi.fn() as never },
    canvasImported: true, setCanvasNavStack: vi.fn(), confirm: async () => false,
  });
  useUrlSync(mode, focus.pageId, notesView, setMode as never, (id) => setSelectedId(id), setNotesView, viewTab, setViewTab, focus.followBrowserStep, null, false);
  return { ...focus, notesView };
}

describe("a note's whiteboard address", () => {
  beforeEach(() => {
    localStorage.clear();
    selectCanvas.mockClear();
    bindAccountStorage("board-card-url-test", "");
    resetOwnerViews();
    window.history.replaceState(null, "", "/?view=notes&node=w9&lens=canvas");
    resetAppState({ online: true, activeCanvas: board, data: { ...noWorkspaceData, nodes: [node("w9"), node("card"), node("other")], tags: [] } });
    setSelectedId("w9");
  });

  it("keeps the note when a card is picked", async () => {
    const { result } = renderHook(() => useScreen());
    act(() => result.current.selectInWorkspace("card"));
    await waitFor(() => expect(window.location.search).toContain("lens=canvas"));
    expect(new URLSearchParams(window.location.search).get("node")).toBe("w9");
  });

  // A card whose note has a whiteboard of its own is still only picked: the board on screen stays, and so does the address.
  it("keeps the board and the note when the picked card's note has a whiteboard of its own", async () => {
    const whiteboard = { id: "v1", layout: "canvas", name: "白板", pin_order: 0, layout_config: {} };
    resetAppState({ online: true, activeCanvas: board, data: { ...noWorkspaceData, nodes: [node("w9"), node("card", { collection_views: [whiteboard] } as never), node("other")], tags: [] } });
    setSelectedId("w9");
    const { result } = renderHook(() => useScreen());
    act(() => result.current.selectInWorkspace("card"));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(selectCanvas).not.toHaveBeenCalledWith("card");
    expect(new URLSearchParams(window.location.search).get("node")).toBe("w9");
  });

  it("keeps the note when the empty board is clicked", async () => {
    const { result } = renderHook(() => useScreen());
    act(() => result.current.selectInWorkspace("card"));
    act(() => result.current.selectInWorkspace(null));
    await waitFor(() => expect(window.location.search).toContain("lens=canvas"));
    expect(new URLSearchParams(window.location.search).get("node")).toBe("w9");
  });

  // The board is the note's whiteboard view (lens=canvas), not a board opened over the editor: removing the
  // picked card still selects the board, so a reload opens the board rather than the removed card's note.
  it("selects the board when the picked card is removed from the note's whiteboard view", async () => {
    const { result } = renderHook(() => useScreen());
    act(() => result.current.selectInWorkspace("card"));
    act(() => result.current.settleCardRemoval("w9", "card"));
    await waitFor(() => expect(result.current.selectedId).toBe("w9"));
    expect(new URLSearchParams(window.location.search).get("node")).toBe("w9");
  });

  it("adds no history entry for a card pick", async () => {
    const { result } = renderHook(() => useScreen());
    const before = window.history.length;
    act(() => result.current.selectInWorkspace("card"));
    act(() => result.current.selectInWorkspace(null));
    expect(window.history.length).toBe(before);
  });

  // Picking a card leaves the address alone, so it must not leave a "rewrite the next entry" behind either: a note
  // opened right after (the selection bar's Open, the sidebar) is a new entry Back can return from.
  it("a note opened right after a card pick is a new history entry", async () => {
    const { result } = renderHook(() => useScreen());
    const before = window.history.length;
    act(() => result.current.selectInWorkspace("card"));
    await new Promise((resolve) => setTimeout(resolve, 50));
    act(() => result.current.openNote("other"));
    await waitFor(() => expect(new URLSearchParams(window.location.search).get("node")).toBe("other"));
    expect(window.history.length).toBe(before + 1);
  });

  // The place a link was followed from is the page, as the address has it: the board, not the card picked on it.
  it("goes back to the board and forward again when a link was followed with a card picked", async () => {
    const { result } = renderHook(() => useScreen());
    act(() => result.current.selectInWorkspace("card"));
    act(() => result.current.followLink("other"));
    await waitFor(() => expect(new URLSearchParams(window.location.search).get("node")).toBe("other"));
    expect(result.current.canGoBack).toBe(true);
    act(() => result.current.goBack());
    await waitFor(() => expect(new URLSearchParams(window.location.search).get("node")).toBe("w9"));
    expect(result.current.notesView).toBe("canvas");
    expect(result.current.canGoBack).toBe(false);
    expect(result.current.canGoForward).toBe(true);
    act(() => result.current.goForward());
    await waitFor(() => expect(new URLSearchParams(window.location.search).get("node")).toBe("other"));
    expect(result.current.canGoBack).toBe(true);
    expect(result.current.canGoForward).toBe(false);
  });

  it("remembers the board when a link was followed with nothing picked on it", async () => {
    const { result } = renderHook(() => useScreen());
    act(() => result.current.selectInWorkspace(null));
    act(() => result.current.followLink("other"));
    await waitFor(() => expect(new URLSearchParams(window.location.search).get("node")).toBe("other"));
    act(() => result.current.goBack());
    await waitFor(() => expect(new URLSearchParams(window.location.search).get("node")).toBe("w9"));
    expect(result.current.notesView).toBe("canvas");
  });
});
