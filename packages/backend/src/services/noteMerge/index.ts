// How two or more writers' versions of a note's text become one: the one answer for the save that finds newer text (services/nodeUpdate.ts) and for
// the view of a note's heads (services/shownBody.ts). Callers get a text and what conflicts, in the shapes they have always had; which algorithm ran,
// what the edit log holds and why it could not be used stay in here.
//
//   mergeSavedText(base, sent, held, save)        the writer sent `sent`, made from `base`, and the note holds `held`     → { merged, clean, conflicts }
//   await mergeHeads(noteId, unit, textOf)        what the note's heads show, and the version they were merged from       → { resolution, base }
//   notesHistoryMayChange(notes)                  of notes whose earlier versions just arrived, those whose view may now be another
//
// Two algorithms: by lines (mergeBody, what there was) and by paragraphs (compose.ts, over the version the edit log traces the heads back to), each
// behind its switch (switches.ts), both off. Where the paragraph merge cannot answer, the answer is the line merge's. Both are
// pure functions of the synced state: the versions, their edits and the heads' stamps.
import { shownBodyOf, bodyBaseHashOf, compareStamps, shownHeadsOf, type BodyMergeFn, type BodyResolution, type Unit } from "../../spine/stampedMerge/index.js";
import { sha256Hex } from "../../utils.js";
import { commonVersionText } from "../bodyLineage.js";
import { CURRENT_BODY_MERGE_RULE, mergeBody, type BodyMerge } from "../eventLog/index.js";
import { composeParagraphs } from "./compose.js";
import { PARAGRAPH_MERGE_RULE, SAVE_MERGES_BY_PARAGRAPH } from "./switches.js";

const headsMergeByParagraph = (): boolean => (CURRENT_BODY_MERGE_RULE as number) >= PARAGRAPH_MERGE_RULE;

/** The paragraph merge traces heads back through the earlier versions, which arrive after the rows; the line merge does not read them. */
export const notesHistoryMayChange = (notes: readonly string[]): readonly string[] => (headsMergeByParagraph() ? notes : []);

type Save = {
  /** A person's edit, or a restore or undo putting an earlier text back (which always merges by lines). */
  by: "person" | "restore";
  /** Which side keeps what both changed: the writer's (default), or what the note held (an undo must not overwrite). */
  keep?: "current" | "incoming";
};

export function mergeSavedText(base: string, sent: string, held: string, { by, keep }: Save): BodyMerge {
  const lines = () => (keep === "current" ? mergeBody(base, held, sent) : mergeBody(base, sent, held));
  // a save that changed no text (a title only) just keeps what is held, which the line merge does
  if (!SAVE_MERGES_BY_PARAGRAPH || by === "restore" || sent === base) return lines();
  // computed once and stored, so the writers' names only fix which of two insertions at one point comes first: the text already held
  const sides = [{ writer: { origin: "sent", seq: 1 }, text: sent }, { writer: { origin: "held", seq: 1 }, text: held }];
  if (keep === "current") sides.reverse();
  return composeParagraphs(base, sides) ?? lines();
}

const byLines: BodyMergeFn = (base, incoming, current) => {
  const r = mergeBody(base, incoming, current);
  return { merged: r.merged, clean: r.clean };
};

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
  const base = named ?? await commonVersionText(noteId, distinct.map((h) => ({ o: h.stamp.origin, s: h.stamp.seq, h: sha256Hex(h.value as string) })));
  if (base === null) return asBefore();
  const merged = composeParagraphs(base, distinct.map((h) => ({ writer: h.stamp, text: h.value as string })));
  if (!merged) return asBefore();
  const resolution: BodyResolution = merged.clean ? { kind: "merged", text: merged.merged } : { kind: "conflict", text: merged.merged, offered: distinct.slice(1) };
  return { resolution, base };
}
