// Several writers' versions of one text merged with the paragraph as the conflict unit (docs/architecture/proposals/eg-walker-step3-2026-12-24.md §2).
// PURE: the same base and sides give the same answer on every node. A paragraph is what splitUnits cuts (a paragraph, a list item, a whole code block or
// table): one writer's version of it is taken whole, never mixed with another's. So the replay has nothing to do inside one; it decides the order of the
// paragraphs writers inserted at one point (docs/decisions/body-insert-order.md), each writer's run as one unsplittable item.
import { joinUnits, matchUnits, splitUnits, type BodyConflict, type BodyMerge, type Doc, type Unit } from "../eventLog/index.js";
import { replayMerge } from "../bodyReplay/index.js";

/** One writer's version of the text, and who the writer is when two inserted at one point. `changes` may later be more than a text (a move). */
type MergeSide = { writer: { origin: string; seq: number }; text: string };

/** What one side did to the base: by base paragraph, the version it left (null: removed) and the gap after it; the paragraphs it added before each.
 *  `wrote`: the paragraphs it wrote (changed and added ones). `carries`: how often, at most, each word in them is the base's own rather than typed:
 *  no more than the base paragraphs it rewrote or removed held. */
type Changes = { doc: Doc; content: Map<number, Unit | null>; gap: Map<number, string>; added: Map<number, Unit[]>; wrote: Set<Unit>; carries: Map<string, number> };

/** How often each word stands in `units`: a run of Latin letters and digits, any other letter or digit by itself. Punctuation says nothing of where
 *  text came from. Counted, never aligned: which of two like words is the old one cannot be told, how many there were can. */
function wordCounts(units: readonly Unit[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const unit of units) for (const w of unit.key.match(/[\p{Script=Latin}\p{N}]+|[\p{L}\p{N}]/gu) ?? []) counts.set(w, (counts.get(w) ?? 0) + 1);
  return counts;
}

/** Null when the side moved a paragraph, or the texts have more paragraphs than can be told apart. */
function paragraphChanges(base: Doc, text: string): Changes | null {
  const doc = splitUnits(text);
  const match = matchUnits(base.units, doc.units);
  if (!match || match.moved.size > 0) return null;
  const changes: Changes = { doc, content: new Map(), gap: new Map(), added: new Map(), wrote: new Set(), carries: new Map() };
  let next = 0; // the base paragraph an added one stands before
  let pending: Unit[] = [];
  const flush = () => {
    if (pending.length) changes.added.set(next, [...(changes.added.get(next) ?? []), ...pending]);
    pending = [];
  };
  for (let j = 0; j < doc.units.length; j++) {
    const i = match.toBase[j]!;
    if (i < 0) { pending.push(doc.units[j]!); continue; }
    if (i < next) return null; // out of order: a move the pairing did not name
    flush();
    next = i + 1;
  }
  flush();
  for (let i = 0; i < base.units.length; i++) {
    const was = base.units[i]!;
    const j = match.fromBase[i]!;
    if (j < 0) { changes.content.set(i, null); continue; }
    let now = doc.units[j]!;
    // a paragraph cut in two: the other half is part of this paragraph's new version, so the two are taken or left together
    const tail = changes.added.get(i + 1)?.[0];
    if (tail && now.key !== was.key && tail.key.length > 1 && was.key.includes(tail.key)) {
      now = { ...now, text: now.text + now.gap + tail.text, gap: tail.gap, key: `${now.key}\n\n${tail.key}` };
      changes.added.get(i + 1)!.shift();
    }
    if (now.key !== was.key) changes.content.set(i, now);
    // the gap after the last paragraph of a text is its ending, not a gap between two
    if (j < doc.units.length - 1 && now.gap !== was.gap) changes.gap.set(i, now.gap);
  }
  for (const unit of [...changes.added.values()].flat()) changes.wrote.add(unit);
  for (const unit of changes.content.values()) if (unit) changes.wrote.add(unit);
  const held = wordCounts(base.units.filter((_, i) => changes.content.has(i)));
  for (const [word, n] of wordCounts([...changes.wrote])) if (held.has(word)) changes.carries.set(word, Math.min(n, held.get(word)!));
  return changes;
}

