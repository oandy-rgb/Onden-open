// Paragraphs only one side moved: the moved ones stand where that side put them, and what the other side edited follows them
// (docs/architecture/proposals/blocks-moves-conflicts-2026-12-24.md §4.2, steps 1 to 8). PURE, nothing is timed.
//
//   composeMoved(base, sides)   null unless exactly two differing sides, exactly one of them moved, and the moved text can be carried
//
// X is the side that moved, Y the other. X's moves are taken out, both are paired with the base, and the paragraph merge is run over
// the base and Y laid out in X's order.
import { keyCounts, words } from "./check.js";
import { composeWithWhole, keptPairs, type MergeSide } from "./compose.js";
import { holding, letters } from "./cut.js";
import { named } from "./lineCheck.js";
import { sameParagraph } from "./same.js";
import { movedParagraphs } from "../blockMoves/index.js";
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
function cutApart(B: readonly Unit[], Y: readonly Unit[], stretches: readonly Stretch[]): Array<[number, number]> {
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

/** Step 8: no word more often than the base's copies and what each side gained, nor less often than both sides keep it. */
function countsHold(base: readonly Unit[], x: readonly Unit[], y: readonly Unit[], answer: BodyMerge): boolean {
  const [was, wx, wy, shown] = [words(base), words(x), words(y), words(splitUnits(answer.merged).units)];
  const gained = (side: Map<string, number>, w: string) => Math.max(0, (side.get(w) ?? 0) - (was.get(w) ?? 0));
  return [...shown].every(([w, n]) => n <= (was.get(w) ?? 0) + gained(wx, w) + gained(wy, w))
    && [...wx].every(([w, n]) => (shown.get(w) ?? 0) >= Math.min(n, wy.get(w) ?? 0));
}

/** A paragraph carries its own gap; the last one has none, it is the text's ending. */
const own = (units: readonly Unit[], i: number): Unit => (i === units.length - 1 ? { ...units[i]!, gap: "" } : units[i]!);
const ending = (d: Doc) => d.units.at(-1)?.gap ?? d.lead;

export function composeMoved(base: string, sides: readonly MergeSide[]): BodyMerge | null {
  const changed = sides.filter((s, i) => s.text !== base && sides.findIndex((o) => o.text === s.text) === i);
  if (changed.length !== 2) return null;
  const doc = splitUnits(base), docs = changed.map((s) => splitUnits(s.text));
  const B = doc.units;
  const moves = docs.map((d) => movedParagraphs(B, d.units));
  if (moves.filter((m) => m.length).length !== 1) return null;
  const x = moves[0]!.length ? 0 : 1, y = 1 - x;
  const X = docs[x]!.units, Y = docs[y]!.units;
  const movedB = new Set(moves[x]!.map(([i]) => i)), movedX = new Set(moves[x]!.map(([, j]) => j));

  // step 3: pairs, X without what it moved
  const keepB = B.map((_, i) => i).filter((i) => !movedB.has(i)), keepX = X.map((_, j) => j).filter((j) => !movedX.has(j));
  const [restB, restX] = [keepB.map((i) => B[i]!), keepX.map((j) => X[j]!)];
  const px = keptPairs(restB, restX), py = keptPairs(B, Y);
  if (!px || !py) return null;
  const xToBase = new Map<number, number>(moves[x]!.map(([i, j]) => [j, i]));
  for (const [i, j] of px) xToBase.set(keepX[j]!, keepB[i]!);
  for (const s of stretchesBetween(px, restB.length, restX.length).filter(sameLength)) {
    for (let k = 0; k < s.bTo - s.bFrom; k++) xToBase.set(keepX[s.sFrom + k]!, keepB[s.bFrom + k]!);
  }
  const pyCut = [...py, ...cutApart(B, Y, stretchesBetween(py, B.length, Y.length))].sort((a, b) => a[0] - b[0]);
  const yOf = new Map(pyCut);
  const yStretches = stretchesBetween(pyCut, B.length, Y.length);
  for (const s of yStretches.filter(sameLength)) for (let k = 0; k < s.bTo - s.bFrom; k++) yOf.set(s.bFrom + k, s.sFrom + k);

  // step 4: the base in X's order; a moved paragraph follows the one X has before it
  const order = B.map((_, i) => i).filter((i) => !movedB.has(i));
  let last = -1;
  X.forEach((_, j) => {
    const i = xToBase.get(j);
    if (i === undefined) return;
    if (movedB.has(i)) order.splice(last < 0 ? 0 : order.indexOf(last) + 1, 0, i);
    last = i;
  });
  const at = new Map(order.map((i, k) => [i, k]));

  // step 5: what Y changed must not run against the moves
  for (const s of yStretches) {
    const n = s.bTo - s.bFrom, m = s.sTo - s.sFrom;
    if (!n || !m) continue;
    const ids = Array.from({ length: n }, (_, k) => s.bFrom + k);
    const some = ids.some((i) => movedB.has(i));
    if (some && (n !== m || !ids.every((i) => movedB.has(i)))) return null;
    if (ids.some((i, k) => k > 0 && at.get(i) !== at.get(ids[k - 1]!)! + 1)) return null;
  }
  for (const i of movedB) {
    const j = yOf.get(i);
    if (j !== undefined && Y[j]!.key !== B[i]!.key && !sameParagraph(B[i]!, Y[j]!)) return null;
  }

  // step 6: the base and Y in the new order
  const basePrime = order.map((i) => own(B, i));
  const after = new Map<number, Unit[]>(); // Y's insertions, after this base paragraph (-1: at the start)
  const whole = new Map<number, Unit[]>(); // a stretch that does not pair, at its first base paragraph
  const inside = new Set<number>();
  for (const s of yStretches) {
    const run = Array.from({ length: s.sTo - s.sFrom }, (_, k) => own(Y, s.sFrom + k));
    if (s.bFrom === s.bTo) {
      const p = s.bFrom - 1, n = s.bFrom;
      let key = p;
      if (!(movedB.has(p) && movedB.has(n) && at.get(n) === at.get(p)! + 1)) while (key >= 0 && movedB.has(key)) key--;
      after.set(key, [...(after.get(key) ?? []), ...run]);
    } else if (!sameLength(s)) {
      whole.set(s.bFrom, run);
      for (let i = s.bFrom; i < s.bTo; i++) inside.add(i);
    }
  }
  const yUnits: Unit[] = [...(after.get(-1) ?? [])];
  for (const i of order) {
    const j = yOf.get(i);
    if (inside.has(i)) yUnits.push(...(whole.get(i) ?? []));
    else if (j !== undefined) yUnits.push(own(Y, j));
    yUnits.push(...(after.get(i) ?? []));
  }
  const basePrimeText = joined(doc.lead, basePrime, ending(doc));
  const yText = joined(docs[y]!.lead, yUnits, ending(docs[y]!));
  if (basePrimeText === null || yText === null) return null;

  // step 7: the paragraph merge, in both orders of the sides, which must agree
  const pair = changed.map((s, k) => ({ writer: s.writer, text: k === y ? yText : s.text }));
  const one = composeWithWhole(basePrimeText, pair), two = composeWithWhole(basePrimeText, [pair[1]!, pair[0]!]);
  if (!one || !two || one.whole || two.whole) return null;
  if (one.answer.clean !== two.answer.clean || (one.answer.clean && one.answer.merged !== two.answer.merged)) return null;
  return countsHold(B, X, Y, one.answer) && countsHold(B, X, Y, two.answer) ? one.answer : null;
}
