// The database against the model, step by step: one history of writes and exchanges, run on real database nodes (helpers/stampedBundleWorld.ts) and, beside them,
// on the pure model (spine/stampedMerge/store.ts, life.ts, unit.ts), one model store per node. After every step each node's database, read into the model's form,
// must show what that node's model shows. The four sync bugs of issues #2536, #2538, #2540 and the local clean-up #2528 fixes were each a database translation
// that parted from the model in one rare order of arrival, and each was found only by luck at the END of a random three-node run (stampedSawThreeNodes): this
// names the step, the node and the unit where the database first leaves the model.
//
// The database is read through the merge's own reading, never a second one: dbRows.ts `loadLocal` (a row's stamps and heads into rows.ts RowState) and dbRescue.ts
// `unendedOfRow` (which of a row's cells nothing ended, the database's own judgement, a delete's row-wide `seen` read in the core's per-field form); the
// creation's values are put on the creation, where the core keeps them (`storeOfRows`). A row that hangs on
// a note (a tag on it, a value, a card, a pointer, a review card) is, in the model, a set of fields of that note (store.ts header, permanent-delete redesign §2.11
// `Unit`): `child:<label>:<key>:<unit>`, its `*` as `child:<label>:<key>:*`. A row that hangs on two notes (a tag applied: the note and the tag; a pointer: its
// parent and its target) is filed under the first; the model has no second note, so such a row is compared only while its second note was never deleted for good (`viewOf`).
//
// The model is driven by the SAME writes, not by the database's merge: a local step is the database's own write (the generator, stampedBundleWorld.ts writeFor,
// through the routes), and the model is given what the person did with the database's stamps — the values written, a creation's values, a delete — and works out
// the `saw`, the generation and what a delete held itself (store.ts writeField, writeRemade, createRow, deleteRow). An exchange is the model's merge of what the sender's model
// holds (store.ts mergeStore), out-of-scope rows left out as the bundle leaves them out. A purge is only its notes' deletes in the model: whatever else the
// database writes under the purge's stamp (a tombstone for a row that hung on the note: issue #2528, W24) is no write in the model, and shows as a difference.
//
// What is compared, per row (`viewOf`): its life (store.ts rowLife: generation, alive or ended), the `*` events (every delete and the creations of the generation
// alive, each by stamp and generation; not the delete's `meta.seen`, whose database form is row-wide and counts the node's progress: what it held shows in what it ends), each field's heads of the generation
// shown with their `saw` and value, the rescue list (store.ts `rescue`: writes of dead generations nothing ended) with values, and the writes waiting for their
// generation (`pending`). A value the database never keeps (a key of a JSON column: dbUnits.ts mayKeepValue) is compared by its stamp only in those two lists.

import { canonical } from "../../spine/stampedMerge/unit.js";
import { type Cell, type Json, type Stamp, type Unit, cellGeneration, ruleOfField, stampKey } from "../../spine/stampedMerge/unit.js";
import { type Store, DISMISSED, STAR, addressKey, parseAddress, createRow, deleteRow, effectiveUnit, fieldsOf, mergeStore, pending, rescue, rowKeys, rowLife, rowOf, writeField, writeRemade, type UnitAddress } from "../../spine/stampedMerge/store.js";
import { generationOf, isAlive, lifeOfRow } from "../../spine/stampedMerge/life.js";
import { loadLocal } from "../../spine/stampedMerge/dbRows.js";
import { unendedOfRow } from "../../spine/stampedMerge/dbRescue.js";
import { type RowSource, UNIT_SOURCES, labelsOf, mayKeepValue, sourceOf, jsonSourceOf } from "../../spine/stampedMerge/dbUnits.js";
import { q } from "../../db.js";
import { onNode } from "./distSim/realNode.js";
import { exchange, nodeIdOf, type Peer } from "./stampedBundleWorld.js";
import { outOfScopeIds } from "./stampedWorld.js";
import { storedFormDifferences, storedFormOf } from "./canonicalStore.js";

const NOTES = "content_nodes";
const SEP = "\u0001";

