// The merge by paragraphs with the sides' moves (docs/architecture/proposals/blocks-moves-conflicts-2026-12-24.md §4.2 to §4.4): the one way in.
//
//   mergeParagraphs(base, sides)    the answer
//   answerByParagraphs(base, sides) the same with which of the two gave it, or that neither could: the whole text is then one conflict
//
// Every answer passes the checks of lineCheck.ts, else the whole text is asked about, as it is for a note too large to compare. Only the texts decide.
import { gainsUntyped } from "./check.js";
import { composeWithWhole, wholeConflict, type MergeSide } from "./compose.js";
import { losesAChange, tearsAParagraph } from "./lineCheck.js";
import { agreeOnLines } from "./lines.js";
import { composeMoved } from "./moved.js";
import { splitUnits, type BodyMerge } from "../eventLog/index.js";

/** The merge rule from which this is the merge (6 was this without the recorded moves, recorded.ts; 7 without two sides moving one paragraph, moveClash.ts;
 *  8 without what was dragged on a view of several versions, bodyLineage.ts movesBetween; 9 merged by lines what this could not answer; 10 asked about the whole text where two sides changed different copies of one text);
 *  rule 5 is the paragraph merge alone, and gives what it gave. */
export const MOVED_MERGE_RULE = 11;

/** Base paragraphs some side no longer holds, times the paragraphs the sides added: past this nothing is compared. */
const MAX_PARAGRAPH_PAIRS = 250_000;

function tooMany(base: string, sides: readonly MergeSide[]): boolean {
  const doc = splitUnits(base).units, inBase = new Set(doc.map((u) => u.key));
  const held = sides.map((s) => splitUnits(s.text).units);
  const keys = held.map((units) => new Set(units.map((u) => u.key)));
  const gone = doc.filter((u) => keys.some((k) => !k.has(u.key))).length;
  return gone * held.reduce((n, units) => n + units.filter((u) => !inBase.has(u.key)).length, 0) > MAX_PARAGRAPH_PAIRS;
}

export type Answer = { merge: BodyMerge; path: "paragraphs" | "moved" | "whole" };

const differing = (base: string, of: readonly MergeSide[]) => of.filter((s, i) => s.text !== base && of.findIndex((o) => o.text === s.text) === i);

function answerOver(base: string, sides: readonly MergeSide[]): Answer {
  const composed = composeWithWhole(base, sides);
  const moved = composed ? null : composeMoved(base, sides);
  const merge = composed?.answer ?? moved?.merge;
  const changed = differing(base, sides), whole = (): Answer => ({ merge: wholeConflict(base, changed), path: "whole" });
  if (!merge || composed?.whole) return whole();
  const docs = moved?.sides ?? changed.map((s) => splitUnits(s.text));
  if (changed.length < 2) return { merge, path: composed ? "paragraphs" : "moved" };
  const doc = splitUnits(base), shown = splitUnits(merge.merged);
  // what is asked about in parts is stored and offered with one side's text in those parts: it may not come out torn either
  const wrong = merge.clean ? losesAChange(doc, docs, shown, moved?.byRecord) : tearsAParagraph(doc, docs, shown, !moved);
  return wrong ? whole() : { merge, path: composed ? "paragraphs" : "moved" };
}

export function answerByParagraphs(base: string, versions: readonly MergeSide[]): Answer {
  const written = differing(base, versions);
  if (written.length > 1 && tooMany(base, written)) return { merge: wholeConflict(base, written), path: "whole" };
  const sides = agreeOnLines(base, written, mergeParagraphs), answer = answerOver(base, sides);
  if (sides === written) return answer;
  // asked about the whole text, a person is shown the versions as they were written. And the lines one side was given may stand in the answer beside the
  // paragraph they came from: then the lines are not merged
  const was = splitUnits(base).units;
  return answer.path === "whole" || gainsUntyped(was, was, splitUnits(answer.merge.merged).units, written.map((s) => splitUnits(s.text).units)) ? answerOver(base, written) : answer;
}

export const mergeParagraphs = (base: string, sides: readonly MergeSide[]): BodyMerge => answerByParagraphs(base, sides).merge;
