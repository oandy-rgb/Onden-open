// A body written on two nodes. Not a merge written here: `merge` is the one body merge (services/eventLog/bodyMergeMoves.ts
// `mergeBody` under the current rule, CURRENT_BODY_MERGE_RULE), passed in because spine/ may not import services/ (the caller, in
// services/, holds the reference). Two nodes exchange only on one rule: spine/syncDataShape.ts BODY_MERGE_RULE_SINCE_SHAPE.
//
// The answer is a VIEW of the unit's heads, not a new write: every node holding the same heads computes the same text, and it is
// never written back as a write when heads meet (docs/decisions/sync-merge-is-join.md point 4): a node that wrote it would end the
// heads it happened to hold, and what the others hold would then depend on the order things arrived in. A person's next save of the
// shown text is the write that ends those whose words were in it (migration 325, in the database; README 「一次存檔結束哪些版本」). The shown text is stored only as a derived projection (services/shownBody.ts).
//
//   one value                        its text.
//   several, a base is known         fold from the oldest stamp to the newest: each newer text is merged into what the older ones gave
//                                    (`mergeBody(base, newer /*incoming*/, folded /*current*/)`), so a conflict keeps the newer text
//                                    in the body and offers the other back, exactly as a conflict does on one node.
//   several, no base                 never merged: the newest text stays, the others are returned whole ("needs-decision").
// The base is the caller's: the version both writers started from (found by body hash + the field's stamp, add-device-snapshot §5).

import { type Cell, type Unit, canonical, compareStamps, conflictsOf, sameContent } from "./unit.js";
import { type AnchorFact, chooseAnchorHead, parseAnchorUnit } from "./anchorUnit.js";
import { type BodyVersion, type MoveAnchorsFn, byAnchorId, factsOfVersion, mergeAnchors } from "./anchorMerge.js";

export type { AnchorFact } from "./anchorUnit.js";

export type BodyMergeFn = (base: string, incoming: string, current: string) => { merged: string; clean: boolean };

export type BodyResolution =
  | { kind: "single"; text: string }
  | { kind: "merged"; text: string }
  /** The merge could not combine them: `text` is what the body shows (the newer side), `offered` the texts that were left out, each with its stamp. */
  | { kind: "conflict"; text: string; offered: Cell[] }
  | { kind: "needs-decision"; text: string; offered: Cell[]; reason: "no-base" };

export function resolveBody(unit: Unit, base: string | null, merge: BodyMergeFn): BodyResolution {
  const distinct: Cell[] = [];
  for (const c of unit.filter((x) => !x.deleted).sort((a, b) => compareStamps(a.stamp, b.stamp))) if (!distinct.some((d) => sameContent(d, c))) distinct.push(c);
  const newest = distinct[distinct.length - 1];
  if (!newest) return { kind: "single", text: "" };
  if (distinct.length === 1) return { kind: "single", text: newest.value as string };
  if (base === null) return { kind: "needs-decision", text: newest.value as string, offered: distinct.slice(0, -1), reason: "no-base" };
  let text = distinct[0]!.value as string;
  let folded: Cell[] = [distinct[0]!]; // the writes `text` is made of since the last conflict
  const offered: Cell[] = [];
  for (const next of distinct.slice(1)) {
    const r = merge(base, next.value as string, text);
    if (!r.clean) { offered.push(...folded); folded = [next]; } else folded.push(next);
    text = r.merged;
  }
  return offered.length ? { kind: "conflict", text, offered } : { kind: "merged", text };
}

// ── What a note shows of its body unit (docs/decisions/sync-merge-is-join.md point 4) ──────────────────────────────────────────────────────────────────────
// The unit (its heads) is what syncs; the shown text is a pure function of it, worked out the same on every node from the same heads and never written back
// as a write. services/shownBody.ts stores it as a derived projection and is its one writer.

/** The heads a shown body is made of: the winner and every head `conflictsOf` names (a copy that does not say its value, a re-send of a creation and a head
 *  with the winner's content say nothing of their own), each with a text. Largest stamp first, as the unit holds them. */
export function shownHeadsOf(unit: Unit): Cell[] {
  const win = unit[0];
  if (!win || win.deleted || typeof win.value !== "string") return [];
  return [win, ...conflictsOf(unit)].filter((c) => !c.deleted && typeof c.value === "string");
}

