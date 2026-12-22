// "Tidy up" with shortcuts: a note placed under a second parent (note_pointers) is one
// card with a line from each parent, laid out in layers (lib/boardLinks,
// lib/boardLayered); a wide parent's sub-notes wrap into columns instead of one tall
// column. The lines checked here are the ones the board draws: positions from
// tidyPositions, lines from useGraphLayout, paths from parentEdgePath.

import { describe, expect, it, vi } from "vitest";
import fc from "fast-check";
import { renderHook } from "@testing-library/react";
import type { Edge } from "@xyflow/react";
vi.mock("../lib/edgeKinds", async (original) => ({ ...(await original<typeof import("../lib/edgeKinds")>()), useEdgeKinds: () => ({ color: () => "#888888", label: (kind: string) => kind }) }));
import { useGraphLayout } from "../hooks/useGraphLayout";
import { tidyPositions } from "../lib/boardTidy";
import { boardLinks } from "../lib/boardLinks";
import { parentEdgePath, type EdgeSide } from "../lib/parentEdgePath";
import { hasTrunk, parentLinePlan, slotOffset, type CardRect, type EdgeSlot, type LineChannel } from "../lib/parentEdgeGeometry";
import type { Canvas, CanvasNodeEntry, ContentNode, NotePointer } from "../lib/api";

const note = (id: string, parent: string | null = null, order = ""): ContentNode =>
  ({ id, title: id, slug: id, markdown: "", parent_id: parent, order_key: order, node_type: "content", source_type: "manual", hidden: false }) as unknown as ContentNode;
const pointer = (parent: string, target: string): NotePointer => ({ id: `p-${parent}-${target}`, parent_id: parent, target_id: target, order_key: "a0", display_prefix: null });
const card = (nodeId: string, x: number, y: number, size = { width: 260, height: 120 }): CanvasNodeEntry => ({ nodeId, x, y, ...size });

type Pt = { x: number; y: number };
type Rect = { id: string; x: number; y: number; w: number; h: number };
function points(path: string): Pt[] {
  const out: Pt[] = [];
  const tokens = path.match(/[MLHVCQ]|-?\d+(?:\.\d+)?(?:e-?\d+)?/g)!;
  for (let i = 0; i < tokens.length;) {
    const cmd = tokens[i++]!;
    const last = out[out.length - 1];
    if (cmd === "H") out.push({ x: Number(tokens[i++]), y: last!.y });
    else if (cmd === "V") out.push({ x: last!.x, y: Number(tokens[i++]) });
    else if (cmd === "M" || cmd === "L") out.push({ x: Number(tokens[i++]), y: Number(tokens[i++]) });
    else if (cmd === "Q") { out.push({ x: Number(tokens[i++]), y: Number(tokens[i++]) }); i += 2; } // a rounded corner: the corner itself else throw new Error(`curve in ${path}`);
  }
  return out;
}
const hits = (a: Pt, b: Pt, r: Rect) => {
  const x0 = Math.min(a.x, b.x); const x1 = Math.max(a.x, b.x); const y0 = Math.min(a.y, b.y); const y1 = Math.max(a.y, b.y);
  return x1 > r.x && x0 < r.x + r.w && y1 > r.y && y0 < r.y + r.h;
};
const overlap = (a: Rect, b: Rect) => !(a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y);

/** Tidy the board, then draw it. */
function tidyAndDraw(notes: ContentNode[], cards: CanvasNodeEntry[], pointers: NotePointer[] = []) {
  const at = tidyPositions({ cards, notes, pointers, display: {} });
  return { at, ...draw(notes, cards.map((c) => ({ ...c, ...at.get(c.nodeId)! })), pointers) };
}

