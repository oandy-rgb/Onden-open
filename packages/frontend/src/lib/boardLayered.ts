// Layered layout for "tidy up" (lib/boardTidy): parent-and-sub-note links that may
// give a note more than one parent (shortcuts, lib/boardLinks) laid out left to
// right in the three Sugiyama steps:
//   1. layers: a card goes one column right of its deepest parent;
//   2. order: each column starts in the sidebar's order (depth-first from the
//      roots), then barycenter sweeps keep any order with fewer crossings;
//   3. coordinates: every column shares one left edge (the widest card before it
//      plus the gap, so a parent line's trunk always runs in empty space), and
//      within a column cards are pulled towards their neighbours' middles without
//      overlapping (least squares under "keep order and gap", solved exactly by
//      pool-adjacent-violators), ending with parents centred on their sub-notes.
// A link that skips columns reserves a thin slot in each column it crosses, so its
// line (lib/parentEdgeGeometry parentLinePlan) finds a free row to cross in.
//
// A parent with many sub-notes would make one very tall column. When at least
// WRAP_MIN of a parent's sub-notes head plain subtrees (sub-notes a tree board
// folds into a "+N" card, `unseen`, count: that column is as tall as one that
// draws them) (a single parent each,
// all the way down), those subtrees are laid out as trees (lib/treeLayout) and
// placed in a block of several columns read top to bottom, then left to right,
// whose shape is as close to TARGET_RATIO as the counts allow. Lines reach the
// block's columns as a comb hung from a row above it (lib/parentEdgeGeometry).
//
// Pure and deterministic: the same input gives the same positions.

import { layoutForest } from "./treeLayout";

type Box = { width: number; height: number };
type Point = { x: number; y: number };

/** Sub-notes that head plain subtrees, from this many on, are wrapped into a block. */
const WRAP_MIN = 10;
/** Height over width a wrapped block aims for (boards are viewed on landscape screens). */
const TARGET_RATIO = 0.75;
/** Rows of a wrapped block are this far apart (cards breathe; no line runs along the gap since the comb). */
const BLOCK_ROW_GAP = 48;
/** Height of the slot a column-skipping link reserves in each column it crosses. */
const SKIP_SLOT_H = 24;
const SWEEPS = 6;

type LayeredLayout = {
  positions: Map<string, Point>;
  /** Lowest edge of any card; 0 when nothing was laid out. */
  bottom: number;
};

type Vertex = {
  key: string;
  kind: "card" | "block" | "skip";
  width: number;
  height: number;
  layer: number;
  /** Block contents: each card's place relative to the block's top-left. */
  cells?: Map<string, Point>;
};

/** Least-squares nondecreasing fit (pool adjacent violators). */
function isotonic(values: number[]): number[] {
  const blocks: Array<{ sum: number; count: number }> = [];
  for (const v of values) {
    blocks.push({ sum: v, count: 1 });
    while (blocks.length > 1) {
      const b = blocks[blocks.length - 1]!;
      const a = blocks[blocks.length - 2]!;
      if (a.sum / a.count <= b.sum / b.count) break;
      blocks.splice(blocks.length - 2, 2, { sum: a.sum + b.sum, count: a.count + b.count });
    }
  }
  return blocks.flatMap((b) => Array<number>(b.count).fill(b.sum / b.count));
}

/** Tops for one column, in order, each as near its wish as "in order, `gap` apart" allows. */
function placeColumn(heights: number[], wishedTops: number[], gap: number): number[] {
  const offsets: number[] = [];
  heights.forEach((_, i) => { offsets[i] = i === 0 ? 0 : offsets[i - 1]! + heights[i - 1]! + gap; });
  const fit = isotonic(wishedTops.map((top, i) => top - offsets[i]!));
  return fit.map((z, i) => z + offsets[i]!);
}

/** Crossings between two neighbouring columns, given each link's two positions. */
function crossingsBetween(pairs: Array<[number, number]>): number {
  let count = 0;
  for (let i = 0; i < pairs.length; i++) for (let j = i + 1; j < pairs.length; j++) {
    const [a, b] = pairs[i]!; const [c, d] = pairs[j]!;
    if ((a - c) * (b - d) < 0) count++;
  }
  return count;
}

