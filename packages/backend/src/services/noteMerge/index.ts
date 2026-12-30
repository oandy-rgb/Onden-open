// How two or more writers' versions of a note's text become one: the one answer for a write over a stored note (the save, services/nodeUpdate.ts, and the
// undo of an edit, services/eventRestore/restore.ts) and for the view of a note's heads (services/shownBody.ts). Callers get a text and what conflicts,
// in the shapes they have always had; which algorithm ran, what the edit log holds and why it could not be used stay in here.
//
//   await mergeSave(note, { base, sent, held }, write)   a write over a stored note: the writer sent `sent`, made from `base`, and the note holds `held`
//                                                 → what to store and what to keep beside it (SaveMerge)
//   mergeSavedText(base, sent, held, save)        the same merge of three texts that no stored note's history speaks for  → { merged, clean, conflicts }
//   await mergeHeads(noteId, unit, textOf)        what the note's heads show, and the version they were merged from       → { resolution, base, moveNotes }
//   await commonBaseOf(noteId, pair, textOf)      the newest text two heads are PROVED to both come from, or null: what a person compares them against
//   notesHistoryMayChange(notes)                  of notes whose earlier versions just arrived, those whose view may now be another
//
//   withStretchesBack(base, version, shown)   `shown` without what it did where it removed or joined paragraphs `version` rewrote: a choice's text is merged with it
//   inWordsOf(shown, base, version)         `version` with what only `shown` reworded in `shown`'s words: a choice that keeps both does not have it twice
//
//   mergeSavedTextByParagraphs, mergeHeadsByParagraphs   the same two answers with the switches on, whatever they are: what the shadow mode reports.
//
// An AI run's undo and redo merge by paragraphs whatever the switches say (undo.ts). Otherwise by paragraphs (paragraphs.ts, over the version the edit log
// traces the heads back to), behind two switches (switches.ts), both on; off, by lines (mergeBody, what there was before). Where the paragraph merge cannot
// answer, a person is asked about the whole text. All are pure functions of the synced state: the versions, their edits and the heads' stamps.
import { shownBodyOf, bodyBaseHashOf, compareStamps, shownHeadsOf, type BodyMergeFn, type BodyResolution, type Stamp, type Unit } from "../../spine/stampedMerge/index.js";
import { sha256Hex } from "../../utils.js";
import { bodyTextNotInHistory } from "../../spine/noteVersions.js";
import type { MoveNote } from "@onden/contract";
import { mayNameBase, mergeByHistory, movesBetween, type Unreplayable } from "../bodyLineage.js";
import { movedParagraphs, verifiedMoves, type Drag } from "../blockMoves/index.js";
import { CURRENT_BODY_MERGE_RULE, mergeBody, splitUnits, type BodyMerge } from "../eventLog/index.js";
import type { MergeSide } from "./compose.js";
import { answerByParagraphs, mergeParagraphs, MOVED_MERGE_RULE, type Answer } from "./paragraphs.js";
import { mergeUndo } from "./undo.js";
export { inWordsOf, withStretchesBack } from "./removedTogether.js";
export { sameParagraph } from "./same.js";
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
  /** What each side is known to have dragged (movesOfWrite); without it, that is told by the order of the paragraphs. */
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

/** The blocks each of the two texts dragged, as their writers recorded it. `claimed`: what the editor that sent `sent` says it dragged
 *  (body_change.moves), kept as far as the two texts bear it out. */
