// Paragraphs that were moved: the moved ones stand where their movers put them, and what the other sides edited follows them
// (docs/architecture/proposals/blocks-moves-conflicts-2026-12-24.md §4.2, steps 1 to 8). PURE, nothing is timed.
//
//   composeMoved(base, sides)   null unless some side moved a paragraph, all the moves fit in one order and the other changes can be carried
//
// Each side's moves are taken out and the rest paired with the base; the moves give one order; the paragraph merge is run over the base and every
// side laid out in that order.
import { fewestShown, keyCounts, words } from "./check.js";
import { composeWithWhole, keptPairs, type MergeSide } from "./compose.js";
import { holding, letters } from "./cut.js";
import { named, surelyMoved, type ByRecord } from "./lineCheck.js";
import { sameByLines } from "./lines.js";
import { laterMoveStands, moveBeatsJoin, overruledNotes, putElsewhere } from "./moveClash.js";
import { headingLevel, recordedMoves, recordsFor } from "./recorded.js";
import { sameParagraph } from "./same.js";
import { movedParagraphs, type Drag } from "../blockMoves/index.js";
import { MAX_BLOCK_MOVES } from "../../spine/bodyEditMoves.js";
import { sha256Hex } from "../../utils.js";
import { joinUnits, splitUnits, unitDice, type BodyMerge, type Doc, type Unit } from "../eventLog/index.js";

/** Below this Dice another paragraph of a stretch says nothing about a pair cut out of it. */
const NEAR = 0.5;

/** Base paragraphs [bFrom, bTo) and side paragraphs [sFrom, sTo) between two kept pairs. */
type Stretch = { bFrom: number; bTo: number; sFrom: number; sTo: number };

function stretchesBetween(pairs: ReadonlyArray<readonly [number, number]>, b: number, s: number): Stretch[] {
  const out: Stretch[] = [];
  let i = 0, j = 0;
  for (const [bi, sj] of [...pairs, [b, s] as const]) {
    if (bi > i || sj > j) out.push({ bFrom: i, bTo: bi, sFrom: j, sTo: sj });
    [i, j] = [bi + 1, sj + 1];
  }
  return out;
}

const sameLength = (s: Stretch) => s.bTo - s.bFrom === s.sTo - s.sFrom;

/** `units` with the gap between every two that would not be cut apart again made a blank line, or null when that is not enough. */
function joined(lead: string, units: readonly Unit[], finalGap: string): string | null {
  const fixed = units.map((u, k) => {
    const next = units[k + 1];
    if (!next) return u;
    const two = splitUnits(joinUnits("", [u, next], "")).units;
    return two.length === 2 && two[0]!.key === u.key && two[1]!.key === next.key ? u : { ...u, gap: "\n\n" };
  });
  const text = joinUnits(lead, fixed, finalGap);
  const got = splitUnits(text).units;
  return got.length === units.length && got.every((u, k) => u.key === units[k]!.key) ? text : null;
}

/** Step 3: the pairs inside stretches of Y that can be told on their own, so that editing two paragraphs in a row does not give up the whole
 *  stretch. `b` recognisably `y`, with no other paragraph anywhere that could be part of either; a stretch whose pairs cross is not cut. */
function pairsToldApart(B: readonly Unit[], Y: readonly Unit[], stretches: readonly Stretch[]): Array<[number, number]> {
  const holds = holding();
  const within = (u: Unit, part: Unit) => !!letters(part) && holds([u], letters(part));
  const wordsIn = (units: readonly Unit[]) => {
    const counts = new Map<string, number>();
    for (const u of units) for (const w of new Set(named(u))) counts.set(w, (counts.get(w) ?? 0) + 1);
    return counts;
  };
  const [inB, inY] = [wordsIn(B), wordsIn(Y)];
  return stretches.flatMap((s) => {
    const bs = B.slice(s.bFrom, s.bTo), ys = Y.slice(s.sFrom, s.sTo);
    const both = [...bs, ...ys], near = new Map<Unit, number>();
    const nearOf = (u: Unit) => {
      let n = near.get(u);
      if (n === undefined) near.set(u, (n = both.filter((o) => o !== u && unitDice(o, u) >= NEAR).length));
      return n;
    };
    const out: Array<[number, number]> = [];
    bs.forEach((u, i) => ys.forEach((v, j) => {
      // the two are near each other, so each may have only the other
      if (!sameParagraph(u, v) || nearOf(u) !== 1 || nearOf(v) !== 1) return;
      const [uw, vw] = [new Set(named(u)), new Set(named(v))];
      if ([...vw].some((w) => (inB.get(w) ?? 0) > Number(uw.has(w))) || [...uw].some((w) => (inY.get(w) ?? 0) > Number(vw.has(w)))) return;
      // nor may another new paragraph have been cut from `u`, or another base one joined into `v`
      if (ys.some((o) => o !== v && within(u, o) && !bs.some((b) => b !== u && sameParagraph(b, o)))
        || bs.some((o) => o !== u && within(v, o) && !ys.some((y) => y !== v && sameParagraph(o, y)))) return;
      out.push([s.bFrom + i, s.sFrom + j]);
    }));
    return out.every(([, j], k) => k === 0 || out[k - 1]![1] < j) ? out : [];
  });
}

