// Merging ONE stamped unit (a row's field, a JSON key, a whole row, a tombstone) from two nodes.
// Contract and the reasons for its shape: ./README.md. Pure: no database, no clock, no model call.
//
// A unit's state is its HEADS: the writes nobody who wrote later had seen. Usually one; two or more while two
// nodes changed it without seeing each other. The visible value is the head with the largest stamp
// (hlc.ts compareOps), every other head with different content is a conflict that stays visible (and carries its value)
// until a write that saw it replaces it. This is a multi-value register: the state is a function of the SET of
// writes, so merge is commutative, associative and idempotent, and what counts as "a conflict" is the same on every node.
//
// Why the writer's `saw` is in a write (and a stamp alone is not enough): to tell "B edited after reading A's value" from
// "B edited without ever seeing A's value" a node holding only A's value needs more than two clock readings. With stamps
// alone, node 1 (X, then Y after X, then Z after Y) and node 2 (only X, then Z) would record different conflicts
// whichever order they met in. See the `saw` field and the pinned counterexample in stampedMerge.test.ts.

import { compareOps } from "../../hlc.js";
import { sha256Hex } from "../../utils.js";

/** Same constants as migration 202: a unit that was never written by anyone since stamps existed carries this origin, seq 0, clock 0/0. */
export const GENESIS_STAMP_ORIGIN = "genesis";

export type Stamp = { origin: string; seq: number; wall: number; counter: number; author: string | null; device: string | null };
/** For each origin, the highest sequence number of that origin's writes TO THIS UNIT the writer had seen when writing (its own earlier ones included). Per unit, never across units. */
export type Saw = Readonly<Record<string, number>>;
export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
/**
 * One write: `deleted` is the tombstone (then `value` is null); a tombstone is a value like any other.
 * `meta` is what the writer knew that the receiver cannot work out: the place a note was moved from, what a deleter had
 * seen of the row (rules/). It travels with the write, is part of its identity, and is never compared when deciding
 * whether two writes say the same thing.
 */
export type Cell<V extends Json = Json> = { stamp: Stamp; saw: Saw; deleted: boolean; value: V | null; meta?: Json; valueless?: true; gen?: number; genOther?: number; parts?: number };
/**
 * `parts`: how many elements the write's (origin, seq) wrote in all, the same on each of them (docs/architecture/proposals/permanent-delete-redesign-2026-12-03.md §2.11
 * `Dot`, and its table of where the model and the implementation differ): one per cell the change wrote, so a creation counts 1 (its fields travel inside its `*`
 * cell), a field write 1, a permanent delete 1, a set-aside 1, summed over every row the one local change wrote (a stamp is
 * one transaction). Only "has a node received every element of this write" reads it (§2.8 `acked`, a later batch); `saw`, `seen` and `items` never do. It is part of
 * the write's identity like the rest of the cell: two copies of one write with different `parts` are refused as `same-stamp-different-content` (`sameWrite`).
 * Absent on the database path and on cells made outside a counted local change. The gate: a positive integer (`rejectReason`), and one number per write (store.ts).
 */
/**
 * `gen`: which generation of its row the write was made in (life.ts; docs/architecture/proposals/permanent-delete-redesign-2026-12-03.md §2.2). Read as 1 when absent
 * (a cell of a pure store made without one). On the database path every stamp carries it (migration 262): a row of its own its own generation, a row that hangs on
 * a note its NOTE's (the owner's Q10: such a row is a unit of its note in the model, §2.11 `Unit`). A write only ever covers writes of its own generation (`covers`),
 * so a `saw` never reaches across a permanent delete.
 * `genOther`: only on the database path, for a row that hangs on two notes (a link, a note's tag): the second note's generation. The pure core of one note never sets it; the
 * database merge shows such a row only while both notes are in the generations its writes carry (dbRows.ts). Part of the write's identity like `gen`.
 */
export const cellGeneration = (c: Pick<Cell, "gen">): number => c.gen ?? 1;
/** Two writes were made in the same generation of their row: the same `gen`, and of a row that hangs on two notes the same `genOther` (a link to a note made again
 *  under its id is a new generation of the link though its first note's is the same). */