/** One hanging row as the database holds it, before it is filed as fields of its note. */
type ChildRaw = { label: string; key: string; star: Cell[]; own: Map<string, Cell[]>; creation: ReadonlyMap<string, string | null> };
/** One row of the model as the database holds it: a row of its own (its `*`, its units, what its creation gave), and on a note the rows that hang on it. */
type RawRow = { table: string; row: string; star: Cell[]; own: Map<string, Cell[]>; creation: ReadonlyMap<string, string | null>; children: Map<string, ChildRaw> };

/** The field of a note that a unit of a row hanging on it is, in the model. */
const childField = (label: string, key: string, unit: string): string => `child:${label}:${key}:${unit}`;
/** What a child field is (its label and unit), for what may keep a value. Filled as child fields are made. */
const childOf = new Map<string, { label: string; unit: string; star: string }>();

/** What a history leaves out of the comparison and the exchanges: the rows out of the owner's scope (a bundle to the owner withholds them), and the note each
 *  hanging row hangs on (read from the database while the row is there: a pointer, keyed by its own id, cannot say it once its note is gone). */
export type Scope = { out: ReadonlySet<string>; hung: Map<string, string>; second: Map<string, string>; titles: Map<string, string>;
  /** Only the rows whose key names this id (a note and the rows keyed by it) are read and compared: a history about one note (the exhaustive test). */
  focus?: string };
export async function scopeOf(source: Peer): Promise<Scope> {
  return { out: new Set(await outOfScopeIds(source.node, source)), hung: new Map(), second: new Map(), titles: new Map() };
}
const outOfScope = (scope: Scope, key: string): boolean => key.split("/").some((part) => scope.out.has(part)) || (!!scope.focus && !key.includes(scope.focus));

/** The note each of `keys` (rows of `src`, which hangs on notes) hangs on: the database's own answer (migration 262 sync_hung_notes), else what it said before. */
async function hungNotes(p: Peer, src: RowSource, keys: readonly string[], scope: Scope): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const r = await q<{ k: string; n: string[] | null }>(`SELECT k, sync_hung_notes($1::uuid, $2, k)::text[] AS n FROM unnest($3::text[]) k`, [p.ws, src.label, keys]);
  for (const { k, n } of r.rows) {
    if (n?.[0]) scope.hung.set(`${src.label}${SEP}${k}`, n[0]);
    if (n?.[1]) scope.second.set(childField(src.label, k, STAR), n[1]);
  }
  for (const k of keys) { const note = scope.hung.get(`${src.label}${SEP}${k}`); if (note) out.set(k, note); }
  return out;
}

/** Everything a node's database holds, read row by row through dbRows.ts `loadLocal`, in the model's rows. Must run on the node (`onNode`). */
async function gather(p: Peer, scope: Scope): Promise<{ rows: Map<string, RawRow>; unfiled: string[] }> {
  const rows = new Map<string, RawRow>(), unfiled: string[] = [];
  const rowOfModel = (table: string, row: string): RawRow => {
    const k = `${table}${SEP}${row}`;
    return rows.get(k) ?? rows.set(k, { table, row, star: [], own: new Map(), creation: new Map(), children: new Map() }).get(k)!;
  };
  for (const t of (await q<{ id: string; title: string }>(`SELECT id::text, title FROM content_nodes WHERE workspace_id = $1`, [p.ws])).rows) scope.titles.set(t.id, t.title);
  for (const src of UNIT_SOURCES) {
    const keys = (await q<{ k: string }>(
      `SELECT row_key AS k FROM sync_stamps WHERE workspace_id = $1 AND table_name = ANY($2::text[]) UNION SELECT row_key FROM sync_stamp_heads WHERE workspace_id = $1 AND table_name = ANY($2::text[])`,
      [p.ws, labelsOf(src)])).rows.map((r) => r.k).filter((k) => !outOfScope(scope, k)).sort();
    if (!keys.length) continue;
    const notes = src.hangsOn ? await hungNotes(p, src, keys, scope) : null;
    for (let i = 0; i < keys.length; i += 400) {
      for (const [key, local] of await loadLocal(p.ws, src, keys.slice(i, i + 400))) {
        const state = local.state;
        if (!state) continue;
        const own = new Map<string, Cell[]>([...state.own].map(([n, cells]) => [n, [...cells]]));
        if (!notes) { const r = rowOfModel(src.label, key); r.star.push(...(state.star ?? [])); r.own = own; r.creation = state.creation; continue; }
        const note = notes.get(key);
        if (!note || scope.out.has(note)) { if (!note) unfiled.push(`${src.label}/${key}`); continue; }
        rowOfModel(NOTES, note).children.set(`${src.label}${SEP}${key}`, { label: src.label, key, star: [...(state.star ?? [])], own, creation: state.creation });
      }
    }
  }
  return { rows, unfiled };
}