/** Step 8: no word more often than the base's copies and what each side gained; no word nor paragraph less often than every side holds it (check.ts
 *  fewestShown where places tell nothing). */
function countsHold(base: readonly Unit[], sides: ReadonlyArray<readonly Unit[]>, answer: BodyMerge): boolean {
  const answered = splitUnits(answer.merged).units;
  const was = words(base), held = sides.map(words), shown = words(answered);
  const gained = (side: Map<string, number>, w: string) => Math.max(0, (side.get(w) ?? 0) - (was.get(w) ?? 0));
  const offered = answer.clean ? shown : words(splitUnits([answer.merged, ...answer.conflicts.map((c) => c.current)].join("\n\n")).units);
  const kept = (there: ReadonlyMap<string, number>, each: ReadonlyArray<ReadonlyMap<string, number>>) =>
    [...each[0]!.keys()].every((one) => (there.get(one) ?? 0) >= fewestShown(0, each.map((side) => side.get(one) ?? 0), false));
  return [...shown].every(([w, n]) => n <= (was.get(w) ?? 0) + held.reduce((sum, side) => sum + gained(side, w), 0))
    && kept(offered, held) && kept(keyCounts(answered), sides.map(keyCounts));
}

/** A paragraph carries its own gap; the last one has none, it is the text's ending. */
const own = (units: readonly Unit[], i: number): Unit => (i === units.length - 1 ? { ...units[i]!, gap: "" } : units[i]!);
const ending = (d: Doc) => d.units.at(-1)?.gap ?? d.lead;

/** One side read against the base: what it moved, which base paragraph each of its paragraphs is, and the stretches that do not pair. */
type Read = {
  doc: Doc;
  moved: Set<number>;
  /** what dragged them, where its records say */
  drags: ReadonlyMap<number, Drag>;
  /** side index → base index, for the paragraphs told one for one */
  baseOf: Map<number, number>;
  /** the side's paragraphs that stand for base paragraphs [bFrom, bTo) without pairing, or were added (bFrom = bTo), in the text's order */
  rest: Array<Stretch & { inBase: number[] }>;
  /** the base paragraphs in the side's order: a stretch that kept some text stands for its base paragraphs where it starts, one with none for none */
  sequence: number[];
  /** the sections it dragged whole, by its records: what another side added at the end of one goes with it */
  sections: ReadonlyArray<{ from: number; to: number; level: number }>;
};

/** Step 3: what a side moved, and its other paragraphs paired with the base's other ones. Null when they cannot be paired. */
function readSide(base: Doc, doc: Doc, drags: readonly Drag[] | undefined): Read | null {
  const B = base.units, S = doc.units;
  const recorded = recordedMoves(base, doc, drags);
  const moves = recorded?.moves ?? movedParagraphs(B, S);
  const movedB = new Set(moves.map(([i]) => i)), movedS = new Set(moves.map(([, j]) => j));
  const keepB = B.map((_, i) => i).filter((i) => !movedB.has(i)), keepS = S.map((_, j) => j).filter((j) => !movedS.has(j));
  const [restB, restS] = [keepB.map((i) => B[i]!), keepS.map((j) => S[j]!)];
  const kept = keptPairs(restB, restS);
  if (!kept) return null;
  const pairs = [...kept, ...pairsToldApart(restB, restS, stretchesBetween(kept, restB.length, restS.length))].sort((a, b) => a[0] - b[0]);
  const baseOf = new Map<number, number>(moves.map(([i, j]) => [j, i]));
  for (const [i, j] of pairs) baseOf.set(keepS[j]!, keepB[i]!);
  const rest: Read["rest"] = [];
  for (const s of stretchesBetween(pairs, restB.length, restS.length)) {
    if (sameLength(s)) for (let k = 0; k < s.bTo - s.bFrom; k++) baseOf.set(keepS[s.sFrom + k]!, keepB[s.bFrom + k]!);
    else rest.push({ ...s, inBase: keepB.slice(s.bFrom, s.bTo), sFrom: keepS[s.sFrom] ?? S.length, sTo: s.sTo > s.sFrom ? keepS[s.sTo - 1]! + 1 : keepS[s.sFrom] ?? S.length, bFrom: s.bFrom, bTo: s.bTo });
  }
  const startsAt = new Map(rest.filter((x) => x.sTo > x.sFrom).map((x) => [x.sFrom, x.inBase]));
  const sequence = S.flatMap((_, j) => [...(startsAt.get(j) ?? []), ...(baseOf.has(j) ? [baseOf.get(j)!] : [])]);
  return { doc, moved: movedB, baseOf, rest, sequence, sections: recorded?.sections ?? [], drags: recorded?.drags ?? new Map() };
}

