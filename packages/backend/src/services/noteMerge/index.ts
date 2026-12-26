// How two or more writers' versions of a note's text become one: the one answer for the save that finds newer text (services/nodeUpdate.ts) and for
// the view of a note's heads (services/shownBody.ts). Callers get a text and what conflicts, in the shapes they have always had; which algorithm ran,
// what the edit log holds and why it could not be used stay in here.
//
//   mergeSavedText(base, sent, held, save)        the writer sent `sent`, made from `base`, and the note holds `held`     → { merged, clean, conflicts }
//   await mergeHeads(noteId, unit, textOf)        what the note's heads show, and the version they were merged from       → { resolution, base }
//   await commonBaseOf(noteId, pair, textOf)      the newest text two heads are PROVED to both come from, or null: what a person compares them against
//   notesHistoryMayChange(notes)                  of notes whose earlier versions just arrived, those whose view may now be another
//
//   mergeSavedTextByParagraphs, mergeHeadsByParagraphs   the same two answers with the switches on, whatever they are: what the shadow mode reports.
//
// Two algorithms: by lines (mergeBody, what there was) and by paragraphs (compose.ts, over the version the edit log traces the heads back to), each
// behind its switch (switches.ts), both off. Where the paragraph merge cannot answer, the answer is the line merge's. Both are
// pure functions of the synced state: the versions, their edits and the heads' stamps.
import { shownBodyOf, bodyBaseHashOf, compareStamps, shownHeadsOf, type BodyMergeFn, type BodyResolution, type Stamp, type Unit } from "../../spine/stampedMerge/index.js";
import { sha256Hex } from "../../utils.js";
import { mergeByHistory, type Unreplayable } from "../bodyLineage.js";
import { CURRENT_BODY_MERGE_RULE, mergeBody, type BodyMerge } from "../eventLog/index.js";
import { composeParagraphs } from "./compose.js";
import { PARAGRAPH_MERGE_RULE, SAVE_MERGES_BY_PARAGRAPH } from "./switches.js";

/** Exactly the paragraph rule: a later rule is another way of merging (also the way back to lines). */
const headsMergeByParagraph = (): boolean => (CURRENT_BODY_MERGE_RULE as number) === PARAGRAPH_MERGE_RULE;

/** The rule every stored view has to have been worked out under, or null while none may be another's: once the paragraph rule has been reached,
 *  whichever way the rule went since (a stored row does not say which rule made it), all of them are worked out again once for each rule
 *  (services/receivedDerivation.ts recomputeShownViews). */
export const storedViewsRule = (): number | null => ((CURRENT_BODY_MERGE_RULE as number) >= PARAGRAPH_MERGE_RULE ? CURRENT_BODY_MERGE_RULE : null);

/** The paragraph merge traces heads back through the earlier versions, which arrive after the rows; the line merge does not read them. */
export const notesHistoryMayChange = (notes: readonly string[]): readonly string[] => (headsMergeByParagraph() ? notes : []);

type Save = {
  /** A person's edit, or a restore, an undo or a choice between two versions putting a text that was there before back (which always merges by lines). */
  by: "person" | "restore";
  /** Which side keeps what both changed: the writer's (default), or what the note held (an undo must not overwrite). */
  keep?: "current" | "incoming";
};

/** A person's save merged as it comes out with SAVE_MERGES_BY_PARAGRAPH on; null where the paragraph merge cannot answer, so the lines' answer is the
 *  one. The writers' names only fix which of two insertions at one point comes first (the merge is computed once and stored): the text already held. */
export function mergeSavedTextByParagraphs(base: string, sent: string, held: string, keep: Save["keep"]): BodyMerge | null {
  const sides = [{ writer: { origin: "sent", seq: 1 }, text: sent }, { writer: { origin: "held", seq: 1 }, text: held }];
  if (keep === "current") sides.reverse();
  return composeParagraphs(base, sides);
}

export function mergeSavedText(base: string, sent: string, held: string, { by, keep }: Save): BodyMerge {
  const lines = () => (keep === "current" ? mergeBody(base, held, sent) : mergeBody(base, sent, held));
  // a save that changed no text (a title only) just keeps what is held, which the line merge does
  if (!SAVE_MERGES_BY_PARAGRAPH || by === "restore" || sent === base) return lines();
  return mergeSavedTextByParagraphs(base, sent, held, keep) ?? lines();
}

