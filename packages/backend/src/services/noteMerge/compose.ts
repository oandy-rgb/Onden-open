// Several writers' versions of one text merged with the paragraph as the conflict unit (docs/architecture/proposals/eg-walker-step3-2026-12-24.md §2).
// PURE: the same base and sides give the same answer on every node. A paragraph is what splitUnits cuts (a paragraph, a list item, a whole code block or
// table): one writer's version of it is taken whole, never mixed with another's. So the replay has nothing to do inside one; it decides the order of the
// paragraphs writers inserted at one point (docs/decisions/body-insert-order.md), each writer's run as one unsplittable item.
import { joinUnits, matchUnits, splitUnits, type BodyConflict, type BodyMerge, type Doc, type Unit } from "../eventLog/index.js";
import { replayMerge } from "../bodyReplay/index.js";

/** One writer's version of the text, and who the writer is when two inserted at one point. `changes` may later be more than a text (a move). */
type MergeSide = { writer: { origin: string; seq: number }; text: string };

/** What one side did to the base: by base paragraph, the version it left (null: removed) and the gap after it; the paragraphs it added before each. */
type Changes = { doc: Doc; content: Map<number, Unit | null>; gap: Map<number, string>; added: Map<number, Unit[]> };

/** Null when the side moved a paragraph, or the texts have more paragraphs than can be told apart. */
function paragraphChanges(base: Doc, text: string): Changes | null {
  const doc = splitUnits(text);
  const match = matchUnits(base.units, doc.units);
  if (!match || match.moved.size > 0) return null;
  const changes: Changes = { doc, content: new Map(), gap: new Map(), added: new Map() };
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

function countsOf(units: readonly Unit[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const u of units) counts.set(u.key, (counts.get(u.key) ?? 0) + 1);
  return counts;
}

function heldMoreThanByAny(merged: readonly Unit[], inputs: ReadonlyArray<readonly Unit[]>): boolean {
  const most = inputs.map(countsOf);
  return [...countsOf(merged)].some(([key, n]) => n > 1 && most.every((c) => (c.get(key) ?? 0) < n));
}

function characters(text: string): Map<string, number> {
  const counts = new Map<string, number>();
  for (const c of text) if (c > " ") counts.set(c, (counts.get(c) ?? 0) + 1);
  return counts;
}

/** Whether `merged` holds a character more often than the writers' changes explain: two changes added up, or where all only removed it, the largest.
 *  Disjoint paragraphs cannot do that; two sides that cut one paragraph differently can (each half pairs with another paragraph), and no rule about
 *  which cut was which is needed to see it. */
function holdsTooMuch(merged: string, base: string, sides: readonly MergeSide[]): boolean {
  const was = characters(base);
  const theirs = sides.map((s) => characters(s.text));
  return [...characters(merged)].some(([c, n]) => {
    const changes = theirs.map((t) => (t.get(c) ?? 0) - (was.get(c) ?? 0));
    const most = changes.every((d) => d <= 0) ? Math.max(...changes) : changes.reduce((sum, d) => sum + d, 0);
    return n > (was.get(c) ?? 0) + most;
  });
}

/**
 * `sides` merged over `base`, the side that wins a conflict first. A paragraph one side changed is that side's; changed alike by several, taken once;
 * changed differently, a conflict that shows the first side's. Paragraphs added at one point stand in the replay's order, identical ones once.
 * A merge that would hold words more often than they were written is a conflict of the whole text instead.
 * Null when this cannot answer (a moved paragraph, a paragraph that would be held twice, over the replay's budget): the caller merges as before.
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

  const conflicts: BodyConflict[] = [];
  const out: Unit[] = [];
  let run = 0;
  for (let i = 0; i <= doc.units.length; i++) {
    // added before paragraph i: a paragraph two writers both added here is one
    const here = new Map<string, number>();
    for (; run < order.length && order[run]!.at === i; run++) {
      const mine = new Map<string, number>();
      for (const unit of changes[order[run]!.side]!.added.get(i)!) {
        const n = (mine.get(unit.key) ?? 0) + 1;
        mine.set(unit.key, n);
        if (n > (here.get(unit.key) ?? 0)) out.push(unit);
      }
      for (const [key, n] of mine) here.set(key, Math.max(n, here.get(key) ?? 0));
    }
    const was = doc.units[i];
    if (!was) break;
    const versions = changes.filter((c) => c.content.has(i)).map((c) => c.content.get(i)!);
    const [winner] = versions;
    const other = versions.find((v) => v?.key !== winner?.key);
    if (other !== undefined) conflicts.push({ base: was.text, incoming: winner?.text ?? "", current: other?.text ?? "", before: "", after: "" });
    const now = versions.length ? winner : was;
    if (now) out.push({ ...now, gap: changes.find((c) => c.gap.has(i))?.gap.get(i) ?? was.gap });
  }
  // the same paragraph added at two places: each writer holds it once, the merge would twice
  if (heldMoreThanByAny(out, [doc.units, ...changes.map((c) => c.doc.units)])) return null;
  const ending = (d: Doc) => d.units.at(-1)?.gap ?? d.lead;
  const finalGap = changes.map((c) => ending(c.doc)).find((g) => g !== ending(doc)) ?? ending(doc);
  const lead = changes.find((c) => c.doc.lead !== doc.lead)?.doc.lead ?? doc.lead;
  const merged = joinUnits(lead, out, finalGap);
  if (conflicts.length === 0 && holdsTooMuch(merged, base, changed)) {
    const [first, ...rest] = changed;
    return { merged: first!.text, clean: false, conflicts: rest.map((s) => ({ base, incoming: first!.text, current: s.text, before: "", after: "" })) };
  }
  return { merged, clean: conflicts.length === 0, conflicts };
}
