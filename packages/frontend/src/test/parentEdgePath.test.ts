import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { layoutForest } from "../lib/treeLayout";
import { layoutLayered } from "../lib/boardLayered";
import { hasTrunk, parentLinePlan, type CardRect } from "../lib/parentEdgeGeometry";
import { parentEdgePath } from "../lib/parentEdgePath";

// The parent line of a tidied tree: horizontal and vertical segments only (corners rounded a little when
// drawn), never across a card other than its two ends, and one trunk for all the sub-notes of a parent.

type Pt = { x: number; y: number };
function points(path: string): Pt[] {
  const out: Pt[] = [];
  const tokens = path.match(/[MLHVQ]|-?\d+(?:\.\d+)?(?:e-?\d+)?/g)!;
  for (let i = 0; i < tokens.length;) {
    const cmd = tokens[i++]!;
    const last = out[out.length - 1];
    if (cmd === "H") out.push({ x: Number(tokens[i++]), y: last!.y });
    else if (cmd === "V") out.push({ x: last!.x, y: Number(tokens[i++]) });
    else if (cmd === "Q") { out.push({ x: Number(tokens[i++]), y: Number(tokens[i++]) }); i += 2; } // a rounded corner: keep the corner itself, not where the curve ends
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
          expect(path).not.toMatch(/C/);
          const pts = points(path);
          const segments = pts.slice(1).map((pt, i) => [pts[i]!, pt] as const);
          expect(segments.filter(([a, b]) => a.x !== b.x && a.y !== b.y), `slanted parts of ${parent}→${kid}`).toEqual([]);
          // One assertion per line, not one per card and part: those were most of this test's time.
          const crossed = all.filter((other) => other.id !== parent && other.id !== kid && segments.some(([a, b]) => segmentHitsRect(a, b, other)));
          expect(crossed.map((other) => other.id), `cards the line ${parent}→${kid} crosses`).toEqual([]);
          // A child level with its parent has a straight line and no trunk to see.
          const trunk = pts.find((pt, i) => i + 1 < pts.length && pt.x === pts[i + 1]!.x && pt.y !== pts[i + 1]!.y);
          if (trunk) trunks.add(trunk.x);
        }
        expect(trunks.size, `children of ${parent} share a trunk`).toBeLessThanOrEqual(1);
      }
    }));
  });

  it("a child that is not to the right gets a plain right-angled line, only its corners rounded", () => {
    const path = parentEdgePath({ sourceX: 400, sourceY: 100, sourcePosition: "right", targetX: 100, targetY: 300, targetPosition: "left" });
    expect(path).not.toMatch(/C/);
    expect(hasTrunk(400, 100)).toBe(false);
  });

  it("lines on one side are spread around the middle", () => {
    const a = parentEdgePath({ sourceX: 0, sourceY: 100, sourcePosition: "bottom", targetX: 0, targetY: 300, targetPosition: "top" }, { source: { index: 0, count: 2 } });
    const b = parentEdgePath({ sourceX: 0, sourceY: 100, sourcePosition: "bottom", targetX: 0, targetY: 300, targetPosition: "top" }, { source: { index: 1, count: 2 } });
    expect(a).not.toBe(b);
  });
});

// The drawn line of every sub-note of one parent, from the positions "tidy up" gives (lib/boardLayered).
function drawWrapped(count: number, withSiblings = true) {
  const ids = ["P", ...Array.from({ length: count }, (_, i) => `n${i + 1}`)];
  const children = new Map([["P", ids.slice(1)]]);
  const sizeOf = () => ({ width: 260, height: 100 });
  const { positions } = layoutLayered({ ids, children, sizeOf, colGap: 80, rowGap: 40, groupGap: 100 });
  const rect = (id: string): CardRect => ({ ...positions.get(id)!, ...sizeOf() });
  const parent = rect("P");
  const kids = ids.slice(1).map(rect);
  const lines = ids.slice(1).map((id) => {
    const child = rect(id);
    const from = { x: parent.x + parent.width, y: parent.y + parent.height / 2 };
    const to = { x: child.x, y: child.y + child.height / 2 };
    const plan = parentLinePlan(from, to, kids.filter((k) => k !== child), withSiblings ? kids : []);
    const pts = points(parentEdgePath({ sourceX: from.x, sourceY: from.y, sourcePosition: "right", targetX: to.x, targetY: to.y, targetPosition: "left" }, { channel: plan.channel ?? undefined, trunk: plan.trunk }));
    return { id, child, to, plan, pts };
  });
  return { parent, kids, lines };
}

