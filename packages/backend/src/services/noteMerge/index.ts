// How two or more writers' versions of a note's text become one: the one answer for the save that finds newer text (services/nodeUpdate.ts) and for
// the view of a note's heads (services/shownBody.ts). Callers get a text and what conflicts, in the shapes they have always had; which algorithm ran,
// what the edit log holds and why it could not be used stay in here.
//
//   mergeSavedText(base, sent, held, save)        the writer sent `sent`, made from `base`, and the note holds `held`     → { merged, clean, conflicts }
//   versionBeside(base, version, shown)           a version as the note would read with it: what a person choosing between two is offered
//   await movesOfSave(noteId, base, sent, held, claimed)   the blocks each of the two texts dragged, as their writers recorded it: `save.moves`
//   await mergeHeads(noteId, unit, textOf)        what the note's heads show, and the version they were merged from       → { resolution, base, moveNotes }
//   await commonBaseOf(noteId, pair, textOf)      the newest text two heads are PROVED to both come from, or null: what a person compares them against
//   notesHistoryMayChange(notes)                  of notes whose earlier versions just arrived, those whose view may now be another
//
//   mergeSavedTextByParagraphs, mergeHeadsByParagraphs   the same two answers with the switches on, whatever they are: what the shadow mode reports.
//
// An AI run's undo and redo merge by paragraphs whatever the switches say (undo.ts). Otherwise by paragraphs (paragraphs.ts, over the version the edit log
// traces the heads back to), behind two switches (switches.ts), both on; off, by lines (mergeBody, what there was before). Where the paragraph merge cannot
// answer, a person is asked about the whole text. All are pure functions of the synced state: the versions, their edits and the heads' stamps.
import { shownBodyOf, bodyBaseHashOf, compareStamps, shownHeadsOf, type BodyMergeFn, type BodyResolution, type Stamp, type Unit } from "../../spine/stampedMerge/index.js";
import { sha256Hex } from "../../utils.js";
import type { MoveNote } from "@onden/contract";
import { mergeByHistory, movesBetween, type Unreplayable } from "../bodyLineage.js";
import { movedParagraphs, verifiedMoves, type Drag } from "../blockMoves/index.js";
import { CURRENT_BODY_MERGE_RULE, mergeBody, splitUnits, type BodyMerge } from "../eventLog/index.js";
import type { MergeSide } from "./compose.js";
import { tearsAParagraph } from "./lineCheck.js";
import { answerByParagraphs, mergeParagraphs, MOVED_MERGE_RULE, type Answer } from "./paragraphs.js";
import { mergeUndo } from "./undo.js";
import { PARAGRAPH_MERGE_RULE, SAVE_MERGES_BY_PARAGRAPH } from "./switches.js";

/** Any later rule is another way of merging (also the way back to lines). */
const headsMergeByParagraph = (): boolean => (CURRENT_BODY_MERGE_RULE as number) === MOVED_MERGE_RULE;

/** The rule every stored view has to have been worked out under, or null while none may be another's: once the paragraph rule has been reached,
 *  whichever way the rule went since (a stored row does not say which rule made it), all of them are worked out again once for each rule
 *  (services/receivedDerivation.ts recomputeShownViews). */
export const storedViewsRule = (): number | null => ((CURRENT_BODY_MERGE_RULE as number) >= PARAGRAPH_MERGE_RULE ? CURRENT_BODY_MERGE_RULE : null);

/** The paragraph merge traces heads back through the earlier versions, which arrive after the rows; the line merge does not read them. */
export const notesHistoryMayChange = (notes: readonly string[]): readonly string[] => (headsMergeByParagraph() ? notes : []);

type Save = {
  /** A person's edit, a restore, or a choice between two versions; or the undo or redo of an AI run, which takes its change back paragraph by
   *  paragraph (undo.ts) and always keeps what the note held. */
  by: "person" | "run";
  /** Which side keeps what both changed: the writer's (default), or what the note held (an undo must not overwrite). */
  keep?: "current" | "incoming";
  /** What each side is known to have dragged (movesOfSave); without it, that is told by the order of the paragraphs. */
  moves?: { sent: readonly Drag[]; held: readonly Drag[] };
};

/** `sides` with the blocks their writers recorded as dragged since `base`. The history is read only when the paragraphs of some side changed order, and then
 *  for all of them: a paragraph dragged past one that was also edited does not show in the text. */
async function withMoves(noteId: string, base: string, sides: readonly MergeSide[]): Promise<readonly MergeSide[]> {
  const was = splitUnits(base).units;
  if (!sides.some((side) => movedParagraphs(was, splitUnits(side.text).units).length)) return sides;
  const out: MergeSide[] = [];
  for (const side of sides) out.push(side.moves ? side : { ...side, moves: await movesBetween(noteId, base, side) });
  return out;
}