/** A note's own units and those of the rows hanging on it, as fields of the note; a hanging row's creation values as cells of its creation (store.ts creationValues). */
function fieldsOfRow(r: RawRow): Map<string, Cell[]> {
  const own = new Map(r.own);
  for (const ch of r.children.values()) {
    const name = (unit: string) => { const f = childField(ch.label, ch.key, unit); childOf.set(f, { label: ch.label, unit, star: childField(ch.label, ch.key, STAR) }); return f; };
    own.set(name(STAR), [...ch.star]);
    for (const [n, cells] of ch.own) own.set(name(n), [...cells]);
    const shown = generationOf(lifeOfRow(ch.star));
    for (const c of ch.star) if (!c.deleted && cellGeneration(c) === shown) for (const [f, v] of ch.creation) {
      const cells = own.get(name(f)) ?? own.set(name(f), []).get(name(f))!;
      cells.push({ stamp: c.stamp, saw: {}, deleted: false, value: v, gen: cellGeneration(c) });
    }
  }
  return own;
}

/** The model's form of what the database holds, row by row: its `*` (the creations of the generation it shows carrying what the fields that follow them show,
 *  rows.ts RowState `creation`: the core keeps a creation's values on it), its `*dismissed`, and each unit's cells that nothing ended, as the database itself
 *  judges that (dbRescue.ts unendedOfRow: a delete's `seen` read in the core's per-field form, store.ts endedIn). */
function storeOfRows(rows: ReadonlyMap<string, RawRow>): Store {
  const out = new Map<string, Unit>();
  for (const r of rows.values()) {
    const own = fieldsOfRow(r);
    const shown = generationOf(lifeOfRow(r.star)), values = Object.fromEntries(r.creation);
    const star = r.star.map((c): Cell => (r.creation.size && !c.deleted && cellGeneration(c) === shown ? { ...c, value: values } : c));
    if (star.length) out.set(addressKey({ table: r.table, row: r.row, field: STAR }), star);
    const dismissed = own.get(DISMISSED);
    if (dismissed?.length) out.set(addressKey({ table: r.table, row: r.row, field: DISMISSED }), dismissed);
    for (const [f, u] of unendedOfRow(r.table, r.row, r.star, own)) out.set(addressKey({ table: r.table, row: r.row, field: f }), u);
  }
  return out;
}

/** What one node's database holds, in the model's form. */
export async function databaseStore(p: Peer, scope: Scope): Promise<{ store: Store; rows: Map<string, RawRow>; unfiled: string[] }> {
  return onNode(p.node, async () => { const g = await gather(p, scope); return { store: storeOfRows(g.rows), ...g }; });
}

/** The local writes of a step, as the model takes them: what the person did, with the database's stamps; the model works out the rest (see the file header). */
type LocalWrite = { seq: number; phase: number; apply: (s: Store) => Store; what: string };
/**
 * The model's store after `p` made the writes of one local step. `rows` is what the database holds after it, `before` the last sequence number `p` had used, `purge`
 * whether the step was a permanent delete (then only its notes' deletes are writes of the model). Returns too what the model would not take (a write on a row it
 * holds dead, a creation of a row it holds alive): the step's first difference, said in the model's words.
 */
