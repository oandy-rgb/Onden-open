import { describe, it, expect } from "vitest";
import { flattenSidebarTree, groupRootsBySpace, sidebarRowPitch, sidebarWindow, windowScroll } from "../lib/sidebarFlatten";
import type { ContentNode, NotePointer } from "../lib/api";

const n = (id: string, parent: string | null = null) =>
  ({ id, title: id, slug: id, markdown: "", node_type: "content", source_type: "manual", parent_id: parent, hidden: false, order_key: "a0" }) as unknown as ContentNode;

describe("flattenSidebarTree (④ virtualization)", () => {
  const a = n("a"), b = n("b", "a"), c = n("c", "a"), d = n("d", "b"), e = n("e");
  const kids = new Map([["a", [b, c]], ["b", [d]]]);
  const ptr = { id: "p1", parent_id: "a", target_id: "e" } as unknown as NotePointer;
  const ptrs = new Map([["a", [ptr]]]);

  it("collapsed groups emit only their own row", () => {
    const flat = flattenSidebarTree([a, e], kids, ptrs, new Set());
    expect(flat.map((r) => (r.kind === "node" ? r.item.id : "ptr"))).toEqual(["a", "e"]);
  });

  it("expansion mirrors the recursive DOM order: node, children, pointers", () => {
    const flat = flattenSidebarTree([a, e], kids, ptrs, new Set(["a", "b"]));
    expect(flat.map((r) => (r.kind === "node" ? r.item.id : "ptr"))).toEqual(["a", "b", "d", "c", "ptr", "e"]);
    expect(flat.map((r) => r.depth)).toEqual([0, 1, 2, 1, 1, 0]);
  });

  it("cycles cannot loop the walk", () => {
    const loopKids = new Map([["a", [b]], ["b", [a]]]);
    const flat = flattenSidebarTree([a], loopKids, new Map(), new Set(["a", "b"]));
    expect(flat.map((r) => (r.kind === "node" ? r.item.id : "ptr"))).toEqual(["a", "b"]);
  });
});

describe("space headings (spaces on)", () => {
  it("groups top-level notes under their space, in the given order, with unknown spaces last", () => {
    const a = { id: "a", title: "A", space_id: "mine" } as ContentNode;
    const b = { id: "b", title: "B", space_id: "lab" } as ContentNode;
    const c = { id: "c", title: "C", space_id: "gone" } as ContentNode;
    const groups = groupRootsBySpace([b, a, c], [{ id: "mine", label: "Only me" }, { id: "lab", label: "Lab" }, { id: "empty", label: "Empty" }], "Other");
    expect(groups.map((g) => [g.label, g.roots.map((r) => r.id)])).toEqual([["Only me", ["a"]], ["Lab", ["b"]], ["Other", ["c"]]]);
    const rows = flattenSidebarTree([a, b, c], new Map(), new Map(), new Set(), groups);
    expect(rows.map((r) => (r.kind === "space" ? `# ${r.label}` : r.kind === "node" ? r.item.id : "p"))).toEqual(
      ["# Only me", "a", "# Lab", "b", "# Other", "c"]);
  });
});

describe("sidebarWindow", () => {
  it("starts at the top while the list begins below the visible area", () => {
    expect(sidebarWindow(1000, 0, 800, 40, 12)).toEqual({ start: 0, end: 44 });
  });

  it("follows the scrolled offset with overscan on both sides", () => {
    // 4,000 px past the list top = row 100; 800 px = 20 rows.
    expect(sidebarWindow(1000, 4000, 800, 40, 12)).toEqual({ start: 88, end: 132 });
  });

  it("clamps at the end of the list and never goes negative", () => {
    expect(sidebarWindow(50, 100_000, 800, 40, 12)).toEqual({ start: 50, end: 50 });
    expect(sidebarWindow(50, -300, 800, 40, 12)).toEqual({ start: 0, end: 44 });
  });

  it("treats an unmeasured pitch as 1 px instead of dividing by zero", () => {
    expect(sidebarWindow(10, 0, 5, 0, 0)).toEqual({ start: 0, end: 5 });
  });
});

describe("windowScroll", () => {
  const ROW = 46, OVERSCAN = 12, VIEWPORT = 844;
  /** A page scrolled from `y - 400` to `y`, where the browser keeps the row on screen in place when what is above it changes
   *  height. Returns how often the window then moves with nobody touching the screen. */
  function movesByItself(heights: number[], y: number, follow: typeof windowScroll): number {
    const windowAt = (top: number) => sidebarWindow(heights.length, top, VIEWPORT, ROW, OVERSCAN);
    const above = (start: number, row: number) => start * ROW + heights.slice(start, row).reduce((sum, h) => sum + h, 0);
    let taken = { top: Math.max(0, y - 400), viewport: VIEWPORT };
    let top = y;
    for (let moves = 0; moves < 40; moves++) {
      const next = follow(taken, { top, viewport: VIEWPORT }, ROW);
      const from = windowAt(taken.top), to = windowAt(next.top);
      taken = next;
      if (from.start === to.start) return Math.max(0, moves - 1);
      const onScreen = Math.max(from.start, to.start) + 1;
      top += above(to.start, onScreen) - above(from.start, onScreen);
    }
    return Infinity;
  }
  const everyPixel: typeof windowScroll = (_prev, next) => next;
  const list = Array.from({ length: 400 }, (_, i) => (i === 200 ? ROW + 12 : ROW));

  it("the page stands still wherever it is scrolled, with a taller space heading in the list", () => {
    const places = Array.from({ length: 400 * ROW / 4 }, (_, i) => i * 4);
    expect(places.filter((y) => movesByItself(list, y, windowScroll) > 1)).toEqual([]);
    // (the page this models does move for ever where the window follows every pixel)
    expect(places.some((y) => movesByItself(list, y, everyPixel) === Infinity)).toBe(true);
  });

  it("follows a move of a few rows, and a box of another size at once", () => {
    const at = { top: 1000, viewport: 800 };
    expect(windowScroll(at, { top: 1183, viewport: 800 }, ROW)).toBe(at);
    expect(windowScroll(at, { top: 1184, viewport: 800 }, ROW).top).toBe(1184);
    expect(windowScroll(at, { top: 816, viewport: 800 }, ROW).top).toBe(816);
    expect(windowScroll(at, { top: 1001, viewport: 500 }, ROW)).toEqual({ top: 1001, viewport: 500 });
  });

  it("every row on screen is rendered while the window waits", () => {
    for (let y = 0; y < 183; y++) {
      const taken = windowScroll({ top: 4600, viewport: VIEWPORT }, { top: 4600 + y, viewport: VIEWPORT }, ROW);
      const { start, end } = sidebarWindow(400, taken.top, VIEWPORT, ROW, OVERSCAN);
      expect(start * ROW).toBeLessThan(4600 + y);
      expect(end * ROW).toBeGreaterThan(4600 + y + VIEWPORT);
    }
  });
});

describe("sidebarRowPitch", () => {
  it("is the usual distance between two notes, whatever one row held open says", () => {
    expect(sidebarRowPitch([46, 46, 90, 46])).toBe(46);
  });

  it("has no answer without two notes one after the other", () => {
    expect(sidebarRowPitch([])).toBeNull();
  });
});
