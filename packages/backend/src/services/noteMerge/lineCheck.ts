// What no "merged" answer may do, whichever way it was worked out, and the line merge's answer held to it
// (docs/architecture/proposals/blocks-moves-conflicts-2026-12-24.md §4.2). Read off the texts alone; nothing here is timed.
//
//   checkedLines(base, sides, answer)   the line merge's answer, or the whole text as one conflict where it is wrong
//   losesAChange(base, sides, merged)   an order a side set is gone, the halves of its split are apart, or what it edited was removed
import { stripLineMarker } from "@onden/markdown";
import { breaksTheTexts, keyCounts, tally } from "./check.js";
import { needsBlankLine, stoodIn, wholeConflict, type MergeSide } from "./compose.js";
import { holding, letters, oncePer } from "./cut.js";
import { sameParagraph } from "./same.js";
import { movedParagraphs } from "../blockMoves/index.js";
import { splitUnits, type BodyMerge, type Doc, type Unit } from "../eventLog/index.js";

/** `u`, edited: recognisably the same paragraph, or the same kind still holding half of it. */
function rewriteOf(): (u: Unit, v: Unit) => boolean {
  const holds = holding();
  return (u, v) => sameParagraph(u, v) || (u.kind === v.kind && !!letters(u) && holds([v], letters(u)));
}

/** Words with a letter in them: a list number and the marks of a table or a quote are not. */
export const named = oncePer((u): readonly string[] => u.key.match(/[\p{L}\p{N}]*\p{L}[\p{L}\p{N}]*/gu) ?? []);

/** Whether a side removed a base paragraph altogether: it holds nothing recognisably it, and not one word only that paragraph had. */
function goneIn(base: readonly Unit[], side: readonly Unit[]): (u: Unit) => boolean {
  const owners = tally(base.flatMap((u) => [...new Set(named(u))]));
  const keys = new Set(side.map((u) => u.key)), left = new Set(side.flatMap(named));
  const inBase = new Set(base.map((u) => u.key)), rewritten = side.filter((v) => !inBase.has(v.key));
  // only the whole text of it still inside counts here: short headings share half their character pairs with each other
  return (u) => !keys.has(u.key) && !named(u).some((w) => owners.get(w) === 1 && left.has(w))
    && !rewritten.some((v) => sameParagraph(u, v) || (u.kind === v.kind && letters(v).includes(letters(u))));
}

/** Characters from which a new paragraph found whole inside a base one is a piece cut off it. */
const PIECE = 8;

/** goneIn of each side, worked out when first asked. */
function removedBy(base: readonly Unit[], sides: readonly Doc[]): (side: number) => (u: Unit) => boolean {
  const known: Array<((u: Unit) => boolean) | undefined> = [];
  return (side) => (known[side] ??= goneIn(base, sides[side]!.units));
}

function deletedAndEdited(base: readonly Unit[], sides: readonly Doc[], gone: ReturnType<typeof removedBy>): boolean {
  const inBase = new Set(base.map((u) => u.key)), rewrite = rewriteOf();
  const edited = (u: Unit, v: Unit) => rewrite(u, v) || (u.kind === v.kind && letters(v).length >= PIECE && letters(u).includes(letters(v)));
  const added = sides.map((d) => ({ keys: new Set(d.units.map((v) => v.key)), units: d.units.filter((v) => !inBase.has(v.key)) }));
  // by two sides: one that rewrote a line past recognising is not at odds with itself
  return base.some((u) => added.some(({ keys, units }, k) => !keys.has(u.key) && units.some((v) => edited(u, v)) && sides.some((_, j) => j !== k && gone(j)(u))));
}

/** Whether some side wrote `v` and kept `u` as it was beside it: `v` is then another paragraph, however alike (`Week 1.0`, `Week 1.2`). */
function writtenBeside(sides: readonly Doc[]): (u: Unit, v: Unit) => boolean {
  const written = sides.map((d) => new Set(d.units.map((u) => u.key)));
  return (u, v) => written.some((keys) => keys.has(u.key) && keys.has(v.key));
}

