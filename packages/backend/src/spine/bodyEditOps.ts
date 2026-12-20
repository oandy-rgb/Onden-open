// An edit of the edit log (services/bodyEdits.ts, migration 307 note_body_edits) as data, and what applying one means: `[pos, del, ins]`, positions in
// UTF-16 code units of the text the edits are made on (docs/architecture/proposals/eg-walker-step1-2026-12-13.md §2.1, the owner's answer of
// 2026-12-13: UTF-16). Pure, and in spine because both sides of the edit log use it: the node that stores an edit it worked out (services/bodyEdits.ts)
// and the node that receives one with its version (spine/historyLayer.ts, THE EDITS).

/** One edit: at `pos` (UTF-16 code units, in the text it is made on) remove `del` code units, then insert `ins`. */
export type BodyEditOp = [pos: number, del: number, ins: string];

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

/** Whether `ops` can be the edits of some text at all, without the text: a list of `[pos, del, ins]`, front to back and not overlapping, none empty,
 *  no insert holding half a character. What a receiving node checks before it has the parent's text in hand (applyBodyEditOps then checks them on it). */
export function bodyEditOpsAreWellFormed(ops: unknown): ops is BodyEditOp[] {
  if (!Array.isArray(ops)) return false;
  let at = 0;
  for (const op of ops as unknown[]) {
    if (!Array.isArray(op) || op.length !== 3) return false;
    const [pos, del, ins] = op as unknown[];
    if (!Number.isSafeInteger(pos) || !Number.isSafeInteger(del) || typeof ins !== "string") return false;
    if ((pos as number) < at || (del as number) < 0 || (del === 0 && ins === "") || loneHalf.test(ins)) return false;
    at = (pos as number) + (del as number);
  }
  return true;
}