export function applyLocalStep(model: Store, rows: ReadonlyMap<string, RawRow>, origin: string, before: number, purge: boolean): { store: Store; refused: string[] } {
  const writes: LocalWrite[] = [];
  const mine = (c: Cell) => c.stamp.origin === origin && c.stamp.seq > before;
  const bare = (s: Stamp): Stamp => ({ origin: s.origin, seq: s.seq, wall: s.wall, counter: s.counter, author: s.author, device: s.device });
  /** The hanging rows a write of this step makes again over their removal, `<the row's `*` unit> <stamp>`: that unit as it stood before the write. */
  const remade = new Map<string, Unit>();
  /** A write of a unit of a hanging row whose `*` unit is `star`: the values of a row made again are written over its removal. */
  const unitWrite = (s: Store, star: UnitAddress, a: UnitAddress, stamp: Stamp, value: Json): Store => {
    const removed = remade.get(`${star.field} ${stampKey(stamp)}`);
    return removed ? writeRemade(s, a, bare(stamp), value, removed) : writeField(s, a, bare(stamp), { value });
  };
  const change = (c: Cell): { value: Json } | { deleted: true } => (c.deleted ? { deleted: true } : { value: c.value as Json });
  for (const r of rows.values()) {
    const a = { table: r.table, row: r.row };
    const made = new Set(r.star.filter((c) => mine(c) && !c.deleted).map((c) => stampKey(c.stamp)));
    for (const c of r.star.filter(mine)) {
      if (c.deleted) { writes.push({ seq: c.stamp.seq, phase: 2, apply: (s) => deleteRow(s, a, bare(c.stamp)), what: `delete ${r.table}/${r.row}` }); continue; }
      if (purge) continue;
      // a creation gives the values of the fields that follow it, and of those written in its own statement (the same stamp: rows.ts looksLikeCreationValue)
      const values: Record<string, Json> = Object.fromEntries(r.creation);
      for (const [n, cells] of r.own) for (const x of cells) if (stampKey(x.stamp) === stampKey(c.stamp) && !x.deleted && !x.valueless) values[n] = x.value as Json;
      writes.push({ seq: c.stamp.seq, phase: 0, apply: (s) => createRow(s, a, bare(c.stamp), values), what: `create ${r.table}/${r.row}` });
    }
    if (purge) continue;
    for (const [n, cells] of r.own) for (const c of cells.filter(mine)) {
      if (made.has(stampKey(c.stamp))) continue;
      writes.push({ seq: c.stamp.seq, phase: 1, apply: (s) => writeField(s, { ...a, field: n }, bare(c.stamp), change(c)), what: `write ${r.table}/${r.row} ${n}` });
    }
    for (const ch of r.children.values()) {
      const f = (unit: string) => { const name = childField(ch.label, ch.key, unit); childOf.set(name, { label: ch.label, unit, star: childField(ch.label, ch.key, STAR) }); return { ...a, field: name }; };
      const chMade = new Set<string>();
      for (const c of ch.star.filter(mine)) {
        if (c.deleted) {
          // removing a hanging row removes its units with it (a database keeps none of them; the reference model's card is one unit, permanentDeleteRef/explore.ts
          // REF_CARD): every unit of it this node shows is replaced by a removal under the same stamp, so a write it had seen is no head of the note afterwards
          const removeAll = (s: Store) => {
            let t = writeField(s, f(STAR), bare(c.stamp), { deleted: true });
            const prefix = childField(ch.label, ch.key, "");
            for (const name of fieldsOf(t, NOTES, r.row)) if (name.startsWith(prefix) && name !== f(STAR).field && effectiveUnit(t, { ...a, field: name })?.length) t = writeField(t, { ...a, field: name }, bare(c.stamp), { deleted: true });
            return t;
          };
          writes.push({ seq: c.stamp.seq, phase: 1, apply: removeAll, what: `remove ${ch.label}/${ch.key} on ${r.row}` });
          continue;
        }
        const star = f(STAR);
        writes.push({ seq: c.stamp.seq, phase: 1, apply: (s) => {
          // a creation over a row that shows as removed makes it again: its values have seen only what the removals had (store.ts writeRemade)
          if (effectiveUnit(s, star)?.[0]?.deleted) remade.set(`${star.field} ${stampKey(c.stamp)}`, s.get(addressKey(star))!);
          return unitWrite(s, star, star, c.stamp, c.value as Json);
        }, what: `make ${ch.label}/${ch.key} on ${r.row}` });
        chMade.add(stampKey(c.stamp));
        for (const [n, v] of ch.creation) writes.push({ seq: c.stamp.seq, phase: 1, apply: (s) => unitWrite(s, star, f(n), c.stamp, v), what: `make ${ch.label}/${ch.key} ${n}` });
      }
      for (const [n, cells] of ch.own) for (const c of cells.filter(mine)) {
        if (chMade.has(stampKey(c.stamp)) && ch.creation.has(n)) continue;
        const star = f(STAR), unit = f(n);
        writes.push({ seq: c.stamp.seq, phase: 1, apply: (s) => (c.deleted ? writeField(s, unit, bare(c.stamp), change(c)) : unitWrite(s, star, unit, c.stamp, c.value as Json)), what: `write ${ch.label}/${ch.key} ${n}` });
      }
    }
  }
  writes.sort((x, y) => x.seq - y.seq || x.phase - y.phase);
  const refused: string[] = [];
  let store = model;
  for (const w of writes) { const next = w.apply(store); if (next === store) refused.push(w.what); store = next; }
  return { store, refused };
}