/** The order of the writers who inserted: the replay's, each writer's run one item that nothing else can split. */
function insertionOrder(length: number, sides: readonly MergeSide[], changes: readonly Changes[]): Array<{ at: number; side: number }> | null {
  const runs: Array<{ at: number; side: number }> = [];
  const edits = changes.flatMap((c, side) => {
    const ops = [...c.added.keys()].sort((a, b) => a - b).filter((at) => c.added.get(at)!.length > 0).map((at) => {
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

/** The paragraphs a side added where base paragraph `i` stood, when it removed it: it may have rewritten it beyond recognition, which the pairing reads as
 *  these two changes. Empty when it did not remove it, or added nothing there. */
function putInPlaceOf(side: Changes, i: number): Unit[] {
  const removed = (k: number) => side.content.get(k) === null;
  if (!removed(i)) return [];
  let from = i, to = i;
  while (removed(from - 1)) from--;
  while (removed(to + 1)) to++;
  return [...side.added].filter(([at]) => at >= from && at <= to + 1).sort(([a], [b]) => a - b).flatMap(([, units]) => units);
}

/** Whether a paragraph would be shown twice: one side may have rewritten it and another did something else with it, so both versions would stand. */
function mayShowTwice(changing: readonly Changes[], i: number): boolean {
  const did = changing.map((c) => ({ kept: c.content.get(i)?.key ?? null, instead: putInPlaceOf(c, i).map((u) => u.key) }));
  return did.some((d) => d.instead.length > 0) && new Set(did.map((d) => JSON.stringify(d))).size > 1;
}

/** A paragraph the sides changed differently: the first side's version (null: removed), one of the others', and the paragraph of `out` it stands before
 *  or is. */
type Disagreement = { at: number; was: Unit; winner: Unit | null; other: Unit | null };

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
  return found.map(({ at, was, winner, other }) => {
    const start = starts[at] ?? merged.length;
    let end = winner ? start + winner.text.length : start;
    const newline = winner && merged[end] === "\n" ? "\n" : "";
    end += newline.length;
    // put back where the kept side has nothing: a paragraph of its own
    const whole = (unit: Unit) => (winner ? unit.text + newline : start < merged.length ? `${unit.text}\n\n` : `\n${unit.text}\n`);
    const nextBreak = merged.indexOf("\n", end);
    return {
      base: whole(was), incoming: merged.slice(start, end), current: other ? whole(other) : "",
      before: start === 0 ? "" : merged.slice(merged.lastIndexOf("\n", start - 2) + 1, start),
      after: merged.slice(end, nextBreak < 0 ? merged.length : nextBreak + 1),
    };
  });
}

function countsOf(units: readonly Unit[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const u of units) counts.set(u.key, (counts.get(u.key) ?? 0) + 1);
  return counts;
}

function heldMoreThanByAny(merged: readonly Unit[], inputs: ReadonlyArray<readonly Unit[]>): boolean {
  const most = inputs.map(countsOf);
  return [...countsOf(merged)].some(([key, n]) => n > 1 && most.every((c) => (c.get(key) ?? 0) < n));
}

/** What a clean merge must hold to, asked of where each of its paragraphs came from: the writers together carry no word out of the paragraphs they
 *  rewrote or removed more often than those paragraphs held it (two writers who cut or moved one paragraph differently both carry it), and every
 *  paragraph a writer wrote is still there. Paragraphs nobody touched stand in the result as they stood, so only touched ones are counted.
 *  Paragraphs changed apart from each other can never fail this. */
function misplaces(out: readonly Unit[], base: Doc, changes: readonly Changes[]): boolean {
  const taken = new Map<string, number>();
  for (const c of changes) {
    for (const [word, n] of wordCounts(out.filter((unit) => c.wrote.has(unit)))) {
      taken.set(word, (taken.get(word) ?? 0) + Math.min(n, c.carries.get(word) ?? 0));
    }
  }
  const has = wordCounts(base.units.filter((_, i) => changes.some((c) => c.content.has(i))));
  if ([...taken].some(([word, n]) => n > (has.get(word) ?? 0))) return true;
  const held = new Set(out.map((u) => u.key));
  return changes.some((c) => [...c.wrote].some((unit) => !held.has(unit.key)));
}

/**
 * `sides` merged over `base`, the side that wins a conflict first. A paragraph one side changed is that side's; changed alike by several, taken once;
 * changed differently, a conflict that shows the first side's. Paragraphs added at one point stand in the replay's order, identical ones once.
 * A merge that would hold a word of the base more often than the base does, or lose a paragraph a side wrote, is a conflict of the whole text instead.
 * Null when this cannot answer (a moved paragraph, one rewritten beyond recognition that another side also changed, a paragraph that would be held
 * twice, over the replay's budget): the caller merges as before.
 */
export function composeParagraphs(base: string, sides: readonly MergeSide[]): BodyMerge | null {
  const changed = sides.filter((s, i) => s.text !== base && sides.findIndex((o) => o.text === s.text) === i);
  if (changed.length < 2) return { merged: changed[0]?.text ?? base, clean: true, conflicts: [] };
  const doc = splitUnits(base);
  const changes: Changes[] = [];
  for (const side of changed) {
    const c = paragraphChanges(doc, side.text);
    if (!c) return null;
    changes.push(c);
  }
  const order = insertionOrder(doc.units.length, changed, changes);
  if (!order) return null;

  const found: Disagreement[] = [];
  const out: Array<{ unit: Unit; gap: string }> = []; // a paragraph as whoever wrote it left it, and the gap after it
  let run = 0;
  for (let i = 0; i <= doc.units.length; i++) {
    // added before paragraph i: a paragraph two writers both added here is one
    const here = new Map<string, number>();
    for (; run < order.length && order[run]!.at === i; run++) {
      const mine = new Map<string, number>();
      for (const unit of changes[order[run]!.side]!.added.get(i)!) {
        const n = (mine.get(unit.key) ?? 0) + 1;
        mine.set(unit.key, n);
        if (n > (here.get(unit.key) ?? 0)) out.push({ unit, gap: unit.gap });
      }
      for (const [key, n] of mine) here.set(key, Math.max(n, here.get(key) ?? 0));
    }
    const was = doc.units[i];
    if (!was) break;
    const changing = changes.filter((c) => c.content.has(i));
    if (mayShowTwice(changing, i)) return null;
    const versions = changing.map((c) => c.content.get(i)!);
    const [winner] = versions;
    const other = versions.find((v) => v?.key !== winner?.key);
    if (other !== undefined) found.push({ at: out.length, was, winner: winner!, other });
    const now = versions.length ? winner : was;
    if (now) out.push({ unit: now, gap: changes.find((c) => c.gap.has(i))?.gap.get(i) ?? was.gap });
  }
  // the same paragraph added at two places: each writer holds it once, the merge would twice
  const units = out.map((o) => o.unit);
  if (heldMoreThanByAny(units, [doc.units, ...changes.map((c) => c.doc.units)])) return null;
  const ending = (d: Doc) => d.units.at(-1)?.gap ?? d.lead;
  const finalGap = changes.map((c) => ending(c.doc)).find((g) => g !== ending(doc)) ?? ending(doc);
  const lead = changes.find((c) => c.doc.lead !== doc.lead)?.doc.lead ?? doc.lead;
  const merged = joinUnits(lead, out.map((o) => ({ ...o.unit, gap: o.gap })), finalGap);
  if (found.length === 0 && misplaces(units, doc, changes)) {
    const [first, ...rest] = changed;
    return { merged: first!.text, clean: false, conflicts: rest.map((s) => ({ base, incoming: first!.text, current: s.text, before: "", after: "" })) };
  }
  return { merged, clean: found.length === 0, conflicts: conflictsIn(merged, lead, units, found) };
}
