// The anchors of a text made of several body heads: the merge core's one rule (anchors proposal 2026-11-16 §3.1 design A), called by body.ts resolveBodyAnchors.
// Pure: no database, no services (the mover is passed in). Split from body.ts so the rule and the body's resolution are each one file.
import { canonical } from "./unit.js";
import { type AnchorFact, usableFact } from "./anchorUnit.js";

/** A body version and the anchors written with it. */
export type BodyVersion = { text: string; anchors: readonly AnchorFact[] };
/** The ONE rule that carries a version's anchors onto another text, from the texts and the anchors alone (no editor ChangeSet, no budget, no clock): the caller passes
 *  services/blockAnchors/mapping.ts `moveAnchors` with every position trusted and no find budget (spine/ may not import services/). It must be pure. */
export type MoveAnchorsFn = (anchors: readonly AnchorFact[], from: string, to: string) => AnchorFact[];

const factText = (a: AnchorFact): string => canonical(a);
export const byAnchorId = (x: AnchorFact, y: AnchorFact) => (x.anchorId < y.anchorId ? -1 : x.anchorId > y.anchorId ? 1 : 0);
const copyFact = (a: AnchorFact): AnchorFact => ({ ...a, candidate: a.candidate ? { ...a.candidate } : null });

/** The usable anchors of one version, one per id: when a version names an id twice, the smallest by content (the same whatever the order it was given in). */
export function factsOfVersion(anchors: readonly unknown[]): Map<string, AnchorFact> {
  const out = new Map<string, AnchorFact>();
  for (const raw of anchors) {
    const f = usableFact(raw);
    if (!f) continue;
    const had = out.get(f.anchorId);
    if (!had || factText(f) < factText(had)) out.set(f.anchorId, f);
  }
  return out;
}

/**
 * The anchors of `merged`, a text made of several heads (`resolveBody` kind merged or conflict). Pure, total (an unusable fact or head is left out, nothing throws), and a
 * function of the SET of heads: the same heads in any order, any of them twice, give the same rows, byte for byte (sorted by id). For each anchor id:
 *   - the heads that hold it AND changed the text (their text is not the base's) say where it is; when none changed the text, the heads that hold it do (a paragraph a head
 *     only anchored). A head whose text is `merged` gives its anchors as they are; any other is carried onto `merged` by `move`.
 *   - of those, the ones whose paragraph stands in the merged text word for word where they say it is: they know. The others only guess at it from words that are
 *     somebody else's now (a side that never touched the paragraph another rewrote), so they speak only when nobody knows.
 *   - all of them say the same place (status, position, candidate): that, with the words the merged text has there when one of them says those. Otherwise the anchor is `maybe`, stands nowhere, and its candidate is the smallest of the places they name: two writers disagree
 *     about one paragraph, and the person confirms it (proposal §3.1: "不一致就以「備選」表示，不靜靜選一邊").
 * So with one side unchanged (its text is the base's) the result is the other side's anchors unchanged, plus any anchor only the unchanged side holds.
 */
export function mergeAnchors(m: { base: BodyVersion | null; heads: readonly BodyVersion[]; merged: string }, move: MoveAnchorsFn): AnchorFact[] {
  // nothing below depends on the order of the heads or on a head given twice: ids are taken in order, what the heads say is a set, and a disagreement is settled by content
  const placed = m.heads.filter((h) => typeof h?.text === "string" && Array.isArray(h.anchors)).map((h) => {
    const own = [...factsOfVersion(h.anchors).values()];
    const anchors = factsOfVersion(h.text === m.merged ? own : move(own, h.text, m.merged));
    const wrote = new Map(own.filter((a) => a.status === "valid").map((a) => [a.anchorId, h.text.slice(a.from, a.to)]));
    /** Whether the anchor stands in the merged text on the very words this head has there. */
    const knows = (a: AnchorFact) => a.status === "valid" && a.to > a.from && m.merged.slice(a.from, a.to) === wrote.get(a.anchorId);
    return { changed: m.base === null || h.text !== m.base.text, anchors, knows };
  });
  const ids = [...new Set(placed.flatMap((p) => [...p.anchors.keys()]))].sort();
  const out: AnchorFact[] = [];
  for (const id of ids) {
    const holders = placed.filter((p) => p.anchors.has(id));
    const writers = holders.filter((p) => p.changed);
    const speakers = writers.length ? writers : holders;
    const knowing = speakers.filter((p) => p.knows(p.anchors.get(id)!));
    const says = (knowing.length ? knowing : speakers).map((p) => p.anchors.get(id)!);
    const distinct = [...new Map(says.map((a) => [factText(a), a] as const)).values()].sort((x, y) => (factText(x) < factText(y) ? -1 : 1));
    // they agree on where it is (status, position, candidate) and differ only in the words they last saw there: that place, with the words the merged text has there when
    // one of them says those, else the smallest by content
    const placeOf = (a: AnchorFact) => canonical({ s: a.status, f: a.from, t: a.to, c: a.candidate });
    if (new Set(distinct.map(placeOf)).size === 1) {
      const here = distinct.find((a) => a.status === "valid" && a.quote === m.merged.slice(a.from, a.to)) ?? distinct[0]!;
      out.push(copyFact(here));
      continue;
    }
    const places = distinct.map((a) => (a.status === "valid" ? { from: a.from, to: a.to } : a.candidate)).filter((p): p is { from: number; to: number } => p !== null)
      .sort((x, y) => x.from - y.from || x.to - y.to);
    const candidate = places[0] ?? null;
    out.push({ ...copyFact(distinct[0]!), status: "maybe", from: 0, to: 0, candidate: candidate ? { ...candidate } : null, recoveryPending: false });
  }
  return out.sort(byAnchorId);
}