export const sameGeneration = (a: Pick<Cell, "gen" | "genOther">, b: Pick<Cell, "gen" | "genOther">): boolean =>
  cellGeneration(a) === cellGeneration(b) && (a.genOther ?? null) === (b.genOther ?? null);
/**
 * `valueless`: this copy of the write does not say what it wrote (a node kept the stamp of a row it no longer holds, and nothing told it the value). A mark of the
 * COPY, stored and sent as such (dbUnits.ts storeUnit, the wire's `kept` and a head's `valueless`), never a value: `value` is null, it is not checked, shown or counted
 * as a conflict, and where two copies of one write meet, the one with the value is kept (review of PR #1853, round 8: as a flag of a whole side it held only during one
 * merge, and once stored it became a NULL). A write is valueless only where its value was never kept: the tables whose rows go with their note keep it (README).
 */
/** The heads, largest stamp first. Never empty. Two nodes holding the same writes hold the same array, element for element. */
export type Unit<V extends Json = Json> = readonly Cell<V>[];

export const stampKey = (s: Pick<Stamp, "origin" | "seq">): string => `${s.origin}:${s.seq}`;
const order = (a: Stamp) => ({ hlc: { wall: a.wall, counter: a.counter }, origin: a.origin, seq: a.seq });
export const compareStamps = (a: Stamp, b: Stamp): number => compareOps(order(a), order(b));
export const isGenesis = (c: Cell): boolean => c.stamp.origin === GENESIS_STAMP_ORIGIN;

/** JSON with object keys sorted: equal content gives equal text, whatever order the keys were written in. */
export function canonical(v: unknown): string {
  if (v === null || typeof v !== "object") return JSON.stringify(v) ?? "null";
  if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
  const o = v as Record<string, unknown>;
  return `{${Object.keys(o).sort().filter((k) => o[k] !== undefined).map((k) => `${JSON.stringify(k)}:${canonical(o[k])}`).join(",")}}`;
}
const content = (c: Cell): string => (c.deleted ? "\u0000tombstone" : c.valueless ? "\u0000valueless" : canonical(c.value));
/** Same content: both tombstones, or equal values. The stamps do not matter (rule 4.11 + add-device-snapshot §5). */
export const sameContent = (a: Cell, b: Cell): boolean => content(a) === content(b);
const cellText = (c: Cell): string => canonical(c);
/** Two copies of one write say the same thing: equal, or equal but for the value where one of them has none (it does not contradict what the other says). */
const sameWrite = (a: Cell, b: Cell): boolean => {
  if (!a.valueless && !b.valueless) return cellText(a) === cellText(b);
  const bare = ({ value: _v, valueless: _n, ...rest }: Cell) => canonical(rest);
  return bare(a) === bare(b);
};
/** What names a write: its (origin, seq). Genesis has no author and every node makes the same stamp, so its content names it. */
const cellKey = (c: Cell): string => (isGenesis(c) ? genesisName(c) : stampKey(c.stamp));

/**
 * The text a genesis value is named by. A string is its own text (what a database column holds, migration 205's `sync_content_text`
 * says the same in SQL), anything else is its canonical JSON, a tombstone a text no value can have. The prefixes keep the string "1" and the number 1 apart.
 */
const genesisContent = (c: Cell): string => (c.deleted ? "\u0000tombstone" : typeof c.value === "string" ? `s:${c.value}` : `j:${canonical(c.value)}`);
/** The name of a genesis content in a `saw` and in a stored head: `genesis:` + SHA-256 of the content text (hex), the same text and hash migration 205's `sync_genesis_hash` makes. */
const genesisNameOf = (contentText: string): string => `${GENESIS_STAMP_ORIGIN}:${sha256Hex(contentText)}`;
/** What a write's `saw` calls a genesis value (every node's genesis stamp is the same, so only the content tells two apart). */
export const genesisName = (c: Cell): string => genesisNameOf(genesisContent(c));

/** `saw` names `b`: a genesis value by its content's name, any other write by its origin's number. Within one unit and one generation that is exact (life.ts header). */
export function sawHolds(saw: Saw, b: Cell): boolean {
  if (isGenesis(b)) return saw[genesisName(b)] !== undefined;
  return b.stamp.seq <= (saw[b.stamp.origin] ?? -1);
}

