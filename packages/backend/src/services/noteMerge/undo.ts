// Taking an AI run's changes back (and putting them again) with the paragraph as the conflict unit. base = the text the change left, held = the note
// now (it wins where both changed), sent = the text to go to. A paragraph the person left alone is `sent`'s, one they changed is theirs and is the
// conflict, one they wrote stays, one only the change added goes.
//
// No pairing of its own: it asks the paragraph merge (compose.ts), and where that cannot answer (a moved paragraph) or its answer is wrong, the unit
// merge of mergeBody (mergeUnits), with its pairing read from the start of the note and, for copies of one text, from the end. An answer is taken only
// if it passes `sound`, which reads nothing of how paragraphs were paired, the one that takes the most back; with none, the note is left as it is and
// the whole text is the conflict.
import { matchUnits, mergeBody, mergeUnits, splitUnits, type BodyMerge, type Unit } from "../eventLog/index.js";
import { fewestShown, keyCounts, marks, words } from "./check.js";
import { composeParagraphs } from "./compose.js";

const fromTheEnd: typeof matchUnits = (base, side) => {
  const m = matchUnits([...base].reverse(), [...side].reverse());
  if (!m) return null;
  const flip = (at: number[], other: number) => at.map((k) => (k < 0 ? k : other - 1 - k)).reverse();
  return { toBase: flip(m.toBase, base.length), fromBase: flip(m.fromBase, side.length), moved: new Set([...m.moved].map((y) => side.length - 1 - y)) };
};

/** Whether a mark or a word stands in `merged` more often than `sent` has it plus what the person wrote, and than `held` has it, or a mark stands
 *  less often than check.ts fewestShown. Marks see it where words cannot (Chinese is written without spaces), words where the deletion of another word hides it. */
function sameText(base: readonly Unit[], held: readonly Unit[], sent: readonly Unit[], merged: readonly Unit[], placesTell: boolean): boolean {
  const [before, holds, goal, shown] = [base, held, sent, merged].map(marks) as [Map<string, number>, Map<string, number>, Map<string, number>, Map<string, number>];
  return [...before].every(([mark, n]) => (shown.get(mark) ?? 0) >= fewestShown(n, [holds.get(mark) ?? 0, goal.get(mark) ?? 0], placesTell))
    && !over(words, base, held, sent, merged) && !over(marks, base, held, sent, merged);
}

/** Whether something is counted in `merged` more often than `sent` has it plus what the person wrote, and than `held` has it; or more often than
 *  `held` has it plus what the change added (what the person deleted does not come back). */
function over(count: typeof keyCounts, base: readonly Unit[], held: readonly Unit[], sent: readonly Unit[], merged: readonly Unit[]): boolean {
  const [was, now, to] = [count(base), count(held), count(sent)];
  return [...count(merged)].some(([one, n]) => {
    const [b, h, s] = [was.get(one) ?? 0, now.get(one) ?? 0, to.get(one) ?? 0];
    return n > Math.max(h, s + Math.max(0, h - b)) || n > h + Math.max(0, s - b);
  });
}

/**
 * Whether `merged` holds every paragraph the person wrote (more copies in `held` than in `base`), none more often than `sent` has it plus what the
 * person wrote (a paragraph held twice, or text of the change left behind), and the same text mark by mark (sameText): two versions of one paragraph
 * side by side are two different paragraphs holding the same text.
 */
function sound(base: readonly Unit[], held: readonly Unit[], sent: readonly Unit[], merged: readonly Unit[], placesTell: boolean): boolean {
  const [was, now, to, got] = [base, held, sent, merged].map(keyCounts) as [Map<string, number>, Map<string, number>, Map<string, number>, Map<string, number>];
  return [...now].every(([key, n]) => (got.get(key) ?? 0) >= n - (was.get(key) ?? 0))
    && [...got].every(([key, n]) => n <= (to.get(key) ?? 0) + Math.max(0, (now.get(key) ?? 0) - (was.get(key) ?? 0)))
    && sameText(base, held, sent, merged, placesTell);
}

function byUnits(base: string, held: string, sent: string, pair: typeof matchUnits): BodyMerge | null {
  const r = mergeUnits(base, held, sent, "block", undefined, { pair, wholeUnits: true });
  if (!r || !("merged" in r)) return null;
  return { merged: r.merged, clean: r.conflicts.length === 0, conflicts: r.conflicts };
}

/** One paragraph both changed is merged inside as any body is (mergeBody): its lines the person left alone go back, and what conflicts is told line by
 *  line. Only a region of one paragraph on each side: across paragraphs is where the line merge holds one twice. */
function withinParagraphs(answer: BodyMerge): BodyMerge {
  let merged = answer.merged;
  const conflicts = answer.conflicts.flatMap((c) => {
    const region = c.before + c.incoming + c.after;
    const at = merged.indexOf(region);
    if (at < 0 || merged.indexOf(region, at + 1) >= 0 || [c.base, c.incoming, c.current].some((text) => splitUnits(text).units.length !== 1)) return [c];
    const inside = mergeBody(c.base, c.incoming, c.current);
    const from = at + c.before.length;
    merged = merged.slice(0, from) + inside.merged + merged.slice(from + c.incoming.length);
    return inside.conflicts.map((i) => ({ ...i, before: i.before || c.before, after: i.after || c.after }));
  });
  return { merged, clean: conflicts.length === 0, conflicts };
}

export function mergeUndo(base: string, sent: string, held: string): BodyMerge {
  if (held === base || held === sent) return { merged: sent, clean: true, conflicts: [] };
  const [was, now, to] = [base, held, sent].map((text) => splitUnits(text).units) as [Unit[], Unit[], Unit[]];
  const answers = [
    () => composeParagraphs(base, [{ writer: { origin: "held", seq: 1 }, text: held }, { writer: { origin: "sent", seq: 1 }, text: sent }]),
    () => byUnits(base, held, sent, matchUnits),
    () => byUnits(base, held, sent, fromTheEnd),
  ];
  // of the sound answers, the one short of the fewest paragraphs of `sent`: the earlier one of equals. Leaving the note as it is may only be a way of
  // saying it cannot answer, so an answer that takes something back beats it.
  const short = (text: string) => {
    const got = keyCounts(splitUnits(text).units);
    return [...keyCounts(to)].reduce((sum, [key, n]) => sum + Math.max(0, n - (got.get(key) ?? 0)), 0);
  };
  let best: { merge: BodyMerge; short: number; placesTell: boolean } | undefined;
  for (const [k, answer] of answers.entries()) {
    const merge = answer(), placesTell = k === 0; // the paragraph merge answers only where nothing was moved
    if (!merge || !sound(was, now, to, splitUnits(merge.merged).units, placesTell)) continue;
    const found = { merge, short: short(merge.merged), placesTell };
    if (!best || found.short < best.short) best = found;
  }
  if (!best) return { merged: held, clean: false, conflicts: [{ base, incoming: held, current: sent, before: "", after: "" }] };
  // merged inside a paragraph, it is a paragraph none of the three has: its text is asked again, or it stays as it was
  const inside = withinParagraphs(best.merge);
  return sameText(was, now, to, splitUnits(inside.merged).units, best.placesTell) ? inside : best.merge;
}