/** Subtrees side by side in columns, top to bottom then left to right, shaped near TARGET_RATIO. */
function wrapBlock(boxes: Array<{ cells: Map<string, Point>; width: number; height: number }>, colGap: number): Vertex {
  const n = boxes.length;
  let best: { cols: number; rows: number; score: number } | null = null;
  for (let cols = 1; cols <= n; cols++) {
    const rows = Math.ceil(n / cols);
    if (cols > 1 && Math.ceil(n / rows) < cols) continue; // same shape as a smaller count
    const colWidths = Array.from({ length: cols }, (_, c) => Math.max(0, ...boxes.slice(c * rows, c * rows + rows).map((b) => b.width)));
    const rowHeights = Array.from({ length: rows }, (_, r) => Math.max(0, ...boxes.filter((_, i) => i % rows === r).map((b) => b.height)));
    const width = colWidths.reduce((s, w) => s + w, 0) + (cols - 1) * colGap;
    const height = rowHeights.reduce((s, h) => s + h, 0) + (rows - 1) * BLOCK_ROW_GAP;
    const score = Math.abs(Math.log(height / width / TARGET_RATIO));
    if (!best || score < best.score - 1e-9) best = { cols, rows, score };
  }
  const { cols, rows } = best!;
  const colX: number[] = []; const rowY: number[] = [];
  for (let c = 0, x = 0; c < cols; c++) {
    colX[c] = x;
    x += Math.max(0, ...boxes.slice(c * rows, c * rows + rows).map((b) => b.width)) + colGap;
  }
  for (let r = 0, y = 0; r < rows; r++) {
    rowY[r] = y;
    y += Math.max(0, ...boxes.filter((_, i) => i % rows === r).map((b) => b.height)) + BLOCK_ROW_GAP;
  }
  const cells = new Map<string, Point>();
  let width = 0; let height = 0;
  boxes.forEach((box, i) => {
    const at = { x: colX[Math.floor(i / rows)]!, y: rowY[i % rows]! };
    for (const [id, p] of box.cells) cells.set(id, { x: at.x + p.x, y: at.y + p.y });
    width = Math.max(width, at.x + box.width);
    height = Math.max(height, at.y + box.height);
  });
  return { key: "", kind: "block", width, height, layer: 0, cells };
}

/**
 * Positions (top-left) for `ids`, linked by `children` (parent → sub-notes in
 * drawing order; only links between listed ids count). Groups of linked cards
 * stack top to bottom in the order their first card appears in `ids`.
 * A link that would close a loop is ignored (first found from `ids` order).
 */
export function layoutLayered({ ids, children, unseen, sizeOf, colGap, rowGap, groupGap }: {
  ids: readonly string[];
  children: ReadonlyMap<string, readonly string[]>;
  /** Per parent, how many of its sub-notes are folded into a "+N" card, not among `ids`: they count towards wrapping, they get no place. */
  unseen?: ReadonlyMap<string, number>;
  sizeOf: (id: string) => Box;
  colGap: number;
  rowGap: number;
  groupGap: number;
}): LayeredLayout {
  const index = new Map(ids.map((id, i) => [id, i]));
  // Links between listed cards, without loops: depth-first from `ids` order, a link back onto the path is dropped.
  const kids = new Map<string, string[]>();
  {
    const state = new Map<string, 1 | 2>();
    const visit = (id: string) => {
      state.set(id, 1);
      const keep: string[] = [];
      for (const child of new Set(children.get(id) ?? [])) {
        if (!index.has(child) || child === id || state.get(child) === 1) continue;
        keep.push(child);
        if (!state.has(child)) visit(child);
      }
      kids.set(id, keep);
      state.set(id, 2);
    };
    for (const id of ids) if (!state.has(id)) visit(id);
  }
  const parents = new Map<string, string[]>(ids.map((id) => [id, []]));
  for (const id of ids) for (const child of kids.get(id)!) parents.get(child)!.push(id);

  // Groups of cards linked to each other, in order of their first card.
  const group = new Map<string, number>();
  const groups: string[][] = [];
  for (const id of ids) {
    if (group.has(id)) continue;
    const members: string[] = [];
    const stack = [id];
    group.set(id, groups.length);
    while (stack.length) {
      const at = stack.pop()!;
      members.push(at);
      for (const next of [...kids.get(at)!, ...parents.get(at)!]) if (!group.has(next)) { group.set(next, groups.length); stack.push(next); }
    }
    groups.push(members.sort((a, b) => index.get(a)! - index.get(b)!));
  }

  const positions = new Map<string, Point>();
  let cursor = 0;
  let bottom = 0;
  for (const members of groups) {
    const laid = layoutGroup(members, kids, parents, unseen, sizeOf, colGap, rowGap);
    for (const [id, p] of laid.positions) positions.set(id, { x: p.x, y: p.y + cursor });
    bottom = cursor + laid.height;
    cursor = bottom + groupGap;
  }
  return { positions, bottom };
}

