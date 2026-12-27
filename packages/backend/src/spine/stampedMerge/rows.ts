// One ROW of a stamped table, merged with the copy another node holds of it: its creation or permanent delete (`*`), the units it wrote on their own,
// and what every other field shows because it follows the creation (store.ts has the same rules over a whole map of units; this is the database's form of
// them: the creation's values are not stored, so each side says what its followers show). Pure; the database half is ./dbRows.ts.
//
//   star       the heads of `*`: a creation (value `{}`) or a permanent delete (a tombstone). A row exists when the winner is a creation.
//   own        the units written on their own: the winner's cell and the other heads. A head that is only a creation value that lost (a node wrote the field
//              without having seen that creation) is kept here too, WITH its value: the creation's values are not stored, so this is the only place it can be.
//   creation   field → text, for each field that has no own unit: what it shows is what the creation(s) gave it.
//
// Invariant: for the same writes, mergeRow over what each database holds shows, field by field, what store.ts `mergeStore` and `rowOf` show (the same heads, the
// same winner, the same answer to "does the row exist"), including a row made again over a delete: only the writes of the generation the row is in are shown,
// and a write of an earlier generation that its generation's delete had not held is that generation's rescue (`earlier`, never shown), the same writes the core
// keeps for its rescue list (stampedRowsVsStore.test.ts compares the two). dbRows.ts reports them and stores them, values and all, beside the shown generation (see `earlier`). "What a database holds" of a field is `heldOnlyByCreation` below (dbUnits.ts
// storeUnit stores by it, and stampedRows.test.ts builds each side's RowState by it), so the test and the database cannot keep a field in two different ways.

import { droppedBySeen } from "./remadeOverDelete.js";
import { DISMISSED } from "./store.js";
import { placedSort } from "./rules/place.js";
import { dismissItemsIn, generationOf, heldIn, isAlive, lifeOfRow } from "./life.js";
import { type Cell, type TableConflicts, type Json, type Rejection, type Unit, type MergeResult, GENESIS_STAMP_ORIGIN, canonical, cellGeneration, describeUnitChange, inWinnerOrder, keptHeads, mergeUnit, maximalHeads, ruleOfField, sameGeneration, sawHolds, settleHeads, stampKey, rejectReason } from "./unit.js";

/** A cell that can only be a creation's value for a field: no `saw` and no `meta` (a real write over a row always says what it saw, migration 205), not genesis. Which
 *  creation it follows is its stamp; whether that creation is still a head of `*` is the caller's question. Never true of a key of a JSON column (its first write has an
 *  empty saw too): callers ask it of a row's fields only. */
const looksLikeCreationValue = (c: Cell): boolean => c.stamp.origin !== GENESIS_STAMP_ORIGIN && Object.keys(c.saw).length === 0 && c.meta === undefined;
/** A genesis value with nothing of its own (no `saw`, no `meta`): what a genesis `*` gives a field. */
const genesisCreationValue = (c: Cell): boolean => c.stamp.origin === GENESIS_STAMP_ORIGIN && Object.keys(c.saw).length === 0 && c.meta === undefined && !c.deleted;

/**
 * Whether a database keeps NOTHING of a field's unit of its own (no stamp row, no heads) and reads every cell of it from the row's creation: only when the winner and
 * every other head are values of creations of the row (`creations`: the (origin:seq) of the heads of `*`) that say what the winner says. Every other unit is stored
 * whole: the winner on a stamp row (also when it is a creation's value: a write that had not seen that creation is a head beside it) and the other heads with their
 * values (a creation value among them included: the creation's values are stored nowhere else). The reason: readUnit, dbRows.ts loadLocal and the stamp trigger that
 * works out a local write's `saw` read a field's creation only when it has no stamp row, so a cell left out beside one would be a head on one node and on no other.
 * dbUnits.ts storeUnit adds what only a database knows (a row that is not here, or a write of another generation, keeps its value on its stamp row); a field of a
 * pure store is held exactly so.
 */
