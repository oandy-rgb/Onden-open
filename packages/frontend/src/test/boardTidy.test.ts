import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { tidyPositions } from "../lib/boardTidy";
import { computeBoardTree, foldedSubNoteCounts } from "../lib/boardTree";
import type { CanvasNodeEntry } from "../lib/api";
import type { Bootstrap, ContentNode } from "@onden/contract";
import { arrangedSlot } from "../lib/cardGeometry";
import { FOLDED_CARD_H } from "../lib/cardDisplay";

const note = (id: string, parent: string | null = null, order = ""): ContentNode =>
  ({ id, title: id, slug: id, markdown: "", parent_id: parent, order_key: order, node_type: "content", source_type: "manual" }) as unknown as ContentNode;
const card = (nodeId: string, x: number, y: number, over: Partial<CanvasNodeEntry> = {}): CanvasNodeEntry => ({ nodeId, x, y, ...over });

describe("tidy up", () => {
  it("hangs sub-notes under their parent in a left-to-right tree, in the sidebar's order", () => {
    const notes = [note("r"), note("b", "r", "a1"), note("a", "r", "a0"), note("a1", "a")];
    const at = tidyPositions({ cards: [card("a1", 0, 0), card("b", 900, 0), card("r", 400, 400), card("a", 50, 900)], notes, display: {} });
    expect(at.get("a")!.x).toBeGreaterThan(at.get("r")!.x);
    expect(at.get("b")!.x).toBe(at.get("a")!.x);
    expect(at.get("a")!.y).toBeLessThan(at.get("b")!.y);
    expect(at.get("a1")!.x).toBeGreaterThan(at.get("a")!.x);
  });

  it("puts cards without relations in the old grid, below the trees", () => {
    const notes = [note("r"), note("k", "r"), note("x"), note("y")];
    const at = tidyPositions({ cards: [card("r", 0, 0), card("k", 10, 10), card("x", 0, 500), card("y", 400, 500)], notes, display: {} });
    const treeBottom = Math.max(at.get("r")!.y, at.get("k")!.y) + 200;
    expect(at.get("x")!.y).toBeGreaterThan(treeBottom);
    expect(at.get("y")!.x - at.get("x")!.x).toBe(arrangedSlot(1).x - arrangedSlot(0).x);
  });

  it("without any relation it is exactly the old grid, in reading order", () => {
    const at = tidyPositions({ cards: [card("b", 500, 0), card("a", 0, 0), card("c", 0, 700)], notes: [note("a"), note("b"), note("c")], display: {} });
    expect(at.get("a")).toEqual(arrangedSlot(0));
    expect(at.get("b")).toEqual(arrangedSlot(1));
    expect(at.get("c")).toEqual(arrangedSlot(2));
  });

  it("uses each card's own size: folded cards sit closer than expanded ones", () => {
    const notes = [note("r"), note("a", "r", "a0"), note("b", "r", "a1")];
    const gap = (display: Record<string, never> | { cardDefault: "folded" }) => {
      const at = tidyPositions({ cards: [card("r", 0, 0), card("a", 0, 0), card("b", 0, 0)], notes, display });
      return at.get("b")!.y - at.get("a")!.y;
    };
    expect(gap({ cardDefault: "folded" })).toBeLessThan(gap({}));
    expect(gap({ cardDefault: "folded" })).toBeGreaterThanOrEqual(FOLDED_CARD_H);
  });

  it("leaves cards inside a section where they are and starts below the section", () => {
    const section = { id: "s", x: 0, y: 0, width: 600, height: 400, title: "S" };
    const at = tidyPositions({
      cards: [card("in", 100, 100), card("p", 0, 900), card("q", 0, 1000)],
      notes: [note("in"), note("p"), note("q", "p")], display: {}, sections: [section],
    });
    expect(at.has("in")).toBe(false);
    expect(Math.min(at.get("p")!.y, at.get("q")!.y)).toBeGreaterThanOrEqual(400);
  });

  describe("a parent with many sub-notes wraps into columns, drawn in full or folded into a \"+N\" card", () => {
    const kids = (n: number) => Array.from({ length: n }, (_, i) => `w${String(i + 1).padStart(2, "0")}`);
    const notes = (n: number) => [note("r"), ...kids(n).map((id, i) => note(id, "r", String(i).padStart(3, "0")))];
    const columns = (at: Map<string, { x: number; y: number }>, ids: string[]) => new Set(ids.map((id) => at.get(id)!.x)).size;
    // A tree board draws the first 8 sub-notes of 12 (lib/boardTree TREE_CHILD_PAGE); the rest hide behind "+4".
    const tree = computeBoardTree({ nodes: notes(12), rootId: "r", depth: 2, choices: { open: [], closed: [] }, budget: 100 });
    const treeFolded = foldedSubNoteCounts(tree);
    const drawn = tree.flatMap((entry) => entry.kind === "note" && entry.parentId === "r" ? [entry.id] : []);
    const folded = () => tidyPositions({ cards: [card("r", 0, 0), ...drawn.map((id, i) => card(id, 300, i * 140))], notes: notes(12), display: {}, folded: treeFolded });

    it("12 sub-notes with 8 drawn on a tree board are wrapped, not left as one tall column", () => {
      expect(treeFolded).toEqual(new Map([["r", 4]]));
      expect(columns(folded(), drawn)).toBeGreaterThan(1);
    });

    it("all 12 drawn are wrapped too", () => {
      const at = tidyPositions({ cards: [card("r", 0, 0), ...kids(12).map((id, i) => card(id, 300, i * 140))], notes: notes(12), display: {} });
      expect(columns(at, kids(12))).toBeGreaterThan(1);
    });

    it("8 sub-notes in all stay one column", () => {
      const at = tidyPositions({ cards: [card("r", 0, 0), ...kids(8).map((id, i) => card(id, 300, i * 140))], notes: notes(8), display: {} });
      expect(columns(at, kids(8))).toBe(1);
    });

    it("a board that is not a tree, with 4 of the 12 sub-notes placed by hand, keeps them in one column", () => {
      const at = tidyPositions({ cards: [card("r", 0, 0), ...kids(4).map((id, i) => card(id, 300, i * 140))], notes: notes(12), display: {} });
      expect(columns(at, kids(4))).toBe(1);
    });

    it("tidying again gives the same places", () => {
      const first = folded();
      const again = tidyPositions({ cards: [...first].map(([nodeId, at]) => card(nodeId, at.x, at.y)), notes: notes(12), display: {}, folded: treeFolded });
      expect(again).toEqual(first);
    });
  });

  it("every card gets a place, no two overlap (cards up to a grid cell), even with a parent loop (random boards)", () => {
    fc.assert(fc.property(
      fc.integer({ min: 1, max: 30 }).chain((n) => fc.tuple(...Array.from({ length: n }, () => fc.record({
        parent: fc.integer({ min: -1, max: n - 1 }), w: fc.integer({ min: 120, max: 260 }), h: fc.integer({ min: 44, max: 200 }),
      })))),
      (specs) => {
        const notes = specs.map((s, i) => note(`n${i}`, s.parent >= 0 ? `n${s.parent}` : null, String(i).padStart(3, "0")));
        const cards = specs.map((s, i) => card(`n${i}`, (i * 37) % 500, (i * 91) % 700, { width: s.w, height: s.h }));
        const at = tidyPositions({ cards, notes, display: {} });
        expect(at.size).toBe(cards.length);
        const r = cards.map((c) => ({ id: c.nodeId, ...at.get(c.nodeId)!, w: c.width!, h: c.height! }));
        for (let i = 0; i < r.length; i++) for (let j = i + 1; j < r.length; j++) {
          const a = r[i]!; const b = r[j]!;
          expect(a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y, `${a.id}/${b.id}`).toBe(true);
        }
      },
    ));
  });
});

