// @vitest-environment jsdom
import { showLanding } from "./helpers/splitLanding";
import { act, renderHook } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { noWorkspaceData, type ContentNode } from "../lib/api";
import { resetAppState } from "../lib/appStore";
import { applyUrlRight, getSplit, requestSplitOpen, setRight, splitDrag } from "../lib/splitViewStore";
import { notePress } from "../lib/splitView";
import { useSplitView } from "../hooks/useSplitView";
import { useWorkspacePanes } from "../hooks/useWorkspacePanes";
import { useNodeCreation } from "../hooks/useNodeCreation";
import type { Canvas } from "../lib/api";
import { setModuleAddress } from "../lib/moduleAddress";
import { dropStaleOverlayMarker, navigate, setGraphFocus, useGraphFocus, useUrlSync } from "../hooks/useUrlLocation";
import { clearPhoneLayout, setPhoneLayout } from "./phoneMedia";

const toasts = vi.hoisted(() => [] as string[]);
vi.mock("../lib/appStore", async (original) => ({ ...(await original<typeof import("../lib/appStore")>()), addToast: (message: string) => { toasts.push(message); } }));
const dayNotes = vi.hoisted(() => ({ openToday: vi.fn(async () => null as { node: { id: string } } | null) }));
vi.mock("../lib/data", async (original) => ({ ...(await original<typeof import("../lib/data")>()), dayNotes, useLeaveMissingNote: () => {} }));

const workspace = { ...noWorkspaceData.workspace, id: "ws" };
const node = (id: string, over: Partial<ContentNode> = {}): ContentNode =>
  ({ id, title: id, slug: id, markdown: "", node_type: "content", source_type: "manual", parent_id: null, updated_at: "2026-10-01T00:00:00Z", ...over }) as ContentNode;

const calls = { openNote: vi.fn(), selectTab: vi.fn() };
type Where = { mode: string; selectedId: string | null; notesView: string };
/** The workspace's real state for where the left is, so a change on one side shows on the other. */
function setup(initial: Partial<Where>) {
  return renderHook(() => {
    const [where, setWhere] = useState<Where>({ mode: "notes", selectedId: null, notesView: "editor", ...initial });
    const split = useSplitView({
      mode: where.mode, selectedId: where.selectedId, notesView: where.notesView, viewTab: null,
      setMode: (mode) => setWhere((w) => ({ ...w, mode })),
      openModuleScreen: (mode) => setWhere((w) => ({ ...w, mode })),
      openNote: (id) => { calls.openNote(id); setWhere({ mode: "notes", selectedId: id, notesView: "editor" }); },
      selectTab: (key) => { calls.selectTab(key); setWhere((w) => ({ ...w, notesView: key === "canvas" ? "canvas" : "editor" })); },
    });
    return { ...split, where, setWhere };
  });
}

beforeEach(() => {
  resetAppState({ data: { ...noWorkspaceData, workspace, nodes: [node("a"), node("b", { updated_at: "2026-10-30T00:00:00Z" }), node("c", { updated_at: "2026-10-20T00:00:00Z" })] }, online: true });
  Object.values(calls).forEach((fn) => fn.mockClear());
  toasts.length = 0;
  dayNotes.openToday.mockClear();
});
afterEach(() => { act(() => { setRight(null); applyUrlRight(null); splitDrag.cancel(); }); });