export function heldOnlyByCreation(unit: Unit, creations: ReadonlySet<string>): boolean {
  const win = unit[0]!;
  // a genesis value of a row whose `*` is genesis is that creation's value too (a row taken whole from a node that holds it at genesis, a realigned label:
  // spine/stampedBundle.ts realignedLabels): stored nowhere but the row's column, as on the node it came from
  const follows = (c: Cell) => (looksLikeCreationValue(c) || genesisCreationValue(c)) && creations.has(stampKey(c.stamp));
  if (!follows(win) || win.deleted) return false;
  // a creation of another generation (an earlier one's rescue) is never read from this row's creation: its value is stored with it
  return unit.slice(1).every((c) => follows(c) && sameGeneration(c, win) && !c.valueless && !win.valueless && !c.deleted && canonical(c.value) === canonical(win.value));
}

/** A unit name of a key of a JSON column (dbUnits.ts unitName: `<label>:<field>`). A field of a row is a value, never a tombstone; a key can be removed. */
const isJsonKey = (name: string): boolean => name.includes(":");

/** What one node holds of a row. A copy of a write that does not say its value is marked on the cell (unit.ts `valueless`), not on the side. `creation` is empty on a node
 *  that does not hold the row: the values a creation gave are in the row, nowhere else. */
export type RowState = { star: Unit | undefined; own: ReadonlyMap<string, Unit>; creation: ReadonlyMap<string, string | null> };

type RowMerge =
  | { rejected: Rejection; /** which unit of the row */ unit?: string }
  | {
    /** The row exists after the merge (the winner of `*` is a creation). A row that hangs on notes whose every `*` its notes' delete held: `star` is empty, and
     *  nothing of it is kept (dbRows.ts drops what this node held). */
    exists: boolean;
    star: Unit;
    /** The creation the row is shown under, now and as this node held it: the first `*` creation of the generation that counts (`nowOf`). Not `star[0]`: that is
     *  the latest `*` write of any generation, which can be a delete of an earlier one. Absent for a row that does not exist. */
    creation?: Cell; creationBefore?: Cell;
    /** Each field as it stands (the winning cell first), for a row that exists. Empty when it does not. */
    fields: Map<string, Unit>;
    /** What this node held of each field before (the same derivation over the local state alone), for what changed. */
    before: Map<string, Unit>;
    /** The `*` heads differ from what this node held. */
    starChanged: boolean;
    /** The row did not exist here and now does / existed and no longer does. */
    created: boolean;
    removed: boolean;
    /** What the merge says per unit that changed or now holds a conflict (`*` has the field name `*`). */
    events: { field: string; result: Omit<MergeResult, "deferred"> }[];
    /** A row that no longer exists: the units written to it by someone in the generation it is in, with the stamp of the write, and what that generation's
     *  creations gave its fields, as creation values (the core keeps them on `*`: store.ts creationValues). dbRescue.ts tells which the delete had not held. */
    leftOver: { field: string; cells: Cell[] }[];
    /** Per field, the writes of EARLIER generations that nothing ended (no delete of their generation held them): that generation's rescue (store.ts `rescue`, the
     *  owner's Q1; stampedRowsVsStore.test.ts), never shown, never a winner. Includes what an earlier creation gave a field, as a creation value. Reported AND
     *  STORED: dbRows.ts puts them on the rescue list (dbRescue.ts) as for a note gone for good, and keeps them with their values beside the shown generation's
     *  heads, on every node alike: a node that takes such a write while it does not hold the row keeps its value on its stamp too (migrations 264, 273;
     *  permanent-delete redesign §2.1, batch 4: W7, W8). */
    earlier: Map<string, Cell[]>;
    /** Per field of a row of its own that exists, the writes of a LATER generation than the one it is in: their generation's creation has not arrived (a bundle in
     *  segments, a snapshot's pages; the core's `pending`, permanent-delete redesign §2.2 point 2). Never shown; stored, so that they are there when it arrives,
     *  in this bundle or a later one. Empty for a row that does not exist (`leftOver` has them) and for a row that hangs on notes. */
    pending: Map<string, Cell[]>;
    /** The row's `*dismissed` unit after the merge (store.ts DISMISSED: what a person set aside of its rescue, 「不要了」 and 「存成新筆記」): every set-aside either side
     *  holds, each kept (a set of events, never one value: they never cover each other). Empty when neither holds one. The writes they set aside are ended, as a
     *  delete's held writes are (life.ts isEnded): not in `earlier`, `leftOver` or any field. */
    dismissed: Cell[];
  };

