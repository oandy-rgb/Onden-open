// Several writers' versions of one text merged with the paragraph as the conflict unit (docs/architecture/proposals/eg-walker-step3-2026-12-24.md §2).
// PURE: the same base and sides give the same answer on every node, however fast it is (nothing here is timed), in time that grows with their length.
// A paragraph is what splitUnits cuts (a paragraph, a list item, a whole code block or
// table): one writer's version of it is taken whole, never mixed with another's.
// A side's change is a list of stretches: base paragraphs [from, to) replaced by some paragraphs (from = to: an insertion). Between stretches stand the
// paragraphs the side surely kept (keptPairs). Stretches of two sides that share a base paragraph are answered together by one version, so no base
// paragraph is ever answered by two and no text has to be guessed to have moved from one paragraph to another. The replay only decides the order of the
// paragraphs writers inserted at one point (docs/decisions/body-insert-order.md), each writer's run as one unsplittable item.
import type { Drag } from "../blockMoves/index.js";
import { joinUnits, splitUnits, type BodyConflict, type BodyMerge, type Doc, type Unit } from "../eventLog/index.js";
import { replayMerge } from "../bodyReplay/index.js";
import { breaksTheTexts, keyCounts, removedYetShown, travellersOf } from "./check.js";
import { cutStretches, type Stretch } from "./cut.js";
import { sameFrame, sameParagraph } from "./same.js";

/** One writer's version of the text, and who the writer is when two inserted at one point. `moves`: the blocks it is known to have moved to get
 *  from the base to `text` (recorded.ts). */
export type MergeSide = { writer: { origin: string; seq: number }; text: string; moves?: readonly Drag[] };

/** What one side did to the base. `gap`: the gap it left after a base paragraph it kept, where that differs. */
type Changes = { doc: Doc; stretches: Stretch[]; gap: Map<number, string> };

/**
 * The paragraphs a side surely kept, as [base index, side index], in order. A text that stands once in each is kept. Between two such, a text held several
 * times is paired copy by copy only while every text there has as many copies as before and the order holds: otherwise which copy was removed (or is new)
 * cannot be told, and nothing between the two is taken as kept, unless as many paragraphs stand there as before and each is what stood at its place or a
 * text not there before: then those left at their places are kept (two equal list items side by side, one changed). Null when the texts that stand once stand in another order: a paragraph was moved.
 */
export function keptPairs(base: readonly Unit[], side: readonly Unit[]): Array<[number, number]> | null {
  const [inBase, inSide] = [keyCounts(base), keyCounts(side)];
  const sideAt = new Map(side.map((u, j) => [u.key, j]));
  const anchors: Array<[number, number]> = [];
  base.forEach((u, i) => {
    if (inBase.get(u.key) === 1 && inSide.get(u.key) === 1) anchors.push([i, sideAt.get(u.key)!]);
  });
  if (anchors.some(([, at], k) => k > 0 && at < anchors[k - 1]![1])) return null;
  const pairs: Array<[number, number]> = [];
  let i = 0, j = 0;
  for (const [ai, aj] of [...anchors, [base.length, side.length] as const]) {
    const [x, y] = [base.slice(i, ai), side.slice(j, aj)];
    const [cx, cy] = [keyCounts(x), keyCounts(y)];
    if ([...cx].every(([key, n]) => (cy.get(key) ?? n) === n)) {
      const places = new Map<string, number[]>();
      y.forEach((u, k) => {
        const at = places.get(u.key);
        if (at) at.push(j + k);
        else places.set(u.key, [j + k]);
      });
      const here = x.flatMap((u, k): Array<[number, number]> => (places.has(u.key) ? [[i + k, places.get(u.key)!.shift()!]] : []));
      if (here.every(([, at], k) => k === 0 || here[k - 1]![1] < at)) for (const pair of here) pairs.push(pair); // no spread into a call: a body of 120,000 lines overflows the stack
    }
    // as many as before, each either what stood there or a text the stretch did not have: the copies are told by their places
    else if (x.length === y.length && y.every((u, k) => u.key === x[k]!.key || !cx.has(u.key))) x.forEach((u, k) => { if (u.key === y[k]!.key) pairs.push([i + k, j + k]); });
    if (ai < base.length) pairs.push([ai, aj]);
    [i, j] = [ai + 1, aj + 1];
  }
  return pairs;
}

