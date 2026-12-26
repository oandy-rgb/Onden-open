// The rescue list of the notes deleted for good, as this database holds it, and a person's 「不要了」 on one of them (permanent-delete redesign §2.5 option 1,
// §2.11 `dismiss`; §7 batch 4, 「救回接上產品（後半）」). A note gone for good keeps, on its stamps, the writes its delete had not held (its rescue: dbRescue.ts
// rescueOfRow, the core's `rescue`), and so do the rows that hung on it (a tag applied to it, a value: dbRows.ts keepWhatHangsOn), each a stamp of its own table.
// A set-aside is one event on the NOTE's `*dismissed` unit (store.ts DISMISSED; data shape 23): its items name the note's fields, and the rows that hung on it as
// `child:<table>:<row>:<field>` (store.ts isChildField), so the record stays with the note even when nothing of a hanging row is left. Every node that holds the
// event ends the same writes (life.ts isEnded; for a hanging row rows.ts nowOf), and the local clean-up stores only what nothing ended (§2.8).
//
// Contract:
//   rescuesOfDeadNotes(workspaceId, notes?) → NoteRescue[]   reads only; the notes of which this node holds a generation deleted for good (dbRows.ts deadNotesHere:
//                                                             gone, or made again under the same id, as a day note opened again) that have a rescue, or only
//                                                             `notes`. Order: the latest delete first.
//   setAsideRescue(actor, workspaceId, note, only) → number  inside a write's transaction (mutate): sets writes of the note's rescue aside in one event with this
//                                                             transaction's stamp, and clears what it ended here. Without `only`: every write, its hanging
//                                                             rows' included; with it: the note's own writes (title, text…) it says yes to, and nothing else
//                                                             (the core's `dismiss` of exactly those cells: putRescueBack). 0: nothing chosen is in the rescue
//                                                             (nothing is written).
// Example: const [r] = await rescuesOfDeadNotes(ws, [id]); await setAsideRescue(actor, ws, id, null);   // only null: every write of it

import type { ActorCtx } from "../../types.js";
import { requirePerson } from "../authority.js";
import { snapshotRows } from "../snapshotSql.js";
import { rescueOfRow } from "./dbRescue.js";
import { childFieldPrefix, deadNotesHere, keepWhatHangsOnOwnPurge, keepWhatHangsOnRemadeNote, loadLocal, readWhatHangsOnOwnPurge, storeOwnSetAside } from "./dbRows.js";
import { sourceOf } from "./dbUnits.js";
import { dismissItemsOf, dismissMeta, lifeEventsAfter } from "./life.js";
import { DISMISSED, STAR, isChildField, type FieldCell } from "./store.js";
import { type Cell, type Stamp, type Unit } from "./unit.js";

const NOTES = "content_nodes";

/** What a row that hung on a note keeps of its rescue: its table, its key, and its writes (`*` is its being there). */
type HangingRescue = { table: string; row: string; writes: FieldCell[] };
/** A note deleted for good and its rescue: the writes of the note (title, body…) and of the rows that hung on it. `space`: the space it was in (its delete's
 *  `meta.space`), null when the delete does not say. `deletedWall`: the wall clock of its delete, ms. A note made again under its id (its row is here, in
 *  a later generation) is listed too: the rescue is of the generation that died. */
export type NoteRescue = { note: string; space: string | null; deletedWall: number; writes: FieldCell[]; hanging: HangingRescue[] };

/** The rows that hang on one of `notes`, as units of their note (store.ts isChildField: `child:<table>:<row>:<unit>`, dbRows.ts childFieldPrefix), by note, and
 *  which row each prefix names: the rows held only as stamps, and the rows that are here (of a note made again: under the same key, a tag applied again, their
 *  heads keep the dead generation's writes beside this generation's; the core's `rescue` takes only the dead one's). */
async function hangingUnits(workspaceId: string, notes: readonly string[]): Promise<Map<string, { units: Map<string, Unit>; rows: Map<string, { table: string; row: string }> }>> {
  const out = new Map<string, { units: Map<string, Unit>; rows: Map<string, { table: string; row: string }> }>();
  for (const { src, rows, local } of await readWhatHangsOnOwnPurge(workspaceId, notes)) {
    for (const [row, l] of local) {
      if (!l.state) continue;
      const note = rows.get(row)!, prefix = childFieldPrefix(src.label, row);
      const of = out.get(note) ?? out.set(note, { units: new Map(), rows: new Map() }).get(note)!;
      of.rows.set(prefix, { table: src.label, row });
      of.units.set(`${prefix}${STAR}`, l.state.star ?? []);
      for (const [f, cells] of l.state.own) if (f !== DISMISSED) of.units.set(`${prefix}${f}`, cells);
    }
  }
  return out;
}