const STAR_FIELD = "*";
const creationKeyOf = (star: Unit | undefined) => new Set((star ?? []).map((h) => stampKey(h.stamp)));

/**
 * Which writes of a row count now (permanent-delete redesign §2.2, §2.4; the owner's Q10): a row of its own counts the writes of the generation its `*` says it is in
 * (life.ts: the largest life of its life events), while that generation is alive; a row that hangs on notes counts the writes made in the generations its notes are
 * in now (`hung`, worked out by dbRows.ts from the notes' own `*`), and exists while the winner among those of its `*` is a creation. A write of an earlier generation
 * is never shown; on a row of its own it is ENDED when a delete of its generation held it (`ended`, the model's life.ts `isEnded`), and otherwise it is that
 * generation's rescue (`earlier`; the owner's Q1: another device's later edits stay for a person to decide); on a row that hangs on notes the same, judged by
 * its notes' deletes of that generation (`HungGens.deaths`; a generation of a row on two notes is the pair). A write of a later generation waits, not shown.
 */
export type HungGens = {
  gen: number; genOther?: number;
  /** The permanent deletes (`*` tombstones) of the note(s) the row hangs on, first and other: a write of the row of a dead generation that such a delete of its
   *  generation held is ended; one it had not held is that generation's value the delete had not seen, the note's rescue (§2.4, the owner's Q10). `child`: this
   *  row's name among its notes' units (dbRows.ts childFieldPrefix, `child:<table>:<row>:`; store.ts isChildField: a hanging row is a set of fields of its note):
   *  a delete names what it held of `field` of this row as `${child}${field}` in its `seen`, and a set-aside names it so in its items. Required with the deaths,
   *  so no caller can judge a row by its notes' deletes under the wrong name. */
  deaths?: { first: readonly Cell[]; other?: readonly Cell[]; child: string };
  /** What a person set aside of the notes' rescue (their `*dismissed` cells, first and other note together): a write `c` of `field` of this row is set aside when an
   *  item of a dead generation names `${deaths.child}${field}`. Only read with `deaths`. */
  setAsides?: { cells: readonly Cell[] };
};
type Now = { exists: boolean; creation?: Cell; current: (c: Cell) => boolean; older: (c: Cell) => boolean; ended: (field: string, c: Cell) => boolean };

/**
 * Whether the permanent delete `d` had held the write `c` of `field` when it was made: its `meta.seen`, per unit (life.ts `DeleteHeld`, the core's form; the
 * database writes the same, migration 275). `field` is the unit's name in the deleted row: a row that hangs on a note is named in its note's delete by
 * `HungGens.child`. A write made under the delete's own stamp is its clean-up (a tombstone the cascade of a delete wrote on the node that made it): held too.
 */
function deleteHeld(d: Cell, field: string, c: Cell, sameStamp = true): boolean {
  if (stampKey(d.stamp) === stampKey(c.stamp)) return sameStamp;
  const held = heldIn(d)[field];
  return !!held && sawHolds(held, c);
}
/** A delete of generation `gen` in `star` had held `c` (`deleteHeld`). */
const endedIn = (star: Unit | undefined, gen: number, field: string, c: Cell): boolean => (star ?? []).some((d) => d.deleted && cellGeneration(d) === gen && deleteHeld(d, field, c));

/** The write `c` of a row that hangs on notes is of a generation of its note(s) that a permanent delete ended (a set-aside acts only there, as life.ts isEnded). */
export const onDeadGen = (hung: HungGens, c: Cell): boolean =>
  (hung.deaths?.first ?? []).some((d) => d.deleted && cellGeneration(d) === cellGeneration(c)) || (hung.deaths?.other ?? []).some((d) => d.deleted && cellGeneration(d) === (c.genOther ?? 1));