/** Null when the side moved a paragraph, told by the very same text only: two that stand once changed order, or one stretch holds fewer of a text
 *  and another more. A paragraph moved and edited reads as removed here and added there. */
function paragraphChanges(base: Doc, doc: Doc): Changes | null {
  const kept = keptPairs(base.units, doc.units);
  if (!kept) return null;
  const changes: Changes = { doc, stretches: [], gap: new Map() };
  let i = 0, j = 0;
  for (const [bi, sj] of [...kept, [base.units.length, doc.units.length] as const]) {
    if (bi > i || sj > j) {
      const units = doc.units.slice(j, sj);
      // the gap after the last paragraph of a text is its ending: the one that stood after what it replaced goes there
      if (sj === doc.units.length && bi > i && units.length) units[units.length - 1] = { ...units.at(-1)!, gap: base.units[bi - 1]!.gap };
      changes.stretches.push({ from: i, to: bi, units });
    }
    if (bi < base.units.length && sj < doc.units.length - 1 && doc.units[sj]!.gap !== base.units[bi]!.gap) changes.gap.set(bi, doc.units[sj]!.gap);
    [i, j] = [bi + 1, sj + 1];
  }
  const gone = new Set<string>(), came = new Set<string>();
  for (const s of changes.stretches) {
    const net = keyCounts(s.units);
    for (const u of base.units.slice(s.from, s.to)) net.set(u.key, (net.get(u.key) ?? 0) - 1);
    for (const [key, n] of net) if (n) (n > 0 ? came : gone).add(key);
  }
  return [...came].some((key) => gone.has(key)) ? null : changes;
}

/** What each side did to `base`, its stretches cut; null where one moved a paragraph. */
function readChanges(base: Doc, sides: readonly MergeSide[]): { changes: Changes[]; boundAround: Unit[] } | null {
  const changes: Changes[] = [];
  for (const side of sides) {
    const c = paragraphChanges(base, splitUnits(side.text));
    if (!c) return null;
    changes.push(c);
  }
  const cut = cutStretches(base.units, changes.map((c) => c.stretches));
  cut.stretches.forEach((stretches, k) => (changes[k]!.stretches = stretches));
  return { changes, boundAround: cut.boundAround };
}

/** For each side, the base paragraph (by index) that each of its new ones is the edited version of, one for one, as the merge reads them; empty for a
 *  side that moved a paragraph. */
export function pairedInOrder(base: Doc, sides: readonly Doc[]): Array<ReadonlyMap<string, number>> {
  const { stretches } = cutStretches(base.units, sides.map((d) => paragraphChanges(base, d)?.stretches ?? []));
  return stretches.map((side) => new Map(side.flatMap((s) => (s.to === s.from + 1 && s.units.length === 1 ? [[s.units[0]!.key, s.from] as const] : []))));
}

/** Base paragraphs [from, to) that one or more sides replaced, their replaced stretches overlapping, and what each of those sides did inside it, in order. */
type Span = { from: number; to: number; parts: Map<number, Stretch[]> };