/** An order of base indices that one is taken out of and put back into at once, however long it is: each has a number that grows along it. */
function orderOf(n: number, start: readonly number[]) {
  const head = n, ROOM = 2 ** 20;
  const next = new Array<number>(n + 1).fill(head), prev = new Array<number>(n + 1).fill(head), label = new Array<number | undefined>(n + 1);
  label[head] = 0;
  const link = (after: number, i: number) => {
    [prev[i], next[i]] = [after, next[after]!];
    prev[next[after]!] = i;
    next[after] = i;
  };
  const renumber = () => {
    for (let i = next[head]!, k = 1; i !== head; i = next[i]!, k++) label[i] = k * ROOM;
  };
  for (const i of start) link(prev[head]!, i);
  renumber();
  const above = (i: number) => (next[i] === head ? label[i]! + 2 * ROOM : label[next[i]!]!);
  return {
    /** Where `i` stands, or undefined while it is out. */
    at: (i: number) => label[i],
    /** The last one: the sentinel when empty. */
    last: () => prev[head]!,
    before: (i: number) => prev[i]!,
    remove(i: number) {
      if (label[i] === undefined) return;
      next[prev[i]!] = next[i]!;
      prev[next[i]!] = prev[i]!;
      label[i] = undefined;
    },
    /** `after`: a base index that is in, or the sentinel for the start. */
    insert(after: number, i: number) {
      if (above(after) - label[after]! < 2) renumber();
      label[i] = Math.floor((label[after]! + above(after)) / 2);
      link(after, i);
    },
    all() {
      const out: number[] = [];
      for (let i = next[head]!; i !== head; i = next[i]!) out.push(i);
      return out;
    },
  };
}

/**
 * Step 4: the base in the order every side's moves give together: a moved paragraph follows the one its mover has before it. Null when the moves do
 * not fit together: the order then runs against what some side has.
 */
function movedOrder(n: number, reads: readonly Read[], movedBy: ReadonlyMap<number, number>): number[] | null {
  const list = orderOf(n, Array.from({ length: n }, (_, i) => i).filter((i) => !movedBy.has(i)));
  for (const r of reads) {
    const { sequence } = r;
    const others = (i: number) => !r.moved.has(i) && movedBy.has(i);
    let next = 0; // the first later paragraph of the side that says where this one may stand at the latest
    for (const [s, i] of sequence.entries()) {
      if (!r.moved.has(i)) continue;
      list.remove(i);
      // before what its side has after it, then behind the last of what its side has before it, wherever another side put that
      next = Math.max(next, s + 1);
      while (next < sequence.length && (others(sequence[next]!) || list.at(sequence[next]!) === undefined)) next++;
      const to = next < sequence.length ? list.at(sequence[next]!)! : Infinity;
      let from = -1, label = 0;
      for (let p = s - 1; p >= 0; p--) {
        const here = list.at(sequence[p]!);
        if (here === undefined) continue;
        if (here < to && here > label) [from, label] = [sequence[p]!, here];
        if (!others(sequence[p]!)) break;
      }
      list.insert(from < 0 ? n : from, i);
    }
  }
  const order = list.all();
  const at = new Map(order.map((i, k) => [i, k]));
  const fits = reads.every((r) => {
    let last = -1;
    return r.sequence.every((i) => {
      // where another side moved a paragraph says nothing about this one's order of it
      if (!r.moved.has(i) && movedBy.has(i)) return true;
      const here = at.get(i)!;
      const after = here > last;
      last = here;
      return after;
    });
  });
  return fits && order.length === n ? order : null;
}

