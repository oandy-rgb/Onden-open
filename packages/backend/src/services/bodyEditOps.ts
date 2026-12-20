// The edits of the edit log (services/bodyEdits.ts) as data: `[pos, del, ins]`, positions in UTF-16 code units of the text the edits are made on
// (docs/architecture/proposals/eg-walker-step1-2026-12-13.md §2.1, the owner's answer of 2026-12-13: UTF-16). Pure functions: the same texts give the
// same edits on every node and every run. What an edit is, and applying one (the check of a node that stores or receives it), is spine/bodyEditOps.ts.
import type { ChangeSet } from "@codemirror/state";
import type { BodyEditOp } from "../spine/bodyEditOps.js";
import { deriveChangeSet } from "./blockAnchors/index.js";

/** A ChangeSet as edits, front to back, in the coordinates of the text it applies to. */
export function bodyEditOpsOf(changes: ChangeSet): BodyEditOp[] {
  const ops: BodyEditOp[] = [];
  changes.iterChanges((fromA, toA, _fromB, _toB, inserted) => { ops.push([fromA, toA - fromA, inserted.toString()]); });
  return ops;
}

/** The edits turning `before` into `after`, worked out from the two texts alone: the same texts give the same edits on every node and every run
 *  (no clock, no randomness; the budget of the character diff is a size). Edits a few characters apart stay apart, so a character that did not
 *  change keeps its identity. From the empty text it is one insert, with no diff. */
export function deriveBodyEditOps(before: string, after: string): BodyEditOp[] {
  if (before === after) return [];
  if (before === "") return [[0, 0, after]];
  return bodyEditOpsOf(deriveChangeSet(before, after, { joinNear: false }));
}
