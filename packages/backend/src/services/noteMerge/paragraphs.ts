// The merge by paragraphs with one side's moves (docs/architecture/proposals/blocks-moves-conflicts-2026-12-24.md §4.2): the one way in.
//
//   mergeParagraphs(base, sides)    the answer, or null where neither the paragraph merge nor the moved one can give one (the lines' turn)
//   answerByParagraphs(base, sides) the same with which of the two answered
//
// Every "merged" answer passes the check of lineCheck.ts, and a note too large to compare is asked about whole. Only the texts decide.
import { composeWithWhole, wholeConflict, type MergeSide } from "./compose.js";
import { losesAChange } from "./lineCheck.js";
import { agreeOnLines } from "./lines.js";
import { composeMoved } from "./moved.js";
import { splitUnits, type BodyMerge } from "../eventLog/index.js";

/** The merge rule from which this is the merge; rule 5 is the paragraph merge alone, and gives what it gave. */
export const MOVED_MERGE_RULE = 6;

/** Base paragraphs some side no longer holds, times the paragraphs the sides added: past this nothing is compared. */
const MAX_PARAGRAPH_PAIRS = 250_000;

function tooMany(base: string, sides: readonly MergeSide[]): boolean {
  const doc = splitUnits(base).units, inBase = new Set(doc.map((u) => u.key));
  const held = sides.map((s) => splitUnits(s.text).units);
  const keys = held.map((units) => new Set(units.map((u) => u.key)));
  const gone = doc.filter((u) => keys.some((k) => !k.has(u.key))).length;
  return gone * held.reduce((n, units) => n + units.filter((u) => !inBase.has(u.key)).length, 0) > MAX_PARAGRAPH_PAIRS;
}

export function answerByParagraphs(base: string, versions: readonly MergeSide[]): { merge: BodyMerge; path: "paragraphs" | "moved" } | null {
  const differing = (of: readonly MergeSide[]) => of.filter((s, i) => s.text !== base && of.findIndex((o) => o.text === s.text) === i);
  const written = differing(versions);
  if (written.length > 1 && tooMany(base, written)) return { merge: wholeConflict(base, written), path: "paragraphs" };
  const sides = agreeOnLines(base, written, mergeParagraphs), changed = differing(sides);
  const composed = composeWithWhole(base, sides)?.answer;
  const merge = composed ?? composeMoved(base, sides);
  if (!merge) return null;
  const lost = changed.length > 1 && merge.clean && losesAChange(splitUnits(base), changed.map((s) => splitUnits(s.text)), splitUnits(merge.merged));
  return { merge: lost ? wholeConflict(base, changed) : merge, path: composed ? "paragraphs" : "moved" };
}

export const mergeParagraphs = (base: string, sides: readonly MergeSide[]): BodyMerge | null => answerByParagraphs(base, sides)?.merge ?? null;
