// A set of stamped units: rows, their fields, JSON keys and life events, addressed as (table, row key, field) like
// the stamp table of db/migrations/190. Merging two stores merges each row by itself: the union of their writes, less what that union ends.
//
// A row (docs/architecture/proposals/permanent-delete-redesign-2026-12-03.md §2.11, the model this file follows; life.ts says the terms):
//   - `*` holds the row's LIFE EVENTS, every one of them: a creation of generation g (its value: field name → value, the generation's first write of each of those
//     fields) and a permanent delete of generation g (a tombstone whose `meta.seen` says what its node held of that generation: life.ts `DeleteHeld`). The row's life is
//     the largest event's, so it only grows; it exists while the life is odd. Nothing in `*` is ever dropped by a merge: the events are the witnesses of what ended.
//   - a field with no write of its own in a generation FOLLOWS that generation's creation(s): their values, with their stamps and an empty `saw`. A field written on
//     its own has its own cells. Every cell carries its generation (unit.ts `gen`) and only covers cells of its generation, so a write of an earlier generation is
//     never a head of a later one and a later write never "saw" an earlier generation. A field shows the heads of the CURRENT generation, while the row is alive.
//   - a JSON column is a set of fields named `key:<name>`; removing a key writes a tombstone for that field. A row that belongs to another (a card on a note) is
//     a set of fields of that other row in this model (§2.11 `Unit`), so it lives and dies with the other row's generations by the same rules.
//   - `*dismissed` holds what a person set aside of the writes a permanent delete had not seen (life.ts `dismissed`), every such event, never dropped.
// What a merge drops from a field: a cell another cell of its field and generation had seen, and a cell its generation's end covers (life.ts `isEnded`). Nothing
// else, and it writes nothing of its own (no new stamp). The writes of a dead generation that are left are `rescue` (the person decides: `recover` or `dismiss`);
// those of a generation the row has not reached here yet are `pending` (kept, not shown, until their creation arrives).
//
// The stored form is canonical: a field that only follows a creation is not stored, so two nodes holding the same writes hold the same map. A table's conflict
// rule (`later-wins`: unit.ts settleHeads) is a VIEW here: the store keeps every head and a field shows the later one. Settling in the store would drop a loser
// whose winner a permanent delete later ends, with nothing left to say it lost, and the result would depend on what arrived first (the database stores every head
// of a unit named later-wins on its own, unit.ts keptHeads; a table that is later-wins whole it still settles when it stores, dbUnits.ts storeUnit).
// The database path does not keep generations yet (rows.ts, dbRows.ts; batch 3 of the proposal): on rows made again over a delete the two part ways until then.

import { placedSort } from "./rules/place.js";
import { type Cell, type ConflictRule, type Json, type Stamp, type Unit, type SkewGate, type MergeResult, type Rejection, canonical, cellGeneration, deferReason, describeUnitChange, inWinnerOrder, maximalHeads, mergeUnit, rejectReason, sawHolds, sawOf, settleHeads, stampKey, writeUnit } from "./unit.js";
import { type GenerationFacts, type DeleteHeld, dismissItemsIn, dismissItemsOf, dismissMeta, generationOf, heldIn, heldOfHeads, isAlive, isEnded, joinHeld, lifeEventsAfter, lifeOfRow, shownIn } from "./life.js";

export const STAR = "*";
/** The unit of a row that holds what a person set aside (life.ts `dismissed`): a field name no column has. */
export const DISMISSED = "*dismissed";
const isRowUnit = (field: string): boolean => field === STAR || field === DISMISSED;
export type UnitAddress = { table: string; row: string; field: string };
export type Store = ReadonlyMap<string, Unit>;

const SEP = "\u0001";
export const addressKey = (a: UnitAddress): string => `${a.table}${SEP}${a.row}${SEP}${a.field}`;
export const parseAddress = (key: string): UnitAddress => { const [table, row, field] = key.split(SEP) as [string, string, string]; return { table, row, field }; };
const rowKeyOf = (a: { table: string; row: string }): string => `${a.table}${SEP}${a.row}`;
/** Each unit's conflict rule, by its table and field (unit.ts `settleHeads`; the database end reads the same from dbUnits.ts `conflictRuleOf`). Unset: every head is kept. */
export type ConflictRules = (table: string, field: string) => ConflictRule;
const KEEP_EVERY_HEAD: ConflictRules = () => "keep";
/** A JSON column's key as a field name. */
export const keyField = (key: string): string => `key:${key}`;

