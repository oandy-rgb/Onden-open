// `parts` in the simulator (unit.ts `Cell.parts`; docs/architecture/proposals/permanent-delete-redesign-2026-12-03.md §2.8 「收齊才算」, §2.11 the table of where
// the model and the implementation differ): how many elements one local change wrote, filled in by the writer, and how a node tells from what IT was handed
// alone whether it holds every element of a write. Its own module so the negative controls (stampedExhaustivePlanted.test.ts) can swap either rule.
//
// An element is what is delivered and de-duplicated on its own: one cell of one unit key (`<table>/<row>/<field>`, `*` and `*dismissed` included). A creation
// keeps its fields inside its `*` cell (store.ts `createRow`), so a creation is ONE element whatever fields it sets; the reference model (PR #2381) keeps them as
// cells of their own and counts 1 ＋ the fields. Both count what travels apart, which is what §2.11 asks; batch 3 splits the creation's fields and counts them then.
//
//   create { title, body, parent }  → parts 1 (the `*` cell)
//   rename (title and slug, one stamp) → parts 2
//   "存成新筆記" (the copy's `*` and the row's `*dismissed`, one stamp) → parts 2
import { type Cell, type Stamp, stampKey } from "../../../spine/stampedMerge/unit.js";
import type { Store } from "../../../spine/stampedMerge/store.js";

/**
 * `store` with every cell `stamp` wrote carrying the change's `parts`: how many cells it wrote, across rows (a stamp is one transaction). A change made of
 * several store calls (a rename, "存成新筆記") is only counted whole here, at its end. `store` itself when the stamp wrote nothing.
 */
export function withParts(store: Store, stamp: Stamp): Store {
  const mine = (c: Cell) => c.stamp.origin === stamp.origin && c.stamp.seq === stamp.seq;
  let parts = 0;
  for (const unit of store.values()) for (const c of unit) if (mine(c)) parts++;
  if (!parts) return store;
  const out = new Map(store);
  for (const [key, unit] of store) if (unit.some(mine)) out.set(key, unit.map((c) => (mine(c) ? { ...c, parts } : c)));
  return out;
}

/** What a node was handed of one cell, as StampedWorld keeps it: `<dot>|<unit key>` (the element) and the `parts` the cell carried. */
export const handedElement = (key: string, c: Cell): string => `${stampKey(c.stamp)}|${key}`;
export const handedParts = (c: Cell): string | null => (c.parts === undefined ? null : `${stampKey(c.stamp)}#${c.parts}`);

/**
 * The writes a node holds whole, worked out from what it was handed only (its own writes included; cells it was handed and its merge then dropped count too,
 * §2.8 「被 `norm` 丟掉的也算握有」): a dot whose `parts` distinct elements it was handed. Never reads another node or what was sent in all: the same question
 * the reference model's `ackedOf` (`frontierBy: "complete"`) answers, before it is folded into "up to which number per origin" (batch 7).
 */
export function wholeDots(elements: ReadonlySet<string>, parts: ReadonlySet<string>): Set<string> {
  const got = new Map<string, number>(), want = new Map<string, number>();
  for (const e of elements) { const dot = e.slice(0, e.indexOf("|")); got.set(dot, (got.get(dot) ?? 0) + 1); }
  for (const p of parts) { const i = p.lastIndexOf("#"); want.set(p.slice(0, i), Number(p.slice(i + 1))); }
  return new Set([...got].filter(([dot, n]) => want.has(dot) && n >= want.get(dot)!).map(([dot]) => dot));
}