/** The cards where they are, drawn as the board does: every parent line with its path. */
function draw(notes: ContentNode[], placed: CanvasNodeEntry[], pointers: NotePointer[] = []) {
  const board: Canvas = { id: "board", title: "board", created_at: "", updated_at: "", data: { nodes: placed } };
  const edges = renderHook(() => useGraphLayout({
    nodes: notes, edges: [], pointers, activeCanvas: board, mode: "notes", notesView: "canvas",
    selectedNode: null, selectedId: null, graphLocalMode: false, canvasSearch: "", showTagEdges: false,
  })).result.current.displayGraphEdges;
  const rects = new Map<string, Rect>(placed.map((c) => [c.nodeId, { id: c.nodeId, x: c.x, y: c.y, w: c.width!, h: c.height! }]));
  const lines = edges.filter((e: Edge) => e.type === "parentEdge").map((e: Edge) => {
    const s = rects.get(e.source)!; const t = rects.get(e.target)!;
    const side = (h: string | null | undefined, r: Rect): [number, number, EdgeSide] =>
      h === "r" ? [r.x + r.w, r.y + r.h / 2, "right"] : h === "l" ? [r.x, r.y + r.h / 2, "left"] : h === "t" ? [r.x + r.w / 2, r.y, "top"] : [r.x + r.w / 2, r.y + r.h, "bottom"];
    const [sourceX, sourceY, sourcePosition] = side(e.sourceHandle, s);
    const [targetX, targetY, targetPosition] = side(e.targetHandle, t);
    const data = (e.data ?? {}) as { sourceSlot?: EdgeSlot; targetSlot?: EdgeSlot; channel?: LineChannel; trunk?: number };
    const ends = { sourceX, sourceY, sourcePosition, targetX, targetY, targetPosition };
    const slots = { source: data.sourceSlot, target: data.targetSlot, channel: data.channel, trunk: data.trunk };
    return { edge: e, pts: points(parentEdgePath(ends, slots)) };
  });
  return { rects, lines };
}

function expectRightAngledAndClear(lines: ReturnType<typeof tidyAndDraw>["lines"], rects: Map<string, Rect>) {
  for (const { edge, pts } of lines) {
    pts.slice(1).forEach((pt, i) => expect(pt.x === pts[i]!.x || pt.y === pts[i]!.y, `${edge.id} segment ${i}`).toBe(true));
    for (const r of rects.values()) {
      if (r.id === edge.source || r.id === edge.target) continue;
      pts.slice(1).forEach((pt, i) => expect(hits(pts[i]!, pt, r), `${edge.source}→${edge.target} crosses ${r.id}`).toBe(false));
    }
  }
}

/** A seed printed with every run, so a failing board can be replayed: BOARD_TIDY_SEED=<n>. */
function seedFor(name: string): number {
  const fromEnv = Number(process.env.BOARD_TIDY_SEED);
  const seed = Number.isFinite(fromEnv) && process.env.BOARD_TIDY_SEED ? fromEnv : (Date.now() ^ (Math.random() * 2 ** 31)) | 0;
  console.info(`[boardTidyDag] ${name}: seed ${seed} (replay with BOARD_TIDY_SEED=${seed})`);
  return seed;
}

describe("tidy up with shortcuts: a diamond", () => {
  // A has sub-notes B and C; D is B's sub-note and also placed under C by a shortcut.
  const notes = [note("A"), note("B", "A", "a0"), note("C", "A", "a1"), note("D", "B")];
  const pointers = [pointer("C", "D")];
  const cards = [card("D", 0, 0), card("C", 500, 40), card("A", 900, 600), card("B", 100, 900)];

  it("puts D one column right of both B and C, as one card with both lines into its left edge at separate points", () => {
    const { at, rects, lines } = tidyAndDraw(notes, cards, pointers);
    expect(at.size).toBe(4);
    expect(at.get("B")!.x).toBe(at.get("C")!.x);
    expect(at.get("B")!.x).toBeGreaterThan(at.get("A")!.x);
    expect(at.get("D")!.x).toBeGreaterThan(at.get("B")!.x);
    const intoD = lines.filter((l) => l.edge.target === "D");
    expect(intoD.map((l) => l.edge.source).sort()).toEqual(["B", "C"]);
    const ends = intoD.map((l) => l.pts[l.pts.length - 1]!);
    const d = rects.get("D")!;
    for (const end of ends) expect(end.x).toBe(d.x);
    expect(ends[0]!.y).not.toBe(ends[1]!.y);
    expectRightAngledAndClear(lines, rects);
  });

  it("without the shortcut there is no line from C, and D hangs only under B (negative control)", () => {
    const { lines } = tidyAndDraw(notes, cards);
    expect(lines.filter((l) => l.edge.target === "D").map((l) => l.edge.source)).toEqual(["B"]);
  });

  it("a shortcut whose parent is not on the board draws nothing and changes nothing", () => {
    const off = tidyAndDraw(notes, cards.filter((c) => c.nodeId !== "C"), pointers);
    expect(off.lines.filter((l) => l.edge.target === "D").map((l) => l.edge.source)).toEqual(["B"]);
  });
});