describe("useSplitView", () => {
  it("exchanges both trails and the active side, including its forward branch", () => {
    const { result } = setup({ selectedId: "a" });
    const p = () => result.current;
    act(() => { p().openRight({ kind: "page", mode: "tasks" }); });
    act(() => p().openActiveNote("b"));
    const right = document.createElement("aside");
    right.dataset.splitSide = "right";
    act(() => p().capture({ target: right }));
    const list = document.createElement("div");
    list.className = "obsidian-sidebar";
    list.dataset.splitSide = "left";
    act(() => p().capture({ target: list }));
    act(() => p().openActiveNote("c"));
    expect(p().where.selectedId).toBe("b");
    act(() => p().history.goBack());
    expect(p().activeRight).toEqual({ kind: "page", mode: "tasks" });
    act(() => p().swap());
    expect(p().swapped).toBe(true);
    expect(p().active).toBe("right");
    act(() => p().history.goForward());
    expect(p().activeRight).toMatchObject({ id: "c" });
    act(() => p().activate("left"));
    act(() => p().history.goBack());
    expect(p().where.selectedId).toBe("a");
    expect(p().split.right).toMatchObject({ id: "c" });
    // Back past the start of the workspace pane's trail closes the second pane; the workspace keeps its note.
    act(() => p().history.goBack());
    expect(p().split.right).toBeNull();
    expect(p().where.selectedId).toBe("a");
  });

  it("opens Tasks in the active pane after swapping and returns to its note", () => {
    const { result } = setup({ selectedId: "a" });
    const second = { kind: "note", id: "b", tab: "content" } as const;
    act(() => { result.current.openRight(second); });
    act(() => result.current.activate("right"));
    act(() => result.current.swap());
    expect(result.current.swapped).toBe(true);
    act(() => result.current.openActivePage("tasks"));
    expect(result.current.activeRight).toEqual({ kind: "page", mode: "tasks" });
    expect(result.current.where).toMatchObject({ mode: "notes", selectedId: "a" });
    act(() => result.current.history.goBack());
    expect(result.current.activeRight).toEqual(second);
  });

  it("browser Back and Forward follow the active pane even when the last move was on the other side", async () => {
    window.history.replaceState(null, "", "?view=notes&node=a");
    const { result } = renderHook(() => {
      const [id, select] = useState<string | null>("a");
      const noop = () => {};
      const panes = useSplitView({ mode: "notes", selectedId: id, notesView: "editor", viewTab: null,
        openNote: select, selectTab: noop, setMode: noop, openModuleScreen: noop });
      useUrlSync("notes", id, "editor", noop, select, noop, null, noop, undefined, panes.split.right, false, panes.paneStep);
      return panes;
    });
    const p = () => result.current;
    const traverse = async (go: () => void) => act(async () => {
      const popped = new Promise<void>((resolve) => window.addEventListener("popstate", () => resolve(), { once: true }));
      go();
      await popped;
    });
    act(() => { p().openRight({ kind: "note", id: "b", tab: "content" }); });
    act(() => p().activate("right"));
    act(() => p().openActiveNote("c"));
    act(() => p().activate("left"));
    act(() => p().openActiveNote("b"));
    act(() => p().activate("right"));
    await traverse(() => window.history.back());
    expect(p().left).toMatchObject({ id: "b" });
    expect(p().activeRight).toMatchObject({ id: "b" });
    expect(new URLSearchParams(location.search).get("node")).toBe("b");
    await traverse(p().history.goForward);
    expect(p().activeRight).toMatchObject({ id: "c" });
    act(() => p().activate("left"));
    await traverse(p().history.goBack);
    expect(p().left).toMatchObject({ id: "a" });
    expect(p().split.right).toMatchObject({ id: "c" });

    // The other side navigates after a detail opened here. Its address
    // must survive even though closing the detail changes neither page.
    const detail = vi.fn(() => true);
    p().placeA!.stepDetail = detail;
    act(() => { p().openRight({ kind: "note", id: "b", tab: "content" }); });
    const shown = location.search;
    await traverse(p().history.goBack);
    expect(detail).toHaveBeenCalledWith("back");
    expect(p().split.right).toMatchObject({ id: "b" });
    expect(location.search).toBe(shown);
  });

  it("opening the right pane before width is measured still pushes a history entry so Back closes it", async () => {
    window.history.replaceState({ ondenDepth: 0 }, "", "?view=notes&node=a");
    const pushSpy = vi.spyOn(window.history, "pushState");
    const { result } = renderHook(() => {
      const [id, select] = useState<string | null>("a");
      const noop = () => {};
      const panes = useSplitView({ mode: "notes", selectedId: id, notesView: "editor", viewTab: null,
        openNote: select, selectTab: noop, setMode: noop, openModuleScreen: noop });
      const wsPanes = useWorkspacePanes("notes", { split: panes.split.right ? { width: 0, ratio: panes.split.ratio } : undefined });
      useUrlSync("notes", id, "editor", noop, select, noop, null, noop, undefined, panes.split.right, false, panes.paneStep);
      return { panes, fit: wsPanes.fit };
    });
    act(() => { result.current.panes.openRight({ kind: "page", mode: "tasks" }); });
    expect(result.current.fit).toBeNull();
    expect(pushSpy).toHaveBeenCalledTimes(1);
    expect((window.history.state as { ondenDepth?: number } | null)?.ondenDepth).toBe(1);
    const popped = new Promise<void>((resolve) => window.addEventListener("popstate", () => resolve(), { once: true }));
    await act(async () => {
      window.history.back();
      await popped;
    });
    expect(result.current.panes.split.right).toBeNull();
    pushSpy.mockRestore();
  });

  it("after reload with a stale overlay marker cleared on mount, the first Back still steps the active pane", async () => {
    window.history.replaceState({ ondenDepth: 0 }, "", "?view=notes&node=a&right=note:b:content");
    window.history.pushState({ ondenDepth: 1, ondenOverlay: true, ondenOverlays: ["ondenSheet"], ondenSheet: 2 }, "", "?view=notes&node=a&right=note:c:content");
    applyUrlRight({ kind: "note", id: "c", tab: "content" });
    const { result } = renderHook(() => {
      const [id, select] = useState<string | null>("a");
      const noop = () => {};
      const panes = useSplitView({ mode: "notes", selectedId: id, notesView: "editor", viewTab: null,
        openNote: select, selectTab: noop, setMode: noop, openModuleScreen: noop });
      useUrlSync("notes", id, "editor", noop, select, noop, null, noop, undefined, panes.split.right, false, panes.paneStep);
      return panes;
    });
    // Simulate an unmounted overlay cleaning its stale marker after reload (useHistoryEntry / usePhoneInfoScreen).
    act(() => { dropStaleOverlayMarker("ondenSheet"); });
    act(() => { result.current.activate("right"); });
    const popped = new Promise<void>((resolve) => window.addEventListener("popstate", () => resolve(), { once: true }));
    await act(async () => {
      window.history.back();
      await popped;
    });
    // Active right pane had no back entries left on this fresh load, so panePop closes the right pane instead of skipping.
    expect(result.current.split.right).toBeNull();
  });

  it("closing the right pane pops its right-only history entries so one Back leaves the current note", async () => {
    const flush = () => new Promise((r) => setTimeout(r, 30));
    window.history.replaceState({ ondenDepth: 0 }, "", "?view=notes&node=a");
    const { result } = renderHook(() => {
      const [id, select] = useState<string | null>("a");
      const [lens, setLens] = useState<"editor" | "canvas">("editor");
      const noop = () => {};
      const panes = useSplitView({ mode: "notes", selectedId: id, notesView: lens, viewTab: null,
        openNote: select, selectTab: (k) => setLens(k === "canvas" ? "canvas" : "editor"), setMode: noop, openModuleScreen: noop });
      useUrlSync("notes", id, lens, noop, select, (l) => setLens(l === "canvas" ? "canvas" : "editor"), null, noop, undefined, panes.split.right, false, panes.paneStep);
      return { panes, id, lens, select, setLens };
    });
    // Navigate a -> b (depth 1), open right c (depth 2), then close right: should return to depth 1 so one Back goes to a.
    act(() => { result.current.select("b"); });
    expect((window.history.state as { ondenDepth?: number } | null)?.ondenDepth).toBe(1);
    act(() => { result.current.panes.openRight({ kind: "note", id: "c", tab: "content" }); });
    expect((window.history.state as { ondenDepth?: number } | null)?.ondenDepth).toBe(2);
    act(() => result.current.panes.activate("right"));
    act(() => { result.current.panes.closeActive(); });
    await act(async () => { await flush(); });
    expect(window.location.search).toBe("?view=notes&node=b&lens=editor");
    expect((window.history.state as { ondenDepth?: number } | null)?.ondenDepth).toBe(1);
    const popped = new Promise<void>((resolve) => window.addEventListener("popstate", () => resolve(), { once: true }));
    await act(async () => { window.history.back(); await popped; });
    expect(result.current.id).toBe("a");
    expect(window.location.search).toBe("?view=notes&node=a&lens=editor");
  });

  it("closing the right pane after multiple right-pane moves pops all of them and preserves a left tab change", async () => {
    const flush = () => new Promise((r) => setTimeout(r, 30));
    window.history.replaceState({ ondenDepth: 0 }, "", "?view=notes&node=a");
    const { result } = renderHook(() => {
      const [id, select] = useState<string | null>("a");
      const [lens, setLens] = useState<"editor" | "canvas">("editor");
      const noop = () => {};
      const panes = useSplitView({ mode: "notes", selectedId: id, notesView: lens, viewTab: null,
        openNote: select, selectTab: (k) => setLens(k === "canvas" ? "canvas" : "editor"), setMode: noop, openModuleScreen: noop });
      useUrlSync("notes", id, lens, noop, select, (l) => setLens(l === "canvas" ? "canvas" : "editor"), null, noop, undefined, panes.split.right, false, panes.paneStep);
      return { panes, id, lens, setLens };
    });
    act(() => { result.current.panes.openRight({ kind: "note", id: "b", tab: "content" }); });
    act(() => { result.current.panes.openRight({ kind: "note", id: "c", tab: "content" }); });
    act(() => { result.current.setLens("canvas"); });
    expect((window.history.state as { ondenDepth?: number } | null)?.ondenDepth).toBe(2);
    act(() => result.current.panes.activate("right"));
    act(() => { result.current.panes.closeActive(); });
    await act(async () => { await flush(); });
    expect((window.history.state as { ondenDepth?: number } | null)?.ondenDepth).toBe(0);
    expect(window.location.search).toBe("?view=notes&node=a&lens=canvas");
    expect(result.current.lens).toBe("canvas");
  });

  it("closing the right pane replaces in place when entered via URL or after the left pane moved", async () => {
    const flush = () => new Promise((r) => setTimeout(r, 30));
    // Case 1: entered directly with ?right= (depth 0) -> must replace, never call history.go.
    window.history.replaceState({ ondenDepth: 0 }, "", "?view=notes&node=a&lens=editor&right=note:b:content");
    applyUrlRight({ kind: "note", id: "b", tab: "content" });
    const goSpy = vi.spyOn(window.history, "go");
    const { result, unmount } = renderHook(() => {
      const [id, select] = useState<string | null>("a");
      const noop = () => {};
      const panes = useSplitView({ mode: "notes", selectedId: id, notesView: "editor", viewTab: null,
        openNote: select, selectTab: noop, setMode: noop, openModuleScreen: noop });
      useUrlSync("notes", id, "editor", noop, select, noop, null, noop, undefined, panes.split.right, false, panes.paneStep);
      return { panes, id, select };
    });
    act(() => result.current.panes.activate("right"));
    act(() => { result.current.panes.closeActive(); });
    await act(async () => { await flush(); });
    expect(goSpy).not.toHaveBeenCalled();
    expect(window.location.search).toBe("?view=notes&node=a&lens=editor");
    expect((window.history.state as { ondenDepth?: number } | null)?.ondenDepth).toBe(0);
    unmount();

    // Case 2: open right -> move left a -> c -> close right: must stay on c (replace), never jump back to a.
    window.history.replaceState({ ondenDepth: 0 }, "", "?view=notes&node=a&lens=editor");
    const h2 = renderHook(() => {
      const [id, select] = useState<string | null>("a");
      const noop = () => {};
      const panes = useSplitView({ mode: "notes", selectedId: id, notesView: "editor", viewTab: null,
        openNote: select, selectTab: noop, setMode: noop, openModuleScreen: noop });
      useUrlSync("notes", id, "editor", noop, select, noop, null, noop, undefined, panes.split.right, false, panes.paneStep);
      return { panes, id, select };
    });
    act(() => { h2.result.current.panes.openRight({ kind: "note", id: "b", tab: "content" }); });
    act(() => { h2.result.current.select("c"); });
    expect((window.history.state as { ondenDepth?: number } | null)?.ondenDepth).toBe(2);
    act(() => h2.result.current.panes.activate("right"));
    act(() => { h2.result.current.panes.closeActive(); });
    await act(async () => { await flush(); });
    expect(goSpy).not.toHaveBeenCalled();
    expect(h2.result.current.id).toBe("c");
    expect(window.location.search).toBe("?view=notes&node=c&lens=editor");
    expect((window.history.state as { ondenDepth?: number } | null)?.ondenDepth).toBe(2);
    goSpy.mockRestore();
  });

  it("closing the right pane after the left note was replaced in place keeps the entry beneath intact", async () => {
    const flush = () => new Promise((r) => setTimeout(r, 30));
    window.history.replaceState({ ondenDepth: 0 }, "", "?view=notes&node=a&lens=editor");
    const goSpy = vi.spyOn(window.history, "go");
    const { result } = renderHook(() => {
      const [id, select] = useState<string | null>("a");
      const noop = () => {};
      const panes = useSplitView({ mode: "notes", selectedId: id, notesView: "editor", viewTab: null,
        openNote: select, selectTab: noop, setMode: noop, openModuleScreen: noop });
      useUrlSync("notes", id, "editor", noop, select, noop, null, noop, undefined, panes.split.right, false, panes.paneStep);
      return { panes, id, select };
    });
    act(() => { result.current.panes.openRight({ kind: "note", id: "b", tab: "content" }); });
    expect((window.history.state as { ondenDepth?: number } | null)?.ondenDepth).toBe(1);
    // The left note moves by replacing the entry (no push runs), so the right-only count must still restart.
    act(() => { navigate(() => result.current.select("c"), { history: "replace" }); });
    expect(result.current.id).toBe("c");
    expect((window.history.state as { ondenDepth?: number } | null)?.ondenDepth).toBe(1);
    act(() => result.current.panes.activate("right"));
    act(() => { result.current.panes.closeActive(); });
    await act(async () => { await flush(); });
    expect(goSpy).not.toHaveBeenCalled();
    expect((window.history.state as { ondenDepth?: number } | null)?.ondenDepth).toBe(1);
    expect(window.location.search).toBe("?view=notes&node=c&lens=editor");
    const popped = new Promise<void>((resolve) => window.addEventListener("popstate", () => resolve(), { once: true }));
    await act(async () => { window.history.back(); await popped; });
    expect(result.current.id).toBe("a");
    expect(window.location.search).toBe("?view=notes&node=a&lens=editor");
    goSpy.mockRestore();
  });

  it("opens the graph on the active note and restores its selection on Back", () => {
    const { result } = setup({ selectedId: "a" });
    act(() => { result.current.openRight({ kind: "note", id: "b", tab: "content" }); });
    act(() => result.current.activate("right"));
    act(() => result.current.openActivePage("graph"));
    const graph = { kind: "page", mode: "graph", nodeId: "b" };
    expect(result.current.activeRight).toEqual(graph);
    act(() => result.current.swap());
    act(() => result.current.openActiveNote("c"));
    act(() => result.current.history.goBack());
    expect(result.current.activeRight).toEqual(graph);
    expect(result.current.left).toMatchObject({ id: "a" });
  });
  it("each visit keeps its own reading place: Back and Forward return the same one, the other pane's is untouched", () => {
    const { result } = setup({ selectedId: "a" });
    const p = () => result.current;
    act(() => { p().openRight({ kind: "note", id: "b", tab: "content" }); });
    const placeA = p().placeA;
    const placeOfB = p().placeB;
    placeOfB.scroll = { view: "edit", y: 300 };
    act(() => p().activate("right"));
    act(() => p().openActiveNote("c"));
    const placeOfC = p().placeB;
    expect(placeOfC).not.toBe(placeOfB);
    expect(placeOfC.scroll).toBeUndefined();
    act(() => p().history.goBack());
    expect(p().split.right).toMatchObject({ id: "b" });
    expect(p().placeB).toBe(placeOfB);
    expect(p().placeB.scroll).toEqual({ view: "edit", y: 300 });
    act(() => p().history.goForward());
    expect(p().split.right).toMatchObject({ id: "c" });
    expect(p().placeB).toBe(placeOfC);
    // The workspace pane did not move: its place is the one it had.
    expect(p().placeA).toBe(placeA);
    // A swap only reverses the order: each pane keeps its own place.
    act(() => p().swap());
    expect(p().placeA).toBe(placeA);
    expect(p().placeB).toBe(placeOfC);
  });

  it("swaps the graph centre and review group along with their pages", () => {
    const view = setup({ mode: "graph" });
    setGraphFocus("a");
    act(() => setRight({ kind: "page", mode: "review", moduleAddress: "tag.x" }));
    act(() => view.result.current.swap());
    expect(view.result.current.swapped).toBe(true);
    expect(getSplit().right).toMatchObject({ moduleAddress: "tag.x" });
    act(() => view.result.current.swap());
    expect(renderHook(() => useGraphFocus()).result.current).toBe("a");
    expect(getSplit().right).toEqual({ kind: "page", mode: "review", moduleAddress: "tag.x" });
    act(() => view.result.current.activate("right"));
    act(() => view.result.current.openActiveNote("b"));
    act(() => view.result.current.swap());
    act(() => view.result.current.history.goBack());
    expect(view.result.current.activeRight).toEqual({ kind: "page", mode: "review", moduleAddress: "tag.x" });
    expect(view.result.current.left).toEqual({ kind: "page", mode: "graph", focusId: "a" });
    setGraphFocus(null);
    setModuleAddress(null);
  });
  it("opens a destination on the right, and a menu request does the same", () => {
    const view = setup({ selectedId: "a" });
    act(() => { view.result.current.openRight({ kind: "page", mode: "tasks" }); });
    expect(getSplit().right).toEqual({ kind: "page", mode: "tasks" });
    act(() => requestSplitOpen({ kind: "note", id: "c", tab: "content" }, "right"));
    expect(getSplit().right).toEqual({ kind: "note", id: "c", tab: "content" });
  });

  it("allows matching views without dropping the right trail", () => {
    const view = setup({ selectedId: "a", notesView: "canvas" });
    act(() => { view.result.current.openRight({ kind: "note", id: "c", tab: "content" }); });
    act(() => { expect(view.result.current.openRight({ kind: "note", id: "a", tab: "canvas" })).toBe(true); });
    act(() => view.result.current.activate("right"));
    act(() => view.result.current.history.goBack());
    expect(getSplit().right).toEqual({ kind: "note", id: "c", tab: "content" });
    expect(toasts).toHaveLength(0);
    // The same note's text is another view: allowed.
    act(() => { expect(view.result.current.openRight({ kind: "note", id: "a", tab: "content" })).toBe(true); });
  });

  it("a note's text on both sides is 並排 (the editor left, rendered right): allowed", () => {
    const view = setup({ selectedId: "a" });
    act(() => { expect(view.result.current.openRight({ kind: "note", id: "a", tab: "content" })).toBe(true); });
    expect(getSplit().right).toEqual({ kind: "note", id: "a", tab: "content" });
    expect(toasts).toHaveLength(0);
  });

  it("allows one page on both sides", () => {
    const view = setup({ mode: "tasks" });
    act(() => { expect(view.result.current.openRight({ kind: "page", mode: "tasks" })).toBe(true); });
    expect(getSplit().right).toEqual(view.result.current.left);
  });

  it("the shortcut with nothing on the right opens the note last written, not the one on the left", async () => {
    const view = setup({ selectedId: "b" });
    await act(async () => { await view.result.current.toggleCurrent(); });
    expect(getSplit().right).toEqual({ kind: "note", id: "c", tab: "content" });
  });

  it("from a function page the right is the note last written", async () => {
    const view = setup({ mode: "rss", selectedId: "a" });
    await act(async () => { await view.result.current.toggleCurrent(); });
    expect(getSplit().right).toEqual({ kind: "note", id: "b", tab: "content" });
  });

  it("with no note to show it is today's day note", async () => {
    resetAppState({ data: { ...noWorkspaceData, workspace, nodes: [] }, online: true });
    dayNotes.openToday.mockResolvedValueOnce({ node: { id: "today" } });
    const view = setup({ mode: "rss" });
    await act(async () => { await view.result.current.toggleCurrent(); });
    expect(getSplit().right).toEqual({ kind: "note", id: "today", tab: "content" });
    expect(dayNotes.openToday).toHaveBeenCalledWith({ create: false });
  });

  it("the shortcut on a whiteboard tab moves it right and leaves the text on the left", async () => {
    const view = setup({ selectedId: "a", notesView: "canvas" });
    await act(async () => { await view.result.current.toggleCurrent(); });
    expect(getSplit().right).toEqual({ kind: "note", id: "a", tab: "canvas" });
    expect(calls.selectTab).toHaveBeenCalledWith("content");
    expect(view.result.current.where.notesView).toBe("editor");
  });

  it("the installed shortcut reads the current pair on every press", async () => {
    const view = setup({ selectedId: "b" });
    const press = view.result.current.toggleCurrent;
    await act(async () => { await press(); });
    expect(getSplit().right).toEqual({ kind: "note", id: "c", tab: "content" });
    await act(async () => { await press(); });
    expect(getSplit().right).toBeNull();
  });

  it("the shortcut with a right side open closes it", async () => {
    const view = setup({ selectedId: "a" });
    act(() => { view.result.current.openRight({ kind: "note", id: "c", tab: "content" }); });
    await act(async () => { await view.result.current.toggleCurrent(); });
    expect(getSplit().right).toBeNull();
  });

  it("swapping puts the right on the left and the left on the right", () => {
    const view = setup({ selectedId: "a" });
    act(() => { view.result.current.openRight({ kind: "page", mode: "tasks" }); });
    act(() => view.result.current.swap());
    expect(view.result.current.swapped).toBe(true);
    expect(view.result.current.where.selectedId).toBe("a");
    expect(getSplit().right).toEqual({ kind: "page", mode: "tasks" });
  });

  const second = { kind: "note", id: "c", tab: "content" } as const;
  it.each([
    { active: "left", swaps: 0 }, { active: "right", swaps: 0 },
    { active: "left", swaps: 1 }, { active: "right", swaps: 1 }, { active: "left", swaps: 2 },
  ] as const)("✕ closes the page in use ($active host, swapped $swaps times) and keeps the other", ({ active, swaps }) => {
    const view = setup({ selectedId: "a" });
    const p = () => view.result.current;
    act(() => { p().openRight(second); });
    for (let i = 0; i < swaps; i++) act(() => p().swap());
    act(() => p().activate(active));
    expect(p().activePage).toMatchObject({ id: active === "left" ? "a" : "c" });
    act(() => p().closeActive());
    expect(getSplit().right).toBeNull();
    expect(p().swapped).toBe(false);
    expect(p().where.selectedId).toBe(active === "left" ? "c" : "a");
  });

  it("✕ on the workspace's page brings the other one over with its trail and reading place", () => {
    const view = setup({ selectedId: "a" });
    const p = () => view.result.current;
    act(() => { p().openRight({ kind: "note", id: "b", tab: "content" }); });
    act(() => p().activate("right"));
    act(() => p().openActiveNote("c"));
    const place = p().placeB;
    place.scroll = { view: "edit", y: 320 };
    act(() => p().activate("left"));
    act(() => p().closeActive());
    expect(p().left).toEqual(second);
    expect(p().placeA).toBe(place);
    expect(p().history.canGoForward).toBe(false);
    act(() => p().history.goBack());
    expect(p().where.selectedId).toBe("b");
    expect(p().split.right).toBeNull();
    act(() => p().history.goForward());
    expect(p().where.selectedId).toBe("c");
  });

  it("✕ on a note beside 任務 leaves 任務 as the page, and the other way round", () => {
    const view = setup({ selectedId: "a" });
    const p = () => view.result.current;
    act(() => { p().openRight({ kind: "page", mode: "tasks" }); });
    act(() => p().closeActive());
    expect(p().where.mode).toBe("tasks");
    act(() => { p().openRight({ kind: "note", id: "b", tab: "content" }); });
    act(() => p().activate("right"));
    act(() => p().closeActive());
    expect(p().where.mode).toBe("tasks");
    expect(getSplit().right).toBeNull();
  });

  it("✕ with the same note twice keeps the second page's place", () => {
    const view = setup({ selectedId: "a" });
    const p = () => view.result.current;
    act(() => { p().openRight({ kind: "note", id: "a", tab: "content" }); });
    const place = p().placeB;
    act(() => p().closeActive());
    expect(p().where.selectedId).toBe("a");
    expect(getSplit().right).toBeNull();
    expect(p().placeA).toBe(place);
    expect(p().placeKey).toBe(1);
  });

  it("Back past the pane trail while swapped shows the entry's base on the screen's left", async () => {
    window.history.replaceState(null, "", "?view=notes&node=a");
    const { result } = renderHook(() => {
      const [id, select] = useState<string | null>("a");
      const noop = () => {};
      const panes = useSplitView({ mode: "notes", selectedId: id, notesView: "editor", viewTab: null,
        openNote: select, selectTab: noop, setMode: noop, openModuleScreen: noop });
      // No pane trail takes the step: the address is applied as a whole.
      useUrlSync("notes", id, "editor", noop, select, noop, null, noop, undefined, panes.split.right, false, undefined, panes.swapped);
      return panes;
    });
    const p = () => result.current;
    act(() => { p().openRight({ kind: "note", id: "b", tab: "content" }); });
    act(() => p().openActiveNote("c"));
    act(() => p().swap());
    expect(p().swapped).toBe(true);
    // The address follows the screen: the second pane's note is the base.
    expect(new URLSearchParams(location.search).get("node")).toBe("b");
    await act(async () => {
      const popped = new Promise<void>((resolve) => window.addEventListener("popstate", () => resolve(), { once: true }));
      window.history.back();
      await popped;
    });
    // The entry written before the swap: a on the left, b on the right — on screen too.
    expect(p().left).toMatchObject({ id: "a" });
    expect(p().split.right).toMatchObject({ id: "b" });
    expect(p().swapped).toBe(false);
  });

  it("a drop of the right pane's header on the left brings it back to the left", () => {
    showLanding("left");
    const view = setup({ selectedId: "a" });
    act(() => { view.result.current.openRight({ kind: "note", id: "c", tab: "content" }); });
    act(() => { splitDrag.begin({ kind: "note", id: "c", tab: "content" }, "right-header"); splitDrag.drop(100); });
    expect(calls.openNote).not.toHaveBeenCalled();
    expect(view.result.current.swapped).toBe(true);
    expect(getSplit().right).toEqual({ kind: "note", id: "c", tab: "content" });
    vi.unstubAllGlobals();
  });

  it("remembers the chosen destination even after another press during creation", () => {
    const view = setup({ selectedId: "a" });
    const here = vi.fn();
    notePress({ ctrlKey: true, metaKey: false }, performance.now());
    const fromLeft = view.result.current.linkDestination("left", here);
    notePress({ ctrlKey: false, metaKey: true }, performance.now());
    const fromRight = view.result.current.linkDestination("right");
    notePress({ ctrlKey: false, metaKey: false }, performance.now());
    act(() => fromLeft("c"));
    expect(getSplit().right).toEqual({ kind: "note", id: "c", tab: "content" });
    expect(here).not.toHaveBeenCalled();
    act(() => fromRight("b"));
    expect(calls.openNote).toHaveBeenCalledWith("b");
    expect(view.result.current.linkDestination("left", here)).toBe(here);
    act(() => view.result.current.linkDestination("right")("a"));
    expect(getSplit().right).toEqual({ kind: "note", id: "a", tab: "content" });
  });

  it("when the left catches up to the right both stay open", () => {
    const view = setup({ selectedId: "a" });
    act(() => { view.result.current.openRight({ kind: "note", id: "c", tab: "canvas" }); });
    act(() => view.result.current.setWhere({ mode: "notes", selectedId: "c", notesView: "canvas" }));
    expect(getSplit().right).toEqual(view.result.current.left);
    expect(toasts).toHaveLength(0);
  });

  it("when the left opens the note the right shows as text, both stay: that is 並排", () => {
    const view = setup({ selectedId: "a" });
    act(() => { view.result.current.openRight({ kind: "note", id: "c", tab: "content" }); });
    act(() => view.result.current.setWhere({ mode: "notes", selectedId: "c", notesView: "editor" }));
    expect(getSplit().right).toEqual({ kind: "note", id: "c", tab: "content" });
  });

  it("a deletion from sync picks the surviving neighbour even after a swap", () => {
    const view = setup({ selectedId: "a" });
    act(() => { view.result.current.openRight({ kind: "note", id: "c", tab: "content" }); });
    act(() => view.result.current.swap());
    act(() => { resetAppState({ data: { ...noWorkspaceData, workspace, nodes: [node("a")] }, bootstrapped: true, online: true }); });
    expect(getSplit().right).toEqual({ kind: "note", id: "a", tab: "content" });
    expect(view.result.current.swapped).toBe(true);
    expect(calls.openNote).not.toHaveBeenCalled();
  });

  it("waits for the workspace check and closes only when no neighbour survives", () => {
    const view = setup({ selectedId: "a" });
    act(() => { view.result.current.openRight({ kind: "note", id: "c", tab: "content" }); });
    act(() => { resetAppState({ data: { ...noWorkspaceData, workspace, nodes: [node("a")] }, bootstrapped: false, online: true }); });
    expect(getSplit().right).toMatchObject({ id: "c" });
    act(() => { resetAppState({ data: { ...noWorkspaceData, workspace }, bootstrapped: true, online: true }); });
    expect(getSplit().right).toBeNull();
  });

  it("waits for a checked workspace even when only a tag row disappears", () => {
    const nodes = [node("a")];
    const tag = { id: "t", name: "Lecture", color: "", schema_id: null, schema_extends: [], effective_modules: [] };
    resetAppState({ data: { ...noWorkspaceData, workspace, nodes, tags: [tag] }, bootstrapped: true });
    const view = setup({ selectedId: "a" });
    act(() => { view.result.current.openRight({ kind: "note", id: tag.id, tab: "content" }); });
    expect(getSplit().right).toMatchObject({ id: tag.id });
    const data = { ...noWorkspaceData, workspace, nodes, tags: [] };
    act(() => { resetAppState({ data, bootstrapped: true, membershipGated: true }); });
    expect(getSplit().right).toMatchObject({ id: tag.id });
    act(() => { resetAppState({ data, bootstrapped: true, membershipGated: false }); });
    expect(getSplit().right).toBeNull();
  });

  it("a neighbour that survives is picked even when the workspace check finishes after the note vanished", () => {
    const view = setup({ selectedId: "a" });
    act(() => { view.result.current.openRight({ kind: "note", id: "c", tab: "content" }); });
    act(() => { resetAppState({ data: { ...noWorkspaceData, workspace, nodes: [node("a"), node("b")] }, bootstrapped: true, membershipGated: true, online: true }); });
    expect(getSplit().right).toMatchObject({ id: "c" });
    act(() => { resetAppState({ data: { ...noWorkspaceData, workspace, nodes: [node("a"), node("b")] }, bootstrapped: true, membershipGated: false, online: true }); });
    expect(["a", "b"]).toContain((getSplit().right as { id: string } | null)?.id);
  });

  it("a reload comes back from the address (right=…)", () => {
    applyUrlRight("note:c:canvas");
    const view = setup({ selectedId: "a" });
    expect(view.result.current.split.right).toEqual({ kind: "note", id: "c", tab: "canvas" });
  });
});