describe("parent lines into a wrapped block of 12 sub-notes", () => {
  it("the last run is level with the entry point and no corner is made at the card's door", () => {
    const { lines } = drawWrapped(12);
    for (const { id, to, pts } of lines) {
      const last = pts[pts.length - 1]!; const before = pts[pts.length - 2]!;
      expect(last, id).toEqual(to);
      expect(before.y, `${id} enters level`).toBe(to.y);
      expect(to.x - before.x, `${id} last run is long enough to read as a straight entry`).toBeGreaterThanOrEqual(30);
    }
  });

  it("every spine runs in the middle of the gap before its column, and siblings of a column share it", () => {
    const { kids, lines } = drawWrapped(12);
    const lefts = [...new Set(kids.map((k) => k.x))].sort((a, b) => a - b);
    expect(lefts.length).toBeGreaterThan(1);
    for (const { id, child, plan } of lines) {
      const left = Math.max(...kids.filter((k) => k.x + k.width <= child.x).map((k) => k.x + k.width), 0);
      expect(Math.abs(plan.trunk - (left === 0 ? child.x - 40 : (left + child.x) / 2)), id).toBeLessThanOrEqual(1);
    }
    for (const x of lefts) expect(new Set(lines.filter((l) => l.child.x === x).map((l) => l.plan.trunk)).size).toBe(1);
  });

  // The comb: no line along a row between cards from one column across another column's cards.
  const spansTwoColumns = (lines: ReturnType<typeof drawWrapped>["lines"], kids: CardRect[]) => {
    const top = Math.min(...kids.map((k) => k.y)); const bottom = Math.max(...kids.map((k) => k.y + k.height));
    const bad: string[] = [];
    for (const { id, pts } of lines) pts.slice(1).forEach((b, i) => {
      const a = pts[i]!;
      if (a.y !== b.y || a.y <= top || a.y >= bottom) return;
      const columns = new Set(kids.filter((k) => Math.max(a.x, b.x) > k.x && Math.min(a.x, b.x) < k.x + k.width).map((k) => k.x));
      if (columns.size >= 2) bad.push(`${id} at y=${a.y}`);
    });
    return bad;
  };

  it("has no horizontal run across the cards of two columns", () => {
    const { kids, lines } = drawWrapped(12);
    expect(spansTwoColumns(lines, kids)).toEqual([]);
  });

  it("(negative control) without the siblings the lines run along the rows between cards, across columns", () => {
    const { kids, lines } = drawWrapped(12, false);
    expect(spansTwoColumns(lines, kids).length).toBeGreaterThan(0);
  });

  it("crosses no card", () => {
    const { kids, lines } = drawWrapped(12);
    for (const { id, child, pts } of lines) for (const k of kids) {
      if (k === child) continue;
      pts.slice(1).forEach((b, i) => expect(segmentHitsRect(pts[i]!, b, { x: k.x, y: k.y, w: k.width, h: k.height }), `${id} crosses a card`).toBe(false));
    }
  });
});

describe("rounded corners", () => {
  it("a trunk line is rounded by at most the corner radius and still ends on the entry point", () => {
    const path = parentEdgePath({ sourceX: 100, sourceY: 100, sourcePosition: "right", targetX: 300, targetY: 400, targetPosition: "left" });
    expect(path).toMatch(/Q/);
    const pts = points(path);
    expect(pts[pts.length - 1]).toEqual({ x: 300, y: 400 });
  });

  it("(negative control) corners of runs too short for the radius shrink, so the line never doubles back", () => {
    const path = parentEdgePath({ sourceX: 100, sourceY: 100, sourcePosition: "right", targetX: 130, targetY: 104, targetPosition: "left" });
    const pts = points(path);
    pts.slice(1).forEach((p, i) => expect(p.x).toBeGreaterThanOrEqual(pts[i]!.x - 1e-9));
  });
});

describe("hand-dragged siblings share one parent trunk", () => {
  it("nudging siblings horizontally keeps all unobstructed lines on the leftmost sibling's trunk", () => {
    const parent: CardRect = { x: 0, y: 200, width: 240, height: 140 };
    const from = { x: parent.x + parent.width, y: parent.y + parent.height / 2 };
    const kids: CardRect[] = [
      { x: 320, y: 0, width: 240, height: 110 },
      { x: 375, y: 140, width: 240, height: 110 },
      { x: 420, y: 290, width: 240, height: 110 },
      { x: 320, y: 430, width: 240, height: 110 },
    ];
    const trunks = new Set<number>();
    for (const child of kids) {
      const to = { x: child.x, y: child.y + child.height / 2 };
      const plan = parentLinePlan(from, to, kids.filter((k) => k !== child), kids);
      expect(plan.channel).toBeNull();
      trunks.add(plan.trunk);
      const pts = points(parentEdgePath(
        { sourceX: from.x, sourceY: from.y, sourcePosition: "right", targetX: to.x, targetY: to.y, targetPosition: "left" },
        { trunk: plan.trunk },
      ));
      for (const other of kids) {
        if (other === child) continue;
        pts.slice(1).forEach((b, i) => expect(segmentHitsRect(pts[i]!, b, { x: other.x, y: other.y, w: other.width, h: other.height })).toBe(false));
      }
    }
    expect(trunks).toEqual(new Set([280]));
  });

  it("a sibling dragged directly behind another sibling still detours and never crosses it", () => {
    const parent: CardRect = { x: 0, y: 120, width: 240, height: 120 };
    const from = { x: parent.x + parent.width, y: parent.y + parent.height / 2 };
    const front: CardRect = { x: 320, y: 120, width: 240, height: 120 };
    const behind: CardRect = { x: 640, y: 120, width: 240, height: 120 };
    const kids = [front, behind];
    const to = { x: behind.x, y: behind.y + behind.height / 2 };
    const plan = parentLinePlan(from, to, [front], kids);
    expect(plan.channel).not.toBeNull();
    const pts = points(parentEdgePath(
      { sourceX: from.x, sourceY: from.y, sourcePosition: "right", targetX: to.x, targetY: to.y, targetPosition: "left" },
      { channel: plan.channel ?? undefined, trunk: plan.trunk },
    ));
    pts.slice(1).forEach((b, i) => expect(segmentHitsRect(pts[i]!, b, { x: front.x, y: front.y, w: front.width, h: front.height })).toBe(false));
  });
});

