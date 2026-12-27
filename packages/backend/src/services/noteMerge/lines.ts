// Two writers in one paragraph, each on lines of their own (a single line break shows as a new line, so a person sees two lines, not one paragraph):
// both keep what they wrote. The lines of the paragraph are merged as the paragraphs of a text, by the same merge; a line is still one writer's or
// the other's, never mixed. A table and a code block stay one unit (docs/architecture/proposals/eg-walker-step3-2026-12-24.md §8).
import { fenceScanner } from "@onden/markdown";
import { gainsUntyped, keyCounts, losesUntouched } from "./check.js";
import { keptPairs, type MergeSide } from "./compose.js";
import { sameParagraph } from "./same.js";
import { splitUnits, type BodyMerge, type Unit } from "../eventLog/index.js";

/** Putting a blank line after every line and taking it away again gives the same text back, also where a block in a list item has blank lines. */
const spread = (text: string) => text.replace(/\n/g, "\n\n");
const gather = (text: string) => text.replace(/\n\n/g, "\n");

const MARKS = /^(?:[ \t]*(?:>|(?:[-*+]|\d{1,9}[.)])(?=[ \t]|$)))*[ \t]*/;
const opensBlock = (line: string) => fenceScanner({ math: true })(line) === "open";
/** Whether a code or `$$` block begins behind a list or quote mark, or too far in to be read as one away from its item: its lines would be merged one by one. */
const hidesBlock = (u: Unit) => u.text.split("\n").some((line) => {
  const inner = line.replace(MARKS, "");
  return inner !== line && opensBlock(inner) && !opensBlock(line);
});
const ofLines = (u: Unit) => u.kind !== "table" && u.kind !== "code" && !hidesBlock(u);

const linesOf = (u: Unit) => u.key.split("\n");
/** Whether half of the lines of the shorter one stand in both. */
function halfHeld(was: readonly string[], now: readonly string[]): boolean {
  const held = new Set(now), before = new Set(was);
  return 2 * [...before].filter((line) => held.has(line)).length >= Math.min(before.size, held.size);
}

/** More lines than this in a paragraph, and only those that stand as they were are looked for. */
const LINES_READ = 60;

/** Whether half of the lines of `was` are there still, as they were or with something typed before or after them: lines added below make a short
 *  paragraph look like another one, however little was typed in its own. */
function halfTypedOn(was: readonly string[], now: readonly string[]): boolean {
  if (Math.max(was.length, now.length) > LINES_READ) return false;
  const told = was.filter((line) => [...line].length > 1);
  return told.length > 0 && 2 * told.filter((line) => now.some((l) => l.startsWith(line) || l.endsWith(line))).length >= was.length;
}

const heldByLines = (was: readonly string[], now: readonly string[]) => halfHeld(was, now) || halfTypedOn(was, now);

/** The same paragraph, edited by lines: recognisably it, or still holding half of the lines of the shorter one as they were, or of its own typed on. */
export function sameByLines(was: Unit, now: Unit): boolean {
  const [before, after] = [linesOf(was), linesOf(now)];
  return sameParagraph(was, now) || heldByLines(before, after);
}

/** Whether a text is one paragraph of `kind` when read again. */
function isOne(text: string, kind: Unit["kind"]): boolean {
  const { lead, units } = splitUnits(text);
  return lead === "" && units.length === 1 && units[0]!.kind === kind;
}

/** Whether these are the wanted paragraphs, in this order. */
function readsAs(units: readonly Unit[], wanted: readonly Unit[]): boolean {
  return units.length === wanted.length && units.every((u, i) => u.kind === wanted[i]!.kind && u.key === wanted[i]!.key);
}

/** Where a side has a base paragraph now: paragraphs [at, at + count) of the side, more than one where it made several list items of one. */
type Rewrite = { at: number; count: number };

/** A line break alone after a paragraph: what follows was a line of the same block before a marker made it a paragraph of its own. */
const runsOn = (u: Unit) => /^\r?\n$/.test(u.gap);

/** Whether one paragraph became this run of its own kind (a line of a list item made an item): no blank line between, half of its lines as they were. */
const madeSeveral = (was: readonly Unit[], run: readonly Unit[]) => was.length === 1 && run.length > 1 && ofLines(was[0]!)
  && run.every((u) => u.kind === was[0]!.kind) && run.slice(0, -1).every(runsOn) && halfHeld(linesOf(was[0]!), run.flatMap(linesOf));