/** Whether `units` are `was` cut into several: each holds nothing but its text, and together they still hold half of it. */
function cutOf(): (was: Unit, units: readonly Unit[]) => boolean {
  const holds = holding();
  return (was, units) => units.length > 1 && units.every((u) => !!letters(u) && holds([was], letters(u)))
    && 2 * units.reduce((n, u) => n + letters(u).length, 0) >= letters(was).length;
}

/** Steps 5 and 6: a side laid out in the new order, or null when what it changed runs against the others' moves. `sections`: those the others dragged. */
function laidOut(B: readonly Unit[], r: Read, sections: Read["sections"], order: readonly number[], at: ReadonlyMap<number, number>, movedBy: ReadonlyMap<number, number>): string | null {
  const S = r.doc.units, isCut = cutOf();
  const others = (i: number) => movedBy.has(i) && !r.moved.has(i);
  const sOf = new Map([...r.baseOf].map(([j, i]) => [i, j]));
  for (const [i, j] of sOf) if (others(i) && S[j]!.key !== B[i]!.key && !sameByLines(B[i]!, S[j]!)) return null;
  const after = new Map<number, Unit[]>(); // the side's insertions, after this base paragraph (-1: at the start)
  const whole = new Map<number, Unit[]>(); // a stretch that does not pair, at its first base paragraph
  const inside = new Set<number>();
  const added = new Set<number>(); // side paragraphs already in `after` or `whole`
  for (const s of r.rest) {
    const run = Array.from({ length: s.sTo - s.sFrom }, (_, k) => s.sFrom + k).filter((j) => !r.baseOf.has(j));
    run.forEach((j) => added.add(j));
    const units = run.map((j) => own(S, j));
    const ids = s.inBase;
    if (ids.length) {
      // a paragraph this side cut in pieces goes where another side dragged it, as one it edited does
      if (ids.some(others) && units.length && !(ids.length === 1 && isCut(B[ids[0]!]!, units))) return null;
      if (units.length && ids.some((i, k) => k > 0 && at.get(i) !== at.get(ids[k - 1]!)! + 1)) return null;
      whole.set(ids[0]!, units);
      for (const i of ids) inside.add(i);
      continue;
    }
    if (!run.length) continue;
    let k = run[0]! - 1;
    while (k >= 0 && r.baseOf.get(k) === undefined) k--;
    let key = k < 0 ? -1 : r.baseOf.get(k)!;
    let j = run.at(-1)! + 1;
    while (j < S.length && r.baseOf.get(j) === undefined) j++;
    const next = j < S.length ? r.baseOf.get(j)! : -1;
    // added at the end of a section another side dragged: it goes along, up to a heading that ends the section
    const holds = (part: Read["sections"][number], i: number) => i >= part.from && i < part.to;
    const section = sections.filter((part) => holds(part, key) && !holds(part, next)).sort((a, b) => a.level - b.level)[0];
    if (section) {
      const ends = units.findIndex((u) => headingLevel(u) > 0 && headingLevel(u) <= section.level);
      const along = units.splice(0, ends < 0 ? units.length : ends);
      after.set(key, [...(after.get(key) ?? []), ...along]);
      if (!units.length) continue;
    }
    // between two paragraphs another side moved together it stays; otherwise it stays with what stood before them
    if (!(others(key) && others(next) && at.get(next) === at.get(key)! + 1)) {
      while (key >= 0 && others(key)) {
        do k--;
        while (k >= 0 && r.baseOf.get(k) === undefined);
        key = k < 0 ? -1 : r.baseOf.get(k)!;
      }
    }
    after.set(key, [...(after.get(key) ?? []), ...units]);
  }
  const out: Unit[] = [...(after.get(-1) ?? [])];
  for (const i of order) {
    const j = sOf.get(i);
    if (inside.has(i)) for (const u of whole.get(i) ?? []) out.push(u);
    else if (j !== undefined) out.push(own(S, j));
    for (const u of after.get(i) ?? []) out.push(u);
  }
  return joined(r.doc.lead, out, ending(r.doc));
}

/** The merge, the sides it was made from (in the order given, without the ones that say the base or what another says; a join that a move undid is
 *  undone in them), and what their records say of the order. */
type Moved = { merge: BodyMerge; sides: Doc[]; byRecord: ByRecord };