/** The model's exchange: `to` merges what `from` holds, less the rows a bundle to the owner withholds. */
export function modelExchange(from: Store, to: Store, scope: Scope): Store {
  const sent = new Map([...from].filter(([k]) => { const [, row] = k.split(SEP) as [string, string]; return !outOfScope(scope, row); }));
  const m = mergeStore(to, sent);
  if (m.rejected.length) throw new Error(`the model refused part of an exchange: ${JSON.stringify(m.rejected.slice(0, 3))}`);
  return m.store;
}

/** Whether the database keeps a value for this field of a row of `table` where its row is not here (dbUnits.ts mayKeepValue): a key of a JSON column never does. */
function keepsValue(table: string, field: string): boolean {
  const child = childOf.get(field);
  const [label, unit] = child ? [child.label, child.unit] : [table, field];
  if (unit === STAR) return true;
  if (unit.includes(":") && jsonSourceOf(unit.slice(0, unit.indexOf(":")))) return false;
  return mayKeepValue(label, unit);
}
const conflictRules = (table: string, field: string) => ruleOfField(UNIT_SOURCES.some((s) => s.label === table) ? sourceOf(table).conflicts : undefined, field);

export type RowView = { life: number; star: string[]; fields: Record<string, string[]>; rescue: string[]; pending: string[] };
const valueText = (c: Cell): string => (c.deleted ? "removed" : c.valueless ? "no value" : canonical(c.value));
const cellText = (c: Cell, withSaw: boolean): string => `${stampKey(c.stamp)} gen ${cellGeneration(c)}${withSaw ? ` saw ${canonical(c.saw)}` : ""} ${valueText(c)}`;
/** What a node shows of one row (see the file header). */
export function viewOf(store: Store, table: string, row: string, scope: Scope): RowView {
  const life = rowLife(store, table, row);
  // every delete, and the creations of the generation the row is alive in: a database drops from `*` a creation that a delete of its generation had seen (a head
  // the delete's `saw` covers, unit.ts maximalHeads), the model keeps every life event; the life is the same either way
  const star = (store.get(addressKey({ table, row, field: STAR })) ?? []).filter((c) => c.deleted || (isAlive(life) && cellGeneration(c) === generationOf(life)))
    .map((c) => `${stampKey(c.stamp)} gen ${cellGeneration(c)} ${c.deleted ? "delete" : "creation"}`).sort();
  const fields: Record<string, string[]> = {};
  const shown = isAlive(life) ? rowOf(store, table, row, conflictRules).fields : new Map<string, Unit>();
  // a unit of a hanging row shows while that row is there: while the winner of its `*` is a creation (a removed row's units are no state of the note)
  // A row that hangs on two notes is filed under the first (the file header): the model cannot say what the second note's delete does to it (nor which of its
  // generations the row's writes are of), so it is compared only while that second note has never been deleted for good on this side (life 1)
  const second = (f: string) => { const c = childOf.get(f), n = c && scope.second.get(c.star); return !n || rowLife(store, NOTES, n) === 1; };
  const there = (f: string) => { const c = childOf.get(f); if (!c || c.unit === STAR) return true; const w = shown.get(c.star)?.[0]; return !!w && !w.deleted; };
  // the `saw` of a hanging row's units is left out (their stamps and values compared; the `saw` of its `*` is compared): the database keeps a row's units only
  // while the row is there, so a write of a unit made again after a removal saw nothing, where the model's unit still holds the removed row's writes and removals
  const byCreation = (f: string) => { const ch = childOf.get(f); return !!ch && ch.unit !== STAR; };
  // a removal of a hanging row's unit (written with the row's removal, applyLocalStep) is what its `*` says, never a value of the unit: it is no head here
  const asHead = (f: string, c: Cell) => !(c.deleted && childOf.has(f) && childOf.get(f)!.unit !== STAR);
  for (const [f, u] of [...shown].sort(([x], [y]) => (x < y ? -1 : 1))) {
    const heads = u.filter((c) => asHead(f, c));
    if (heads.length && there(f) && second(f)) fields[f] = heads.map((c) => cellText(c, !byCreation(f)));
  }
  const listed = (cells: readonly { field: string; cell: Cell }[]) => cells.filter((x) => !x.cell.deleted && second(x.field))
    .map((x) => `${x.field}: ${keepsValue(table, x.field) ? cellText(x.cell, false) : `${stampKey(x.cell.stamp)} gen ${cellGeneration(x.cell)}`}`).sort();
  return { life, star, fields, rescue: listed(rescue(store, table, row)), pending: listed(pending(store, table, row)) };
}

