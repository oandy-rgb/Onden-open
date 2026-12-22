import { showLanding } from "../test/helpers/splitLanding";
import { afterEach, describe, expect, it, vi } from "vitest";
import { applySavedSplit, applyUrlRight, canSplit, getSplit, onSplitDrop, requestSplitOpen, rightSearch, setRatio, setRight, setSwappedRight, splitDrag } from "./splitViewStore";
import type { PaneTarget } from "./splitView";
import { noWorkspaceData } from "./api";
import { resetAppState } from "./appStore";

// The phone layout is one media query (lib/mediaQuery); the tests flip it here.
const layout = vi.hoisted(() => ({ phone: false }));
vi.mock("./mediaQuery", async (importOriginal) => ({ ...(await importOriginal<object>()), isMobileLayout: () => layout.phone }));

const note = (id: string, tab = "content"): PaneTarget => ({ kind: "note", id, tab });
const page = (mode: string): PaneTarget => ({ kind: "page", mode });

afterEach(() => { layout.phone = false; splitDrag.cancel(); setRight(null); setRatio(0.5); applyUrlRight(null, true); vi.unstubAllGlobals(); });

describe("the right side in the address bar", () => {
  it("closes the pane when its note is gone, as the left side does, and keeps it while the note exists or cannot be told", () => {
    const workspace = { ...noWorkspaceData, workspace: { ...noWorkspaceData.workspace, id: "w" }, nodes: [{ id: "kept", title: "K", slug: "k", markdown: "", node_type: "content", source_type: "manual" }] };
    resetAppState({ data: workspace as never, bootstrapped: false });
    applyUrlRight("note:gone:content");
    expect(getSplit().right).toEqual(note("gone"));
    resetAppState({ data: workspace as never, bootstrapped: true });
    applyUrlRight("note:kept:content");
    expect(getSplit().right).toEqual(note("kept"));
    applyUrlRight("note:gone:content");
    expect(getSplit().right).toBeNull();
    resetAppState();
  });

  it("is written after the location and read back; nothing when closed", () => {
    expect(rightSearch(null)).toBe("");
    expect(rightSearch(page("tasks"))).toBe("&right=page%3Atasks");
    applyUrlRight("note:n1:canvas");
    expect(getSplit().right).toEqual(note("n1", "canvas"));
    applyUrlRight(null);
    expect(getSplit().right).toBeNull();
  });
  it("restores the divider without replacing a deep link or a later resize", () => {
    const graph = { kind: "page", mode: "graph", focusId: "focus" } as const;
    applyUrlRight(graph, true);
    applySavedSplit({ right: "page:tasks", ratio: 0.4 });
    expect(getSplit().right).toEqual(graph);
    expect(getSplit().ratio).toBe(0.4);
    setRatio(0.6);
    applySavedSplit({ right: "page:tasks", ratio: 0.3 });
    expect(getSplit().ratio).toBe(0.6);
  });
  it("does not reopen a pane the person closed before preferences loaded", () => {
    applyUrlRight("page:tasks", true);
    setRight(null);
    applySavedSplit({ right: "page:graph", ratio: 0.3 });
    expect(getSplit().right).toBeNull();
    expect(getSplit().ratio).toBe(0.5);
  });
  it("keeps the visual share when closing and reopening after swapping", () => {
    setRight(note("b"));
    setRatio(0.6);
    setSwappedRight(note("a"));
    expect(getSplit().right).toEqual(note("b"));
    setRight(null);
    setRight(note("c"));
    expect(getSplit().swappedRight).toBeUndefined();
    expect(getSplit().ratio).toBe(0.4);
  });
  it("Back/forward without a right pane keeps the divider where it was", () => {
    setRatio(0.7);
    applyUrlRight(null); // the right side was already closed
    expect(getSplit().ratio).toBe(0.7);
    applyUrlRight(null);
    expect(getSplit().ratio).toBe(0.7);
  });
  it("closing an unswapped right pane from the address keeps the divider", () => {
    applyUrlRight("note:a:content");
    setRatio(0.7);
    applyUrlRight(null);
    expect(getSplit().right).toBeNull();
    expect(getSplit().ratio).toBe(0.7);
  });
  it("closing a swapped right pane from the address keeps the visual share", () => {
    setRight(note("b"));
    setRatio(0.6);
    setSwappedRight(note("a"));
    applyUrlRight(null);
    expect(getSplit().swappedRight).toBeUndefined();
    expect(getSplit().ratio).toBe(0.4);
  });
  it("keeps the ratio inside its bounds", () => {
    setRatio(0.9);
    expect(getSplit().ratio).toBe(0.9);
    setRatio(0.5);
  });
});