/** base paragraph → where it stands in `text`, made of what `sides` wrote: those found once in both, then the edited ones that have just one candidate. */
function placesIn(base: readonly Unit[], text: readonly Unit[], sides: readonly Doc[]): Map<number, number> {
  const [inBase, inText] = [keyCounts(base), keyCounts(text)];
  const at = new Map(text.map((u, j) => [u.key, j])), edited = rewriteOf();
  const out = new Map<number, number>();
  base.forEach((u, i) => {
    if (inBase.get(u.key) === 1 && inText.get(u.key) === 1) out.set(i, at.get(u.key)!);
  });
  const used = new Set(out.values()), beside = writtenBeside(sides);
  const free = text.flatMap((v, j) => (used.has(j) || inBase.has(v.key) ? [] : [j]));
  const found = base.flatMap((u, i) => (out.has(i) || inText.has(u.key) ? [] : [{ i, js: free.filter((j) => edited(u, text[j]!) && !beside(u, text[j]!)) }]));
  const wanted = tally(found.flatMap((f) => f.js));
  for (const { i, js } of found) if (js.length === 1 && wanted.get(js[0]!) === 1) out.set(i, js[0]!);
  return out;
}

/** Whether two items a side put the other way round both stand in `shown`, but not that side's way round. `base` gives the items in the base's order.
 *  A tree of prefix maxima over the places in `shown`: n log n. */
function swappedAway<K>(base: readonly K[], side: ReadonlyMap<K, number>, shown: ReadonlyMap<K, number>): boolean {
  const both = base.filter((k) => side.has(k) && shown.has(k));
  const rank = new Map([...both].sort((a, b) => shown.get(a)! - shown.get(b)!).map((k, n) => [k, n + 1]));
  const last = new Array<number>(both.length + 1).fill(-1);
  return both.some((j) => {
    for (let k = rank.get(j)! - 1; k > 0; k -= k & -k) if (last[k]! > side.get(j)!) return true;
    for (let k = rank.get(j)!; k <= both.length; k += k & -k) last[k] = Math.max(last[k]!, side.get(j)!);
    return false;
  });
}

const SHINGLE = 4;
/** Every SHINGLE letters or digits in a row that stand once in the whole text, and where. */
function onceShingles(units: readonly Unit[]): Map<string, number> {
  const all = units.flatMap((u) => (u.key.match(/[\p{L}\p{N}]+/gu) ?? [])
    .flatMap((run) => Array.from({ length: Math.max(0, run.length - SHINGLE + 1) }, (_, k) => run.slice(k, k + SHINGLE))));
  const n = tally(all);
  return new Map(all.flatMap((w, k): Array<[string, number]> => (n.get(w) === 1 ? [[w, k]] : [])));
}

/** By paragraph, and by runs of letters for the paragraphs that cannot be told (joined, split, half rewritten). */
function orderLost(base: readonly Unit[], sides: readonly Doc[], merged: Doc): boolean {
  const indices = base.map((_, i) => i), shown = placesIn(base, merged.units, sides);
  const grams = [...onceShingles(base).keys()], shownGrams = onceShingles(merged.units);
  return sides.some((d) => swappedAway(indices, placesIn(base, d.units, [d]), shown) || swappedAway(grams, onceShingles(d.units), shownGrams));
}

/** A side cut one paragraph into two new neighbours: both are shown, and not next to each other. */
function splitApart(base: readonly Unit[], sides: readonly Doc[], merged: Doc): boolean {
  const inBase = new Set(base.map((u) => u.key)), holds = holding();
  const at = new Map(merged.units.map((u, k) => [u.key, k]));
  return sides.some((d) => {
    const held = new Set(d.units.map((u) => u.key));
    const left = base.filter((u) => !held.has(u.key));
    return d.units.some((u, k) => {
      const next = d.units[k + 1];
      if (!next || inBase.has(u.key) || inBase.has(next.key) || !at.has(u.key) || !at.has(next.key) || at.get(next.key) === at.get(u.key)! + 1) return false;
      return !!letters(u) && !!letters(next) && left.some((b) => holds([b], letters(u)) && holds([b], letters(next)));
    });
  });
}

/**
 * The base paragraphs `side` moved whichever way the two texts are read. Of two neighbours that changed places either may be the one that moved: that
 * says nothing about one of them.
 */
export function surelyMoved(base: readonly Unit[], side: readonly Unit[]): number[] {
  const back = new Set(movedParagraphs([...base].reverse(), [...side].reverse()).map(([i]) => base.length - 1 - i));
  return movedParagraphs(base, side).flatMap(([i]) => (back.has(i) ? [i] : []));
}

