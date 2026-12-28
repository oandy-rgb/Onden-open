// What a person is offered as "the other version" where that one rewrote a paragraph the shown text removed or joined together with its neighbours. The merge
// takes each paragraph for itself (cut.ts): the rewritten one would be asked about and the others stay removed, and that is no version anyone wrote: a list
// item without what stood under it. So the whole stretch is the other version's, as it is where the two changed one paragraph. PURE.
import { joinUnits, lineHunks, splitUnits, type Unit } from "../eventLog/index.js";
import { keyCounts } from "./check.js";
import { apart } from "./compose.js";
import { letters, oncePer } from "./cut.js";
import { editedFrom, sameParagraph } from "./same.js";

/** Paragraphs `shown` no longer holds, times those it typed: past this (paragraphs.ts) the version is offered as it was written anyway. */
const MAX_PAIRS = 250_000;

const keysOf = (units: readonly Unit[]) => units.map((u) => u.key);
const rangeOf = (start: number, end: number) => Array.from({ length: end - start }, (_, k) => start + k);

/** The base paragraphs `version` rewrote. */
function rewritten(was: readonly Unit[], its: readonly Unit[]): Set<number> {
  const held = new Set(keysOf(its)), inBase = new Set(keysOf(was));
  const inPlace = lineHunks(keysOf(was), keysOf(its)).flatMap(({ start, end, lines }) => (lines.some((key) => !inBase.has(key)) ? rangeOf(start, end) : []));
  return new Set([...inPlace, ...editedFrom(was, its, was.flatMap((u, i) => (held.has(u.key) ? [] : [i]))).values()]);
}

/** Which base paragraphs one of `now` is, or was made of: itself, one whose words it has, or the one it is like and like no other. Null: too many to compare. */
function formsOf(was: readonly Unit[], now: readonly Unit[]): ((u: Unit) => readonly number[]) | null {
  const held = new Set(keysOf(now)), gone = was.flatMap((u, i) => (held.has(u.key) ? [] : [i])), at = new Map(was.map((u, i) => [u.key, i]));
  const typed = now.filter((u) => !at.has(u.key));
  if (typed.length * gone.length > MAX_PAIRS) return null;
  const edited = editedFrom(was, now, gone);
  const alone = (u: Unit, i: number) => !was.some((other, k) => k !== i && sameParagraph(other, u));
  return oncePer((u) => {
    const itself = at.get(u.key), like = edited.get(u);
    if (itself !== undefined) return [itself];
    const holds = gone.filter((i) => letters(was[i]!) && letters(u).includes(letters(was[i]!)));
    return like !== undefined && !holds.includes(like) && alone(u, like) ? [...holds, like] : holds;
  });
}

/**
 * `shown` with the stretches it made fewer paragraphs of, and `version` rewrote a paragraph of, as they were in `base`: what `shown` did there is then no part
 * of the version offered, and which of its paragraphs is which need not be told. A paragraph it dragged elsewhere stays there.
 */
export function withStretchesBack(base: string, version: string, shown: string): string {
  const from = splitUnits(base), was = from.units, now = splitUnits(shown), hunks = lineHunks(keysOf(was), keysOf(now.units));
  const rewrote = rewritten(was, splitUnits(version).units), held = keyCounts(now.units), inBase = keyCounts(was);
  // a paragraph that stands several times (a divider), one copy of it gone: which copy cannot be told, so what was changed on both sides of it is one stretch
  const copyGone = (i: number) => (held.get(was[i]!.key) ?? 0) < inBase.get(was[i]!.key)!;
  const back = new Set<(typeof hunks)[number]>();
  for (let first = 0, last: number; first < hunks.length; first = last) {
    for (last = first + 1; last < hunks.length && rangeOf(hunks[last - 1]!.end, hunks[last]!.start).every(copyGone);) last++;
    const stretch = hunks.slice(first, last), fewer = stretch.reduce((n, { start, end, lines }) => n + end - start - lines.length, 0) > 0;
    if (fewer && stretch.some(({ start, end }) => rangeOf(start, end).some((i) => rewrote.has(i)))) for (const hunk of stretch) back.add(hunk);
  }
  if (!back.size) return shown;

  const formOf = formsOf(was, now.units);
  if (!formOf) return shown;
  const here = new Map<(typeof hunks)[number], Unit[]>(), around: Unit[][] = []; // what stays of `shown`: within each stretch, and between the hunks
  let done = 0, i = 0; // how far `now` and the base are read
  for (const hunk of hunks) {
    around.push(now.units.slice(done, (done += hunk.start - i)));
    const units = now.units.slice(done, (done += hunk.lines.length));
    i = hunk.end;
    const within = (at: number) => at >= hunk.start && at < hunk.end;
    here.set(hunk, back.has(hunk) ? units.filter((u) => { const forms = formOf(u); return forms.length > 0 && !forms.some(within); }) : units);
  }
  around.push(now.units.slice(done));
  const stays = [...here.values(), ...around].flat(), there = keyCounts(stays), dragged = new Set(stays.flatMap((u) => (inBase.has(u.key) ? [] : formOf(u))));
  const put = (hunk: (typeof hunks)[number]) => rangeOf(hunk.start, hunk.end).filter((at) => !dragged.has(at) && (there.get(was[at]!.key) ?? 0) < inBase.get(was[at]!.key)!).map((at) => was[at]!);
  const out = [...hunks.flatMap((hunk, k) => [...around[k]!, ...(back.has(hunk) ? put(hunk) : []), ...here.get(hunk)!]), ...around.at(-1)!];
  // before one put back: the gap that stood there
  const added = new Map(hunks.flatMap((hunk) => (back.has(hunk) ? put(hunk).map((u) => [u, was[was.indexOf(u) - 1]?.gap ?? "\n\n"] as const) : [])));
  const spaced = out.map((u, k) => ({ ...u, gap: added.get(out[k + 1]!) ?? u.gap }));
  return joinUnits(now.lead || (now.units.length ? "" : from.lead), apart(spaced, [was, now.units]), (now.units.at(-1) ?? was.at(-1))!.gap);
}

/** `version`, each paragraph it has as `base` had it in the words `shown` holds it in: edited there, or joined to another. */
export function inWordsOf(shown: string, base: string, version: string): string {
  const its = splitUnits(version), was = splitUnits(base).units, now = splitUnits(shown).units, held = keyCounts(now), known = keyCounts(was);
  const formOf = formsOf(was, now);
  if (!formOf) return version;
  // of two that have its words, the shorter is it: the other has more of its own
  const words = new Map([...now].sort((a, b) => b.key.length - a.key.length).flatMap((u) => (known.has(u.key) ? [] : formOf(u).map((i) => [was[i]!.key, u] as const))));
  const placed = new Set<Unit>();
  const out = its.units.flatMap((u) => {
    const as = held.has(u.key) ? undefined : words.get(u.key);
    if (!as) return [u];
    if (placed.has(as)) return [];
    placed.add(as);
    return [{ ...as, gap: u.gap }];
  });
  return placed.size ? joinUnits(its.lead, apart(out, [was, now, its.units]), its.units.at(-1)!.gap) : version;
}