async function movesOfWrite(noteId: string, base: string, sent: string, held: string, claimed: unknown): Promise<NonNullable<Save["moves"]>> {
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

export function mergeSavedText(base: string, sent: string, held: string, how: Omit<Save, "moves">): BodyMerge {
  return mergeTexts(base, sent, held, how);
}

function mergeTexts(base: string, sent: string, held: string, { by, keep, moves }: Save): BodyMerge {
  if (by === "run") return mergeUndo(base, sent, held);
  if (!SAVE_MERGES_BY_PARAGRAPH) return keep === "current" ? mergeBody(base, held, sent) : mergeBody(base, sent, held);
  return savedByParagraphs(base, sent, held, { keep, moves }).merge;
}

/** A write over a stored note's body. */
type Write = Pick<Save, "by" | "keep"> & {
  /** See movesOfWrite. */
  claimedMoves?: unknown;
  /** Given while the text the note shows was merged from two versions of it: whether that view has both side by side (not one clean text). */
  sideBySide?: () => Promise<boolean>;
};

type SaveMerge = {
  /** The body to store (`held` for a write that sends none). */
  body: string;
  conflicts: BodyMerge["conflicts"];
  moveNotes: readonly MoveNote[];
  /** The writer's text, when the merge stores another one: the edit log keeps the writer's edit as made (services/bodyEdits.ts). */
  unmerged?: string;
  /** The note held another text than `base`: a server merge whatever it gave, and the edit log says so (also the writer's text winning whole). */
  overNewer: boolean;
  /** A person and the note both changed the text since `base`. */
  bothChanged: boolean;
  /** The version the write's event names as the one it was made from, which is what lets two heads be joined without asking: `base`, but not where the
   *  note shows two versions side by side and what is stored does not carry every line of `base` the writer kept (services/bodyLineage.ts mayNameBase).
   *  The event then names the note's last body event instead (db.ts) and the two versions just stay two. The change record is told `base` as it is. */
  namedBase: string | undefined;
  /** A text the writer sent that is to be a version of its own, because the body stored is not it: "updated", the note's history does not hold it yet;
   *  "set_aside", an undo kept what the note held where both changed, so lines of the text it was putting back are nowhere else
   *  (when the incoming text wins, what the inbox offers back is the body replaced, which is already a version). */
  keepApart: { text: string; kind: "updated" | "set_aside" } | null;
};

/** The one merge of a write over a stored note. `base`: the text the writer started from (undefined: the write does not say, and takes the body over as
 *  sent); `sent`: the body it sends (undefined: none); `held`: the body it replaces, the text the note shows. Read under the event lock, writes nothing. */
export async function mergeSave(
  note: { workspaceId: string; id: string },
  { base, sent, held }: { base: string | undefined; sent: string | undefined; held: string },
  { by, keep, claimedMoves, sideBySide }: Write,
): Promise<SaveMerge> {
  let body = sent ?? held, conflicts: BodyMerge["conflicts"] = [], moveNotes: readonly MoveNote[] = [], unmerged: string | undefined, bothChanged = false;
  const overNewer = sent !== undefined && base !== undefined && held !== base;
  // a `sent` equal to `base` (a title-only save re-sends the body it started from) merges to `held`: skipping it wrote the stale body back
  if (overNewer && held !== sent) {
    const moves = by === "run" ? undefined : await movesOfWrite(note.id, base, body, held, claimedMoves);
    const merge = mergeTexts(base, body, held, { by, keep, moves });
    ({ merged: body, conflicts, moveNotes = [] } = merge);
    if (body !== sent) unmerged = sent;
    bothChanged = sent !== base && by !== "run";
  }
  const namedBase = sideBySide && sent !== undefined && base !== undefined && body !== base && base !== held
    && await sideBySide() && !(await mayNameBase(note.id, base, unmerged ?? body, body)) ? undefined : base;
  // An unchanged base re-sent wrote nothing, and an undo's text ("current") is one history already held.
  const keepApart: SaveMerge["keepApart"] = conflicts.length > 0 && keep === "current" ? { text: sent!, kind: "set_aside" }
    : unmerged !== undefined && unmerged !== base && keep !== "current" && await bodyTextNotInHistory(note.workspaceId, note.id, sha256Hex(unmerged))
      ? { text: unmerged, kind: "updated" } : null;
  return { body, conflicts, moveNotes, unmerged, overNewer, bothChanged, namedBase, keepApart };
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