/** The spans, in order, and the insertions that fall in none (at a span's edge is outside it), by the base paragraph they stand before. */
function overlaps(changes: readonly Changes[]): { spans: Span[]; inserted: Array<Map<number, Unit[]>> } {
  const replaced = changes.flatMap((c, side) => c.stretches.filter((s) => s.to > s.from).map((stretch) => ({ stretch, side }))).sort((a, b) => a.stretch.from - b.stretch.from);
  const spans: Span[] = [];
  const join = (span: Span, side: number, stretch: Stretch) => {
    const mine = span.parts.get(side);
    if (mine) mine.push(stretch);
    else span.parts.set(side, [stretch]);
  };
  for (const { stretch, side } of replaced) {
    let span = spans.at(-1);
    if (span && stretch.from < span.to) span.to = Math.max(span.to, stretch.to);
    else spans.push((span = { from: stretch.from, to: stretch.to, parts: new Map() }));
    join(span, side, stretch);
  }
  const inserted = changes.map((c, side) => {
    const outside = new Map<number, Unit[]>();
    let next = 0; // the first span that does not end at or before the insertion: both are in the base's order
    for (const s of c.stretches) {
      if (s.to > s.from) continue;
      while (next < spans.length && spans[next]!.to <= s.from) next++;
      const span = spans[next];
      if (span && span.from < s.from) join(span, side, s);
      else outside.set(s.from, s.units);
    }
    return outside;
  });
  for (const span of spans) for (const mine of span.parts.values()) mine.sort((a, b) => a.from - b.from || a.to - b.to); // as Stretch orders them
  return { spans, inserted };
}

/** What one side holds in place of the span. */
function sideOfSpan(base: Doc, side: Changes, span: Span, mine: readonly Stretch[]): Unit[] {
  const out: Unit[] = [];
  let i = span.from;
  const keepTo = (to: number) => {
    for (; i < to; i++) out.push({ ...base.units[i]!, gap: side.gap.get(i) ?? base.units[i]!.gap });
  };
  for (const s of mine) {
    keepTo(s.from);
    for (const u of s.units) out.push(u);
    i = s.to;
  }
  keepTo(span.to);
  return out;
}

/** The order of the writers who inserted: the replay's, each writer's run one item that nothing else can split. */
function insertionOrder(length: number, sides: readonly MergeSide[], inserted: ReadonlyArray<Map<number, Unit[]>>): Array<{ at: number; side: number }> | null {
  const runs: Array<{ at: number; side: number }> = [];
  const edits = inserted.flatMap((added, side) => {
    const ops = [...added.keys()].sort((a, b) => a - b).map((at) => {
      runs.push({ at, side });
      return [at, 0, String.fromCharCode(0x100 + runs.length - 1)] as [number, number, string];
    });
    const { origin, seq } = sides[side]!.writer;
    return ops.length ? [{ key: `s:${origin}:${seq}:1`, parents: ["base"], ops }] : [];
  });
  if (runs.length > 0xd000 - 0x100) return null;
  const replayed = replayMerge({ base: { key: "base", text: "=".repeat(length) }, edits });
  if (!replayed.ok) return null;
  return [...replayed.text].filter((c) => c !== "=").map((c) => runs[c.charCodeAt(0) - 0x100]!);
}

/** A span the sides changed differently: the base paragraphs, what the first side holds there (`count` paragraphs of `out` from `at`) and what another does. */
type Disagreement = { at: number; count: number; was: readonly Unit[]; other: readonly Unit[] };

const textOfUnits = (units: readonly Unit[]) => units.map((u, k) => (k < units.length - 1 ? u.text + u.gap : u.text)).join("");

/** The conflicts as the line merge says them, so the inbox finds the kept text and can put the other back (frontend lib/bodyConflict.ts): the text with
 *  the line before and the line after it. */
function conflictsIn(merged: string, lead: string, out: readonly Unit[], found: readonly Disagreement[]): BodyConflict[] {
  const starts: number[] = [];
  let pos = lead.length;
  for (const unit of out) {
    const at = merged.indexOf(unit.text, pos);
    starts.push(at);
    pos = at + unit.text.length;
  }
  return found.map(({ at, count, was, other }) => {
    const start = starts[at] ?? merged.length;
    let end = count ? starts[at + count - 1]! + out[at + count - 1]!.text.length : start;
    const newline = count && merged[end] === "\n" ? "\n" : "";
    end += newline.length;
    // put back where the kept side has nothing: paragraphs of their own
    const whole = (units: readonly Unit[]) => {
      if (!units.length) return "";
      const text = textOfUnits(units);
      return count ? text + newline : start < merged.length ? `${text}\n\n` : `\n${text}\n`;
    };
    const nextBreak = merged.indexOf("\n", end);
    return {
      base: whole(was), incoming: merged.slice(start, end), current: whole(other),
      before: start === 0 ? "" : merged.slice(merged.lastIndexOf("\n", start - 2) + 1, start),
      after: merged.slice(end, nextBreak < 0 ? merged.length : nextBreak + 1),
    };
  });
}

