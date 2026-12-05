import { describe, it, expect } from "vitest";
import { computeTreeLayout } from "../lib/treeLayout";
import type { ContentNode } from "@onden/contract";

// Canvas "Auto-arrange as tree" geometry. Pure: depth → x columns, siblings
// stack vertically, a parent centers on its children's span, collapsed
// subtrees prune, hidden + class-tag instance nodes are excluded.
// Constants: NODE_W 280, NODE_H 200, COL_GAP 80, ROW_GAP 60 → column pitch 360.

const COL = 280 + 80; // 360
const node = (id: string, over: Partial<ContentNode> = {}): ContentNode =>
  ({ id, title: id, slug: id, markdown: "", parent_id: null, ...over } as ContentNode);

describe("computeTreeLayout", () => {
  it("places a lone root at the origin", () => {
    const pos = computeTreeLayout("r", [node("r")]);
    expect(pos.get("r")).toEqual({ x: 0, y: 0 });
  });

  it("columns children by depth", () => {
    const pos = computeTreeLayout("r", [
      node("r"),
      node("a", { parent_id: "r" }),
      node("b", { parent_id: "a" }),
    ]);
    expect(pos.get("r")!.x).toBe(0);
    expect(pos.get("a")!.x).toBe(COL);
    expect(pos.get("b")!.x).toBe(2 * COL);
  });

  it("stacks siblings vertically by NODE_H + ROW_GAP", () => {
    const pos = computeTreeLayout("r", [
      node("r"),
      node("c0", { parent_id: "r", order_key: "a0" }),
      node("c1", { parent_id: "r", order_key: "a1" }),
    ]);
    expect(pos.get("c0")!.y).toBe(0);
    expect(pos.get("c1")!.y).toBe(260); // 200 + 60
  });

  it("centers a parent on its children's vertical span", () => {
    const pos = computeTreeLayout("r", [
      node("r"),
      node("c0", { parent_id: "r", order_key: "a0" }),
      node("c1", { parent_id: "r", order_key: "a1" }),
    ]);
    // child centers: 100 and 360 → span center 230 → parentY = 230 - 100
    expect(pos.get("r")!.y).toBe(130);
  });

  it("orders siblings by order_key, not array order", () => {
    const pos = computeTreeLayout("r", [
      node("r"),
      node("late", { parent_id: "r", order_key: "a5" }),
      node("early", { parent_id: "r", order_key: "a1" }),
    ]);
    expect(pos.get("early")!.y).toBeLessThan(pos.get("late")!.y);
  });

  it("prunes a collapsed subtree (children get no position)", () => {
    const pos = computeTreeLayout("r", [
      node("r"),
      node("a", { parent_id: "r" }),
      node("b", { parent_id: "a" }),
    ], new Set(["a"]));
    expect(pos.has("a")).toBe(true);
    expect(pos.has("b")).toBe(false);
  });

  it("excludes hidden nodes and class-tag instances from the tree", () => {
    const pos = computeTreeLayout("r", [
      node("r"),
      node("vis", { parent_id: "r" }),
      node("hid", { parent_id: "r", hidden: true }),
      node("inst", { parent_id: "r", class_tag_ids: ["tag1"] }),
    ]);
    expect(pos.has("vis")).toBe(true);
    expect(pos.has("hid")).toBe(false);
    expect(pos.has("inst")).toBe(false);
    // with only one effective child, the root centers on it (same y)
    expect(pos.get("r")!.y).toBe(pos.get("vis")!.y);
  });
});

// Variable-size layout: random forests and card sizes (a fresh fast-check seed each run;
// a failure prints the seed and the shrunk case).
import fc from "fast-check";
import { layoutForest, layoutTree } from "../lib/treeLayout";

type Sized = { id: string; width: number; height: number };
const forestArb = fc.integer({ min: 1, max: 40 }).chain((n) => fc.record({
  // Card i hangs under an earlier card, or starts a new tree (-1).
  parents: fc.tuple(...Array.from({ length: n }, (_, i) => fc.integer({ min: -1, max: Math.max(-1, i - 1) }))),
  sizes: fc.tuple(...Array.from({ length: n }, () => fc.record({ width: fc.integer({ min: 120, max: 420 }), height: fc.integer({ min: 44, max: 260 }) }))),
}));

