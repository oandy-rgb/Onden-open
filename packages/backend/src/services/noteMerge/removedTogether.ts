// What the shown text removed in one go with a paragraph the other version rewrote, put back before that version is offered beside it. The merge takes
// each paragraph for itself (cut.ts): the rewritten one would be asked about and the others stay removed, and that is no version anyone wrote: a list item
// without what stood under it. Put back in the text and not in the merge's answer: where each stood is known there. PURE.
import { joinUnits, lineHunks, splitUnits, type Unit } from "../eventLog/index.js";
import { keyCounts } from "./check.js";
import { holding, letters } from "./cut.js";
import { editedFrom } from "./same.js";

/** Paragraphs `shown` no longer holds, times those it typed: past this (paragraphs.ts) the version is offered as it was written anyway. */
const MAX_PAIRS = 250_000;

const keysOf = (units: readonly Unit[]) => units.map((u) => u.key);
const rangeOf = (start: number, end: number) => Array.from({ length: end - start }, (_, k) => start + k);

/** The base paragraphs `version` rewrote. */
function rewritten(was: readonly Unit[], its: readonly Unit[]): Set<number> {
  const held = new Set(keysOf(its));
  const inPlace = lineHunks(keysOf(was), keysOf(its)).flatMap(({ start, end, lines }) => (lines.length ? rangeOf(start, end) : []));
  return new Set([...inPlace, ...editedFrom(was, its, was.flatMap((u, i) => (held.has(u.key) ? [] : [i]))).values()]);
}

/**
 * `shown` as if it had not removed the paragraphs that went together with one `version` rewrote: those between two paragraphs it left as they were. One it
 * dragged elsewhere is not removed; and where it typed something new in their place, what became of them cannot be told and stays as it is.
 */
export function withRemovedBack(base: string, version: string, shown: string): string {
  const from = splitUnits(base), was = from.units, now = splitUnits(shown);
  const hunks = lineHunks(keysOf(was), keysOf(now.units)), rewrote = rewritten(was, splitUnits(version).units);
  const held = keyCounts(now.units), inBase = keyCounts(was);
  // a paragraph that stands several times (a divider), one copy of it gone: which copy cannot be told, so what was removed on both sides of it is one
  const copyGone = (i: number) => (held.get(was[i]!.key) ?? 0) < inBase.get(was[i]!.key)!;
  const together = new Set<(typeof hunks)[number]>();
  for (let first = 0, last: number; first < hunks.length; first = last) {
    for (last = first + 1; last < hunks.length && rangeOf(hunks[last - 1]!.end, hunks[last]!.start).every(copyGone);) last++;
    const run = hunks.slice(first, last);
    if (run.some(({ start, end }) => rangeOf(start, end).some((i) => rewrote.has(i)))) for (const hunk of run) together.add(hunk);
  }
  if (!together.size) return shown;
  const gone = hunks.flatMap(({ start, end }) => rangeOf(start, end)), edited = editedFrom(was, now.units, gone);
  const stillThere = new Set(edited.values()), typed = now.units.filter((u) => !inBase.has(u.key) && !edited.has(u)), holds = holding();
  if (gone.length * typed.length > MAX_PAIRS) return shown;
  // a short paragraph written on at length is no longer alike, but has the words of the one it was
  for (const i of gone) {
    const text = stillThere.has(i) ? "" : letters(was[i]!), as = text ? typed.find((u) => !edited.has(u) && holds([u], text)) : undefined;
    if (as) { edited.set(as, i); stillThere.add(i); }
  }
  const removed = (i: number) => {
    const { key } = was[i]!;
    if (stillThere.has(i) || (held.get(key) ?? 0) >= inBase.get(key)!) return false;
    held.set(key, (held.get(key) ?? 0) + 1);
    return true;
  };
  const out: Unit[] = [];
  let done = 0, i = 0; // how far `now` and the base are read
  const put = (at: number) => {
    const above = out.at(-1), before = was[at - 1];
    if (above && before && before.gap.length > above.gap.length) out[out.length - 1] = { ...above, gap: before.gap };
    out.push(was[at]!);
  };
  for (const hunk of hunks) {
    const { start, end, lines } = hunk;
    out.push(...now.units.slice(done, (done += start - i)));
    const here = now.units.slice(done, (done += lines.length)), told = here.every((u) => edited.has(u) || inBase.has(u.key));
    i = end;
    const back = together.has(hunk) && told ? rangeOf(start, end).filter(removed) : [];
    const after = (unit: Unit) => { const at = edited.get(unit); return at !== undefined && at >= start && at < end ? at : -1; };
    // each stands after the paragraph before it that is still here
    const places = back.map((at) => ({ at, below: Math.max(-1, ...here.flatMap((u, k) => (after(u) >= 0 && after(u) < at ? [k] : []))) }));
    for (const { at, below } of places) if (below < 0) put(at);
    here.forEach((u, k) => {
      out.push(u);
      for (const { at, below } of places) if (below === k) put(at);
    });
  }
  out.push(...now.units.slice(done));
  return out.length === now.units.length ? shown : joinUnits(now.lead || (now.units.length ? "" : from.lead), out, (now.units.at(-1) ?? was.at(-1))!.gap);
}
