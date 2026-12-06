// The DATABASE path's rule for a row made again over a permanent delete, as it stands until batch 3 of the permanent-delete redesign
// (docs/architecture/proposals/permanent-delete-redesign-2026-12-03.md §7; merge write-back inventory W2): a creation over a delete carries what the deleter had
// seen (meta.seen, written by migration 206's trigger) and the field writes it covers are dropped. The pure store (store.ts) no longer works this way: it keeps
// generations (life.ts), where a write of an earlier generation never reaches a later one. Only rows.ts `fieldsOf` and dbRows.ts `goneWithTheDelete` read this;
// batch 3 removes the file with them, when the database carries generations.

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
