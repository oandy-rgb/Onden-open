// A move record: what a save says about one block it moved (docs/architecture/proposals/blocks-moves-conflicts-2026-12-24.md §4.3).
// Its form is here because it travels with its version (spine/historyLayer.ts THE EDITS); whether it is true of the two texts is
// asked where it is made (services/blockMoves/verified.ts).

/** `section`: a heading dragged with everything under it. `block`: anything else. */
type BlockMoveKind = "block" | "section";

/** `from` and `len` are UTF-16 places in the parent version's text (the coordinates of `ops`); `at` is where the block
 *  starts in the text after `ops`. `movedAt` (epoch milliseconds, the device's clock) says when it was moved: a save that
 *  waited in an offline queue is stamped where it is received, so its stamp would say when it was sent. */
export type BlockMoveRecord = { from: number; len: number; at: number; kind: BlockMoveKind; movedAt?: number };

/** At most this many records are read from one save. */
export const MAX_BLOCK_MOVES = 100;

export const BLOCK_MOVE_FIELDS = ["from", "len", "at", "kind", "movedAt"];

const count = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0;

/** `raw` as a record (other fields dropped), or null when it is not one. */
export function asBlockMoveRecord(raw: unknown): BlockMoveRecord | null {
  if (typeof raw !== "object" || raw === null) return null;
  const { from, len, at, kind, movedAt } = raw as Record<string, unknown>;
  if (!count(from) || !count(len) || len === 0 || !count(at) || (kind !== "block" && kind !== "section")) return null;
  if (movedAt !== undefined && !count(movedAt)) return null;
  return { from, len, at, kind, ...(movedAt === undefined ? {} : { movedAt }) };
}