function layoutGroup(
  members: readonly string[],
  kids: ReadonlyMap<string, readonly string[]>,
  parents: ReadonlyMap<string, readonly string[]>,
  unseen: ReadonlyMap<string, number> | undefined,
  sizeOf: (id: string) => Box,
  colGap: number,
  rowGap: number,
): { positions: Map<string, Point>; height: number } {
  // Plain subtrees: one parent, and so is everything below.
  const plain = new Map<string, boolean>();
  const isPlain = (id: string): boolean => {
    const known = plain.get(id);
    if (known !== undefined) return known;
    const value = parents.get(id)!.length === 1 && kids.get(id)!.every(isPlain);
    plain.set(id, value);
    return value;
  };
  // Kahn's order (ties by reading order): parents before their sub-notes.
  const topo: string[] = [];
  {
    const waiting = new Map(members.map((id) => [id, parents.get(id)!.length]));
    const ready = members.filter((id) => waiting.get(id) === 0);
    while (ready.length) {
      const id = ready.shift()!;
      topo.push(id);
      for (const child of kids.get(id)!) {
        const left = waiting.get(child)! - 1;
        waiting.set(child, left);
        if (left === 0) ready.push(child);
      }
    }
  }

  // Wrap a parent's many plain subtrees into a block vertex.
  const absorbed = new Set<string>();
  const blockOf = new Map<string, { vertex: Vertex; heads: Set<string> }>();
  for (const id of topo) {
    if (absorbed.has(id)) continue;
    const heads = kids.get(id)!.filter(isPlain);
    if (heads.length === 0 || heads.length + (unseen?.get(id) ?? 0) < WRAP_MIN) continue;
    const boxes = heads.map((head) => {
      const tree = layoutForest({ roots: [head], childIds: kids, sizeOf, colGap, rowGap });
      const cells = tree.positions;
      for (const cell of cells.keys()) absorbed.add(cell);
      const width = Math.max(...[...cells].map(([cell, p]) => p.x + sizeOf(cell).width));
      return { cells, width, height: tree.bottom };
    });
    const vertex = wrapBlock(boxes, colGap);
    vertex.key = `\u0000block:${id}`;
    blockOf.set(id, { vertex, heads: new Set(heads) });
  }

  // The graph that is layered: cards not in a block, plus the blocks.
  const vertices = new Map<string, Vertex>();
  const out = new Map<string, string[]>();
  const into = new Map<string, string[]>();
  const addEdge = (from: string, to: string) => { out.get(from)!.push(to); into.get(to)!.push(from); };
  const order = topo.filter((id) => !absorbed.has(id));
  for (const id of order) {
    const size = sizeOf(id);
    vertices.set(id, { key: id, kind: "card", width: size.width, height: size.height, layer: 0 });
    out.set(id, []); into.set(id, []);
    const block = blockOf.get(id);
    if (block) { vertices.set(block.vertex.key, block.vertex); out.set(block.vertex.key, []); into.set(block.vertex.key, []); }
  }
  for (const id of order) {
    const block = blockOf.get(id);
    let blockAdded = false;
    for (const child of kids.get(id)!) {
      if (block?.heads.has(child)) {
        if (!blockAdded) { addEdge(id, block.vertex.key); blockAdded = true; }
      } else if (!absorbed.has(child)) addEdge(id, child);
    }
  }

  // 1. Layers: longest path from the roots (`order` is topological, blocks right after their parent).
  const sequence = order.flatMap((id) => (blockOf.has(id) ? [id, blockOf.get(id)!.vertex.key] : [id]));
  for (const key of sequence) {
    const v = vertices.get(key)!;
    v.layer = Math.max(0, ...into.get(key)!.map((p) => vertices.get(p)!.layer + 1));
  }
  // Column-skipping links get one slot per column crossed.
  for (const key of sequence) {
    const targets = out.get(key)!;
    targets.forEach((target, i) => {
      const span = vertices.get(target)!.layer - vertices.get(key)!.layer;
      if (span <= 1) return;
      let prev = key;
      for (let step = 1; step < span; step++) {
        const slot = `\u0000skip:${key}>${target}:${step}`;
        vertices.set(slot, { key: slot, kind: "skip", width: 0, height: SKIP_SLOT_H, layer: vertices.get(key)!.layer + step });
        out.set(slot, []); into.set(slot, [prev]);
        if (prev === key) targets[i] = slot; else out.get(prev)!.push(slot);
        prev = slot;
      }
      out.get(prev)!.push(target);
      const back = into.get(target)!;
      back[back.indexOf(key)] = prev;
    });
  }

  // 2. Order: depth-first from the roots, children in drawing order.
  const layers: string[][] = [];
  {
    const seen = new Set<string>();
    const visit = (key: string) => {
      if (seen.has(key)) return;
      seen.add(key);
      (layers[vertices.get(key)!.layer] ??= []).push(key);
      for (const next of out.get(key)!) visit(next);
    };
    for (const key of sequence) if (into.get(key)!.length === 0) visit(key);
  }
  const posIn = (layer: string[]) => new Map(layer.map((key, i) => [key, i]));
  const crossings = (ls: string[][]) => {
    let total = 0;
    for (let i = 1; i < ls.length; i++) {
      const up = posIn(ls[i - 1]!); const here = posIn(ls[i]!);
      const pairs: Array<[number, number]> = [];
      for (const key of ls[i]!) for (const p of into.get(key)!) pairs.push([up.get(p)!, here.get(key)!]);
      total += crossingsBetween(pairs);
    }
    return total;
  };
  let best = layers.map((l) => [...l]);
  let bestCount = crossings(best);
  const current = layers.map((l) => [...l]);
  const sortBy = (layer: string[], neighbours: (key: string) => readonly string[], ref: Map<string, number>) => {
    const here = posIn(layer);
    const bary = new Map(layer.map((key) => {
      const ns = neighbours(key).filter((n) => ref.has(n));
      return [key, ns.length ? ns.reduce((s, n) => s + ref.get(n)!, 0) / ns.length : here.get(key)!];
    }));
    layer.sort((a, b) => bary.get(a)! - bary.get(b)! || here.get(a)! - here.get(b)!);
  };
  for (let sweep = 0; sweep < SWEEPS && bestCount > 0; sweep++) {
    for (let i = 1; i < current.length; i++) sortBy(current[i]!, (k) => into.get(k)!, posIn(current[i - 1]!));
    for (let i = current.length - 2; i >= 0; i--) sortBy(current[i]!, (k) => out.get(k)!, posIn(current[i + 1]!));
    const count = crossings(current);
    if (count < bestCount) { bestCount = count; best = current.map((l) => [...l]); }
  }

  // 3. Coordinates. Columns share a left edge; rows by least squares in sweeps.
  const columnX: number[] = [];
  const columnWidth: number[] = [];
  best.forEach((layer, i) => {
    const widest = Math.max(0, ...layer.map((key) => vertices.get(key)!.width));
    columnX[i] = i === 0 ? 0 : columnX[i - 1]! + (columnWidth[i - 1] ?? 0) + colGap;
    columnWidth[i] = widest;
  });
  const top = new Map<string, number>();
  best.forEach((layer) => {
    const tops = placeColumn(layer.map((k) => vertices.get(k)!.height), layer.map(() => 0), rowGap);
    layer.forEach((key, i) => top.set(key, tops[i]!));
  });
  const centre = (key: string) => top.get(key)! + vertices.get(key)!.height / 2;
  const settle = (layer: string[], neighbours: (key: string) => readonly string[]) => {
    const heights = layer.map((k) => vertices.get(k)!.height);
    const wished = layer.map((key, i) => {
      const ns = neighbours(key);
      return ns.length ? ns.reduce((s, n) => s + centre(n), 0) / ns.length - heights[i]! / 2 : top.get(key)!;
    });
    placeColumn(heights, wished, rowGap).forEach((t, i) => top.set(layer[i]!, t));
  };
  for (let sweep = 0; sweep < SWEEPS; sweep++) {
    for (let i = 1; i < best.length; i++) settle(best[i]!, (k) => into.get(k)!);
    for (let i = best.length - 2; i >= 0; i--) settle(best[i]!, (k) => out.get(k)!);
  }

  const positions = new Map<string, Point>();
  let minY = Infinity; let maxY = -Infinity;
  for (const [key, v] of vertices) {
    if (v.kind === "skip") continue;
    const at = { x: columnX[v.layer]!, y: top.get(key)! };
    minY = Math.min(minY, at.y); maxY = Math.max(maxY, at.y + v.height);
    if (v.kind === "card") positions.set(key, at);
    else for (const [id, p] of v.cells!) positions.set(id, { x: at.x + p.x, y: at.y + p.y });
  }
  for (const [id, p] of positions) positions.set(id, { x: Math.round(p.x), y: Math.round(p.y - minY) });
  return { positions, height: Number.isFinite(maxY) ? Math.ceil(maxY - minY) : 0 };
}
