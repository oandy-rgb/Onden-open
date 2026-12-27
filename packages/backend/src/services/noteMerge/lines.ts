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
/** Whether half of the lines of the shorter one stand in both. */
function halfHeld(was: readonly string[], now: readonly string[]): boolean {
  const held = new Set(now), before = new Set(was);
  return 2 * [...before].filter((line) => held.has(line)).length >= Math.min(before.size, held.size);
}

/** The same paragraph, edited by lines: recognisably it, or still holding half of the lines of the shorter one as they were. */
function sameByLines(was: Unit, now: Unit): boolean {
  return sameParagraph(was, now) || halfHeld(linesOf(was), linesOf(now));
}

/** Whether a text is one paragraph of `kind` when read again. */
function isOne(text: string, kind: Unit["kind"]): boolean {
  const { lead, units } = splitUnits(text);
  return lead === "" && units.length === 1 && units[0]!.kind === kind;
}

/** Where a side has a base paragraph now: paragraphs [at, at + count) of the side, more than one where it made several list items of one. */
type Rewrite = { at: number; count: number };

/** A line break alone after a paragraph: what follows was a line of the same block before a marker made it a paragraph of its own. */
const runsOn = (u: Unit) => /^\r?\n$/.test(u.gap);

/** Where `side` has the base paragraphs it rewrote, for those between the same two kept ones: taken in order where there are as many, and one that
 *  became several with no blank line between, half of its lines as they were. */
function rewrites(base: readonly Unit[], side: readonly Unit[]): Map<number, Rewrite> {
  const found = new Map<number, Rewrite>();
  const kept = keptPairs(base, side);
  if (!kept) return found; // paragraphs changed places: the same number of them says nothing about which is which
  let i = 0, j = 0;
  for (const [bi, sj] of [...kept, [base.length, side.length] as const]) {
    if (bi - i === sj - j) {
      for (let k = 0; i + k < bi; k++) {
        const [was, now] = [base[i + k]!, side[j + k]!];
        if (ofLines(was) && was.kind === now.kind && sameByLines(was, now)) found.set(i + k, { at: j + k, count: 1 });
      }
    } else if (bi - i === 1 && sj - j > 1) {
      const run = side.slice(j, sj);
      if ([base[i]!, ...run].every(ofLines) && run.slice(0, -1).every(runsOn) && halfHeld(linesOf(base[i]!), run.flatMap(linesOf))) found.set(i, { at: j, count: run.length });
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
  const agreed = docs.map((d) => d.units.map((u) => u.text + u.gap));
  was.forEach((paragraph, i) => {
    const among = sides.flatMap((s, k) => {
      const here = found[k]!.get(i);
      if (!here) return [];
      const units = docs[k]!.units.slice(here.at, here.at + here.count), { gap } = units.at(-1)!;
      const text = units.map((u) => u.text + u.gap).join("").slice(0, gap ? -gap.length : undefined);
      return [{ k, ...here, gap, side: { writer: s.writer, text: spread(text) } }];
    });
    if (among.length < 2 || once.get(paragraph.key) !== 1) return;
    let all: BodyMerge | null = null; // merged with nothing to ask is the same whoever is first
    const written = among.map((mine): string | null => {
      const merged: BodyMerge | null = all ?? merge(spread(paragraph.text), [mine.side, ...among.filter((o) => o !== mine).map((o) => o.side)]);
      if (merged?.clean) all = merged;
      return merged && gather(merged.merged);
    });
    // Several paragraphs (`- ` on two lines makes two items) are taken only as what all of them wrote. Asked about, one of the two would read as a new
    // paragraph beside the other's version of itself: then each keeps the paragraph as they wrote it, and that is what is asked.
    if (!all && !written.every((text) => text !== null && isOne(text, paragraph.kind))) return;
    among.forEach(({ k, at, count, gap }, n) => {
      agreed[k]!.fill("", at, at + count);
      agreed[k]![at] = written[n]! + gap;
    });
  });
  return sides.map((s, k) => ({ writer: s.writer, text: docs[k]!.lead + agreed[k]!.join("") }));
}