type Fields = Record<string, Json>;
const isFields = (v: Json | null): v is Fields => v !== null && typeof v === "object" && !Array.isArray(v);

/** What a row's life events and set-asides say (life.ts `GenerationFacts`), with the events themselves and the row's generation. */
type RowFacts = GenerationFacts & { star: Unit | undefined; gen: number; alive: boolean };
function factsFrom(star: Unit | undefined, dismissals: Unit | undefined): RowFacts {
  const life = lifeOfRow(star);
  const seenByGen = new Map<number, DeleteHeld>();
  for (const h of star ?? []) if (h.deleted) seenByGen.set(cellGeneration(h), joinHeld(seenByGen.get(cellGeneration(h)), heldIn(h)));
  return { life, seen: (g) => seenByGen.get(g) ?? {}, dismissed: (dismissals ?? []).flatMap(dismissItemsIn), star, gen: generationOf(life), alive: isAlive(life) };
}
const factsCache = new WeakMap<Store, Map<string, RowFacts>>();
/** A row's facts, read once per store and row: a store is never changed after it is read (mergeStore and changeRow read a row of the map they build only after
 *  they have put that row, and never put it again). */
function factsOf(store: Store, table: string, row: string): RowFacts {
  const byRow = factsCache.get(store) ?? factsCache.set(store, new Map()).get(store)!;
  const k = rowKeyOf({ table, row });
  let facts = byRow.get(k);
  if (!facts) byRow.set(k, (facts = factsFrom(store.get(addressKey({ table, row, field: STAR })), store.get(addressKey({ table, row, field: DISMISSED })))));
  return facts;
}

/** The life of a row: 0 never made here, odd alive, even permanently deleted (life.ts). The one place a row's existence is read from its `*`. */
export const rowLife = (store: Store, table: string, row: string): number => factsOf(store, table, row).life;

/** What following the creations that `which` picks gives for `field`: each one's value, with its stamp, its generation and an empty `saw`. */
function creationValues(star: Unit | undefined, field: string, which: (c: Cell) => boolean): Cell[] {
  const out: Cell[] = [];
  for (const h of star ?? []) if (!h.deleted && which(h) && isFields(h.value) && Object.hasOwn(h.value, field)) out.push({ stamp: h.stamp, saw: {}, deleted: false, value: h.value[field]!, gen: cellGeneration(h) });
  return out;
}

/**
 * The field as it stands: the heads of the row's current generation (its creations' values joined with its own writes), while the row is alive; undefined when
 * it is not or the field has nothing in this generation. A write made in the same transaction as the creation has the creation's stamp: the field's own unit is
 * the later statement and replaces the creation value. `*` and `*dismissed` are returned as stored.
 */
export function effectiveUnit(store: Store, a: UnitAddress, rules: ConflictRules = KEEP_EVERY_HEAD): Unit | undefined {
  if (isRowUnit(a.field)) return store.get(addressKey(a));
  const facts = factsOf(store, a.table, a.row);
  if (!facts.alive) return undefined;
  const now = (c: Cell) => shownIn(c, facts.gen) && !isEnded(facts, a.field, c);
  const cells = [...creationValues(facts.star, a.field, now), ...(store.get(addressKey(a)) ?? []).filter(now)];
  return cells.length ? settleHeads(maximalHeads(cells), rules(a.table, a.field)) : undefined;
}

const indexes = new WeakMap<Store, Map<string, Set<string>>>();
/** The stored units of each row, by (table, row): built once per store, which is never changed after it is read. */
function ownFields(store: Store): Map<string, Set<string>> {
  let index = indexes.get(store);
  if (!index) {
    index = new Map();
    for (const key of store.keys()) { const a = parseAddress(key); const k = rowKeyOf(a); (index.get(k) ?? index.set(k, new Set()).get(k)!).add(a.field); }
    indexes.set(store, index);
  }
  return index;
}