describe("tidy up with shortcuts: loops", () => {
  it("leaves out a shortcut under the note's own descendant, the same way whatever order the rows come in", () => {
    // A → B → C by own places; a shortcut puts A under C (a loop), another puts C under A (fine).
    const notes = [note("A"), note("B", "A"), note("C", "B")];
    const pointers = [pointer("C", "A"), pointer("A", "C")];
    const links = boardLinks({ cardIds: ["A", "B", "C"], notes, pointers });
    expect(links.map((l) => `${l.parentId}>${l.childId}`).sort()).toEqual(["A>B", "A>C", "B>C"]);
    const reversed = boardLinks({ cardIds: ["C", "B", "A"], notes: [...notes].reverse(), pointers: [...pointers].reverse() });
    expect(reversed).toEqual(links);
    const cards = [card("A", 0, 0), card("B", 400, 0), card("C", 800, 0)];
    const first = tidyPositions({ cards, notes, pointers, display: {} });
    const again = tidyPositions({ cards: [...cards].reverse(), notes: [...notes].reverse(), pointers: [...pointers].reverse(), display: {} });
    expect([...again].sort()).toEqual([...first].sort());
    expect(first.get("A")!.x).toBeLessThan(first.get("B")!.x);
    expect(first.get("B")!.x).toBeLessThan(first.get("C")!.x);
  });

  it("of two shortcuts that loop with each other, the same one is kept on every device", () => {
    const notes = [note("x"), note("y")];
    const both = [pointer("x", "y"), pointer("y", "x")];
    const kept = boardLinks({ cardIds: ["x", "y"], notes, pointers: both });
    expect(kept.map((l) => `${l.parentId}>${l.childId}`)).toEqual(["x>y"]);
    expect(boardLinks({ cardIds: ["y", "x"], notes, pointers: [...both].reverse() })).toEqual(kept);
  });
});

// A random board: own places form a forest (parent index below the child's), shortcuts add
// second parents anywhere, loops included; cards of random sizes, scattered.
const boardArb = fc.integer({ min: 2, max: 28 }).chain((n) => fc.record({
  parents: fc.tuple(...Array.from({ length: n }, (_, i) => fc.integer({ min: -1, max: i - 1 }))),
  shortcuts: fc.array(fc.tuple(fc.integer({ min: 0, max: n - 1 }), fc.integer({ min: 0, max: n - 1 })), { maxLength: n }),
  sizes: fc.tuple(...Array.from({ length: n }, () => fc.record({ width: fc.integer({ min: 120, max: 420 }), height: fc.integer({ min: 44, max: 260 }) }))),
}));
const boardOf = ({ parents, shortcuts, sizes }: { parents: number[]; shortcuts: Array<[number, number]>; sizes: Array<{ width: number; height: number }> }) => {
  const notes = parents.map((p, i) => note(`n${i}`, p >= 0 ? `n${p}` : null, String(i).padStart(3, "0")));
  const seen = new Set<string>();
  const pointers = shortcuts.filter(([p, t]) => p !== t && !seen.has(`${p}>${t}`) && seen.add(`${p}>${t}`)).map(([p, t]) => pointer(`n${p}`, `n${t}`));
  const cards = sizes.map((s, i) => card(`n${i}`, (i * 37) % 500, (i * 91) % 700 + i, s));
  return { notes, pointers, cards };
};

/** The board drawn and checked: every card placed, linked cards apart, lines right-angled and past the other cards. */
function expectTidyBoard(spec: Parameters<typeof boardOf>[0]) {
  const { notes, pointers, cards } = boardOf(spec);
  const { at, rects, lines } = tidyAndDraw(notes, cards, pointers);
  expect(at.size).toBe(cards.length);
  // Cards without links go to the old grid, unchanged, which fits cards up to one grid cell
  // (boardTidy.test); two of those may touch when wider. Every other pair must not overlap.
  const linked = new Set(boardLinks({ cardIds: rects.keys(), notes, pointers }).flatMap((l) => [l.parentId, l.childId]));
  const all = [...rects.values()];
  for (let i = 0; i < all.length; i++) for (let j = i + 1; j < all.length; j++) {
    if (!linked.has(all[i]!.id) && !linked.has(all[j]!.id)) continue;
    expect(overlap(all[i]!, all[j]!), `${all[i]!.id}/${all[j]!.id}`).toBe(false);
  }
  expectRightAngledAndClear(lines, rects);
}

/** Boards per property; BOARD_TIDY_RUNS=<n> for a longer search. */
const RUNS = Number(process.env.BOARD_TIDY_RUNS) || 100;

