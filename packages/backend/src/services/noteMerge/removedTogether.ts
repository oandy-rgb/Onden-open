// What a person is offered as "the other version" where that one rewrote a paragraph and the shown text had removed it in one go with others.
// The merge takes each paragraph for itself (cut.ts): the rewritten one is asked about, the others are removed. Beside the shown text that is no version
// anyone wrote: a list item without what stood under it. PURE.
import { joinUnits, lineHunks, splitUnits, type Unit } from "../eventLog/index.js";
import { holding, letters } from "./cut.js";
import { editedFrom } from "./same.js";

const keysOf = (units: readonly Unit[]) => units.map((u) => u.key);

/** The runs of neighbours in `sorted`. */
function runsIn(sorted: readonly number[]): number[][] {
  const runs: number[][] = [];
  for (const i of sorted) {
    if (runs.at(-1)?.at(-1) === i - 1) runs.at(-1)!.push(i);
    else runs.push([i]);
  }
  return runs;
}

/** The base paragraphs `version` holds that `shown` removed together with one `version` rewrote. */
function removedTogether(was: readonly Unit[], its: readonly Unit[], now: readonly Unit[]): Set<string> {
  const base = keysOf(was), inBase = new Set(base), inIts = new Set(keysOf(its)), inNow = new Set(keysOf(now));
  const lacking = (held: ReadonlySet<string>) => base.flatMap((key, i) => (held.has(key) ? [] : [i]));
  const gone = lacking(inNow);
  const rewrote = new Set(editedFrom(was, its, lacking(inIts)).values());
  for (const { start, end, lines } of lineHunks(base, keysOf(its))) if (lines.length) for (let i = start; i < end; i++) rewrote.add(i);
  const edited = editedFrom(was, now, gone), told = new Set(keysOf([...edited.keys()])), kept = new Set(edited.values());
  // where `shown` typed something else in their place, which of them that is cannot be told
  for (const { start, end, lines } of lineHunks(base, keysOf(now))) {
    if (lines.some((key) => !inBase.has(key) && !told.has(key))) for (let i = start; i < end; i++) kept.add(i);
  }
  // nor one that stands in something `shown` typed elsewhere: it was dragged and written on
  const typed = now.filter((u) => !inBase.has(u.key) && !told.has(u.key)), holds = holding();
  const removed = (i: number) => !kept.has(i) && !(letters(was[i]!) && holds(typed, letters(was[i]!)));
  return new Set(runsIn(gone).filter((run) => run.some((i) => rewrote.has(i))).flat().filter((i) => inIts.has(base[i]!) && removed(i)).map((i) => base[i]!));
}

/** `offered` (the merge of the three with `version` first) with those paragraphs back where `version` has them. */
export function withRemovedTogether(base: string, version: string, shown: string, offered: string): string {
  const { units: its } = splitUnits(version), out = splitUnits(offered);
  const back = removedTogether(splitUnits(base).units, its, splitUnits(shown).units);
  for (const key of keysOf(out.units)) back.delete(key);
  if (!back.size) return offered;
  const units = [...out.units], end = units.at(-1)?.gap ?? "";
  let at = -1; // where the paragraph that stands before it in `version` is in `units`
  its.forEach((u, k) => {
    const before = its[k - 1];
    if (before && units[at]?.key !== before.key) at = units.findIndex((o) => o.key === before.key);
    if (!back.has(u.key)) return;
    const above = units[at];
    if (above) units[at] = { ...above, gap: before!.gap };
    units.splice(++at, 0, above && above.gap.length > u.gap.length ? { ...u, gap: above.gap } : u);
  });
  return joinUnits(out.lead, units, end);
}