/** The fields a row has at all, in any generation (own units and creation values), sorted. */
export function fieldsOf(store: Store, table: string, row: string): string[] {
  const names = new Set<string>(ownFields(store).get(rowKeyOf({ table, row })) ?? []);
  for (const h of store.get(addressKey({ table, row, field: STAR })) ?? []) if (!h.deleted && isFields(h.value)) for (const f of Object.keys(h.value)) names.add(f);
  names.delete(STAR);
  names.delete(DISMISSED);
  return [...names].sort();
}

export type RowView = { exists: boolean; life: number; star: Unit | undefined; fields: Map<string, Unit> };
/** A row as it stands: its life, and while it is alive the fields of its current generation. */
export function rowOf(store: Store, table: string, row: string, rules: ConflictRules = KEEP_EVERY_HEAD): RowView {
  const facts = factsOf(store, table, row);
  const fields = new Map<string, Unit>();
  if (facts.alive) for (const f of fieldsOf(store, table, row)) { const u = effectiveUnit(store, { table, row, field: f }, rules); if (u) fields.set(f, u); }
  // a row's parent and order key are one place (rules/place.ts)
  if (fields.has("parent") && fields.has("sort")) fields.set("sort", placedSort(fields.get("parent"), fields.get("sort")!));
  return { exists: facts.alive, life: facts.life, star: facts.star, fields };
}
/** Every (table, row key) in the store. */
export function rowKeys(store: Store, table?: string): { table: string; row: string }[] {
  const out: { table: string; row: string }[] = [];
  for (const k of ownFields(store).keys()) { const [t, row] = k.split(SEP) as [string, string]; if (!table || t === table) out.push({ table: t, row }); }
  return out.sort((x, y) => (x.table + SEP + x.row < y.table + SEP + y.row ? -1 : 1));
}

/** A write of a row as the views give it: which field, and the cell. */
export type FieldCell = { field: string; cell: Cell };
/**
 * The writes of the row's DEAD generations that nothing ended: no delete of their generation held them, no person set them aside, no write of their field and
 * generation had seen them (§2.5 option 1, "救回"). A view: they are ordinary cells, stored and sent as such.
 */
export function rescue(store: Store, table: string, row: string): FieldCell[] {
  const facts = factsOf(store, table, row);
  const dead = (c: Cell) => facts.life >= 2 * cellGeneration(c);
  return fieldsOf(store, table, row).flatMap((field) => {
    const cells = [...creationValues(facts.star, field, dead).filter((c) => !isEnded(facts, field, c)), ...(store.get(addressKey({ table, row, field })) ?? []).filter(dead)];
    return maximalHeads(cells).map((cell) => ({ field, cell }));
  });
}
/** A field of a row that is a row hanging on it (a card's place on a board, a tag applied to it): `child:<kind>:<id>` (§2.11 `Unit`: such a row is a set of fields
 *  of the row it hangs on, so it lives and dies with that row's generations). */
export const isChildField = (field: string): boolean => field.startsWith("child:");
/**
 * What 「存成新筆記」 keeps of a row's rescue list (§2.5, the rescue of rows hanging on it): the chosen writes, and every write of a hanging row in the list with them.
 * A card's place or a tag means nothing without the text it was on, so it is never kept alone (only set aside) and always goes with the text into the new row.
 * Only writes that are in the list now are returned (a chosen write that is not is dropped, as `recover` drops it).
 */
export function keptWithChildren(store: Store, a: { table: string; row: string }, chosen: readonly FieldCell[]): FieldCell[] {
  const list = rescue(store, a.table, a.row);
  const key = (x: FieldCell) => `${x.field}${SEP}${canonical(x.cell)}`;
  const picked = new Set(chosen.map(key));
  const texts = list.filter((x) => !isChildField(x.field) && picked.has(key(x)));
  return texts.length ? [...texts, ...list.filter((x) => isChildField(x.field))] : [];
}
/** The writes of a generation this node has not seen created: kept, never shown, until their generation's creation arrives (§2.2 rule 2, last case). */
export function pending(store: Store, table: string, row: string): FieldCell[] {
  const facts = factsOf(store, table, row);
  return fieldsOf(store, table, row).flatMap((field) => (store.get(addressKey({ table, row, field })) ?? []).filter((c) => cellGeneration(c) > facts.gen).map((cell) => ({ field, cell })));
}
/** Whether the merge ends this write of `a.field` (life.ts `isEnded`) on what `store` holds of its row. */
export const endedIn = (store: Store, a: UnitAddress, c: Cell): boolean => !isRowUnit(a.field) && isEnded(factsOf(store, a.table, a.row), a.field, c);