describe("tidy up with shortcuts: random boards", () => {
  it("no two cards overlap, every line is horizontal and vertical segments only and crosses no other card", () => {
    fc.assert(fc.property(boardArb, expectTidyBoard), { seed: seedFor("overlap and lines"), numRuns: RUNS });
  }, 60_000);

  it("the same board gives the same positions, whatever order the rows come in", () => {
    fc.assert(fc.property(boardArb, (spec) => {
      const { notes, pointers, cards } = boardOf(spec);
      const once = tidyPositions({ cards, notes, pointers, display: {} });
      const shuffled = tidyPositions({ cards: [...cards].reverse(), notes: [...notes].reverse(), pointers: [...pointers].reverse(), display: {} });
      expect([...shuffled].sort()).toEqual([...once].sort());
    }), { seed: seedFor("same input same output"), numRuns: RUNS });
  }, 60_000);
});

// Cards put anywhere by hand, never on top of each other: each one that would be is moved down
// until it is free. Columns come out ragged and many gaps narrower than the spread of entries.
const handArb = boardArb.chain((spec) => fc.record({
  spec: fc.constant(spec),
  spots: fc.array(fc.record({ x: fc.integer({ min: 0, max: 2000 }), y: fc.integer({ min: 0, max: 1200 }) }), { minLength: spec.sizes.length, maxLength: spec.sizes.length }),
}));
function placedByHand({ spec, spots }: { spec: Parameters<typeof boardOf>[0]; spots: Pt[] }) {
  const { notes, pointers, cards } = boardOf(spec);
  const rects: Rect[] = [];
  const placed = cards.map((c, i) => {
    const r: Rect = { id: c.nodeId, ...spots[i]!, w: c.width!, h: c.height! };
    for (let on = rects.find((o) => overlap(o, r)); on; on = rects.find((o) => overlap(o, r))) r.y = on.y + on.h;
    rects.push(r);
    return { ...c, x: r.x, y: r.y };
  });
  return { notes, pointers, placed };
}

/** How many of `lines` run through a card that is not one of their two ends. */
const throughCards = (lines: ReturnType<typeof draw>["lines"], rects: Map<string, Rect>) => lines.filter(({ edge, pts }) =>
  [...rects.values()].some((r) => r.id !== edge.source && r.id !== edge.target && pts.slice(1).some((pt, i) => hits(pts[i]!, pt, r)))).length;

/** The same lines into the same entry points, their upright runs left in the middle of the gaps. */
function middleRuns(lines: ReturnType<typeof draw>["lines"], rects: Map<string, Rect>) {
  const asCard = (r: Rect): CardRect => ({ x: r.x, y: r.y, width: r.w, height: r.h });
  return lines.map(({ edge }) => {
    const s = rects.get(edge.source)!; const t = rects.get(edge.target)!;
    const slot = (edge.data as { targetSlot?: EdgeSlot }).targetSlot;
    const from = { x: s.x + s.w, y: s.y + s.h / 2 };
    const to = { x: t.x, y: t.y + t.h / 2 + (slot ? slotOffset(slot.index, slot.count) : 0) };
    const others = [...rects.values()].filter((r) => r !== s && r !== t).map(asCard);
    const siblings = lines.filter((l) => l.edge.source === edge.source).map((l) => asCard(rects.get(l.edge.target)!));
    const { trunk, channel } = parentLinePlan(from, to, others, siblings);
    const ends = { sourceX: from.x, sourceY: from.y, sourcePosition: "right" as const, targetX: to.x, targetY: to.y, targetPosition: "left" as const };
    return { edge, pts: points(parentEdgePath(ends, { trunk, channel: channel ?? undefined })) };
  });
}

describe("parent lines between cards placed by hand", () => {
  it("moving the upright runs apart puts no more lines through cards than leaving them in the middle of the gaps", () => {
    fc.assert(fc.property(handArb, (board) => {
      const { notes, pointers, placed } = placedByHand(board);
      const { rects, lines } = draw(notes, placed, pointers);
      // Lines back to the left take the plain polyline, which never looks for other cards.
      const trunks = lines.filter(({ edge }) => hasTrunk(rects.get(edge.source)!.x + rects.get(edge.source)!.w, rects.get(edge.target)!.x));
      expect(throughCards(trunks, rects)).toBeLessThanOrEqual(throughCards(middleRuns(trunks, rects), rects));
    }), { seed: seedFor("hand-placed"), numRuns: RUNS });
  }, 60_000);
});