/** The first difference between what a node's database shows and what its model shows, row by row, named; null when they agree. */
/** What the comparisons of a history covered, summed over its checks: printed at its end, so a green run shows what it compared. */
export type Coverage = { checks: number; rows: number; madeAgain: number; dead: number; rescue: number; pending: number; hanging: number;
  /** Rows two nodes' models held alike whose stored rows were compared (`sameStoredFormWhereModelsAgree`). */
  sameRows: number };
export const noCoverage = (): Coverage => ({ checks: 0, rows: 0, madeAgain: 0, dead: 0, rescue: 0, pending: 0, hanging: 0, sameRows: 0 });

/** The rows of a model store, each with every unit filed under it (a note's own and those of the rows hanging on it: `child:<label>:<key>:<unit>`), as one text. */
function modelRows(store: Store): Map<string, { table: string; row: string; text: string; children: Set<string> }> {
  const units = new Map<string, { table: string; row: string; entries: [string, string][]; children: Set<string> }>();
  for (const [key, unit] of store) {
    const a = parseAddress(key);
    const k = `${a.table}${SEP}${a.row}`;
    const r = units.get(k) ?? units.set(k, { table: a.table, row: a.row, entries: [], children: new Set() }).get(k)!;
    r.entries.push([a.field, canonical(unit)]);
    // a child field names its row: `child:<label>:<key>:<unit>` (a label and a key hold no ':')
    const m = /^child:([^:]+):([^:]+):/.exec(a.field);
    if (m) r.children.add(`${m[1]}${SEP}${m[2]}`);
  }
  return new Map([...units].map(([k, r]) => [k, { table: r.table, row: r.row, text: canonical(r.entries.sort(([x], [y]) => (x < y ? -1 : x > y ? 1 : 0))), children: r.children }]));
}