/** One head's text and the stamp of the write that made it. */
type HeadText = { stamp: Pick<Stamp, "wall" | "counter" | "origin" | "seq">; text: string };

/** What the view of `heads` (one per text) comes to with the paragraph rule, whatever rule this build runs: the merged text and the version it was merged
 *  from (`named`, the one the heads name, or the one the edit log traces them back to), or why it cannot be had, so the view is what it was before. */
export async function mergeHeadsByParagraphs(noteId: string, heads: readonly HeadText[], named: string | null):
  Promise<{ merge: BodyMerge; base: string } | { reason: Unreplayable | "by_lines" }> {
  const newestFirst = [...heads].sort((a, b) => compareStamps(b.stamp as Stamp, a.stamp as Stamp));
  if (named !== null) {
    const merge = composeParagraphs(named, newestFirst.map((h) => ({ writer: h.stamp, text: h.text })));
    return merge ? { merge, base: named } : { reason: "by_lines" };
  }
  const writes = newestFirst.map((h) => ({ o: h.stamp.origin, s: h.stamp.seq, h: sha256Hex(h.text), wall: h.stamp.wall, counter: h.stamp.counter }));
  return mergeByHistory(noteId, writes, composeParagraphs);
}

const byLines: BodyMergeFn = (base, incoming, current) => {
  const r = mergeBody(base, incoming, current);
  return { merged: r.merged, clean: r.clean };
};

/** The newest text both heads of `pair` are PROVED to come from, or null when this node cannot prove one. The proof is the text both writes name
 *  (`meta.base`), or the common version found through every parent the edit log records (bodyLineage.ts mergeByHistory, merges included). Never a guess at
 *  what one writer had last received: a text newer than what the two share reads the words only one of them has as removed by it, and they are lost. */
export async function commonBaseOf(noteId: string, pair: readonly [Unit[number], Unit[number]], textOf: (hash: string, held: readonly string[]) => Promise<string | null>): Promise<string | null> {
  const hash = bodyBaseHashOf([...pair]);
  const named = hash === null ? null : await textOf(hash, pair.map((h) => h.value as string));
  if (named !== null) return named;
  const writes = pair.map((h) => ({ o: h.stamp.origin, s: h.stamp.seq, h: sha256Hex(h.value as string), wall: h.stamp.wall, counter: h.stamp.counter }));
  // the line merge only joins two common versions into one, where two nodes each wrote over the same merge
  const traced = await mergeByHistory(noteId, writes, (under, [first, ...rest]) => mergeBody(under, first!.text, rest[0]!.text), { partialHolds: true });
  return "base" in traced ? traced.base : null;
}

/** What the heads of `unit` show. `textOf(hash, held)`: the text of that hash, from the heads' own (`held`) or what this node stores; it reads the
 *  base the heads name. `base` in the answer is the version the text was merged from, null when it was not merged. */
export async function mergeHeads(noteId: string, unit: Unit, textOf: (hash: string, held: readonly string[]) => Promise<string | null>):
  Promise<{ resolution: BodyResolution; base: string | null }> {
  const heads = shownHeadsOf(unit);
  const baseHash = bodyBaseHashOf(heads);
  const named = baseHash === null ? null : await textOf(baseHash, heads.map((h) => h.value as string));
  const asBefore = () => ({ resolution: shownBodyOf(unit, named, byLines), base: named });
  if (!headsMergeByParagraph()) return asBefore();

  // one head per text, the oldest stamp's, the newest of those first
  const oldestFirst = [...heads].sort((a, b) => compareStamps(a.stamp, b.stamp));
  const distinct = oldestFirst.filter((h, i) => oldestFirst.findIndex((o) => o.value === h.value) === i).reverse();
  if (distinct.length < 2) return asBefore();
  const answer = await mergeHeadsByParagraphs(noteId, distinct.map((h) => ({ stamp: h.stamp, text: h.value as string })), named);
  if ("reason" in answer) return asBefore();
  const { merge: merged, base } = answer;
  const resolution: BodyResolution = merged.clean ? { kind: "merged", text: merged.merged } : { kind: "conflict", text: merged.merged, offered: distinct.slice(1) };
  return { resolution, base };
}