/** A person set `c` of `field` aside (`dismissed`: the row's `*dismissed` cells; life.ts isEnded's second half). */
const setAside = (dismissed: readonly Cell[], field: string, c: Cell): boolean =>
  dismissed.some((d) => dismissItemsIn(d).some((x) => x.gen === cellGeneration(c) && x.field === field && sawHolds(x.saw, c)));

/** `removalsOf`: the `*` heads whose removals and `saw` count. A removal that no longer counts as a `*` (its note's delete held it) has still held what it had seen. */
function nowOf(star: Unit | undefined, hung: HungGens | undefined, dismissed: readonly Cell[] = [], removalsOf: Unit | undefined = star): Now {
  if (hung) {
    const current = (c: Cell) => cellGeneration(c) === hung.gen && (hung.genOther === undefined || c.genOther === hung.genOther);
    const older = (c: Cell) => cellGeneration(c) < hung.gen || (hung.genOther !== undefined && (c.genOther ?? 1) < hung.genOther);
    // a write a delete of its note's generation held is ended (its note's delete is its own: a row that hangs on a note has no life of its own, the owner's Q10)
    // (a write under the delete's own stamp is not ended by it here: a tombstone the cascade of a delete wrote on the node that made it, where the stamp trigger
    // could not tell the row went with its note (a paragraph's tag: its paragraph row is gone first, migration 273), is a write every node keeps alike)
    const heldBy = (deaths: readonly Cell[] | undefined, gen: number, field: string, c: Cell) =>
      (deaths ?? []).some((d) => d.deleted && cellGeneration(d) === gen && deleteHeld(d, `${hung.deaths!.child}${field}`, c, false));
    const endedByNotes = (field: string, c: Cell) => heldBy(hung.deaths?.first, cellGeneration(c), field, c) || heldBy(hung.deaths?.other, c.genOther ?? 1, field, c)
      || (onDeadGen(hung, c) && (setAside(dismissed, field, c) || (!!hung.setAsides && !!hung.deaths && setAside(hung.setAsides.cells, `${hung.deaths.child}${field}`, c))));
    // a removal of the row itself (a `*` tombstone beside a creation that had not seen it) held what its `seen` names of each unit: those writes are gone, as on the
    // node that removed it (its delete trigger took them; the core writes a removal of every unit under the same stamp, helpers/stampedDbVsModel.ts
    // applyLocalStep). Without this, the nodes that held them before the removal arrived keep them. Decided here only: the fields, what is left of a row that
    // is gone and whether anything of it is kept all ask `ended`. Never of `*`: which `*` counts is its heads' own `saw`.
    const removals = (removalsOf ?? []).filter((d) => d.deleted);
    const removed = (field: string, c: Cell) => field !== "*" && removals.some((d) => sameGeneration(d, c) && deleteHeld(d, field, c, false));
    // a copy of a creation's value is the same write as its creation, so it ends when the creation does: a `*` of its generation has seen the creation and no longer
    // has it as a head (the rule of SQL sync_stamp_is_replaced_copy; also while the row is not shown: fieldsOf drops it only while the row is), or a delete of the
    // note(s) held the creation (that delete names the creation, not the copy, once the copies were cleared: migration 338). Nobody's value either way. Nor is a
    // copy of an earlier generation whose creation no `*` of the row has any more: a node that stored one (a merge dropped its creation and kept it) keeps the fault
    // to itself, since nobody who takes it stores it, and drops it at its next merge of the row.
    const creationHere = (c: Cell) => (removalsOf ?? []).some((s) => !s.deleted && stampKey(s.stamp) === stampKey(c.stamp));
    const copyEnded = (field: string, c: Cell) => !isJsonKey(field) && field !== STAR_FIELD && field !== DISMISSED && !c.deleted && looksLikeCreationValue(c)
      && ((!creationHere(c) && (older(c) || (removalsOf ?? []).some((s) => sameGeneration(s, c) && sawHolds(s.saw, c))))
        || endedByNotes(STAR_FIELD, c));
    const ended = (field: string, c: Cell) => removed(field, c) || copyEnded(field, c) || endedByNotes(field, c);
    const win = (star ?? []).find((c) => current(c) && !endedByNotes("*", c));
    // a write of an earlier generation of its note that its generation's delete had not held is that generation's rescue (`earlier`: kept, never shown), as a
    // write of an earlier generation of a row of its own is
    return { exists: !!win && !win.deleted, ...(win && !win.deleted ? { creation: win } : {}), current, older, ended };
  }
  const life = lifeOfRow(star), gen = generationOf(life);
  const older = (c: Cell) => cellGeneration(c) < gen;
  const dead = (c: Cell) => life >= 2 * cellGeneration(c);
  const creation = isAlive(life) ? star?.find((c) => !c.deleted && cellGeneration(c) === gen) : undefined;
  return { exists: isAlive(life), creation, current: (c) => cellGeneration(c) === gen, older, ended: (field, c) => (older(c) && endedIn(star, cellGeneration(c), field, c)) || (dead(c) && setAside(dismissed, field, c)) };
}