/**
 * Lean's convergence (formal/lean `Onden.convergence`, `Onden.partial_convergence`: the same deliveries give the same state) at the storage layer: every row
 * two nodes' models hold alike — the same units, each with the same cells in the same order, and the second note of each row hanging on it alike too — is
 * stored in the same rows on both databases (its stamp rows
 * and heads under every label of it, and those of the rows hanging on it, with every column the unit store writes: helpers/canonicalStore.ts storedFormOf).
 * Throws nothing; says what differs.
 */
export async function sameStoredFormWhereModelsAgree(x: Peer, y: Peer, mx: Store, my: Store, scope: Scope): Promise<{ rows: number; problem: string | null }> {
  const [rx, ry] = [modelRows(mx), modelRows(my)];
  const rows = new Set<string>();
  let n = 0;
  for (const [k, r] of rx) {
    if (ry.get(k)?.text !== r.text) continue;
    // a row that hangs on two notes is filed under the first; the model holds nothing of the second note on it (the header), so whether the row is here (or
    // only its stamps, its second note deleted for good) is told by the second note's own row: it must be alike too
    const seconds = [...r.children].map((c) => { const [label, key] = c.split(SEP) as [string, string]; return scope.second.get(childField(label, key, STAR)); });
    if (seconds.some((note) => note !== undefined && rx.get(`${NOTES}${SEP}${note}`)?.text !== ry.get(`${NOTES}${SEP}${note}`)?.text)) continue;
    n++;
    for (const label of labelsOf(sourceOf(r.table))) rows.add(`${label}\u0000${r.row}`);
    for (const c of r.children) {
      const [label, key] = c.split(SEP) as [string, string];
      for (const l of labelsOf(sourceOf(label))) rows.add(`${l}\u0000${key}`);
    }
  }
  if (!n) return { rows: 0, problem: null };
  const [fx, fy] = [await storedFormOf(x, scope.out, rows), await storedFormOf(y, scope.out, rows)];
  const diff = storedFormDifferences(fx, fy);
  return { rows: n, problem: diff.length ? `${x.name} and ${y.name} hold ${n} rows alike in their models, but not in the same stored rows (the stored form is no function of the state):\n    ${diff.join("\n    ")}` : null };
}

export function firstDifference(db: Store, model: Store, scope: Scope, seen: Coverage = noCoverage()): string | null {
  const rows = new Map<string, { table: string; row: string }>();
  for (const s of [db, model]) for (const r of rowKeys(s)) if (!outOfScope(scope, r.row)) rows.set(`${r.table}${SEP}${r.row}`, r);
  seen.checks++;
  for (const { table, row } of [...rows.values()].sort((x, y) => (x.table + x.row < y.table + y.row ? -1 : 1))) {
    const d = viewOf(db, table, row, scope), m = viewOf(model, table, row, scope);
    seen.rows++;
    if (m.life > 2) seen.madeAgain++;
    if (m.life > 0 && !isAlive(m.life)) seen.dead++;
    seen.rescue += m.rescue.length;
    seen.pending += m.pending.length;
    seen.hanging += Object.keys(m.fields).filter((f) => childOf.has(f)).length;
    if (canonical(d) === canonical(m)) continue;
    const name = `${table}/${row}${scope.titles.has(row) ? ` ("${scope.titles.get(row)}")` : ""}`;
    if (d.life !== m.life) return `${name}: life ${d.life} in the database, ${m.life} in the model\n  * database: ${d.star.join("; ")}\n  * model:    ${m.star.join("; ")}`;
    if (canonical(d.star) !== canonical(m.star)) return `${name}: the * events differ\n  database: ${d.star.join("; ")}\n  model:    ${m.star.join("; ")}`;
    for (const f of [...new Set([...Object.keys(d.fields), ...Object.keys(m.fields)])].sort()) {
      if (canonical(d.fields[f] ?? []) !== canonical(m.fields[f] ?? [])) return `${name}, unit ${f}: the heads differ\n  database: ${(d.fields[f] ?? ["(none)"]).join("; ")}\n  model:    ${(m.fields[f] ?? ["(none)"]).join("; ")}`;
    }
    for (const what of ["rescue", "pending"] as const) {
      const only = (x: string[], y: string[]) => x.filter((v) => !y.includes(v));
      if (canonical(d[what]) !== canonical(m[what])) return `${name}: the ${what === "rescue" ? "rescue list" : "writes waiting for their generation"} differ\n  only in the database: ${only(d[what], m[what]).join("; ") || "(none)"}\n  only in the model:    ${only(m[what], d[what]).join("; ") || "(none)"}`;
    }
  }
  return null;
}