// One tidy-up is one write: the board's history records the positions once before it runs
// (KnowledgeWorkspace.runArrange), so a single undo puts every card back.
import { vi } from "vitest";
import { useCanvasActions } from "../hooks/useCanvasActions";
import type { Canvas } from "../lib/api";

describe("tidy up as an action", () => {
  const useActions = (saveCanvasData: (id: string, data: unknown) => void, board: Canvas, notes: ContentNode[], foldedSubNotes?: ReadonlyMap<string, number>) => useCanvasActions({
    data: { nodes: notes } as unknown as Bootstrap, online: true, selectedId: null, activeCanvas: board,
    saveCanvasData, placeCanvasNode: async () => {}, placeExistingNote: async () => true,
    selectCanvas: () => {}, createCanvas: async () => null, setCanvasNavStack: () => {}, display: {}, foldedSubNotes,
  });

  it("saves the whole new arrangement once, keeping sizes and other fields", async () => {
    const save = vi.fn();
    const board = { id: "b", title: "b", created_at: "", updated_at: "", data: { nodes: [card("r", 500, 500, { width: 300, color: "red" }), card("k", 0, 0), card("x", 9, 9)] } } as Canvas;
    await useActions(save, board, [note("r"), note("k", "r"), note("x")]).tidyActiveCanvas();
    expect(save).toHaveBeenCalledTimes(1);
    const saved = save.mock.calls[0]![1] as { nodes: CanvasNodeEntry[] };
    expect(saved.nodes.map((n) => n.nodeId)).toEqual(["r", "k", "x"]);
    expect(saved.nodes[0]).toMatchObject({ width: 300, color: "red" });
    expect(saved.nodes[1]!.x).toBeGreaterThan(saved.nodes[0]!.x);
  });

  it("counts the sub-notes the tree folds into \"+N\" when it decides to wrap", async () => {
    const kids = Array.from({ length: 8 }, (_, i) => `w${i}`);
    const notes = [note("r"), ...Array.from({ length: 12 }, (_, i) => note(`w${i}`, "r", String(i).padStart(3, "0")))];
    const board = { id: "b", title: "b", created_at: "", updated_at: "", data: { nodes: [card("r", 0, 0), ...kids.map((id, i) => card(id, 300, i * 140))] } } as Canvas;
    const columnsAfter = async (save: ReturnType<typeof vi.fn>, tidy: () => Promise<void>) => {
      await tidy();
      const saved = save.mock.calls[0]![1] as { nodes: CanvasNodeEntry[] };
      return new Set(saved.nodes.filter((n) => n.nodeId !== "r").map((n) => n.x)).size;
    };
    const plain = vi.fn();
    const asTree = vi.fn();
    const plainActions = useActions(plain, board, notes);
    const treeActions = useActions(asTree, board, notes, new Map([["r", 4]]));
    expect(await columnsAfter(plain, plainActions.tidyActiveCanvas)).toBe(1);
    expect(await columnsAfter(asTree, treeActions.tidyActiveCanvas)).toBeGreaterThan(1);
  });
});
