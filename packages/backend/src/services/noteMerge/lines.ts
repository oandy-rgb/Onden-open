// Two writers in one paragraph, each on lines of their own (a single line break shows as a new line, so a person sees two lines, not one paragraph):
// both keep what they wrote. The lines of the paragraph are merged as the paragraphs of a text, by the same merge; a line is still one writer's or
// the other's, never mixed. A table and a code block stay one unit (docs/architecture/proposals/eg-walker-step3-2026-12-24.md §8).
import { keyCounts } from "./check.js";
import { keptPairs, type MergeSide } from "./compose.js";
import { sameParagraph } from "./same.js";
import { splitUnits, type BodyMerge, type Unit } from "../eventLog/index.js";

/** A unit holds no blank line, so putting one after every line and taking it away again gives the same text back. */
const spread = (text: string) => text.replace(/\n/g, "\n\n");
const gather = (text: string) => text.replace(/\n\n/g, "\n");

const ofLines = (u: Unit) => u.kind !== "table" && u.kind !== "code";

const linesOf = (u: Unit) => u.key.split("\n");
/** The same paragraph, edited by lines: recognisably it, or still holding half of the lines of the shorter one as they were. */
function sameByLines(was: Unit, now: Unit): boolean {
  if (sameParagraph(was, now)) return true;
  const held = new Set(linesOf(now)), before = new Set(linesOf(was));
  return 2 * [...before].filter((line) => held.has(line)).length >= Math.min(before.size, held.size);
}

/** Which paragraph of `side` is base paragraph `i` rewritten, for those between the same two kept ones, taken in order. */
function rewrites(base: readonly Unit[], side: readonly Unit[]): Map<number, number> {
  const found = new Map<number, number>();
  let i = 0, j = 0;
  for (const [bi, sj] of [...(keptPairs(base, side) ?? []), [base.length, side.length] as const]) {
    if (bi - i === sj - j) {
      for (let k = 0; i + k < bi; k++) {
        const [was, now] = [base[i + k]!, side[j + k]!];
        if (ofLines(was) && was.kind === now.kind && sameByLines(was, now)) found.set(i + k, j + k);
      }
    }
    [i, j] = [bi + 1, sj + 1];
  }
  return found;
}

/**
 * `sides` with every paragraph several of them rewrote holding the lines all of them wrote there; a line two of them changed stays each side's own, so
 * their versions of the paragraph then differ in that line alone. `merge` is the merge this is part of, the first side winning.
 */
export function agreeOnLines(base: string, sides: readonly MergeSide[], merge: (base: string, sides: readonly MergeSide[]) => BodyMerge | null): readonly MergeSide[] {
  const was = splitUnits(base).units;
  const docs = sides.map((s) => splitUnits(s.text));
  if (sides.length < 2 || ![was, ...docs.map((d) => d.units)].some((units) => units.some((u) => ofLines(u) && u.text.includes("\n")))) return sides;
  const once = keyCounts(was);
  const found = docs.map((d) => rewrites(was, d.units));
  const agreed = docs.map((d) => d.units.map((u) => u.text));
  was.forEach((paragraph, i) => {
    const among = sides.flatMap((s, k) => {
      const at = found[k]!.get(i);
      return at === undefined ? [] : [{ k, at, side: { writer: s.writer, text: spread(docs[k]!.units[at]!.text) } }];
    });
    if (among.length < 2 || once.get(paragraph.key) !== 1) return;
    let all: BodyMerge | null = null; // merged with nothing to ask is the same whoever is first
    for (const mine of among) {
      const merged: BodyMerge | null = all ?? merge(spread(paragraph.text), [mine.side, ...among.filter((o) => o !== mine).map((o) => o.side)]);
      if (merged?.clean) all = merged;
      if (merged) agreed[mine.k]![mine.at] = gather(merged.merged);
    }
  });
  return sides.map((s, k) => ({ writer: s.writer, text: docs[k]!.lead + docs[k]!.units.map((u, n) => agreed[k]![n]! + u.gap).join("") }));
}