/** A side moved a paragraph another side removed, and the answer shows it nowhere: the move is dropped unsaid. */
function deletedAndMoved(base: readonly Unit[], sides: readonly Doc[], merged: Doc, gone: ReturnType<typeof removedBy>): boolean {
  const shown = new Set(merged.units.map((u) => u.key));
  const missing = base.flatMap((u, i) => (shown.has(u.key) ? [] : [i]));
  return sides.some((d, k) => {
    const removed = new Set(missing.filter((i) => sides.some((_, j) => j !== k && gone(j)(base[i]!))));
    return removed.size > 0 && surelyMoved(base, d.units).some((i) => removed.has(i));
  });
}

/** How many paragraphs standing out of the base's order are compared with all the others; past them the order is taken as lost. */
const REORDERED_COMPARED = 256;

/** Whether `v` still holds more than half of the clauses of `u`, whole. */
function mostClauses(u: Unit, v: Unit): boolean {
  const clauses = named(u);
  return 2 * clauses.filter((c) => v.key.includes(c)).length > clauses.length;
}

/**
 * Where each base paragraph stands in `text`, by its words: they are all there once, ticked or not, or in the one new paragraph that still holds
 * most of its clauses. Not by likeness: among lines of one pattern a new line reads as any removed one. `text` is made of what `sides` wrote.
 */
function wordPlaces(base: readonly Unit[], said: readonly string[], inBase: ReadonlyMap<string, number>, text: readonly Unit[], sides: readonly Doc[]): Map<number, number> {
  const its = text.map((u) => stripLineMarker(u.key)), beside = writtenBeside(sides);
  const inText = tally(its), at = new Map(its.map((w, j) => [w, j]));
  const fresh = its.flatMap((w, j) => (inBase.has(w) ? [] : [j]));
  const out = new Map<number, number>(), grown: Array<{ i: number; js: number[] }> = [];
  base.forEach((u, i) => {
    const words = said[i]!;
    if (inBase.get(words) !== 1) return;
    if (inText.get(words) === 1) out.set(i, at.get(words)!);
    else if (!inText.has(words) && named(u).length) grown.push({ i, js: fresh.filter((j) => text[j]!.kind === u.kind && mostClauses(u, text[j]!) && !beside(u, text[j]!)) });
  });
  const wanted = tally(grown.flatMap((g) => g.js));
  for (const { i, js } of grown) if (js.length === 1 && wanted.get(js[0]!) === 1) out.set(i, js[0]!);
  return out;
}

/**
 * Two paragraphs the base and every version that holds both have in one order, shown the other way round. Only a paragraph the answer took out of the
 * base's order can be one of such a pair, so each of those is compared with all the others.
 */
function reversedUnasked(base: readonly Unit[], sides: readonly Doc[], merged: Doc, dragged: ReadonlySet<number>): boolean {
  const said = base.map((u) => stripLineMarker(u.key)), inBase = tally(said);
  const places = [merged, ...sides].map((d) => wordPlaces(base, said, inBase, d.units, d === merged ? sides : [d]));
  // where each base paragraph the answer shows stands there and in each version, -1 where it is not
  const shown = base.flatMap((_, i) => (places[0]!.has(i) ? [i] : [])), rows = shown.map((i) => places.map((p) => p.get(i) ?? -1));
  // a version that holds every one of them in the order shown leaves no such pair
  const shownOrder = rows.map((_, n) => n).sort((a, b) => rows[a]![0]! - rows[b]![0]!);
  if (places.slice(1).some((_, k) => shownOrder.every((n, at) => rows[n]![k + 1]! >= 0 && (at === 0 || rows[shownOrder[at - 1]!]![k + 1]! < rows[n]![k + 1]!)))) return false;
  const numbered = (ns: readonly number[]) => ns.map((n) => ({ key: String(n) })) as unknown as Unit[];
  const moved = movedParagraphs(numbered(rows.map((_, n) => n)), numbered(shownOrder));
  if (moved.length > REORDERED_COMPARED) return true;
  return moved.some(([n]) => rows.some((other, m) => {
    if (dragged.has(shown[n]!) && dragged.has(shown[m]!)) return false;
    const [first, second] = m < n ? [other, rows[n]!] : [rows[n]!, other];
    return first[0]! > second[0]! && first.every((p, k) => k === 0 || p < 0 || second[k]! < 0 || p < second[k]!);
  }));
}

/** What the sides' own records say of the order, each drag done as its record has it. `placed`: the sides without the paragraphs that another one dragged,
 *  whose place they say nothing of. `dragged`: the base paragraphs some side dragged; two of them may end up either way round. */
export type ByRecord = { placed: readonly Doc[]; dragged: ReadonlySet<number> };

