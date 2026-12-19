// The edits of the edit log (services/bodyEdits.ts) as data: `[pos, del, ins]`, positions in UTF-16 code units of the text the edits are made on
// (docs/architecture/proposals/eg-walker-step1-2026-12-13.md §2.1, the owner's answer of 2026-12-13: UTF-16). Pure functions: the same texts give the
// same edits on every node and every run, and applying them is the check a receiving node will run (proposal §2.6).
import type { ChangeSet } from "@codemirror/state";
import { deriveChangeSet } from "./blockAnchors/index.js";

/** One edit: at `pos` (UTF-16 code units, in the text it is made on) remove `del` code units, then insert `ins`. */
export type BodyEditOp = [pos: number, del: number, ins: string];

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

const isHigh = (code: number) => code >= 0xd800 && code <= 0xdbff;
const isLow = (code: number) => code >= 0xdc00 && code <= 0xdfff;
/** Whether a cut at `pos` falls between the two halves of one character (a surrogate pair). */
const cutsAPair = (text: string, pos: number) => pos > 0 && pos < text.length && isHigh(text.charCodeAt(pos - 1)) && isLow(text.charCodeAt(pos));
const loneHalf = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

/** `base` with the edits applied, or null when they do not fit it: out of range, out of order, overlapping, cutting a character in two, or
 *  inserting half of one. The check a receiving node will run on an edit it is sent (proposal §2.6); here, on what this node is about to store. */
export function applyBodyEditOps(base: string, ops: readonly BodyEditOp[]): string | null {
  let out = "";
  let at = 0;
  for (const op of ops) {
    if (!Array.isArray(op) || op.length !== 3) return null;
    const [pos, del, ins] = op;
    if (!Number.isInteger(pos) || !Number.isInteger(del) || typeof ins !== "string" || pos < at || del < 0 || pos + del > base.length) return null;
    if (del === 0 && ins === "") return null;
    if (cutsAPair(base, pos) || cutsAPair(base, pos + del) || loneHalf.test(ins)) return null;
    out += base.slice(at, pos) + ins;
    at = pos + del;
  }
  return out + base.slice(at);
}