/** Whether a paragraph would be shown twice that no side holds twice: the same one added at two places. */
function heldMoreThanByAny(merged: readonly Unit[], inputs: ReadonlyArray<readonly Unit[]>): boolean {
  const most = inputs.map(keyCounts);
  return [...keyCounts(merged)].some(([key, n]) => n > 1 && most.every((c) => (c.get(key) ?? 0) < n));
}

/**
 * `units` with a blank line between every two that no writer had standing so: Markdown often reads the second as part of the first (a table after a
 * quote, a list from 2 after text, anything after a line of HTML), which the units cannot tell. Two list items stay one list.
 */
export function apart(units: readonly Unit[], inputs: ReadonlyArray<readonly Unit[]>): Unit[] {
  const written = stoodIn(inputs);
  return units.map((u, k) => {
    const next = units[k + 1];
    return next && needsBlankLine(u, next, written) ? { ...u, gap: "\n\n" } : u;
  });
}

const stood = (a: Unit, b: Unit) => JSON.stringify([a.key, a.gap, b.key]);
/** Every two paragraphs some writer had standing together, with the gap between them. */
const stoodIn = (inputs: ReadonlyArray<readonly Unit[]>): Set<string> => new Set(inputs.flatMap((text) => text.slice(1).map((b, k) => stood(text[k]!, b))));
/** Whether `b` right after `a` may be read as part of it: no writer had them standing so, no blank line, and not two list items. */
const needsBlankLine = (a: Unit, b: Unit, written: ReadonlySet<string>): boolean =>
  !/\n[ \t]*\r?\n/.test(a.gap) && !written.has(stood(a, b)) && !(a.kind === "list" && b.kind === "list");

/** The whole text as one conflict: the first side's shown, every other one offered. */
export function wholeConflict(base: string, sides: readonly MergeSide[]): BodyMerge {
  const [first, ...rest] = sides;
  return { merged: first!.text, clean: false, conflicts: rest.map((s) => ({ base, incoming: first!.text, current: s.text, before: "", after: "" })) };
}

/** A span the sides changed alike. */
type Alike = Span & { units: readonly Unit[] };

/**
 * The one way two versions answering different paragraphs can still double text: both took it out of a span the same way (taken once) and each put it
 * somewhere else. So: a span changed alike lost a mark that is put at two other places. A place is one of the span's sides, for what it wrote outside
 * every span changed alike, or another span changed alike. Everything written there counts, not only what was gained: it may take in one copy of a
 * mark while dropping another.
 */
function mayPasteTwice(base: Doc, changes: readonly Changes[], alike: readonly Alike[]): boolean {
  if (!alike.length) return false;
  const travellers = travellersOf(base.units);
  const spanOf = new Map(alike.flatMap((span, k) => [...span.parts.values()].flat().map((s) => [s, k] as const)));
  const bySides = changes.map((c) => travellers(c.stretches.filter((s) => !spanOf.has(s)).flatMap((s) => s.units)));
  const bySpans = new Map<string, Set<number>>();
  alike.forEach((span, k) => {
    for (const s of [...span.parts.values()].flat()) for (const mark of travellers(s.units).keys()) bySpans.set(mark, (bySpans.get(mark) ?? new Set()).add(k));
  });
  return alike.some((span, k) => {
    const was = base.units.slice(span.from, span.to);
    // what stands there now keeps a mark only where it is still one of those paragraphs: unrelated text that happens to hold it is new writing
    const stayed = travellers(span.units.filter((u) => was.some((w) => sameParagraph(w, u))));
    return [...travellers(was)].some(([mark, n]) => {
      if (n <= (stayed.get(mark) ?? 0)) return false;
      const spans = bySpans.get(mark);
      return [...span.parts.keys()].filter((side) => bySides[side]!.has(mark)).length + (spans ? spans.size - Number(spans.has(k)) : 0) > 1;
    });
  });
}