/** The last sequence number a node has used (its local writes take the next ones). */
export const lastSeqOf = (p: Peer): Promise<number> => onNode(p.node, async () => Number((await q<{ n: string }>(`SELECT (next_seq - 1)::text AS n FROM sync_clock WHERE workspace_id = $1`, [p.ws])).rows[0]?.n ?? 0));

/** Three database nodes and their three models, stepped together. */
export class Lockstep {
  readonly models = new Map<Peer, Store>();
  private readonly origins = new Map<Peer, string>();
  readonly log: string[] = [];
  readonly coverage = noCoverage();
  steps = 0;
  private constructor(readonly peers: readonly Peer[], readonly scope: Scope) {}

  static async start(peers: readonly Peer[]): Promise<Lockstep> {
    const l = new Lockstep(peers, await scopeOf(peers[0]!));
    for (const p of peers) { l.models.set(p, (await databaseStore(p, l.scope)).store); l.origins.set(p, await nodeIdOf(p)); }
    for (const p of peers) await l.check(p, "the start (each model is its node's database)");
    return l;
  }

  /** Compare `p`'s database with its model; throws naming the step, the node, what the step did and the first differing unit. Then the stored form: every row
   *  `p`'s model holds exactly as another node's model does is stored in the same rows on both (`sameStoredFormWhereModelsAgree`). */
  async check(p: Peer, what: string): Promise<void> {
    const db = await databaseStore(p, this.scope);
    const diff = firstDifference(db.store, this.models.get(p)!, this.scope, this.coverage);
    if (diff) throw new Error(`step ${this.steps}, node ${p.name}, after ${what}:\n${diff}\n\nthe steps so far:\n  ${this.log.join("\n  ")}`);
    for (const other of this.peers) if (other !== p) {
      const stored = await sameStoredFormWhereModelsAgree(p, other, this.models.get(p)!, this.models.get(other)!, this.scope);
      this.coverage.sameRows += stored.rows;
      if (stored.problem) throw new Error(`step ${this.steps}, nodes ${p.name} and ${other.name}, after ${what}:\n${stored.problem}\n\nthe steps so far:\n  ${this.log.join("\n  ")}`);
    }
  }

  /** One local step on `p`: `write` makes it on the database (the generator), and says what it did (a trace line) or null when it did nothing. */
  async local(p: Peer, write: () => Promise<string | null>): Promise<void> {
    const before = await lastSeqOf(p);
    const what = await write();
    if (!what) return;
    this.steps++;
    this.log.push(`${this.steps}. ${what}`);
    const db = await databaseStore(p, this.scope);
    const step = applyLocalStep(this.models.get(p)!, db.rows, this.origins.get(p)!, before, /\bpurge\b/.test(what) && !what.endsWith("refused"));
    this.models.set(p, step.store);
    if (step.refused.length) {
      throw new Error(`step ${this.steps}, node ${p.name}, after ${what}:\nthe model does not take this write of the database: ${step.refused.join("; ")}\n\nthe steps so far:\n  ${this.log.join("\n  ")}`);
    }
    await this.check(p, what);
  }

  /** `from` sends to `to`, on the databases (stampedBundleWorld.ts exchange) and on the models. */
  async exchange(from: Peer, to: Peer): Promise<Awaited<ReturnType<typeof exchange>>> {
    this.steps++;
    const what = `${from.name} → ${to.name}`;
    this.log.push(`${this.steps}. ${what}`);
    const report = await exchange(from, to);
    this.models.set(to, modelExchange(this.models.get(from)!, this.models.get(to)!, this.scope));
    await this.check(to, `the exchange ${what}`);
    return report;
  }
}