/** Whether one paragraph was cut by blank lines: what stands there now begins as the same kind and still has half of its lines. */
const cutApart = (was: readonly Unit[], run: readonly Unit[]) => was.length === 1 && run.length > 1 && run.every((u) => ofLines(u) && u.kind !== "heading")
  && run[0]!.kind === was[0]!.kind && linesOf(was[0]!).length > 1 && heldByLines(linesOf(was[0]!), run.flatMap(linesOf));

/** More paragraphs than this between two kept ones, on either side, is a text written anew: nobody looks which is which. */
const LOOKED_THROUGH = 60;

/** Which of `run` is which of `was`, with paragraphs added or removed among them: those that can be told, each being the only one like the other. */
function toldApart(was: readonly Unit[], run: readonly Unit[]): [number, number][] {
  if (Math.min(was.length, run.length) === 0 || Math.max(was.length, run.length) > LOOKED_THROUGH) return [];
  const like = was.map((w) => run.flatMap((now, k) => (ofLines(w) && w.kind === now.kind && sameByLines(w, now) ? [k] : [])));
  const pairs = like.flatMap((ks, i): [number, number][] => (ks.length === 1 && like.every((other, o) => o === i || !other.includes(ks[0]!)) ? [[i, ks[0]!]] : []));
  return pairs.every(([, k], n) => n === 0 || k > pairs[n - 1]![1]) ? pairs : [];
}

/** Where `side` has the base paragraphs it rewrote, for those between the same two kept ones: one that became several as all of them, else in order
 *  where there are as many, or those that can be told apart. */
function rewrites(base: readonly Unit[], side: readonly Unit[]): Map<number, Rewrite> {
  const found = new Map<number, Rewrite>();
  const kept = keptPairs(base, side);
  if (!kept) return found; // paragraphs changed places: the same number of them says nothing about which is which
  let i = 0, j = 0;
  for (const [bi, sj] of [...kept, [base.length, side.length] as const]) {
    const was = base.slice(i, bi), run = side.slice(j, sj);
    if (madeSeveral(was, run) || cutApart(was, run)) {
      found.set(i, { at: j, count: run.length });
    } else {
      const pairs = was.length !== run.length ? toldApart(was, run)
        : was.flatMap((w, k): [number, number][] => (ofLines(w) && w.kind === run[k]!.kind && sameByLines(w, run[k]!) ? [[k, k]] : []));
      for (const [w, k] of pairs) found.set(i + w, { at: j + k, count: 1 });
    }
    [i, j] = [bi + 1, sj + 1];
  }
  return found;
}

/**
 * `sides` with every paragraph several of them rewrote holding the lines all of them wrote there; a line two of them changed stays each side's own, so
 * their versions of the paragraph then differ in that line alone. `merge` is the merge this is part of, the first side winning.
 *
 * A paragraph is merged here away from what stands around it, so each side is read again with the answers in it. The sides are left as they were written
 * where one of them reads as anything else there (a line put under a list item with no blank line between becomes that item's), or now holds
 * something no other writer typed: one that joined the next paragraph to this one, or moved the break between them, has a line here that is there still
 * for the others, or that another removed.
 */
export function agreeOnLines(base: string, sides: readonly MergeSide[], merge: (base: string, sides: readonly MergeSide[]) => BodyMerge | null): readonly MergeSide[] {
  const was = splitUnits(base).units;
  const docs = sides.map((s) => splitUnits(s.text));
  if (sides.length < 2 || ![was, ...docs.map((d) => d.units)].some((units) => units.some((u) => ofLines(u) && u.text.includes("\n")))) return sides;
  const once = keyCounts(was);
  const found = docs.map((d) => rewrites(was, d.units));
  const agreed = docs.map((d) => d.units.map((u) => u.text + u.gap));
  const wanted = docs.map((d) => d.units.map((u): readonly Unit[] => [u]));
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
      wanted[k]!.fill([], at, at + count);
      wanted[k]![at] = splitUnits(written[n]!).units;
    });
  });
  const texts = docs.map((d, k) => d.lead + agreed[k]!.join(""));
  const read = texts.map((text) => splitUnits(text).units), written = docs.map((d) => d.units);
  const theirs = (units: readonly Unit[], k: number) => {
    const others = written.filter((_, o) => o !== k);
    return !gainsUntyped(was, written[k]!, units, others) && !losesUntouched(was, written[k]!, units, others);
  };
  return read.every((units, k) => readsAs(units, wanted[k]!.flat()) && theirs(units, k)) ? sides.map((s, k) => (texts[k] === s.text ? s : { writer: s.writer, text: texts[k]! })) : sides;
}