/** Whether `now` is `was` with text written into it at one place: it then holds every sentence of it. */
function writtenInto(was: string, now: string): boolean {
  if (now.length <= was.length) return false;
  let head = 0;
  while (head < was.length && was[head] === now[head]) head++;
  return now.endsWith(was.slice(head));
}

/** For each side, the base paragraphs it only wrote into, one paragraph for one. */
const grownBy = (base: Doc, changes: readonly Changes[]) => changes.map((c) => new Set(c.stretches.flatMap((s) =>
  s.to === s.from + 1 && s.units.length === 1 && writtenInto(base.units[s.from]!.key, s.units[0]!.key) ? [base.units[s.from]!] : [])));

/**
 * Each removal `out` does not carry out becomes a conflict. Where the paragraph shown is the removed one edited, the conflict is that paragraph: the
 * base paragraph, one side the edited one, the other nothing, the winning side's shown. False where it is not (a part of it, or joined into another),
 * or a conflict already shows it: only the whole text can then be offered.
 */
function askedWhereRemoved(base: Doc, texts: ReadonlyArray<readonly Unit[]>, grown: ReadonlyArray<ReadonlySet<Unit>>, out: Unit[], found: Disagreement[]): boolean {
  const copies = keyCounts(base.units);
  for (const { was, key, remover, mover } of removedYetShown(base.units, texts, out, new Set(found.flatMap((f) => f.was)), grown)) {
    const removed = base.units[was]!;
    const at = out.findIndex((u) => u.key === key);
    const unit = out[at];
    if (!unit || copies.get(removed.key) !== 1 || !(sameParagraph(removed, unit) || sameFrame(removed, unit)) || found.some((f) => f.at <= at && at < f.at + f.count)) return false;
    if (remover < mover) {
      out.splice(at, 1);
      for (const f of found) if (f.at > at) f.at--;
      found.push({ at, count: 0, was: [removed], other: [unit] });
    } else {
      found.push({ at, count: 1, was: [removed], other: [] });
    }
  }
  return true;
}

/**
 * `sides` merged over `base`, the side that wins a conflict first. A stretch one side changed is that side's; stretches of several sides that overlap are
 * taken once when they come to the same text, and are otherwise a conflict over their base paragraphs that shows the first side's. Paragraphs inserted at
 * one point stand in the replay's order, identical ones once. An answer that could hold text twice or be short of text (mayPasteTwice, check.ts),
 * whether or not it already holds a conflict, is a conflict of the whole text instead. A removal the answer would not carry out is asked
 * (askedWhereRemoved). Null when this cannot answer (a moved paragraph, a paragraph added at two places, over the replay's budget): the
 * caller merges as before.
 */
export const composeParagraphs = (base: string, sides: readonly MergeSide[]): BodyMerge | null => composeWithWhole(base, sides)?.answer ?? null;

/** The same, saying whether the answer is the conflict of the whole text. `askRemoved`: keys of base paragraphs whose removal is asked about even
 *  where no other side changed their text (another side moved them). */