/** `a` had seen `b` when it was written. A genesis value is seen only by a write made on top of that same value: a real write made over a different genesis value had not seen this one.
 *  Only within one generation of the row: what a write saw of an earlier generation is not in its `saw` (life.ts). A row that hangs on two notes
 *  has a pair of them, as the database's own writes replace heads (SQL sync_stamp_put_over); a write that states no second one (the pure core of one note) is
 *  judged by the first. */
export function covers(a: Cell, b: Cell): boolean {
  if (isGenesis(a) || cellGeneration(a) !== cellGeneration(b)) return false;
  if (a.genOther !== undefined && b.genOther !== undefined && a.genOther !== b.genOther) return false;
  return sawHolds(a.saw, b);
}

/** The `saw` of a write made on top of `heads` (what a node that holds these heads has seen of this unit). */
export function sawOf(heads: Unit | undefined): Saw {
  const saw: Record<string, number> = {};
  for (const h of heads ?? []) {
    if (isGenesis(h)) { saw[genesisName(h)] = 0; continue; }
    for (const [o, n] of Object.entries(h.saw)) saw[o] = Math.max(saw[o] ?? -1, n);
    saw[h.stamp.origin] = Math.max(saw[h.stamp.origin] ?? -1, h.stamp.seq);
  }
  return Object.fromEntries(Object.entries(saw).sort(([a], [b]) => (a < b ? -1 : 1)));
}

export type Rejection = "same-stamp-different-content" | "malformed";
/** Not now: the receiver's own clock has not reached the stamp's clock minus the limit. It will, so the write must be offered again later. */
type Deferral = "clock-ahead";
export type SkewGate = { nowWall: number; maxSkewMs: number };
/** The limit a stamp's clock may run ahead of the receiver's own clock (10 minutes; docs/architecture/proposals/add-device-snapshot-2026-11-15.md §5 warns at 5). */
export const DEFAULT_MAX_SKEW_MS = 10 * 60_000;

/** Is this write too far ahead of the receiver's clock to take now? It may be taken later (see `Deferral`). */
export function deferReason(c: Cell, gate?: SkewGate): Deferral | null {
  return gate && !isGenesis(c) && c.stamp.wall > gate.nowWall + gate.maxSkewMs ? "clock-ahead" : null;
}

/** Why an incoming write can never be taken (null = fine). Checked on every incoming write before it is compared. */
export function rejectReason(c: Cell): Rejection | null {
  const s = c.stamp;
  const ints = [s.seq, s.wall, s.counter, ...Object.values(c.saw)];
  if (!ints.every((n) => Number.isSafeInteger(n) && n >= 0) || !s.origin) return "malformed";
  if (c.deleted && c.value !== null) return "malformed";
  if (c.valueless && (c.deleted || c.value !== null || isGenesis(c))) return "malformed"; // a tombstone and a genesis value say what they are
  if (c.saw[s.origin] !== undefined && c.saw[s.origin]! >= s.seq && !isGenesis(c)) return "malformed"; // a write cannot have seen itself or a later write of its own node
  if (c.gen !== undefined && !(Number.isSafeInteger(c.gen) && c.gen >= 1)) return "malformed";
  if (c.genOther !== undefined && !(Number.isSafeInteger(c.genOther) && c.genOther >= 1)) return "malformed";
  if (c.parts !== undefined && !(Number.isSafeInteger(c.parts) && c.parts >= 1)) return "malformed";
  return null;
}

/** Largest first; equal stamps (only genesis against genesis) fall back to the content so the order is still total. */
const byWinner = (a: Cell, b: Cell): number => compareStamps(b.stamp, a.stamp) || (cellText(a) < cellText(b) ? 1 : -1);
/** Heads in the order a unit holds them (the winner first): for a caller that has the heads already (stored or carried) and only orders them. */
export const inWinnerOrder = (cells: readonly Cell[]): Cell[] => [...cells].sort(byWinner);

/** The heads of a set of writes: duplicates removed, everything a later write had seen dropped. Throws nothing; the caller checked `rejectReason`. */
export function maximalHeads(cells: readonly Cell[]): Cell[] {
  const byDot = new Map<string, Cell>();
  // the same write twice: the later copy, unless it has no value and the earlier one has (callers put the copy they prefer last)
  for (const c of cells) { const k = cellKey(c), was = byDot.get(k); if (!was || !c.valueless || was.valueless) byDot.set(k, c); }
  const all = [...byDot.values()];
  return all.filter((c) => !all.some((o) => o !== c && covers(o, c))).sort(byWinner);
}