/** The parts of a row before they are normalised: its life events, its set-asides and every field's cells. */
type RawRow = { star: Unit | undefined; dismissals: Unit | undefined; own: ReadonlyMap<string, readonly Cell[]> };
/** Replace a row's units in `out` (a fresh map, not read through `ownFields` yet) by `raw` normalised: the row's units `clear` names go first. */
function putRow(out: Map<string, Unit>, table: string, row: string, clear: Iterable<string>, raw: RawRow): void {
  for (const f of clear) out.delete(addressKey({ table, row, field: f }));
  if (raw.star?.length) out.set(addressKey({ table, row, field: STAR }), inWinnerOrder(raw.star));
  if (raw.dismissals?.length) out.set(addressKey({ table, row, field: DISMISSED }), inWinnerOrder(raw.dismissals));
  const facts = factsFrom(raw.star, raw.dismissals);
  for (const [field, cells] of raw.own) {
    const kept = maximalHeads(cells).filter((c) => !isEnded(facts, field, c));
    if (kept.length) out.set(addressKey({ table, row, field }), kept);
  }
}
/** The row as `store` holds it, with `change` applied to its raw parts, normalised. */
function changeRow(store: Store, a: { table: string; row: string }, change: Partial<RawRow>): Store {
  const k = (field: string) => addressKey({ ...a, field });
  const stored = [...(ownFields(store).get(rowKeyOf(a)) ?? [])];
  const own = new Map(stored.filter((f) => !isRowUnit(f)).map((f) => [f, store.get(k(f))!] as const));
  for (const [f, cells] of change.own ?? []) own.set(f, cells);
  const out = new Map(store);
  putRow(out, a.table, a.row, stored, { star: change.star ?? store.get(k(STAR)), dismissals: change.dismissals ?? store.get(k(DISMISSED)), own });
  return out;
}

export type StoreEvent = { address: UnitAddress; result: MergeResult };
export type StoreMerge = {
  store: Store;
  /** What happened to each unit that changed or conflicted. `result.unit` is always the unit as the returned store shows it. */
  events: StoreEvent[];
  /** Refused for good: the sender made a mistake or is not following the format. */
  rejected: { address: UnitAddress; reason: Rejection }[];
  /**
   * Not taken yet: their clock is ahead of ours by more than the limit. The caller offers them again after its own clock has
   * moved on, and does not count the sender's progress past the first of them (nothing is dropped, nothing is skipped).
   */
  deferred: { address: UnitAddress; cells: Cell[] }[];
};

const partsIndexes = new WeakMap<Store, Map<string, number>>();
/** Each write's `parts` (unit.ts), by (origin, seq), as the store holds it: built once per store, which is never changed after it is read. */
function partsOf(store: Store): Map<string, number> {
  let index = partsIndexes.get(store);
  if (!index) {
    index = new Map();
    for (const unit of store.values()) for (const c of unit) if (c.parts !== undefined) index.set(stampKey(c.stamp), c.parts);
    partsIndexes.set(store, index);
  }
  return index;
}
/** Whether a cell of `unit` gives its write another `parts` than `known` (or another cell of `unit`) does: one write, one count. Counts `unit`'s into `known` when not.
 *  `known` holds only the cells the store keeps: a cell already ended and dropped is not in it, so whether a clash with it is caught depends on delivery order,
 *  and the index cannot tell whether a node has received every element of a write. */
function partsClash(unit: Unit, known: Map<string, number>): boolean {
  const here = new Map<string, number>();
  for (const c of unit) {
    if (c.parts === undefined) continue;
    const k = stampKey(c.stamp), was = here.get(k) ?? known.get(k);
    if (was !== undefined && was !== c.parts) return true;
    here.set(k, c.parts);
  }
  for (const [k, n] of here) known.set(k, n);
  return false;
}

/** Merge `incoming` into `local`: per row, the union of both sides' writes, normalised (the file header). Writes that are malformed or reuse a (origin, seq) with
 *  other content are refused (the rest of that unit with them); writes whose clock is too far ahead wait, one by one. `rules`: what each table keeps of writes
 *  that had not seen each other (unit.ts `settleHeads`). */