/** The fields of a row as the state shows them: the creation's value for a field that has none of its own, and the own units beside it, of the generation that
 *  counts now (`nowOf`). */
function fieldsOf(star: Unit | undefined, own: ReadonlyMap<string, Unit>, valuesOf: (head: Cell, field: string) => readonly (string | null)[], names: Iterable<string>,
  rule: TableConflicts, now: Now): Map<string, Unit> {
  const out = new Map<string, Unit>();
  if (!star || !now.exists) return out;
  const alive = star.filter((h) => !h.deleted && now.current(h));
  const aliveKeys = new Set(alive.map((h) => stampKey(h.stamp)));
  // a creation value that lost to an own write is kept as a head of the field with its value; once its creation is no longer a head of `*` (a creation that covers it
  // replaced it) it is not a value of anyone any more. A real write over a row always says what it saw (migration 205), so an empty `saw` marks exactly these.
  // A key of a JSON column (a name `<label>:<field>`, dbUnits.ts unitName) never follows a creation: its first write has an empty saw and is a write like any other.
  const staleCreation = (c: Cell, field: string) => !isJsonKey(field) && looksLikeCreationValue(c) && !aliveKeys.has(stampKey(c.stamp));
  for (const field of names) {
    const derived: Cell[] = [];
    for (const h of alive) for (const v of valuesOf(h, field)) derived.push({ stamp: h.stamp, saw: {}, deleted: false, value: v, ...gensOf(h) });
    const cells = [...derived, ...droppedBySeen(star, (own.get(field) ?? []).filter((c) => now.current(c) && !staleCreation(c, field)))];
    if (cells.length) out.set(field, keptHeads(maximalHeads(cells), rule, field));
  }
  // a row's parent and order key are one place (rules/place.ts): the key shown is one the parent's write set or had seen
  if (out.has("parent") && out.has("sort")) out.set("sort", placedSort(out.get("parent"), out.get("sort")!));
  return out;
}
/** The generations a creation's value for a field carries: the creation's own. */
const gensOf = (h: Cell): Pick<Cell, "gen" | "genOther"> => ({ ...(h.gen === undefined ? {} : { gen: h.gen }), ...(h.genOther === undefined ? {} : { genOther: h.genOther }) });

const SORT = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * Merge `incoming` (what another node holds of the row) into `local` (undefined: this node has nothing of the row, not even a delete). A copy of a write without its value
 * (unit.ts `valueless`) merges as a stamp: two copies of one write agree when one of them has no value, the copy with the value is the one kept, and a field whose
 * winner has none shows nothing new (no event; dbRows.ts writes no column from it). Review of PR #1853, round 8: P1 a write says the same on every node that holds it,
 * P2 what a field shows is a function of its heads, P3 two nodes that exchanged to the end exchange nothing more and are never refused.
 */