type UnitOutcome = "same" | "took" | "kept" | "conflict" | "rejected" | "deferred";
export type MergeResult = {
  /** The unit after the merge (the local one again when rejected). */
  unit: Unit;
  outcome: UnitOutcome;
  /** The stored value or stamp changed: what a row and its stamp table show. (The heads can change without this.) */
  write: boolean;
  /** `conflict`: the values that lost and are now (newly) kept as a conflict, each with its stamp. */
  losers: Cell[];
  /** `rejected`: why. The incoming write is not kept and not a conflict. */
  reason?: Rejection;
  /**
   * Writes set aside because their clock is ahead of ours (`outcome` is `deferred` when nothing else came in). They are
   * neither applied nor dropped: the caller offers them again later, and must not count the sender's progress (which
   * sequence numbers of that origin it already has) past the first of them.
   */
  deferred: Cell[];
};

/**
 * Content of the heads that differ from the winner's: what keeps a system write off the unit (writeUnit), and what the list of notes with two versions shows
 * (spine/noteConflicts.ts), so that what a person is asked to choose between is what refuses a system write. Only the heads of ONE generation count: `gen`, or the
 * winner's (permanent-delete redesign §2.2: a write of an earlier generation is never a value of a later one, so it is nobody's choice). A copy without a value is no
 * value. A row's `*` holds its life events, not a value: the caller does not ask it (spine/noteConflicts.ts reads field units only).
 */
export function conflictsOf(unit: Unit, gen?: number): Cell[] {
  const shown = unit.filter((c) => cellGeneration(c) === (gen ?? cellGeneration(unit[0]!)));
  const win = shown[0];
  if (!win) return [];
  return shown.filter((c) => c !== win && !c.valueless && (win.valueless || !sameContent(c, win)));
}
export const winnerOf = (unit: Unit): Cell => unit[0]!;

/**
 * What a unit keeps of the writes that had not seen each other: the one setting of a table (dbUnits.ts RowSource `conflicts`), read by the pure core (store.ts, rows.ts,
 * `mergeUnit`) and by the database end (dbUnits.ts storeUnit, readUnit) through `settleHeads` below, so the two cannot keep a unit in two ways.
 *   keep        every head stays: the larger stamp is the value, the others are a conflict a person resolves (and a system write waits: `writeUnit`).
 *   later-wins  only the winner of each generation stays: an ordinary last-writer-wins register per generation. For a table whose state no person has to judge
 *               (README 「矛盾時較晚的贏」): the loser is gone, on every node and in every arrival order, because the winner of a set of writes is its largest by
 *               `byWinner` and a write that covers another always has the larger stamp (a hybrid clock ticks past what it saw), so the winner of the union is the
 *               winner of the winners. Never a write of one generation against another's (rows.ts mergeRow says the same): a row keeps the writes of its other
 *               generations beside the shown ones (their rescue, the writes waiting for their creation; dbUnits.ts shownGenerationFirst), so a node that took a
 *               new generation holds them as the node that made it does.
 */
export type ConflictRule = "keep" | "later-wins" | "written-wins" | FurthestShown;
/**
 *   written-wins  as `later-wins`, one head per generation, but a value someone WROTE beats one that only came with a create, whichever of the two is later (the
 *               owner's decision of 2026-12-24, for stickers: one library file imported on two devices makes the same ids, and the later import must not undo what
 *               the person did to the first). Two writes, or two creations, go by their stamps. A permanent delete is a write: it beats a creation of its
 *               generation it never saw, so what it removed cannot come back on one node and not another. The order (written, then `byWinner`) is total and a
 *               write that covers another still ranks higher, so the merge stays a function of the set of writes.
 *   furthest    every head stays, as under `keep`, but the head shown (the first) is the one `rank` puts furthest forward; heads it does not rank (null) and ties
 *               come after, in winner order. For a value that only ever moves forward (a person's 「這次更新」 read up to, services/actorPrefs.ts FORWARD_ORDER): two
 *               devices that each moved it without seeing the other's move show the further one, not the later-written one (A59). Only the order of the heads
 *               changes, and it is a function of the set of heads (rank, then `byWinner`), so the merge stays commutative; a write that saw both heads replaces
 *               them as under `keep`. Ranks only the shown generation's heads: the heads of other generations stay after them as `shownGenerationFirst` put them.
 */
