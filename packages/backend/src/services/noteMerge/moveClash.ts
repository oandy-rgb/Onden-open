// Two sides that want different things for one paragraph's place, and what whoever did not get theirs is told
// (docs/architecture/proposals/blocks-moves-conflicts-2026-12-24.md §4.4). PURE.
//
//   moveBeatsJoin(base, docs, reads)   a side joined paragraphs another side dragged apart: the join is undone, the drag stands
//   laterMoveStands(reads)             two sides dragged one paragraph: whoever dragged it last keeps their place
//   putElsewhere(reads, r, lost, order)  of what `r` lost, what did not end up where it had put it; overruledNotes says so
import { cutToUnits } from "@onden/markdown";
import { keyCounts } from "./check.js";
import { laterDrag, type Drag } from "../blockMoves/index.js";
import type { Doc, Unit } from "../eventLog/index.js";
import { MOVE_NOTE_PREVIEW } from "../../spine/bodyEditMoves.js";
import type { MoveNote } from "@onden/contract";

/** A note before the merge it is of is known (moved.ts gives it its key). */
type Told = Omit<MoveNote, "key">;

const noteOn = (kind: Told["kind"], u: Unit): Told => {
  const line = u.text.split("\n", 1)[0]!;
  // no half of a surrogate pair at the end
  return { kind, preview: cutToUnits(line, MOVE_NOTE_PREVIEW) };
};

/** What this file needs to know of one side read against the base (moved.ts). */
type Placed = {
  /** the base paragraphs it moved */
  moved: Set<number>;
  /** the drag that moved them, for those its records name */
  drags: ReadonlyMap<number, Drag>;
  /** the base paragraphs in the side's order */
  sequence: readonly number[];
};

/** What joining paragraphs leaves between them: the blank line gone, then the line end, or a space in its place. */
const GLUE = ["\n", "", " "];

/** The base paragraphs [from, to) that `v` is, joined and otherwise untouched; null when it is no such join. */
function joinOf(B: readonly Unit[], starts: readonly number[], v: Unit): [number, number] | null {
  for (const from of starts) for (const glue of GLUE) {
    let text = B[from]!.text, to = from + 1;
    while (text.length < v.text.length && to < B.length) text += glue + B[to++]!.text;
    if (to > from + 1 && text === v.text) return [from, to];
  }
  return null;
}

/** Whether the side dragged neighbours of base paragraphs [from, to) apart. */
function draggedApart({ moved, sequence }: Placed, from: number, to: number): boolean {
  const at = new Map(sequence.map((i, k) => [i, k]));
  for (let i = from; i < to - 1; i++) {
    const [a, b] = [at.get(i), at.get(i + 1)];
    if (a !== undefined && b !== undefined && b !== a + 1 && (moved.has(i) || moved.has(i + 1))) return true;
  }
  return false;
}

/** Each side's paragraphs with every join undone that another side dragged apart, and a note for each. A join someone also typed in is none. */
export function moveBeatsJoin(base: Doc, docs: readonly Doc[], reads: readonly Placed[]): { units: Unit[][]; notes: Told[] } {
  const B = base.units, inBase = keyCounts(B), notes: Told[] = [];
  const units = docs.map((doc, k) => {
    const others = reads.filter((r, o) => o !== k && r.moved.size > 0);
    const held = new Set(doc.units.map((u) => u.key));
    return others.length === 0 ? [...doc.units] : doc.units.flatMap((v) => {
      if (inBase.has(v.key)) return [v];
      const starts = B.flatMap((u, i) => (inBase.get(u.key) === 1 && !held.has(u.key) && v.text.startsWith(u.text) ? [i] : []));
      const join = joinOf(B, starts, v);
      if (!join || !others.some((r) => draggedApart(r, ...join))) return [v];
      notes.push(noteOn("join_lost", B[join[0]]!)); // as it stands in the merged text
      return B.slice(...join).map((u, i, all) => (i === all.length - 1 ? { ...u, gap: v.gap } : u));
    });
  });
  return { units, notes };
}

/** Takes from each side the paragraphs another one dragged later, both by their records; says which each lost. Without a record on both sides nobody
 *  can say who was last: those stay with both, and the order fits only if they agree. */
export function laterMoveStands(reads: readonly Placed[]): Array<Set<number>> {
  const lost = reads.map(() => new Set<number>());
  for (const i of new Set(reads.flatMap((r) => [...r.moved]))) {
    const movers = reads.flatMap((r, k) => (r.moved.has(i) ? [{ k, drag: r.drags.get(i) }] : []));
    if (movers.length < 2 || movers.some((m) => !m.drag)) continue;
    const last = movers.reduce((a, b) => (laterDrag(b.drag!, a.drag!) ? b : a));
    for (const { k } of movers) if (k !== last.k) {
      reads[k]!.moved.delete(i);
      lost[k]!.add(i);
    }
  }
  return lost;
}

/** Of what a side lost, the base paragraphs `order` has somewhere else than it did, seen from those that stand as the side had them. */
export function putElsewhere(reads: readonly Placed[], r: Placed, lost: ReadonlySet<number>, order: readonly number[]): Set<number> {
  if (lost.size === 0) return new Set();
  const movedBy = new Set(reads.flatMap((o) => [...o.moved]));
  /** the lost paragraphs in this order, each with how many of those that stand as the side had them are before it */
  const places = (its: readonly number[]) => {
    let before = 0;
    return new Map(its.flatMap((i): Array<[number, number]> => (lost.has(i) ? [[i, before]] : (before += Number(r.moved.has(i) || !movedBy.has(i)), []))));
  };
  const held = new Set(r.sequence), had = places(r.sequence), got = places(order.filter((i) => held.has(i)));
  const elsewhere = new Set([...had].flatMap(([i, before]) => (got.get(i) === before ? [] : [i])));
  // those between the same two: in the side's own order?
  const [mine, now] = [had, got].map((m) => [...m.keys()].filter((i) => !elsewhere.has(i)));
  mine!.forEach((i, k) => { if (now![k] !== i) elsewhere.add(i); });
  return elsewhere;
}

/** A note for each block a side dragged and did not get. */
export function overruledNotes(B: readonly Unit[], { drags }: Placed, elsewhere: ReadonlySet<number>): Told[] {
  return [...elsewhere].sort((a, b) => a - b)
    .filter((i) => !(elsewhere.has(i - 1) && drags.get(i - 1) === drags.get(i)))
    .map((i) => noteOn("moved_twice", B[i]!));
}