export function mergeStore(local: Store, incoming: Store, gate?: SkewGate, rules: ConflictRules = KEEP_EVERY_HEAD): StoreMerge {
  const rejected: StoreMerge["rejected"] = [], deferred: StoreMerge["deferred"] = [];
  const admitted = new Map<string, Unit>();
  const parts = new Map(partsOf(local));
  for (const [key, unit] of incoming) {
    // a unit this node holds as it is adds nothing to the union (and what it holds is normalised already): the common case of a node retelling everything.
    // (Plain JSON text: two texts that differ only in key order are merged the long way, which gives the same.)
    if (local.get(key) === unit || (local.has(key) && JSON.stringify(local.get(key)) === JSON.stringify(unit))) continue;
    const bad = unit.map((c) => rejectReason(c)).find((r) => r !== null) ?? (local.get(key) && mergeUnit(local.get(key), unit).outcome === "rejected" ? "same-stamp-different-content" : null)
      ?? (partsClash(unit, parts) ? "malformed" : null);
    if (bad) { rejected.push({ address: parseAddress(key), reason: bad }); continue; }
    const later = unit.filter((c) => deferReason(c, gate) !== null), now = unit.filter((c) => !later.includes(c));
    if (later.length) deferred.push({ address: parseAddress(key), cells: later });
    if (now.length) admitted.set(key, now);
  }
  const out = new Map<string, Unit>(local);
  const events: StoreEvent[] = [];
  const touched = new Map<string, { table: string; row: string }>();
  for (const key of admitted.keys()) { const a = parseAddress(key); touched.set(rowKeyOf(a), { table: a.table, row: a.row }); }
  for (const { table, row } of [...touched.values()].sort((x, y) => (rowKeyOf(x) < rowKeyOf(y) ? -1 : 1))) {
    const k = (field: string) => addressKey({ table, row, field });
    const union = (field: string): Unit | undefined => { const l = local.get(k(field)), i = admitted.get(k(field)); return l && i ? mergeUnit(l, i).unit : (l ?? i); };
    const stored = new Set([...(ownFields(local).get(rowKeyOf({ table, row })) ?? []), ...(ownFields(admitted).get(rowKeyOf({ table, row })) ?? [])]);
    // the same write twice: the later copy is kept, unless it has no value and the earlier one has (unit.ts maximalHeads)
    const own = new Map([...stored].filter((f) => !isRowUnit(f)).map((f) => [f, [...(local.get(k(f)) ?? []), ...(admitted.get(k(f)) ?? [])]] as const));
    const starBefore = local.get(k(STAR)), starIn = admitted.get(k(STAR));
    putRow(out, table, row, stored, { star: union(STAR), dismissals: union(DISMISSED), own });
    const starAfter = out.get(k(STAR));
    if (starIn && starAfter) { const r = describeUnitChange(starBefore, starAfter, starIn); if (r.outcome !== "same" || r.write) events.push({ address: { table, row, field: STAR }, result: { ...r, deferred: [] } }); }
    for (const f of [...new Set([...fieldsOf(local, table, row), ...fieldsOf(admitted, table, row)])].sort()) {
      const address = { table, row, field: f };
      const after = effectiveUnit(out, address, rules);
      if (!after) continue; // the row is not alive, or the field has nothing in its generation: the event of `*` says so, there is no unit left to describe
      const r = describeUnitChange(effectiveUnit(local, address, rules), after, [...(admitted.get(k(f)) ?? []), ...creationValues(starIn, f, () => true)]);
      if (r.outcome !== "same" || r.write) events.push({ address, result: { ...r, deferred: [] } });
    }
  }
  return { store: out, events, rejected, deferred };
}

/**
 * Make a row (its creation values in `values`, field name → value): a new generation, one more than the row's life, which must not be alive here (a first
 * creation, a derived id made on another node too, or a row made again after a permanent delete). Nothing of an earlier generation is carried over: a field
 * that is not in `values` starts empty. A row alive here is left as it is (the store comes back unchanged).
 */