export async function rescuesOfDeadNotes(workspaceId: string, notes?: readonly string[]): Promise<NoteRescue[]> {
  const dead = await deadNotesHere(workspaceId, notes);
  if (!dead.length) return [];
  const local = await loadLocal(workspaceId, sourceOf(NOTES), dead.map((d) => d.id));
  const hanging = await hangingUnits(workspaceId, dead.map((d) => d.id));
  const out: NoteRescue[] = [];
  for (const d of dead) {
    const state = local.get(d.id)?.state;
    const h = hanging.get(d.id);
    // the note's writes and the units of the rows that hung on it judged by one rule, the core's (store.ts rescue): a hanging row's stamps can hold a write its
    // note's delete ended (its `*`, kept while a later write of another unit is not ended: rows.ts mergeRow), which is no rescue
    const all = state ? rescueOfRow(NOTES, d.id, state.star ?? [], new Map([...state.own, ...(h?.units ?? [])])) : [];
    const writes = all.filter((x) => !isChildField(x.field));
    const rows = new Map<string, HangingRescue>();
    for (const x of all) {
      if (!isChildField(x.field)) continue;
      const [prefix, r] = [...(h?.rows ?? [])].find(([p]) => x.field.startsWith(p))!;
      (rows.get(prefix) ?? rows.set(prefix, { ...r, writes: [] }).get(prefix)!).writes.push({ field: x.field.slice(prefix.length), cell: x.cell });
    }
    if (writes.length || rows.size) out.push({ note: d.id, space: d.space, deletedWall: d.wall, writes, hanging: [...rows.values()] });
  }
  return out;
}

export async function setAsideRescue(actor: ActorCtx, workspaceId: string, note: string, only: ((x: FieldCell) => boolean) | null): Promise<number> {
  // what it sets aside nothing brings back: a person's act, never a temporary session's (its caller's authority is irreversible too)
  requirePerson(actor, "set aside another device's later changes");
  const [r] = await rescuesOfDeadNotes(workspaceId, [note]);
  const chosen: FieldCell[] = !r ? [] : only ? r.writes.filter(only)
    : [...r.writes, ...r.hanging.flatMap((h) => h.writes.map((w) => ({ field: `${childFieldPrefix(h.table, h.row)}${w.field}`, cell: w.cell })))];
  if (!chosen.length) return 0;
  const loaded = (await loadLocal(workspaceId, sourceOf(NOTES), [note])).get(note)!;
  const state = loaded.state!;
  // the rows that hung on a dead note as they are now, read before anything is written (the clean-up below merges them again by the new set-aside). An event
  // that names none of them (`only`) changes none, and they are left as they are.
  const before = only || loaded.exists ? [] : await readWhatHangsOnOwnPurge(workspaceId, [note]);
  const items = dismissItemsOf(chosen);
  const stamp = (await snapshotRows<{ s: { origin: string; seq: number | string; wall: number | string; counter: number; author: string | null; device: string | null } }>(
    `SELECT sync_stamp_current($1::uuid) AS s`, [workspaceId])).rows[0]!.s;
  const own: Stamp = { origin: stamp.origin, seq: Number(stamp.seq), wall: Number(stamp.wall), counter: stamp.counter, author: stamp.author, device: stamp.device };
  const event: Cell = { stamp: own, saw: {}, deleted: false, value: null, gen: Math.max(...items.map((d) => d.gen)), meta: dismissMeta(items, lifeEventsAfter(state.star, items)) };
  // the note: merged with itself and the event, stored as a node that takes it stores it (what it ends is cleared here too, §2.8)
  await storeOwnSetAside(workspaceId, note, event);
  // and the rows that hung on it, by the same merge a node that takes this set-aside runs (rows.ts nowOf reads the note's set-asides); on a note made again,
  // the merge that node runs for a note alive there
  if (!only && loaded.exists) await keepWhatHangsOnRemadeNote(workspaceId, note);
  else await keepWhatHangsOnOwnPurge(workspaceId, before);
  return chosen.length;
}
