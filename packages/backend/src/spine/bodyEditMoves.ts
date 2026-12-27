// A move record: what a save says about one block it moved (docs/architecture/proposals/blocks-moves-conflicts-2026-12-24.md §4.3).
// Its form is here because it travels with its version (spine/historyLayer.ts THE EDITS); whether it is true of the two texts is
// asked where it is made (services/blockMoves/verified.ts).
import type { MoveNote } from "@onden/contract";

/** `section`: a heading dragged with everything under it. `block`: anything else. */
type BlockMoveKind = "block" | "section";

/** `from` and `len` are UTF-16 places in the text the writer started from; `at` is where the block starts in the text the
 *  edit left. The first is the parent version's text (the coordinates of `ops`), unless `on` says another: the SHA-256
 *  hex of a view of several versions, which is no version of the note (services/bodyLineage.ts movesBetween). `movedAt` (epoch milliseconds, the device's clock) says when it was moved: a save that
 *  waited in an offline queue is stamped where it is received, so its stamp would say when it was sent. */
export type BlockMoveRecord = { from: number; len: number; at: number; kind: BlockMoveKind; movedAt?: number; on?: string };

/** The most of a paragraph a MoveNote shows, in UTF-16 units. */
export const MOVE_NOTE_PREVIEW = 80;
export const MOVE_NOTE_FIELDS = ["key", "kind", "preview"];

/** `raw` as a note (other fields dropped), or null when it is not one. */
export function asMoveNote(raw: unknown): MoveNote | null {
  if (typeof raw !== "object" || raw === null) return null;
  const { key, kind, preview } = raw as Record<string, unknown>;
  if (typeof key !== "string" || !/^[0-9a-f]{64}:\d{1,3}$/.test(key) || (kind !== "moved_twice" && kind !== "join_lost")) return null;
  return typeof preview === "string" && preview.length <= MOVE_NOTE_PREVIEW ? { key, kind, preview } : null;
}

/** At most this many records are read from one save, and notes kept of one merge. */
export const MAX_BLOCK_MOVES = 100;

export const BLOCK_MOVE_FIELDS = ["from", "len", "at", "kind", "movedAt", "on"];

const count = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0;

/** `raw` as a record (other fields dropped), or null when it is not one. */
export function asBlockMoveRecord(raw: unknown): BlockMoveRecord | null {
  if (typeof raw !== "object" || raw === null) return null;
  const { from, len, at, kind, movedAt, on } = raw as Record<string, unknown>;
  if (!count(from) || !count(len) || len === 0 || !count(at) || (kind !== "block" && kind !== "section")) return null;
  if (movedAt !== undefined && !count(movedAt)) return null;
  if (on !== undefined && (typeof on !== "string" || !/^[0-9a-f]{64}$/.test(on))) return null;
  return { from, len, at, kind, ...(movedAt === undefined ? {} : { movedAt }), ...(on === undefined ? {} : { on }) };
}
