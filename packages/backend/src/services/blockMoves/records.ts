// What a save records about the blocks it moved, and when (docs/architecture/proposals/blocks-moves-conflicts-2026-12-24.md
// §4.3). Pure: no clock, no database. Stored with the edit (services/bodyEdits.ts); read by the merge (services/noteMerge/recorded.ts).
//
//   decodeMoves(raw)            -> the well-formed records of a carried list (others are dropped, never an error)
//   movedAtReceipt(records, at) -> the records as the receiving server writes them
//   laterDrag(a, b)             -> whether `a` was dragged after `b`
//
// The server takes an editor's own claim through verified.ts.

import { compareStamps, type Stamp } from "../../spine/stampedMerge/index.js";
import { MAX_BLOCK_MOVES, asBlockMoveRecord, type BlockMoveRecord } from "../../spine/bodyEditMoves.js";

export function decodeMoves(raw: unknown): BlockMoveRecord[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter((_, i) => i < MAX_BLOCK_MOVES).flatMap((one) => asBlockMoveRecord(one) ?? []);
}

/** A device's move time is never later than the moment the server received it, so a clock that runs ahead neither wins
 *  by it nor gets the save refused (and stays inside the 10 minutes a foreign stamp may run ahead). */
export function movedAtReceipt(records: readonly BlockMoveRecord[], receivedAt: number): BlockMoveRecord[] {
  return records.map((r) => (r.movedAt !== undefined && r.movedAt > receivedAt ? { ...r, movedAt: receivedAt } : r));
}

/** A record and the write that made it. */
export type Drag = BlockMoveRecord & { by: Pick<Stamp, "wall" | "counter" | "origin" | "seq"> };

/** By when the block was dragged, not when that was sent: the device's time where the record has one (a save that waited in an offline queue is stamped
 *  on receipt), else the write's own; then the order of the writes, the same on every node. */
export function laterDrag(a: Drag, b: Drag): boolean {
  return ((a.movedAt ?? a.by.wall) - (b.movedAt ?? b.by.wall) || compareStamps(a.by as Stamp, b.by as Stamp)) > 0;
}
