// What a permanent delete had seen of its row, and the ONE rule that reads it (README 「刪除之後再建立」). Read by every place that ends writes on a delete:
// store.ts droppedBySeen and the creation values a field follows, rows.ts (the database's form of a row), dbRows.ts goneWithTheDelete (the rows that go with a
// note) and the late edits it hands back (rules/trash.ts recoverLateEdits).
//
// A delete's `meta` (a tombstone of `*`, and a creation made over it, which carries it) says two things:
//   seen        per origin, a number up to which the deleter held EVERY write of that origin, whatever unit or row it was of (a database node's progress:
//               migration 240's sync_progress_seen, for a note). True of every unit, so it is read for every unit of the row and of the rows that go with it.
//   seenByUnit  per unit of the row (field name) and origin, the highest sequence number over the heads the deleter held of that unit and what they had seen
//               (their `saw`). Within one unit an origin's writes are a chain (each saw the one before: unit.ts Saw), so a write of that origin at or below the
//               number was held or replaced by one that was. True of that unit only: a node can hold a later write of an origin to the title and not an earlier
//               one to the body.
// One number per origin for the whole row (what `seen` was until data shape 11) says the deleter held writes it never held: the earlier body write of a device
// whose later title write it held ended with the delete, on every node, with no conflict and no copy handed back. The `saw` in
// `seenByUnit` is what ends a value the deleter's write had replaced: a write the delete ends no longer covers the creation value it overwrote, so without it
// that value is a head again (the deleter held a body write and not the creation it overwrote: the creation value would come back).
// A tombstone written before data shape 11 has no `seenByUnit` and its `seen` is the row's largest number per origin: it is read by this same rule, which reads
// it exactly as before (migration 246 says why that is exact for every tombstone a node wrote before it ever merged).

import { type Saw, type Stamp, GENESIS_STAMP_ORIGIN } from "./unit.js";

export type DeleteSeen = { seen: Saw; seenByUnit: Readonly<Record<string, Saw>> };

const isSaw = (v: unknown): v is Saw => v !== null && typeof v === "object" && !Array.isArray(v) && Object.values(v).every((n) => typeof n === "number");

/** What a write's `meta` says a delete had seen; null when it says nothing (no `seen`: not a delete's, nor a creation made over one). */
export function deleteSeenOf(meta: unknown): DeleteSeen | null {
  const m = meta as { seen?: unknown; seenByUnit?: unknown } | null | undefined;
  if (!m || !isSaw(m.seen)) return null;
  const byUnit: Record<string, Saw> = {};
  if (m.seenByUnit && typeof m.seenByUnit === "object" && !Array.isArray(m.seenByUnit)) for (const [u, s] of Object.entries(m.seenByUnit)) if (isSaw(s)) byUnit[u] = s;
  return { seen: m.seen, seenByUnit: byUnit };
}

const maxOf = (a: Saw, b: Saw): Saw => {
  const out: Record<string, number> = { ...a };
  for (const [o, n] of Object.entries(b)) out[o] = Math.max(out[o] ?? -1, n);
  return out;
};
/** Two deletes' `seen` together (two creations of one row, each over a delete): a write either had seen. Exact, because each part is a set of prefixes per origin. */
export function joinDeleteSeen(a: DeleteSeen, b: DeleteSeen): DeleteSeen {
  const byUnit: Record<string, Saw> = { ...a.seenByUnit };
  for (const [u, s] of Object.entries(b.seenByUnit)) byUnit[u] = maxOf(byUnit[u] ?? {}, s);
  return { seen: maxOf(a.seen, b.seen), seenByUnit: byUnit };
}
export const isNothingSeen = (d: DeleteSeen): boolean => Object.keys(d.seen).length === 0 && Object.keys(d.seenByUnit).length === 0;

/**
 * THE RULE: the deleter had seen this write to `unit` of the deleted row (a field name; null for a unit of another row that went with it, judged by `seen` alone).
 * A genesis stamp is nobody's write: never by this rule (each caller says what a genesis value is to it).
 */
export function deleteHadSeen(d: DeleteSeen, unit: string | null, s: Pick<Stamp, "origin" | "seq">): boolean {
  if (s.origin === GENESIS_STAMP_ORIGIN) return false;
  return s.seq <= (d.seen[s.origin] ?? -1) || (unit !== null && s.seq <= (d.seenByUnit[unit]?.[s.origin] ?? -1));
}

/** What a node holds of one unit, for its delete to carry in `seenByUnit`: per origin the highest number over the heads' stamps and their `saw` (genesis names left out). */
export function heldOfUnit(heads: readonly { stamp: Pick<Stamp, "origin" | "seq">; saw: Saw }[]): Saw {
  const out: Record<string, number> = {};
  for (const h of heads) {
    for (const [o, n] of Object.entries(h.saw)) if (!o.startsWith(GENESIS_STAMP_ORIGIN)) out[o] = Math.max(out[o] ?? -1, n);
    if (h.stamp.origin !== GENESIS_STAMP_ORIGIN) out[h.stamp.origin] = Math.max(out[h.stamp.origin] ?? -1, h.stamp.seq);
  }
  return out;
}