export function createRow(store: Store, a: { table: string; row: string }, stamp: Stamp, values: Fields): Store {
  const facts = factsOf(store, a.table, a.row);
  if (facts.alive) return store;
  const creation: Cell = { stamp, saw: {}, deleted: false, value: values, gen: generationOf(facts.life + 1) };
  return changeRow(store, a, { star: [...(facts.star ?? []), creation] });
}
/**
 * Change one field (or one JSON key) of a row alive here: the write has seen what the field is now in this generation, which it replaces, conflict included.
 * Its `saw` is every head the store keeps, not only the one a `later-wins` table shows: a loser the write had not covered would stay a head for good, and a later
 * delete that had not held it would hand it to `rescue`, a value nobody was ever shown. Whether a system write waits is read from what the table shows.
 */
export function writeField(store: Store, a: UnitAddress, stamp: Stamp, change: ({ value: Json } | { deleted: true }) & { meta?: Json }, by: "person" | "system" = "person",
  rules: ConflictRules = KEEP_EVERY_HEAD): Store {
  const facts = factsOf(store, a.table, a.row);
  if (isRowUnit(a.field) || !facts.alive) return store;
  const shown = effectiveUnit(store, a, rules);
  if (writeUnit(shown, stamp, change, by) === shown) return store;
  const next = writeUnit(effectiveUnit(store, a), stamp, change, "person");
  return changeRow(store, a, { own: new Map([[a.field, [...(store.get(addressKey(a)) ?? []), { ...next[0]!, gen: facts.gen }]]]) });
}
/**
 * Write a unit of a hanging row (its `*` too) in the write that makes the row again over its removal. The person had no row in front of them, so they have seen
 * only what the removals had seen, and that is decided here alone, from `removed`: the row's `*` as it stood before this write. The removals' own `saw` (two
 * removals apart taken together) says which creations they had seen, and those go with their values; a creation none of them had seen (another node set, set
 * again or brought back the value apart from them) stays a head beside the new one, whichever of the two arrived first, and so does a later write of the unit
 * that was made apart. Every other write is `writeField`. In the database: migration 333.
 */
export function writeRemade(store: Store, a: UnitAddress, stamp: Stamp, value: Json, removed: Unit): Store {
  const facts = factsOf(store, a.table, a.row);
  if (isRowUnit(a.field) || !facts.alive) return store;
  const removals = sawOf(removed.filter((c) => c.deleted));
  const now = effectiveUnit(store, a) ?? [];
  const saw: Record<string, number> = { ...sawOf(now.filter((c) => c.deleted)) };
  for (const c of removed) if (!c.deleted && sawHolds(removals, c)) saw[c.stamp.origin] = Math.max(saw[c.stamp.origin] ?? -1, c.stamp.seq);
  const beside = now.filter((c) => !c.deleted && !sawHolds(saw, c));
  const made: Cell = { stamp, saw, deleted: false, value, gen: facts.gen };
  const otherGens = (store.get(addressKey(a)) ?? []).filter((c) => cellGeneration(c) !== facts.gen);
  return changeRow(store, a, { own: new Map([[a.field, [...otherGens, made, ...beside]]]) });
}
/**
 * Delete a row alive here for good: a life event that ends its generation, carrying what this node holds of that generation (life.ts `DeleteHeld`). What it held is
 * ended everywhere it arrives; a write of that generation it did not hold is left to `rescue`. A hanging row that is not there any more, only its removals, is
 * not held: they stay on every node (dbRows.ts holdWhatHangsOnOwnPurge, issue #3454).
 */
