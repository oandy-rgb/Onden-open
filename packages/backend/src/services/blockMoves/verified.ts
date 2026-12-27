// An editor's claim about what its save moved, kept only as far as the two texts bear it out (proposal §4.3). A record
// that does not hold is dropped and the text is saved as ever: never an error.
//
//   verifiedMoves(parent, child, body_change.moves, receivedAt) -> BlockMoveRecord[]
//
// Holds: the same characters at `from` in `parent` and at `at` in `child`, each exactly one movable block
// (@onden/markdown/movable-blocks), a `section` exactly when it is a heading's. It does not show that the block changed
// place: a record naming an untouched block passes. Which text a record is on (`on`) is the server's to say, never the client's.

import { movableBlockAt } from "@onden/markdown/movable-blocks";
import type { BlockMoveRecord } from "../../spine/bodyEditMoves.js";
import { decodeMoves, movedAtReceipt } from "./records.js";

function isBlock(text: string, start: number, record: BlockMoveRecord): boolean {
  const block = movableBlockAt(text, start);
  return block !== null && block.from === start && block.to === start + record.len && (block.kind === "heading") === (record.kind === "section");
}

export function verifiedMoves(parent: string, child: string, claimed: unknown, receivedAt: number): BlockMoveRecord[] {
  // All of one text, then all of the other: movableBlockAt keeps the parse of one text only.
  const held = decodeMoves(claimed)
    .map(({ on: _serversToSay, ...record }) => record)
    .filter((r) => parent.slice(r.from, r.from + r.len) === child.slice(r.at, r.at + r.len))
    .filter((r) => isBlock(parent, r.from, r));
  return movedAtReceipt(held.filter((r) => isBlock(child, r.at, r)), receivedAt);
}