export function losesAChange(base: Doc, sides: readonly Doc[], merged: Doc, { placed, dragged }: ByRecord = { placed: sides, dragged: new Set() }): boolean {
  const gone = removedBy(base.units, sides);
  return orderLost(base.units, placed, merged) || reversedUnasked(base.units, sides, merged, dragged) || splitApart(base.units, sides, merged)
    || deletedAndEdited(base.units, sides, gone) || deletedAndMoved(base.units, sides, merged, gone);
}

/** The paragraphs with a key in `keys`, in order, each copy told apart. */
function items(units: readonly Unit[], keys: ReadonlySet<string>): string {
  const seen = new Map<string, number>();
  return JSON.stringify(units.filter((u) => keys.has(u.key)).map((u) => {
    const k = (seen.get(u.key) ?? 0) + 1;
    seen.set(u.key, k);
    return [u.key, k];
  }));
}

/** The paragraphs a side put the other way round with some other one (of those found once in both). One pass each way. */
function swapped(base: readonly Unit[], side: readonly Unit[]): string[] {
  const [inBase, inSide] = [keyCounts(base), keyCounts(side)];
  const baseAt = new Map(base.map((u, i) => [u.key, i]));
  const at = side.filter((u) => inBase.get(u.key) === 1 && inSide.get(u.key) === 1).map((u) => baseAt.get(u.key)!);
  const minAfter = [...at];
  for (let k = at.length - 2; k >= 0; k--) minAfter[k] = Math.min(at[k]!, minAfter[k + 1]!);
  let max = -1;
  return at.flatMap((i, k) => {
    const out = max > i || (minAfter[k + 1] ?? Infinity) < i;
    max = Math.max(max, i);
    return out ? [base[i]!.key] : [];
  });
}

/** Whether a line merge's answer that says merged is wrong. */
function lineAnswerWrong(base: Doc, sides: readonly Doc[], merged: Doc): boolean {
  const was = keyCounts(base.units), held = sides.map((d) => keyCounts(d.units)), got = keyCounts(merged.units);
  const keys = new Set([was, got, ...held].flatMap((m) => [...m.keys()]));
  // copies: the same change by two sides counts once
  for (const key of keys) {
    const n = was.get(key) ?? 0, deltas = held.map((h) => (h.get(key) ?? 0) - n);
    if ((got.get(key) ?? 0) !== n + Math.max(0, ...deltas) + Math.min(0, ...deltas)) return true;
  }
  // and words: where two sides edited one paragraph, counting whole paragraphs does not see a word put twice
  if (breaksTheTexts(base.units, sides.map((d) => d.units), merged.units, null) || losesAChange(base, sides, merged)) return true;
  // the order of the paragraphs nothing added or removed
  const same = new Set([...keys].filter((key) => [got, ...held].every((h) => h.get(key) === was.get(key))));
  const baseOrder = items(base.units, same);
  const reordered = new Set(sides.map((d) => items(d.units, same)).filter((o) => o !== baseOrder));
  if (reordered.size > 1 || items(merged.units, same) !== (reordered.size ? [...reordered][0] : baseOrder)) return true;
  // a paragraph that changed places may not be gone, unless a side removed it altogether
  const gone = sides.map((d) => goneIn(base.units, d.units));
  const inBase = new Set(was.keys()), rewritten = merged.units.filter((v) => !inBase.has(v.key)), edited = rewriteOf();
  const byKey = new Map(base.units.map((u) => [u.key, u]));
  const missing = (key: string) => !got.has(key) && !gone.some((g) => g(byKey.get(key)!)) && !rewritten.some((v) => edited(byKey.get(key)!, v));
  if (sides.some((d) => swapped(base.units, d.units).some(missing))) return true;
  // glued to the paragraph after it
  const written = stoodIn([base, ...sides].map((d) => d.units));
  return merged.units.some((u, k) => k < merged.units.length - 1 && needsBlankLine(u, merged.units[k + 1]!, written));
}

export function checkedLines(base: string, sides: readonly MergeSide[], answer: BodyMerge): BodyMerge {
  const doc = splitUnits(base), docs = sides.map((s) => splitUnits(s.text)), merged = splitUnits(answer.merged);
  const wrong = answer.clean
    ? lineAnswerWrong(doc, docs, merged)
    : breaksTheTexts(doc.units, docs.map((d) => d.units), merged.units, answer.conflicts.flatMap((c) => splitUnits(c.current).units));
  return wrong ? wholeConflict(base, sides) : answer;
}
