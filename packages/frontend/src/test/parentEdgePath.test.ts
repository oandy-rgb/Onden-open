import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { layoutForest } from "../lib/treeLayout";
import { hasTrunk } from "../lib/parentEdgeGeometry";
import { parentEdgePath } from "../lib/parentEdgePath";

// The parent line of a tidied tree: horizontal and vertical segments only, never across a card
// other than its two ends, and one trunk for all the sub-notes of a parent.

type Pt = { x: number; y: number };
function points(path: string): Pt[] {
  const out: Pt[] = [];
  const tokens = path.match(/[MLHV]|-?\d+(?:\.\d+)?(?:e-?\d+)?/g)!;
  for (let i = 0; i < tokens.length;) {
    const cmd = tokens[i++]!;
    const last = out[out.length - 1];
    if (cmd === "H") out.push({ x: Number(tokens[i++]), y: last!.y });
    else if (cmd === "V") out.push({ x: last!.x, y: Number(tokens[i++]) });
    else { out.push({ x: Number(tokens[i++]), y: Number(tokens[i++]) }); }
  }
  return out;
}
const segmentHitsRect = (a: Pt, b: Pt, r: { x: number; y: number; w: number; h: number }) => {
  const x0 = Math.min(a.x, b.x); const x1 = Math.max(a.x, b.x); const y0 = Math.min(a.y, b.y); const y1 = Math.max(a.y, b.y);
  return x1 > r.x && x0 < r.x + r.w && y1 > r.y && y0 < r.y + r.h;
};

const forestArb = fc.integer({ min: 2, max: 40 }).chain((n) => fc.record({
  parents: fc.tuple(...Array.from({ length: n }, (_, i) => fc.integer({ min: -1, max: Math.max(-1, i - 1) }))),
  sizes: fc.tuple(...Array.from({ length: n }, () => fc.record({ width: fc.integer({ min: 120, max: 420 }), height: fc.integer({ min: 44, max: 260 }) }))),
}));

describe("parent lines of a tidied tree", () => {
  it("are right-angled, cross no other card, and share one trunk per parent", () => {
    fc.assert(fc.property(forestArb, ({ parents, sizes }) => {
      const childIds = new Map<string, string[]>();
      const roots: string[] = [];
      parents.forEach((p, i) => { if (p < 0) roots.push(`c${i}`); else childIds.set(`c${p}`, [...(childIds.get(`c${p}`) ?? []), `c${i}`]); });
      const sizeOf = (id: string) => sizes[Number(id.slice(1))]!;
      const { positions } = layoutForest({ roots, childIds, sizeOf, colGap: 80, rowGap: 28 });
      const rect = (id: string) => ({ id, ...positions.get(id)!, w: sizeOf(id).width, h: sizeOf(id).height });
      const all = [...positions.keys()].map(rect);
      for (const [parent, kids] of childIds) {
        const p = rect(parent);
        const trunks = new Set<number>();
        for (const kid of kids) {
          const c = rect(kid);
          const path = parentEdgePath({
            sourceX: p.x + p.w, sourceY: p.y + p.h / 2, sourcePosition: "right",
            targetX: c.x, targetY: c.y + c.h / 2, targetPosition: "left",
          });
          expect(path).not.toMatch(/[CQ]/);
          const pts = points(path);
          pts.slice(1).forEach((pt, i) => expect(pt.x === pts[i]!.x || pt.y === pts[i]!.y).toBe(true));
          for (const other of all) {
            if (other.id === parent || other.id === kid) continue;
            pts.slice(1).forEach((pt, i) => expect(segmentHitsRect(pts[i]!, pt, other), `line ${parent}→${kid} crosses ${other.id}`).toBe(false));
          }
          trunks.add(pts[1]!.x);
        }
        expect(trunks.size, `children of ${parent} share a trunk`).toBe(1);
      }
    }));
  });

  it("a child that is not to the right gets a plain right-angled line, with no curves", () => {
    const path = parentEdgePath({ sourceX: 400, sourceY: 100, sourcePosition: "right", targetX: 100, targetY: 300, targetPosition: "left" });
    expect(path).not.toMatch(/[CQ]/);
    expect(hasTrunk(400, 100)).toBe(false);
  });

  it("lines on one side are spread around the middle", () => {
    const a = parentEdgePath({ sourceX: 0, sourceY: 100, sourcePosition: "bottom", targetX: 0, targetY: 300, targetPosition: "top" }, { source: { index: 0, count: 2 } });
    const b = parentEdgePath({ sourceX: 0, sourceY: 100, sourcePosition: "bottom", targetX: 0, targetY: 300, targetPosition: "top" }, { source: { index: 1, count: 2 } });
    expect(a).not.toBe(b);
  });
});