function build(parents: number[], sizes: Array<{ width: number; height: number }>) {
  const cards: Sized[] = parents.map((_, i) => ({ id: `c${i}`, ...sizes[i]! }));
  const childIds = new Map<string, string[]>();
  const roots: string[] = [];
  parents.forEach((p, i) => {
    if (p < 0) { roots.push(`c${i}`); return; }
    childIds.set(`c${p}`, [...(childIds.get(`c${p}`) ?? []), `c${i}`]);
  });
  const byId = new Map(cards.map((c) => [c.id, c]));
  return { cards, childIds, roots, sizeOf: (id: string) => byId.get(id)! };
}

describe("layoutForest", () => {
  it("no two cards overlap, whatever the forest and the card sizes", () => {
    fc.assert(fc.property(forestArb, ({ parents, sizes }) => {
      const { cards, childIds, roots, sizeOf } = build(parents, sizes);
      const { positions } = layoutForest({ roots, childIds, sizeOf });
      expect(positions.size).toBe(cards.length);
      const rects = cards.map((c) => ({ id: c.id, ...positions.get(c.id)!, w: c.width, h: c.height }));
      for (let i = 0; i < rects.length; i++) for (let j = i + 1; j < rects.length; j++) {
        const a = rects[i]!; const b = rects[j]!;
        const apart = a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y;
        expect(apart, `${a.id} and ${b.id} overlap`).toBe(true);
      }
    }));
  });

  it("keeps the order of siblings (top to bottom) and puts a child right of its parent", () => {
    fc.assert(fc.property(forestArb, ({ parents, sizes }) => {
      const { childIds, roots, sizeOf } = build(parents, sizes);
      const { positions } = layoutForest({ roots, childIds, sizeOf });
      for (const [parent, kids] of childIds) {
        const p = positions.get(parent)!;
        kids.forEach((kid, i) => {
          expect(positions.get(kid)!.x).toBeGreaterThanOrEqual(p.x + sizeOf(parent).width);
          if (i > 0) expect(positions.get(kid)!.y).toBeGreaterThan(positions.get(kids[i - 1]!)!.y);
        });
      }
    }));
  });

  it("gives the same answer for the same input", () => {
    fc.assert(fc.property(forestArb, ({ parents, sizes }) => {
      const { childIds, roots, sizeOf } = build(parents, sizes);
      expect([...layoutForest({ roots, childIds, sizeOf }).positions]).toEqual([...layoutForest({ roots, childIds, sizeOf }).positions]);
    }));
  });

  it("a shallow subtree tucks in beside its deep neighbour: 340 tall where one row per leaf took 460", () => {
    // r → a (three sub-notes) and b (a lone leaf); every card 200×100, rows 20 apart.
    const childIds = new Map([["r", ["a", "b"]], ["a", ["a1", "a2", "a3"]]]);
    const { positions, bottom } = layoutForest({ roots: ["r"], childIds, sizeOf: () => ({ width: 200, height: 100 }), rowGap: 20 });
    // One row per leaf (the old rule) is 4 rows: 4 × 100 + 3 × 20 = 460.
    expect(bottom).toBe(340);
    // b sits right under a, level with a's sub-notes instead of below the last of them.
    expect(positions.get("b")!.y).toBe(positions.get("a")!.y + 100 + 20);
    expect(positions.get("b")!.y).toBeLessThan(positions.get("a3")!.y + 100);
  });

  it("stacks separate trees in the given order and shares one x per depth", () => {
    const { positions } = layoutForest({
      roots: ["t1", "t2"], childIds: new Map([["t1", ["t1a"]], ["t2", ["t2a"]]]),
      sizeOf: (id) => ({ width: id === "t1" ? 300 : 200, height: 100 }),
    });
    expect(positions.get("t2")!.y).toBeGreaterThan(positions.get("t1a")!.y);
    expect(positions.get("t2")!.x).toBe(positions.get("t1")!.x);
    expect(positions.get("t2a")!.x).toBe(positions.get("t1a")!.x);
    expect(positions.get("t1a")!.x).toBe(300 + 80);
  });

  it("layoutTree takes per-card widths: the next column starts after the widest card", () => {
    const pos = layoutTree("r", new Map([["r", ["a"]]]), new Set(), 100, 20, (id) => (id === "r" ? 500 : 100));
    expect(pos.get("a")!.x).toBe(500 + 80);
  });
});