// Boards the random search found, kept so they are checked on every run.
const size = ([width, height]: number[]) => ({ width: width!, height: height! });
describe("tidy up with shortcuts: lines past a card wider than the ones around it", () => {
  it("the detour's trunk goes past a wide card in a row the straight line does not reach", () => {
    expectTidyBoard({
      parents: [-1, 0, 0, 0, 2, 0, 4, 0, 4, 0, 5, 1, 0, 11, 0, 9, 0, 1, 0, 0, 17, 0, 2, 2, 6],
      shortcuts: [[1, 12], [2, 1], [16, 13], [20, 3]],
      sizes: [[120,44],[120,44],[120,44],[120,44],[120,44],[120,44],[202,44],[120,44],[120,83],[120,44],[120,73],[120,44],[202,44],[120,44],[120,44],[120,44],[120,44],[120,44],[120,44],[120,44],[120,44],[120,44],[120,139],[120,49],[120,44]].map(size),
    });
  });

  it("the first turn is made past a wide card above a wrapped block, not beside the parent", () => {
    expectTidyBoard({
      parents: [-1, -1, 1, 2, 1, 2, 2, 2, 1, 2, 1, 2, 2, 1, 2, 1, 2, 1, 1, 14, 0, 0, 0, 0, 0, 1, 2, 0, 1, 1, 1, 1, 2],
      shortcuts: [[32, 20], [27, 10], [20, 31]],
      sizes: [[120,44],[120,44],[120,44],[120,44],[120,44],[120,44],[120,44],[120,260],[120,44],[120,44],[420,260],[120,44],[120,44],[120,44],[120,44],[120,44],[120,44],[120,44],[120,260],[120,44],[120,44],[120,44],[120,44],[120,44],[120,44],[120,44],[120,44],[120,44],[120,260],[420,44],[420,44],[120,44],[420,44]].map(size),
    });
  });
});

describe("tidy up a wide tree (a parent with 60 sub-notes, three levels)", () => {
  // Sub-note i has i % 3 sub-notes of its own: some leaves, some small branches.
  const kids = Array.from({ length: 60 }, (_, i) => note(`k${String(i).padStart(2, "0")}`, "root", String(i).padStart(3, "0")));
  const grandkids = kids.flatMap((k, i) => Array.from({ length: i % 3 }, (_, j) => note(`${k.id}-${j}`, k.id, String(j))));
  const notes = [note("root"), ...kids, ...grandkids];
  const cards = notes.map((n, i) => card(n.id, (i * 53) % 900, (i * 71) % 1300, { width: 260, height: 100 + (i % 4) * 20 }));

  // A landscape tablet shows about 1.6 wide per 1 high; a tidied board between 3 wide : 1 high
  // and 1 wide : 2 high fits at a zoom where cards stay readable. One tall column (the old
  // layout, about 12 high per 1 wide here) does not.
  const MIN_RATIO = 1 / 3;
  const MAX_RATIO = 2;

  it(`keeps height over width between ${MIN_RATIO.toFixed(2)} and ${MAX_RATIO}`, () => {
    const { rects } = tidyAndDraw(notes, cards);
    const all = [...rects.values()];
    const width = Math.max(...all.map((r) => r.x + r.w)) - Math.min(...all.map((r) => r.x));
    const height = Math.max(...all.map((r) => r.y + r.h)) - Math.min(...all.map((r) => r.y));
    console.info(`[boardTidyDag] wide tree: ${width} wide, ${height} high, ratio ${(height / width).toFixed(2)}`);
    expect(height / width).toBeGreaterThanOrEqual(MIN_RATIO);
    expect(height / width).toBeLessThanOrEqual(MAX_RATIO);
  });

  it("keeps the sub-notes in the sidebar's order (down each column, then the next column) and lines clear of cards on one trunk", () => {
    const { at, rects, lines } = tidyAndDraw(notes, cards);
    const order = kids.map((k) => at.get(k.id)!).map((p, i, all) => (i === 0 ? true : p.x > all[i - 1]!.x || (p.x === all[i - 1]!.x && p.y > all[i - 1]!.y)));
    expect(order.every(Boolean)).toBe(true);
    expect(new Set(kids.map((k) => at.get(k.id)!.x)).size).toBeGreaterThan(1);
    expectRightAngledAndClear(lines, rects);
    const fromRoot = lines.filter((l) => l.edge.source === "root");
    expect(fromRoot).toHaveLength(60);
    expect(new Set(fromRoot.map((l) => l.pts[1]!.x)).size, "all 60 lines leave the root on one trunk").toBe(1);
  });

  it("a parent with only a few sub-notes still stacks them in one column", () => {
    const few = [note("r"), ...Array.from({ length: 5 }, (_, i) => note(`f${i}`, "r", String(i)))];
    const { at } = tidyAndDraw(few, few.map((n, i) => card(n.id, i * 300, 0)));
    expect(new Set(few.slice(1).map((n) => at.get(n.id)!.x)).size).toBe(1);
  });
});