/** The base every head of `shownHeadsOf` names: each one's `meta.base` (the SHA-256 hex of the text its write was made from: the writer's merge base, which
 *  the body write records on its stamp) is the same string. null when any names none or two name different ones: such heads are never merged (resolveBody's "no-base"). */
export function bodyBaseHashOf(heads: readonly Cell[]): string | null {
  const bases = new Set(heads.map((c) => {
    const b = (c.meta as { base?: unknown } | null | undefined)?.base;
    return typeof b === "string" && /^[0-9a-f]{64}$/.test(b) ? b : null;
  }));
  if (bases.size !== 1) return null;
  return [...bases][0] ?? null;
}

/** What the note shows: `resolveBody` over `shownHeadsOf(unit)` with `baseText` (the text `bodyBaseHashOf` names, as the caller holds it; null: not held).
 *  Pure and a function of the SET of heads: the order is the stamps' (resolveBody), never the order they arrived in. */
export function shownBodyOf(unit: Unit, baseText: string | null, merge: BodyMergeFn): BodyResolution {
  const heads = shownHeadsOf(unit);
  if (heads.length === 0) return { kind: "single", text: typeof unit[0]?.value === "string" ? unit[0].value : "" };
  return resolveBody(heads, baseText, merge);
}

// ── The anchors of a body (anchors proposal 2026-11-16 §3.1 design A, steps 2-3)─────────────────────────────────────────────────────────────────────────────
// An anchor's place is written by the same write as the body it was measured on (its note's anchors unit, note_anchor_places, migration 215), so each head of the body carries its anchors.
// Which anchors go with the text `resolveBody` answers:
//   single, needs-decision   the text IS one head's: its anchors as that head wrote them, never worked out again on the receiver. A text that was left out (`offered`)
//                            keeps its own anchors too (`offeredAnchors`): each version stays with the anchors measured on it.
//   merged, conflict         a text nobody wrote: `mergeAnchors`, a pure function of (base and its anchors, every head and its anchors, the merged text). This is the
//                            only place such a text gets anchors; the receiver of a single head never calls it.

/** `resolveBody` (with `merge`, or an answer it was given) with the anchors of its answer: the text and the anchors that go with it, and each left-out version with its own anchors. `anchorsOf` gives a head's anchors
 *  (the anchors unit's head measured on that head's text, `anchorsOfVersion`). Unusable facts are left out (`usableFact`). */
export function resolveBodyAnchors(unit: Unit, base: BodyVersion | null, merge: BodyMergeFn | BodyResolution, anchorsOf: (head: Cell) => readonly AnchorFact[], move: MoveAnchorsFn):
  BodyResolution & { anchors: AnchorFact[]; offeredAnchors: AnchorFact[][] } {
  // an answer already worked out from `unit` over `base` (services/noteMerge) is taken as it is
  const r = typeof merge === "function" ? resolveBody(unit, base?.text ?? null, merge) : merge;
  const offered = "offered" in r ? r.offered : [];
  const own = (c: Cell) => [...factsOfVersion(anchorsOf(c)).values()].sort(byAnchorId);
  const offeredAnchors = offered.map(own);
  if (r.kind === "single" || r.kind === "needs-decision") {
    const winner = [...unit].filter((x) => !x.deleted).sort((a, b) => compareStamps(b.stamp, a.stamp)).find((c) => c.value === r.text);
    return { ...r, anchors: winner ? own(winner) : [], offeredAnchors };
  }
  const heads = unit.filter((x) => !x.deleted).map((c) => ({ text: c.value as string, anchors: anchorsOf(c) }));
  return { ...r, anchors: mergeAnchors({ base, heads, merged: r.text }, move), offeredAnchors };
}


/** The anchors written with the body whose sha-256 is `bodyHash` and whose length is `bodyLength` UTF-16 units (`chooseAnchorHead`), as facts: the ones measured on that
 *  body (an anchor the head carries with a hash of its own was not). Pure and total: a unit in, facts out. */
export function anchorsOfVersion(unit: Unit, bodyHash: string, bodyLength: number): AnchorFact[] {
  const head = chooseAnchorHead(unit, bodyHash, bodyLength);
  if (head.text === null) return [];
  const p = parseAnchorUnit(head.text);
  if (!p.ok) return [];
  return p.unit.anchors.filter((a) => a.ownHash === null).map(({ ownHash: _own, ...f }) => f).sort(byAnchorId);
}
