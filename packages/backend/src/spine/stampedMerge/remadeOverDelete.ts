// The DATABASE path's rule for a key made again under another note: an anchor id adopted into a note after its row went with another, or a paragraph row's id
// (migration 226 sync_rows_made_afresh). Generations (migration 262, life.ts) do not tell these apart: a row that hangs on a note carries its note's generation, and
// two notes can both be in generation 1. So the new creation still says which of the key's old field writes it was made over (`meta.seen`, written by that
// trigger), and the field writes it covers are dropped on every node. Only rows.ts `fieldsOf` reads this. A note made again over its own delete needs none of it:
// the writes of its earlier generation never count in the new one (README 「刪除之後再建立」).

import { type Cell, type Unit, GENESIS_STAMP_ORIGIN } from "./unit.js";

/** What the deleter of a row had seen of its units, carried by a creation that covers the delete (meta.seen, written by migration 206's trigger). */
export function seenByDelete(star: Unit | undefined, includeDeletes = false): Record<string, number> {
  const seen: Record<string, number> = {};
  for (const h of star ?? []) {
    const s = h.deleted && !includeDeletes ? undefined : (h.meta as { seen?: unknown } | undefined)?.seen;
    if (s && typeof s === "object" && !Array.isArray(s)) for (const [o, n] of Object.entries(s)) if (typeof n === "number") seen[o] = Math.max(seen[o] ?? -1, n);
  }
  return seen;
}

/**
 * A row made again over a permanent delete: the writes to its fields that the deleter had SEEN ended with the delete, so they are not heads beside the
 * recreated values (README "刪除之後再建立"). `star` is the row's `*` as it stands now; a write the deleter had not seen stays, and rules/trash.ts tells its author.
 */
export function droppedBySeen(star: Unit | undefined, cells: readonly Cell[]): Cell[] {
  const seen = seenByDelete(star);
  if (Object.keys(seen).length === 0) return [...cells];
  return cells.filter((c) => c.stamp.origin === GENESIS_STAMP_ORIGIN || c.stamp.seq > (seen[c.stamp.origin] ?? -1));
}