export function composeMoved(base: string, sides: readonly MergeSide[]): Moved | null {
  const changed = sides.filter((s, i) => s.text !== base && sides.findIndex((o) => o.text === s.text) === i);
  if (changed.length < 2) return null;
  const doc = splitUnits(base), B = doc.units;
  // the moves are put together in an order that does not depend on which side is first
  const fixed = [...changed].sort((a, b) => (a.text < b.text ? -1 : 1));
  const written = fixed.map((s) => splitUnits(s.text)), first = written.map((d, k) => readSide(doc, d, fixed[k]!.moves));
  if (first.some((r) => !r)) return null;
  const { units, notes } = moveBeatsJoin(doc, written, first as Read[]);
  const reads = written.map((d, k) => {
    if (units[k]!.length === d.units.length) return first[k]!;
    const text = joined(d.lead, units[k]!, ending(d));
    if (text === null) return null;
    const undone = splitUnits(text);
    return readSide(doc, undone, recordsFor(fixed[k]!.moves, d, units[k]!, undone));
  });
  if (reads.some((r) => !r)) return null;
  const read = reads as Read[], lost = laterMoveStands(read);
  for (const [k, r] of read.entries()) if (lost[k]!.size) r.sections = r.sections.filter((s) => !lost[k]!.has(s.from));
  const movedBy = new Map(read.flatMap((r, k) => [...r.moved].map((i) => [i, k] as const)));
  if (!movedBy.size) return null;
  const order = movedOrder(B.length, read, movedBy);
  if (!order) return null;
  const at = new Map(order.map((i, k) => [i, k]));
  const elsewhere = read.map((r, k) => putElsewhere(read, r, lost[k]!, order));
  // where both had put it: what a side added beside it stays there
  read.forEach((r, k) => lost[k]!.forEach((i) => { if (!elsewhere[k]!.has(i)) r.moved.add(i); }));

  const basePrimeText = joined(doc.lead, order.map((i) => own(B, i)), ending(doc));
  const laid = read.map((r) => laidOut(B, r, read.flatMap((o) => (o === r ? [] : o.sections)), order, at, movedBy));
  if (basePrimeText === null || laid.some((t) => t === null)) return null;

  // a paragraph one side moved and another removed is asked about, the removal shown. Removed: paired with none of the side's paragraphs and in no
  // stretch it rewrote; how alike a new line is says nothing, the pairing already gave it to another one or to none
  const held = read.map((r) => new Set([...r.baseOf.values(), ...r.rest.flatMap((x) => (x.sTo > x.sFrom ? x.inBase : []))]));
  const askRemoved = new Set(read.flatMap((r, k) => surelyMoved(B, r.doc.units)
    .filter((i) => held.some((its, other) => other !== k && !its.has(i)))
    .map((i) => B[i]!.key)));

  // step 7: the paragraph merge, in both orders of the sides, which must agree
  const primed = changed.map((s) => ({ writer: s.writer, text: laid[fixed.indexOf(s)]! }));
  const one = composeWithWhole(basePrimeText, primed, askRemoved), two = composeWithWhole(basePrimeText, [...primed].reverse(), askRemoved);
  if (!one || !two || one.whole || two.whole) return null;
  if (one.answer.clean !== two.answer.clean || (one.answer.clean && one.answer.merged !== two.answer.merged)) return null;
  const texts = read.map((r) => r.doc.units);
  if (!countsHold(B, texts, one.answer) || !countsHold(B, texts, two.answer)) return null;
  const told = [...notes, ...read.flatMap((r, k) => overruledNotes(B, r, elsewhere[k]!))];
  const of = sha256Hex(JSON.stringify([base, ...fixed.map((s) => s.text)]));
  const moveNotes = told.filter((_, i) => i < MAX_BLOCK_MOVES).map((n, k) => ({ key: `${of}:${k}`, ...n }));
  const asGiven = changed.map((s) => fixed.indexOf(s));
  const dragged = new Set(read.flatMap((r) => [...r.moved].filter((i) => r.drags.has(i))));
  const placed = asGiven.map((k) => {
    const { doc: held, moved, baseOf } = read[k]!;
    const another = (i: number) => elsewhere[k]!.has(i) || (dragged.has(i) && !moved.has(i));
    return { ...held, units: held.units.filter((_, j) => !another(baseOf.get(j) ?? -1)) };
  });
  return {
    merge: moveNotes.length ? { ...one.answer, moveNotes } : one.answer,
    sides: asGiven.map((k) => read[k]!.doc),
    byRecord: { placed, dragged },
  };
}