export function composeWithWhole(base: string, sides: readonly MergeSide[], askRemoved: ReadonlySet<string> = new Set()): { answer: BodyMerge; whole: boolean } | null {
  const changed = sides.filter((s, i) => s.text !== base && sides.findIndex((o) => o.text === s.text) === i);
  if (changed.length < 2 && !askRemoved.size) return { answer: { merged: changed[0]?.text ?? base, clean: true, conflicts: [] }, whole: false };
  const doc = splitUnits(base);
  const read = readChanges(doc, changed);
  if (!read) return null;
  const { changes, boundAround } = read;
  const { spans, inserted } = overlaps(changes);
  const order = insertionOrder(doc.units.length, changed, inserted);
  if (!order) return null;

  const found: Disagreement[] = [];
  const alike: Alike[] = [];
  const out: Unit[] = []; // each paragraph as whoever wrote it left it, with the gap after it
  let run = 0, next = 0;
  for (let i = 0; i <= doc.units.length; ) {
    // inserted before paragraph i: a paragraph two writers both added here is one
    const here = new Map<string, number>();
    for (; run < order.length && order[run]!.at === i; run++) {
      const mine = new Map<string, number>();
      for (const unit of inserted[order[run]!.side]!.get(i)!) {
        const n = (mine.get(unit.key) ?? 0) + 1;
        mine.set(unit.key, n);
        if (n > (here.get(unit.key) ?? 0)) out.push(unit);
      }
      for (const [key, n] of mine) here.set(key, Math.max(n, here.get(key) ?? 0));
    }
    const was = doc.units[i];
    if (!was) break;
    const span = spans[next]?.from === i ? spans[next++] : undefined;
    if (!span) {
      out.push({ ...was, gap: changes.find((c) => c.gap.has(i))?.gap.get(i) ?? was.gap });
      i++;
      continue;
    }
    const versions = [...span.parts].sort(([a], [b]) => a - b).map(([side, mine]) => sideOfSpan(doc, changes[side]!, span, mine));
    const [winner] = versions;
    const said = (units: readonly Unit[]) => JSON.stringify(units.map((u) => u.key));
    const others = versions.filter((v, k) => said(v) !== said(winner!) && versions.findIndex((o) => said(o) === said(v)) === k);
    const replaced = doc.units.slice(span.from, span.to);
    for (const other of others) found.push({ at: out.length, count: winner!.length, was: replaced, other });
    if (versions.length > 1 && others.length === 0) alike.push({ ...span, units: winner! });
    if (others.length === 0) {
      for (const gone of replaced) {
        if (askRemoved.has(gone.key) && !winner!.some((u) => u.key === gone.key)) found.push({ at: out.length, count: 0, was: [gone], other: [gone] });
      }
    }
    for (const u of winner!) out.push(u);
    // a blank line put or taken after the last of them by a side that left its text alone stands, as after a paragraph nobody wrote in
    const last = span.to - 1, spaced = winner!.length ? changes.find((c) => c.gap.has(last)) : undefined;
    if (spaced && out.at(-1)!.gap === doc.units[last]!.gap) out[out.length - 1] = { ...out.at(-1)!, gap: spaced.gap.get(last)! };
    i = span.to;
  }
  const texts = changes.map((c) => c.doc.units);
  if (heldMoreThanByAny(out, [doc.units, ...texts])) return null;
  // a moved paragraph that lost to the join it was moved into would be gone from both places
  const askable = askedWhereRemoved(doc, texts, grownBy(doc, changes), out, found) && boundAround.every((u) => out.some((shown) => shown.key === u.key));
  const ending = (d: Doc) => d.units.at(-1)?.gap ?? d.lead;
  const finalGap = changes.map((c) => ending(c.doc)).find((g) => g !== ending(doc)) ?? ending(doc);
  const lead = changes.find((c) => c.doc.lead !== doc.lead)?.doc.lead ?? doc.lead;
  const merged = joinUnits(lead, apart(out, [doc.units, ...texts]), finalGap);
  if (!askable || mayPasteTwice(doc, changes, alike) || breaksTheTexts(doc.units, texts, splitUnits(merged).units, found.length ? found.flatMap((f) => f.other) : null)) {
    return { answer: wholeConflict(base, changed), whole: true };
  }
  return { answer: { merged, clean: found.length === 0, conflicts: conflictsIn(merged, lead, out, found) }, whole: false };
}