/** `claimed`: what the editor that sent `sent` says it dragged (body_change.moves), kept as far as the two texts bear it out. */
export async function movesOfSave(noteId: string, base: string, sent: string, held: string, claimed: unknown): Promise<NonNullable<Save["moves"]>> {
  const by = { wall: Date.now(), counter: 0, origin: "sent", seq: 1 };
  const own = claimed === undefined ? [] : verifiedMoves(base, sent, claimed, by.wall).map((m) => ({ ...m, by }));
  const [, side] = await withMoves(noteId, base, [{ writer: by, text: sent, moves: own }, { writer: { origin: "held", seq: 1 }, text: held }]);
  return { sent: own, held: side!.moves ?? [] };
}

/** A person's save by paragraphs. The writers' names only fix which of two insertions at one point comes first (the merge is computed once and
 *  stored): the text already held. */
function savedByParagraphs(base: string, sent: string, held: string, { keep, moves: known }: Pick<Save, "keep" | "moves">): Answer {
  const sides: MergeSide[] = [{ writer: { origin: "sent", seq: 1 }, text: sent, moves: known?.sent }, { writer: { origin: "held", seq: 1 }, text: held, moves: known?.held }];
  return answerByParagraphs(base, keep === "current" ? sides.reverse() : sides);
}

/** The same with the switches on, the moves told by the order of the paragraphs: what the shadow mode reports. */
export function mergeSavedTextByParagraphs(base: string, sent: string, held: string, keep: Save["keep"]): BodyMerge & { path: Answer["path"] } {
  const { merge, path } = savedByParagraphs(base, sent, held, { keep });
  return { ...merge, path };
}

export function mergeSavedText(base: string, sent: string, held: string, { by, keep, moves }: Save): BodyMerge {
  if (by === "run") return mergeUndo(base, sent, held);
  if (!SAVE_MERGES_BY_PARAGRAPH) return keep === "current" ? mergeBody(base, held, sent) : mergeBody(base, sent, held);
  return savedByParagraphs(base, sent, held, { keep, moves }).merge;
}

/** `version` as the note would read with it beside what is `shown`: the version's text where both changed something, the shown text where only that did.
 *  Where they cross so that a paragraph would come out twice or not at all, the version as it was written. */
export function versionBeside(base: string, version: string, shown: string): string {
  const { merged, clean } = mergeSavedText(base, version, shown, { by: "person" });
  return !clean && tearsAParagraph(splitUnits(base), [splitUnits(version), splitUnits(shown)], splitUnits(merged)) ? version : merged;
}

/** One head's text and the stamp of the write that made it. */
type HeadText = { stamp: Pick<Stamp, "wall" | "counter" | "origin" | "seq">; text: string };

/** What the view of `heads` (one per text) comes to with the paragraph rule, whatever rule this build runs: the merged text, the version it was merged
 *  from (`named`, the one the heads name, or the one the edit log traces them back to) and how it was reached, or why there is no such version. */
export async function mergeHeadsByParagraphs(noteId: string, heads: readonly HeadText[], named: string | null): Promise<(Answer & { base: string }) | { reason: Unreplayable | "bases_conflict" }> {
  const newestFirst = [...heads].sort((a, b) => compareStamps(b.stamp as Stamp, a.stamp as Stamp));
  if (named !== null) return { ...answerByParagraphs(named, await withMoves(noteId, named, newestFirst.map((h) => ({ writer: h.stamp, text: h.text })))), base: named };
  const writes = newestFirst.map((h) => ({ o: h.stamp.origin, s: h.stamp.seq, h: sha256Hex(h.text), wall: h.stamp.wall, counter: h.stamp.counter }));
  const traced = await mergeByHistory(noteId, writes, async (base, sides) => mergeParagraphs(base, await withMoves(noteId, base, sides)));
  // the trace does not say which way the answer was reached, and the view does not ask
  return "reason" in traced ? traced : { merge: traced.merge, path: "paragraphs", base: traced.base };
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
 *  base the heads name. `base` in the answer is the version the text was merged from, null when it was not merged; `moveNotes` what the merge did not do as
 *  one of them had it. */
export async function mergeHeads(noteId: string, unit: Unit, textOf: (hash: string, held: readonly string[]) => Promise<string | null>):
  Promise<{ resolution: BodyResolution; base: string | null; moveNotes?: MoveNote[] }> {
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
  return { resolution, base, moveNotes: merged.moveNotes };
}