describe("useSplitView on a phone (no side by side, owner 2026-11-08)", () => {
  afterEach(() => clearPhoneLayout());

  it("opens nothing on the right, shows nothing already stored, and a note opened 'beside' opens on the one screen", () => {
    setRight({ kind: "page", mode: "tasks" }); // stored while the window was wide
    setPhoneLayout(true);
    const view = setup({ selectedId: "a" });
    expect(view.result.current.split.right).toBeNull();
    act(() => { expect(view.result.current.openRight({ kind: "note", id: "c", tab: "content" })).toBe(false); });
    act(() => requestSplitOpen({ kind: "note", id: "c", tab: "content" }, "right"));
    notePress({ ctrlKey: true, metaKey: false }, performance.now());
    act(() => { view.result.current.linkDestination("left", calls.openNote)("b"); });
    notePress({ ctrlKey: false, metaKey: false }, performance.now());
    expect(calls.openNote).toHaveBeenCalledWith("b");
  });

  it("opens a pending second-pane link on the visible page when the window narrows", () => {
    setPhoneLayout(false);
    const view = setup({ selectedId: "a" });
    notePress({ ctrlKey: false, metaKey: false }, performance.now());
    const open = view.result.current.linkDestination("right");
    setPhoneLayout(true);
    act(() => open("c"));
    expect(calls.openNote).toHaveBeenCalledWith("c");
    expect(getSplit().right).toBeNull();
  });

  it("the shortcut does nothing", async () => {
    setPhoneLayout(true);
    const view = setup({ selectedId: "b" });
    await act(async () => { await view.result.current.toggleCurrent(); });
    expect(getSplit().right).toBeNull();
    expect(toasts).toHaveLength(0);
  });
});