export function deleteRow(store: Store, a: { table: string; row: string }, stamp: Stamp): Store {
  const facts = factsOf(store, a.table, a.row);
  if (!facts.alive) return store;
  const gone = (field: string, heads: Unit) => isChildField(field) && field.endsWith(":*") && heads.every((c) => c.deleted);
  const seen = heldOfHeads(fieldsOf(store, a.table, a.row).map((field) => [field, effectiveUnit(store, { ...a, field }) ?? []] as const).filter(([field, heads]) => !gone(field, heads)));
  const end: Cell = { stamp, saw: {}, deleted: true, value: null, gen: facts.gen, ...(Object.keys(seen).length ? { meta: { seen } } : {}) };
  return changeRow(store, a, { star: [...(facts.star ?? []), end] });
}
/** The cells of `chosen` that are in the row's `rescue` now (the views and the person act only on those). */
function inRescue(store: Store, a: { table: string; row: string }, chosen: readonly FieldCell[]): FieldCell[] {
  const now = new Set(rescue(store, a.table, a.row).map((x) => `${x.field}${SEP}${canonical(x.cell)}`));
  return chosen.filter((x) => now.has(`${x.field}${SEP}${canonical(x.cell)}`));
}
/** A person sets aside writes of the row's `rescue` ("不要了"): one event with its own stamp (life.ts `dismissed`). The store comes back unchanged when none of `chosen` is in it. */
export function dismiss(store: Store, a: { table: string; row: string }, stamp: Stamp, chosen: readonly FieldCell[]): Store {
  const taken = inRescue(store, a, chosen);
  if (!taken.length) return store;
  const items = dismissItemsOf(taken);
  const event: Cell = { stamp, saw: {}, deleted: false, value: null, meta: dismissMeta(items, lifeEventsAfter(store.get(addressKey({ ...a, field: STAR })), items)) };
  return changeRow(store, a, { dismissals: [...(store.get(addressKey({ ...a, field: DISMISSED })) ?? []), event] });
}
/**
 * A person keeps writes of the row's `rescue` as a new row ("存成新筆記"): `to` is made with each chosen field's value (the winner where two were chosen; a removal
 * gives no value), and the chosen writes are set aside on the row, in the same change (one stamp). `to` is another row, not alive here; else nothing happens
 * (putting the writes back on the row itself is `putRescueBack`).
 */
export function recover(store: Store, a: { table: string; row: string }, stamp: Stamp, chosen: readonly FieldCell[], to: { table: string; row: string }): Store {
  const taken = inRescue(store, a, chosen);
  if (!taken.length || rowKeyOf(to) === rowKeyOf(a)) return store;
  const values: Fields = {};
  for (const { field, cell } of [...taken].sort((x, y) => (inWinnerOrder([x.cell, y.cell])[0] === x.cell ? 1 : -1))) if (!cell.deleted) values[field] = cell.value!;
  const made = createRow(store, to, stamp, values);
  return made === store ? store : dismiss(made, a, stamp, taken);
}

/**
 * A person puts writes of the row's `rescue` back on the row itself (「放回 <那一天> 的日記」, §2.3, the owner's question 8 丙): a row whose id is derived (a day
 * note) that a device made again while it had not heard of the delete. `values` are what the person's write gives each field: the caller decides them from the
 * chosen writes (a day note's text is the text of the generation it is in, with the rescued lines after it). One local change, one stamp: the row is made again
 * when it is dead here (a new generation, one more than its even life: the same generation a device that reopens the day makes), or those fields are written in
 * the generation it is in; and the chosen writes are set aside on the row (`dismiss`), so they leave the list on every node the change reaches. Nothing happens
 * when none of `chosen` is in the list now.
 * Example: putRescueBack(store, { table: "content_nodes", row: dayNoteId }, stamp, rescue(store, "content_nodes", dayNoteId), { body: "離線寫的\n" })
 */
export function putRescueBack(store: Store, a: { table: string; row: string }, stamp: Stamp, chosen: readonly FieldCell[], values: Fields): Store {
  const taken = inRescue(store, a, chosen);
  if (!taken.length) return store;
  const written = factsOf(store, a.table, a.row).alive
    ? Object.entries(values).reduce<Store>((st, [field, value]) => writeField(st, { ...a, field }, stamp, { value }), store)
    : createRow(store, a, stamp, values);
  return dismiss(written, a, stamp, taken);
}

/** The keys of a JSON column as they stand: key → value, for keys whose winning write is not a tombstone. */
export function jsonObjectOf(store: Store, table: string, row: string): Record<string, Json> {
  const out: Record<string, Json> = {};
  for (const f of fieldsOf(store, table, row)) {
    if (!f.startsWith("key:")) continue;
    const win = effectiveUnit(store, { table, row, field: f })?.[0];
    if (win && !win.deleted) out[f.slice(4)] = win.value!;
  }
  return out;
}

export const storeText = (store: Store): string => [...store.entries()].sort(([x], [y]) => (x < y ? -1 : 1)).map(([k, u]) => `${k}=${canonical(u)}`).join("\n");