type FurthestShown = { furthest: (c: Cell) => number | null };
/** A table's setting (dbUnits.ts RowSource `conflicts`): one rule for every unit of the table, or the units that keep only the later write by name (the others, and
 *  `*`, keep every head). A unit named here is one no person has to judge and nothing reads beside its winner (a note's `touched`: migration 295). */
export type TableConflicts = ConflictRule | { readonly [field: string]: "later-wins" };
/** The units a table names one by one (`{ <field>: "later-wins" }`), or undefined when its setting is one rule for every unit (`furthest` is one rule too). */
export const conflictsByField = (conflicts: TableConflicts | undefined): { readonly [field: string]: "later-wins" } | undefined =>
  typeof conflicts === "object" && typeof (conflicts as FurthestShown).furthest !== "function" ? (conflicts as { readonly [field: string]: "later-wins" }) : undefined;
/** The rule of one unit of a table whose setting is `conflicts` (unset: every head is kept). */
export function ruleOfField(conflicts: TableConflicts | undefined, field: string): ConflictRule {
  const byField = conflictsByField(conflicts);
  if (byField) return Object.hasOwn(byField, field) ? byField[field]! : "keep";
  return (conflicts as ConflictRule | undefined) ?? "keep";
}
/** The heads a unit STORES under its table's setting `conflicts` (what `settleHeads` shows is the view of them). A unit named later-wins on its own (a note's
 *  `touched`) keeps every head, as the core's store does (store.ts header: the rule is a view), its loser no conflict and never shown: its row is a note, and when a
 *  permanent delete ends the winner without having held the loser, the loser is that note's rescue (issue #2633: a node that had dropped it passed nothing on).
 *  A table that is later-wins whole keeps only the winner. */
export function keptHeads(unit: Unit, conflicts: TableConflicts | undefined, field: string): Unit {
  return keepsEveryHead(conflicts, field) ? unit : settleHeads(unit, ruleOfField(conflicts, field));
}
/** Whether `field` of a table whose setting is `conflicts` stores every head while its rule settles only what it shows (`keptHeads`). */
export function keepsEveryHead(conflicts: TableConflicts | undefined, field: string): boolean {
  const byField = conflictsByField(conflicts);
  return !!byField && Object.hasOwn(byField, field);
}
/** A creation's value for a field, and a creation itself, have seen nothing (`saw` empty; a genesis value too); a write over a row always says what it saw
 *  (migration 205), and so does a permanent delete. */
const isWritten = (c: Cell): boolean => c.deleted || Object.keys(c.saw).length > 0;
const writtenFirst = (a: Cell, b: Cell): number => Number(isWritten(b)) - Number(isWritten(a)) || byWinner(a, b);
/** The heads a unit keeps under `rule` (largest first, as `maximalHeads` gives them; under `furthest` the furthest first). */
export function settleHeads(unit: Unit, rule: ConflictRule = "keep"): Unit {
  if (unit.length < 2 || rule === "keep") return unit;
  if (rule === "later-wins" || rule === "written-wins") {
    const order = rule === "later-wins" ? byWinner : writtenFirst;
    return unit.filter((c) => !unit.some((o) => o !== c && sameGeneration(o, c) && order(o, c) < 0));
  }
  const shown = unit.filter((c) => sameGeneration(c, unit[0]!));
  const rank = (c: Cell): number | null => (c.deleted || c.valueless ? null : rule.furthest(c));
  const ordered = [...shown].sort((a, b) => {
    const ra = rank(a), rb = rank(b);
    if (ra !== rb) return rb === null ? -1 : ra === null ? 1 : rb - ra;
    return byWinner(a, b);
  });
  return [...ordered, ...unit.filter((c) => !shown.includes(c))];
}

const unitText = (u: Unit | undefined): string => (u ? u.map(cellText).join("\n") : "");