describe("several parents entering one card past a narrow gap (hand-placed board)", () => {
  // The child's left gap (40) is narrower than the spread of five entry points (±28): every
  // trunk must stay inside that gap, or the line runs through the card just left of the child.
  const child: CardRect = { x: 1000, y: 600, width: 200, height: 120 };
  const others: CardRect[] = [
    { x: 500, y: 0, width: 200, height: 120 },
    { x: 760, y: 600, width: 200, height: 120 },
  ];
  const froms = [{ x: 200, y: 60 }, { x: 200, y: 200 }, { x: 200, y: 360 }, { x: 200, y: 900 }, { x: 200, y: 1040 }];

  it("every line stays right-angled and crosses no other card", () => {
    const to = { x: child.x, y: child.y + child.height / 2 };
    froms.forEach((from, index) => {
      const entry = { index, count: froms.length };
      const plan = parentLinePlan(from, to, others, [], entry);
      const pts = points(parentEdgePath(
        { sourceX: from.x, sourceY: from.y, sourcePosition: "right", targetX: to.x, targetY: to.y, targetPosition: "left" },
        { target: entry, channel: plan.channel ?? undefined, trunk: plan.trunk },
      ));
      pts.slice(1).forEach((b, i) => expect(b.x === pts[i]!.x || b.y === pts[i]!.y, `line ${index} is right-angled`).toBe(true));
      for (const other of others) {
        pts.slice(1).forEach((b, i) => expect(segmentHitsRect(pts[i]!, b, { x: other.x, y: other.y, w: other.width, h: other.height }), `line ${index} crosses the card at x=${other.x}`).toBe(false));
      }
    });
  });
});

// Cards placed by hand that a random search found a line through, one board for each way it did.
describe("parent lines between ragged columns", () => {
  const card = ([x, y, width, height]: number[]): CardRect => ({ x: x!, y: y!, width: width!, height: height! });
  it.each([
    {
      name: "a card starts left of the child and reaches past it, under the moved run",
      from: { x: 1862, y: 1263 }, child: [1996, 409, 388, 45], entry: { index: 2, count: 3 },
      others: [[1678, 714, 297, 49], [1953, 1150, 147, 194], [1992, 478, 399, 212]], siblings: [],
    },
    {
      name: "the gap over the detour's rows is one the child's trunk cannot use",
      from: { x: 130, y: 385.5 }, child: [1848, 47, 201, 256], entry: { index: 2, count: 5 },
      others: [[1117, 29, 261, 87], [333, 2, 413, 45], [1630, 303, 303, 201], [5, 47, 416, 50], [431, 128, 412, 233], [1087, 513, 370, 78], [716, 361, 120, 189]],
      siblings: [[1848, 47, 201, 256]],
    },
    {
      name: "the only way down is between cards that touch",
      from: { x: 323, y: 403.5 }, child: [851, 1002, 290, 124], entry: undefined,
      others: [[0, 1196, 357, 130], [7, 465, 341, 253], [269, 1326, 128, 204], [357, 1089, 307, 189], [386, 1002, 253, 86], [483, 777, 335, 83], [633, 953, 259, 49]],
      siblings: [],
    },
  ])("goes past every card: $name", ({ from, child, entry, others, siblings }) => {
    const target = card(child);
    const to = { x: target.x, y: target.y + target.height / 2 };
    const plan = parentLinePlan(from, to, others.map(card), siblings.map(card), entry);
    const pts = points(parentEdgePath(
      { sourceX: from.x, sourceY: from.y, sourcePosition: "right", targetX: to.x, targetY: to.y, targetPosition: "left" },
      { target: entry, trunk: plan.trunk, channel: plan.channel ?? undefined },
    ));
    for (const k of others.map(card)) pts.slice(1).forEach((b, i) => expect(segmentHitsRect(pts[i]!, b, { x: k.x, y: k.y, w: k.width, h: k.height }), `crosses the card at ${k.x},${k.y}`).toBe(false));
  });
});
