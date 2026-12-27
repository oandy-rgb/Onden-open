// What a side's own records say it moved (spine/bodyEditMoves.ts), as paragraphs of the two texts: in place of guessing it from the order they ended up in,
// which cannot tell which of two neighbours was dragged past the other, nor that a heading was dragged with everything under it. PURE.
import { movedParagraphs, type Drag } from "../blockMoves/index.js";
import type { Doc, Unit } from "../eventLog/index.js";

/** Base paragraphs [from, to) dragged as one section, whose heading has this level. */
type Section = { from: number; to: number; level: number };
type Recorded = { moves: Array<[number, number]>; sections: Section[]; /** base paragraph → what dragged it */ drags: Map<number, Drag> };

/** A heading's level, 1 to 6 (`===` and `---` under a line are 1 and 2), or 0 for a paragraph that is none. */
export function headingLevel(u: Unit): number {
  if (u.kind !== "heading") return 0;
  const marks = /^ {0,3}(#{1,6})(?:\s|$)/.exec(u.text)?.[1];
  return marks ? marks.length : /\n {0,3}=+\s*$/.test(u.text) ? 1 : 2;
}

/** The paragraphs that `length` characters from `start` are, whole, as [first, after the last); null when they are not whole paragraphs. */
function paragraphsAt({ lead, units }: Doc, start: number, length: number): [number, number] | null {
  let first = -1, at = lead.length;
  const end = start + length;
  for (const [i, u] of units.entries()) {
    const stop = at + u.text.length;
    if (first < 0 && at === start) first = i;
    if (first >= 0 && stop === end) return [first, i + 1];
    if (stop > end) return null;
    at = stop + u.gap.length;
  }
  return null;
}

/** Where each paragraph starts. */
function startsOf({ lead, units }: Doc): number[] {
  let at = lead.length;
  return units.map((u) => { const start = at; at += u.text.length + u.gap.length; return start; });
}

/** `records` of `was` for the text `now`, whose paragraphs are `units`: those of `was`, the same objects, with some of the others written differently. */
export function recordsFor(records: readonly Drag[] | undefined, was: Doc, units: readonly Unit[], now: Doc): Drag[] | undefined {
  const before = startsOf(was), after = startsOf(now);
  const nowAt = new Map(units.map((u, k) => [u, after[k]!]));
  const moved = new Map(was.units.flatMap((u, j) => (nowAt.has(u) ? [[before[j]!, nowAt.get(u)!] as const] : [])));
  return records?.map((r) => ({ ...r, at: moved.get(r.at) ?? r.at }));
}

/**
 * The moves of `side` as its records say, each a base paragraph and where it is now. Null when they do not tell the whole story, and the moves are to be
 * guessed: there are none, or the paragraphs they leave out changed places too (a cut and paste, or an app that does not record).
 */
export function recordedMoves(base: Doc, side: Doc, records: readonly Drag[] | undefined): Recorded | null {
  const at = new Map<number, number>(), sections: Section[] = [], drags = new Map<number, Drag>();
  for (const r of records ?? []) {
    const was = paragraphsAt(base, r.from, r.len), now = paragraphsAt(side, r.at, r.len);
    if (!was || !now || now[1] - now[0] !== was[1] - was[0]) continue;
    const pairs = Array.from({ length: was[1] - was[0] }, (_, k): [number, number] => [was[0] + k, now[0] + k]);
    if (pairs.some(([i, j]) => base.units[i]!.key !== side.units[j]!.key)) continue;
    for (const [i, j] of pairs) {
      at.set(i, j);
      drags.set(i, r);
    }
    const level = headingLevel(base.units[was[0]]!);
    if (r.kind === "section" && level) sections.push({ from: was[0], to: was[1], level });
  }
  const taken = new Set(at.values());
  if (at.size === 0 || taken.size !== at.size) return null;
  const left = movedParagraphs(base.units.filter((_, i) => !at.has(i)), side.units.filter((_, j) => !taken.has(j)));
  return left.length ? null : { moves: [...at].sort(([a], [b]) => a - b), sections, drags };
}