/**
 * What happens when `incoming` meets `local` (undefined = this node has no such unit).
 *   same      nothing new: same content (the larger stamp is kept), or the incoming head was already here;
 *   kept      the incoming value had already been replaced by something the local side holds: local stays;
 *   took      the incoming write replaces the local value (or the unit is new here);
 *   conflict  two writes neither of which had seen the other, with different content: the larger stamp is the value,
 *             the other is returned in `losers` and stays in `unit` until a write that saw it replaces both;
 *   rejected  same (origin, seq) with different content, a malformed write, or a clock too far ahead: nothing changes.
 * Commutative and associative as a function of `unit` (but `outcome` describes this merge, from this side). `rule`: the table's (`settleHeads`); under
 * `later-wins` a loser is dropped, never `conflict`; with `keepEvery` (a unit that stores every head, `keptHeads`) it stays in `unit`, still never `conflict`.
 */
export function mergeUnit(local: Unit | undefined, incoming: Unit, gate?: SkewGate, rule: ConflictRule = "keep", keepEvery = false): MergeResult {
  const keep = (reason: Rejection): MergeResult => ({ unit: local ?? incoming, outcome: "rejected", write: false, losers: [], reason, deferred: [] });
  for (const c of incoming) { const r = rejectReason(c); if (r) return keep(r); }
  const here = new Map((local ?? []).map((c) => [cellKey(c), c]));
  for (const c of incoming) { const h = here.get(cellKey(c)); if (h && !sameWrite(h, c)) return keep("same-stamp-different-content"); }
  // Only the writes that are too far ahead wait; the others of the same unit are taken now.
  const deferred = incoming.filter((c) => deferReason(c, gate) !== null);
  const now = incoming.filter((c) => !deferred.includes(c));
  if (!now.length) return { unit: local ?? incoming, outcome: "deferred", write: false, losers: [], deferred };
  if (!local) return { unit: keepEvery ? maximalHeads(now) : settleHeads(maximalHeads(now), rule), outcome: "took", write: true, losers: [], deferred };
  const all = maximalHeads([...local, ...now]);
  if (!keepEvery) return { ...describeUnitChange(local, settleHeads(all, rule), now), deferred };
  // every head is stored (`keptHeads`): what changed is told from what the unit shows
  return { ...describeUnitChange(settleHeads(local, rule), settleHeads(all, rule), now), unit: all, deferred };
}

/**
 * What changed between the heads a node held (`before`) and the heads it holds now (`after`), told from the unit's own state,
 * so a caller that builds `after` itself (store.ts, where a field also follows `*`) gets the same account the store keeps.
 * `incoming` (optional) tells `same` from `kept` when the heads did not change.
 */
export function describeUnitChange(before: Unit | undefined, after: Unit, incoming: readonly Cell[] = []): Omit<MergeResult, "deferred"> {
  if (!before) return { unit: after, outcome: "took", write: true, losers: [] };
  const wasConflict = new Set(conflictsOf(before).map(cellKey));
  const losers = conflictsOf(after).filter((c) => !wasConflict.has(cellKey(c)));
  const write = cellText(after[0]!) !== cellText(before[0]!);
  const held = new Set(before.map(cellKey));
  let outcome: UnitOutcome;
  if (losers.length) outcome = "conflict";
  else if (unitText(after) === unitText(before)) outcome = incoming.every((c) => held.has(cellKey(c))) ? "same" : "kept";
  else outcome = sameContent(after[0]!, before[0]!) ? "same" : "took";
  return { unit: after, outcome, write, losers };
}

/**
 * A local change. By a person: it has seen everything `local` holds, so it replaces all of it, a conflict too (this is how a
 * person resolves one). By the system (recalculation, schedulers, a function keeping its own field): it never resolves a
 * conflict nobody has looked at, and a write that sees only some heads cannot be told in a `saw`, which counts per origin
 * (a later write of the same origin would be taken to have seen the earlier one too). So the system does not write to a
 * unit that is in conflict: `local` comes back unchanged, and the caller waits for a person or tries again later.
 */
export function writeUnit(local: Unit | undefined, stamp: Stamp, change: ({ value: Json } | { deleted: true }) & { meta?: Json }, by: "person" | "system" = "person"): Unit {
  if (by === "system" && local && conflictsOf(local).length > 0) return local;
  const body = "deleted" in change ? { deleted: true, value: null } : { deleted: false, value: change.value };
  return [{ stamp, saw: sawOf(local), ...body, ...(change.meta === undefined ? {} : { meta: change.meta }) }];
}