describe("creating while the right pane is active", () => {
  const board = { id: "board", title: "Board", created_at: "", updated_at: "", data: { nodes: [] } } as Canvas;
  // Named `use*` so the hooks lint rule accepts the call; the factory holds no React state.
  const useCreation = (activeCanvas: Canvas | null, addToActiveCanvas: (id: string) => Promise<void>, openNote: (id: string) => void) => useNodeCreation({
    data: { ...noWorkspaceData, nodes: [] }, createNodeRaw: vi.fn(async () => node("fresh")), refresh: vi.fn(), draftTitle: "", setCreateOpen: vi.fn(),
    activeCanvas, addToActiveCanvas, setSelectedId: (id) => { if (id) openNote(id); }, setMode: vi.fn(), openNote, openNewTag: vi.fn(),
  });

  // The created note is already in the workspace (an unknown right-hand note would be closed as gone).
  beforeEach(() => { resetAppState({ data: { ...noWorkspaceData, nodes: [node("a"), node("b"), node("fresh")] }, online: true }); });

  it("does not put the new note on the board open on the left; it opens on the right", async () => {
    const { result } = setup({ selectedId: "a", notesView: "canvas" });
    const p = () => result.current;
    act(() => { p().openRight({ kind: "note", id: "b", tab: "content" }); });
    act(() => p().activate("right"));
    const addToActiveCanvas = vi.fn(async () => {});
    await act(async () => { await useCreation(p().boardOnActiveSide(board), addToActiveCanvas, p().openActiveNote).create("note"); });
    expect(addToActiveCanvas).not.toHaveBeenCalled();
    expect(p().activeRight).toMatchObject({ kind: "note", id: "fresh" });
    expect(p().where.selectedId).toBe("a");
  });

  it("still puts it on the left's board while the left is active", async () => {
    const { result } = setup({ selectedId: "a", notesView: "canvas" });
    const p = () => result.current;
    act(() => { p().openRight({ kind: "note", id: "b", tab: "content" }); });
    act(() => p().activate("left"));
    const addToActiveCanvas = vi.fn(async () => {});
    await act(async () => { await useCreation(p().boardOnActiveSide(board), addToActiveCanvas, p().openActiveNote).create("note"); });
    expect(addToActiveCanvas).toHaveBeenCalledExactlyOnceWith("fresh");
  });
});