export function mergeRow(local: RowState | undefined, incoming: RowState, rule: TableConflicts = "keep", hung?: HungGens): RowMerge {
  for (const c of [...(incoming.star ?? []), ...[...incoming.own.values()].flat()]) { const r = rejectReason(c); if (r) return { rejected: r }; }
  // a field's write is a value: a tombstone of a field is no write any node makes (storeUnit could not store it), so it is refused here, before anything is written
  for (const [f, u] of incoming.own) if (!isJsonKey(f) && u.some((c) => c.deleted)) return { rejected: "malformed", unit: f };
  // the same write in both with other content is refused (what mergeUnit does for one unit, a copy without a value agreeing with any); `*` by its stamp only (its
  // creation text is each side's own)
  const clash = (a: Unit | undefined, b: Unit | undefined, loose: boolean): boolean => {
    if (!a || !b) return false;
    const [x, y] = loose ? [a.map((c) => ({ ...c, value: null })), b.map((c) => ({ ...c, value: null }))] : [a, b];
    return mergeUnit(x, y).outcome === "rejected";
  };
  if (local) {
    if (clash(local.star, incoming.star, true)) return { rejected: "same-stamp-different-content", unit: "*" };
    for (const [f, u] of incoming.own) if (clash(local.own.get(f), u, false)) return { rejected: "same-stamp-different-content", unit: f };
  }
  // what the table keeps of writes that had not seen each other (dbUnits.ts RowSource `conflicts`): the row's `*`, its own units and what its fields show alike
  // the `*` keeps its heads of every generation (a write covers only its own generation's: unit.ts covers), so every node holds the same `*` whatever it took first;
  // which of them count is `nowOf`
  // the set-asides: every one either side holds (a set: maximalHeads keeps them all, none covers another), apart from the fields
  const dismissed = inWinnerOrder(maximalHeads([...(incoming.own.get(DISMISSED) ?? []), ...(local?.own.get(DISMISSED) ?? [])]));
  const allStar = settleHeads(local?.star && incoming.star ? maximalHeads([...local.star, ...incoming.star]) : (local?.star ?? incoming.star)!, ruleOfField(rule, "*"));
  // a row that hangs on notes: its `*` is a value of its note's generation (the owner's Q10), and what its notes' delete held of it is ended like any other write.
  // Each of its units is judged alone, as the core judges each field of the note (store.ts isChildField, life.ts isEnded): a delete that held the row's `*` has
  // not ended a later write of another unit it did not hold (issue #2548), which stays the note's rescue. Here a row is its `*` (loadLocal, incomingOf), so while
  // a write of it is not ended a `*` is kept to carry it, ended or not (an ended `*` is no rescue wherever it is judged: nowOf, dbRescue.ts on the note). Which
  // ended `*` carry it is said by the writes that are left (`carriers`), never by which `*` this node happens to hold. Every write
  // ended: nothing of the row is kept (`star` empty; dbRows.ts drops what this node held of it)
  const hungNow = hung ? nowOf(allStar, hung, dismissed) : undefined;
  const liveStar = hungNow ? allStar.filter((c) => !hungNow.ended(STAR_FIELD, c)) : allStar;
  // Which ended `*` heads are kept is a function of the units left, not of what this node happened to hold: a node that had dropped them all (nothing was left)
  // gets back only what the sender of the later unit holds, and one that never dropped them must end at the same. So: the heads of the nodes whose writes a unit left
  // is or had seen (`saw`: a write that covers another still names its writer, so writing on top never takes a `*` out of this set)
  const leftBy = new Set(!hungNow ? [] : [incoming.own, local?.own].flatMap((own) => [...(own ?? [])].flatMap(([f, cells]) => (f === DISMISSED ? [] : cells.filter((c) => !hungNow.ended(f, c)).flatMap((c) => [c.stamp.origin, ...Object.keys(c.saw)])))));
  const carriers = allStar.filter((c) => leftBy.has(c.stamp.origin));
  const star = liveStar.length || !leftBy.size ? liveStar : carriers.length ? carriers : allStar;
  if (!star.length) {
    const wasThere = !!local?.star && nowOf(local.star, hung).exists;
    return { exists: false, star: [], fields: new Map(), before: new Map(), starChanged: !!local?.star?.length, created: false, removed: wasThere, events: [], leftOver: [], earlier: new Map(), pending: new Map(), dismissed: [] };
  }
  const now = nowOf(star, hung, dismissed, allStar);
  const incomingStar = creationKeyOf(incoming.star);
  // what a creation gave a field, from the side that holds it. A real creation is one write, whose values both sides say alike (theirs is taken). A GENESIS `*` is
  // not one write: each node gave its own rows the genesis stamp (a label carried later, realigned whole: spine/stampedBundle.ts realignedLabels), so each side's
  // value is a genesis value of its own, named by its content (unit.ts genesisName): the same on both is one head, two different ones both stay, a conflict a
  // person sees (README 「一個單位怎麼合」: 創世對創世而值不同，兩個都留成衝突), never the incoming one silently.
  const valuesOf = (head: Cell, field: string): (string | null)[] => {
    const key = stampKey(head.stamp);
    const theirs = incomingStar.has(key) && incoming.creation.has(field) ? incoming.creation.get(field) : undefined;
    const ours = creationKeyOf(local?.star).has(key) && local?.creation.has(field) ? local.creation.get(field) : undefined;
    if (head.stamp.origin === GENESIS_STAMP_ORIGIN && theirs !== undefined && ours !== undefined) return [theirs, ours];
    const one = theirs !== undefined ? theirs : ours;
    return one === undefined ? [] : [one];
  };
  const names = new Set<string>([...(local?.own.keys() ?? []), ...incoming.own.keys(), ...(local?.creation.keys() ?? []), ...incoming.creation.keys()]);
  names.delete(DISMISSED);
  const mergedOwn = new Map<string, Unit>(), olderOwn = new Map<string, Cell[]>();
  for (const f of names) {
    // the same write twice: this node's copy of it is kept (put last), unless it has no value and the other has (maximalHeads)
    // a table's rule (later-wins) settles the heads of one generation, never a write of one generation against another's: the earlier ones are set apart, all of them
    const cells = [...(incoming.own.get(f) ?? []), ...(local?.own.get(f) ?? [])].filter((c) => !now.ended(f, c));
    const kept = cells.filter((c) => !now.older(c)), earlier = cells.filter((c) => now.older(c));
    if (kept.length) mergedOwn.set(f, keptHeads(maximalHeads(kept), rule, f));
    if (earlier.length) olderOwn.set(f, earlier);
  }
  // the writes of earlier generations nothing ended: each field's rescue. An earlier creation that nothing ended gave its fields their values (the creation's
  // values are not in any unit: each side says them, `valueOf`), listed as creation values the way the core keeps them (store.ts creationValues)
  const earlier = new Map<string, Cell[]>();
  const earlierCreations = star.filter((h) => !h.deleted && now.older(h) && !now.ended("*", h));
  // a side says what a creation gave only while that creation is the generation its own row is in (its row's columns are that creation's); once the side
  // moved on, its row's columns are another creation's (or it has no row): the value is then the one stored with the creation's copy (an own unit, dbRows.ts keeps it)
  const creationValueOf = (h: Cell, field: string): string | null | undefined => {
    for (const side of [incoming, local]) {
      if (!side?.star || !creationKeyOf(side.star).has(stampKey(h.stamp)) || !side.creation.has(field)) continue;
      if (generationOf(lifeOfRow(side.star)) === cellGeneration(h)) return side.creation.get(field);
    }
    return undefined;
  };
  for (const f of names) {
    const derived: Cell[] = [];
    for (const h of earlierCreations) {
      const v = creationValueOf(h, f);
      if (v !== undefined && !now.ended(f, h)) derived.push({ stamp: h.stamp, saw: {}, deleted: false, value: v, ...gensOf(h) });
    }
    const kept = maximalHeads([...derived, ...(olderOwn.get(f) ?? [])]);
    if (kept.length) earlier.set(f, inWinnerOrder(kept));
  }
  const exists = now.exists;
  const localValuesOf = (head: Cell, field: string): (string | null)[] => (creationKeyOf(local?.star).has(stampKey(head.stamp)) && local?.creation.has(field) ? [local.creation.get(field)!] : []);
  const nowBefore = local?.star ? nowOf(local.star, hung, local.own.get(DISMISSED) ?? []) : undefined;
  const before = local && nowBefore ? fieldsOf(local.star, local.own, localValuesOf, names, rule, nowBefore) : new Map<string, Unit>();
  const fields = fieldsOf(star, mergedOwn, valuesOf, [...names].sort(SORT), rule, now);
  const events: { field: string; result: Omit<MergeResult, "deferred"> }[] = [];
  const starResult = describeUnitChange(local?.star, star, incoming.star ?? []);
  const starChanged = !local?.star || JSON.stringify(local.star.map((c) => [c.stamp, c.deleted])) !== JSON.stringify(star.map((c) => [c.stamp, c.deleted]));
  if (starResult.outcome !== "same" || starResult.write || starChanged) events.push({ field: "*", result: starResult });
  for (const [f, unit] of fields) {
    // a winner without a value changes nothing anyone sees (round 8, point 3): no event says it was taken
    if (unit[0]!.valueless) continue;
    // what the bundle brought of the generation shown (a write of another generation it carries, a rescue kept beside, changes nothing anyone sees)
    // told from what the field shows (a unit that stores every head, unit.ts keptHeads, shows the rule's winner)
    const shown = (u: Unit | undefined) => u && settleHeads(u, ruleOfField(rule, f));
    const r = describeUnitChange(shown(before.get(f)), shown(unit)!, (incoming.own.get(f) ?? []).filter((c) => now.current(c)));
    if (r.outcome !== "same" || r.write || r.losers.length) events.push({ field: f, result: r });
  }
  const existedBefore = !!nowBefore?.exists;
  // A row of its own that is gone keeps what its dead generation's creations gave beside that generation's writes, from whichever side still says it, on every
  // node alike (issue #2538: the node that held the row alive under a creation kept its values, a node that took the creation after the row was gone kept nothing).
  // What the delete held of them goes later, as for any write (dbRescue.ts unendedOfRow); a value an own write had seen is covered here (maximalHeads).
  // A removed row that hangs on notes the same (its units are fields of its note, store.ts isChildField: a creation gives each a value): what its removal had not
  // held of a creation stays on every node, also on one that held that creation only as the row's columns (stepwise seed 71150: B and A dropped B's value, C
  // held it as a head beside A's creation and kept it). What its notes' delete held of a creation is ended already (nowOf), as in `earlier`.
  const leftOver: { field: string; cells: Cell[] }[] = [];
  if (!exists) {
    const dying = star.filter((h) => !h.deleted && now.current(h));
    for (const f of [...names].sort(SORT)) {
      const derived: Cell[] = [];
      for (const h of dying) { const v = creationValueOf(h, f); if (v !== undefined && !(hung && now.ended(f, h))) derived.push({ stamp: h.stamp, saw: {}, deleted: false, value: v, ...gensOf(h) }); }
      const cells = derived.length ? keptHeads(maximalHeads([...derived, ...(mergedOwn.get(f) ?? [])]), rule, f) : mergedOwn.get(f);
      if (cells?.length) leftOver.push({ field: f, cells: [...cells] });
    }
  }
  const pending = new Map<string, Cell[]>();
  if (exists && !hung) {
    const shown = generationOf(lifeOfRow(star));
    for (const [f, cells] of mergedOwn) { const later = cells.filter((c) => cellGeneration(c) > shown); if (later.length) pending.set(f, later); }
  }
  return { exists, star, creation: now.creation, creationBefore: nowBefore?.creation, fields, before, starChanged, created: exists && !existedBefore, removed: !exists && existedBefore, events, leftOver, earlier, pending, dismissed };
}