describe("dragging into a side", () => {
  const drops: Array<[PaneTarget, string, string]> = [];
  const listen = () => onSplitDrop((target, side, from) => { drops.push([target, side, from]); });
  it("does not guess a side before the landing appears", () => {
    splitDrag.begin(note("n"), "tab");
    expect(splitDrag.drop(1000)).toBe(false);
  });

  it("a drop on the right half opens the destination on the right — from a tab, a note or a function alike", () => {
    showLanding("right");
    const stop = listen();
    for (const [target, from] of [[note("n", "canvas"), "tab"], [note("n"), "note"], [page("tasks"), "function"]] as const) {
      splitDrag.begin(target, from);
      splitDrag.move(1000);
      expect(splitDrag.drop(1000)).toBe(true);
    }
    expect(drops.map(([target, side, from]) => [target.kind, side, from])).toEqual([["note", "right", "tab"], ["note", "right", "note"], ["page", "right", "function"]]);
    expect(splitDrag.active()).toBe(false);
    drops.length = 0; stop();
  });

  it("a drop on the left half does nothing for a new destination (the click already loads the left)", () => {
    showLanding("right");
    const stop = listen();
    splitDrag.begin(note("n"), "tab");
    expect(splitDrag.drop(100)).toBe(false);
    expect(drops).toEqual([]);
    stop();
  });

  it("a tab dragged from the right only lands on the left", () => {
    showLanding("left");
    const stop = listen();
    splitDrag.begin(note("n"), "tab", "left");
    expect(splitDrag.drop(1100)).toBe(false);
    splitDrag.begin(note("n"), "tab", "left");
    expect(splitDrag.drop(100)).toBe(true);
    expect(drops.pop()).toEqual([note("n"), "left", "tab"]);
    stop();
  });

  it("the right pane's own header can be dropped on the left to read it there", () => {
    showLanding("left");
    const stop = listen();
    splitDrag.begin(note("n"), "right-header");
    expect(splitDrag.drop(100)).toBe(true);
    expect(drops.pop()).toEqual([note("n"), "left", "right-header"]);
    stop();
  });

  it("giving the drag up (Esc, through SplitDropHint) opens nothing", () => {
    showLanding("right");
    const stop = listen();
    splitDrag.begin(page("tasks"), "function");
    splitDrag.move(1000);
    expect(splitDrag.cancel()).toBe(true);
    expect(splitDrag.active()).toBe(false);
    expect(splitDrag.drop(1000)).toBe(false);
    expect(drops).toEqual([]);
    stop();
  });

  it("a menu entry asks for the same thing a drop does", () => {
    const stop = listen();
    requestSplitOpen(page("graph"), "right");
    expect(drops.pop()).toEqual([page("graph"), "right", "menu"]);
    stop();
  });
});

describe("a phone has no side by side (owner, 2026-11-08)", () => {
  it("canSplit follows the layout", () => {
    expect(canSplit()).toBe(true);
    layout.phone = true;
    expect(canSplit()).toBe(false);
  });

  it("ignores right= in the address and the account's saved pane", () => {
    layout.phone = true;
    applyUrlRight("note:n1:content", true);
    applySavedSplit({ right: "page:tasks", ratio: 0.4 });
    expect(getSplit().right).toBeNull();
    expect(getSplit().ratio).toBe(0.5);
  });

  it("applies both on a desktop", () => {
    applyUrlRight("note:n1:content");
    expect(getSplit().right).toEqual(note("n1"));
    applyUrlRight(null);
    applySavedSplit({ right: "page:tasks", ratio: 0.4 });
    expect(getSplit().right).toEqual(page("tasks"));
    expect(getSplit().ratio).toBe(0.4);
  });

  it("opens nothing: not setRight, not a menu entry, not a drag", () => {
    layout.phone = true;
    const drops: unknown[] = [];
    const stop = onSplitDrop((...args) => { drops.push(args); });
    setRight(note("n"));
    requestSplitOpen(page("tasks"), "right");
    splitDrag.begin(note("n"), "note");
    expect(getSplit().right).toBeNull();
    expect(drops).toEqual([]);
    expect(splitDrag.active()).toBe(false);
    stop();
  });
});
