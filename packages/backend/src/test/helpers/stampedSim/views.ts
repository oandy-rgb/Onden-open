// The entry point for comparing the store (spine/stampedMerge/store.ts) with another model of docs/architecture/proposals/permanent-delete-redesign-2026-12-03.md
// §2.11 (the reference model of batch 1, and later the Lean model's executable): a list of actions on a few nodes in, each node's views of every row out, as
// plain data that names writes by their dots (`n<i>:<seq>`, the node's i and its own count of local changes from 1), never by values or clocks.
//
//   const views = viewsAfter(2, [
//     { node: 0, create: { title: "t" } }, { node: 0, write: { field: "title", value: "u" } }, { node: 0, purge: true },
//     { deliver: { from: 0, to: 1 } }, { node: 1, create: { title: "again" } }, { deliver: { from: 1, to: 0 } },
//   ]);
//   views[0]!.rows.a  // { life: 3, exists: true, gen: 2, heads: { title: ["n1:1"] }, rescue: [], pending: [] }
//
// Every action is on note "a" unless `row` says another. A local change the node's state does not allow (writing a row that is not alive there, making one that
// is, setting aside a write that is not in its rescue list) is skipped and does not use up a number. `write` with a list writes every field in it under one
// number (a rename). `deliver` hands over, oldest first, every message from one node to the other not handed over yet; `deliverStep` hands over the elements
// one local change wrote (`n<from>:<step>`), in any order, again if asked, and with `only` just those of these units (`<field>`, or `<row>/<field>` for
// another row; `*` is the row's life events, `*dismissed` its set-asides): out of causal order and in part. `settle: true` brings every node to hold everything.
// A creation's fields travel inside its `*` element here (store.ts keeps them in the creation): they cannot be handed over apart from it. Pure memory.
//
// Mapping to the reference model (PR #2381 `runScenario`), for whoever wires the differential test:
//   - dots: `n0:3` here, `n0#3` there;
//   - a local change whose precondition fails: skipped here and no number used; there it throws `PreconditionError` (the test should skip the action on both);
//   - "存成新筆記" (`recover`): one number here (the copy's creation and the set-aside are one transaction, `parts` counted over both); two numbers there;
//   - what a node has received: here the world's messages (`deliverStep` chooses elements); there `received`, which is what `acked` is to be compared with.
import { StampedWorld } from "./world.js";
import { FIXED } from "./exhaustive.js";
import { type Store, createRow, deleteRow, effectiveUnit, fieldsOf, parseAddress, pending, rescue, rowKeys, rowOf, writeField } from "../../../spine/stampedMerge/store.js";
import { type Json, type Unit, stampKey } from "../../../spine/stampedMerge/unit.js";

const TABLE = "note";
export type ViewAction =
  | { node: number; row?: string; create: Record<string, Json> }
  | { node: number; row?: string; write: FieldWrite | readonly FieldWrite[] }
  | { node: number; row?: string; purge: true }
  /** "不要了" on these cells of the rescue list (`<dot>@<field>`) */
  | { node: number; row?: string; dismiss: string[] }
  /** "存成新筆記": these cells of the rescue list into the new row `to` */
  | { node: number; row?: string; recover: string[]; to: string }
  | { deliver: { from: number; to: number } }
  /** the elements node `from`'s local change number `step` wrote, to node `to` (any order, repeats allowed); `only`: just those of these units */
  | { deliverStep: { from: number; to: number; step: number; only?: string[] } }
  | { settle: true };

type FieldWrite = { field: string; value: Json } | { field: string; removed: true };

/** One row as a node shows it (§2.11 views): its life, whether it exists, its generation, the heads of each field, the rescue list and the pending writes. */
export type RowViews = { life: number; exists: boolean; gen: number; heads: Record<string, string[]>; rescue: string[]; pending: string[] };
export type NodeViews = { node: number; rows: Record<string, RowViews> };

/** The views of one row in one store. Heads are listed winner first (store.ts `effectiveUnit`); the rescue and pending lists as `<dot>@<field>`, sorted. */
export function rowViews(store: Store, row: string): RowViews {
  const v = rowOf(store, TABLE, row), heads: Record<string, string[]> = {};
  for (const f of fieldsOf(store, TABLE, row)) { const u = effectiveUnit(store, { table: TABLE, row, field: f }); if (u) heads[f] = u.map((c) => stampKey(c.stamp)); }
  const cells = (xs: { field: string; cell: { stamp: { origin: string; seq: number } } }[]) => xs.map((x) => `${stampKey(x.cell.stamp)}@${x.field}`).sort();
  return { life: v.life, exists: v.exists, gen: Math.ceil(v.life / 2), heads, rescue: cells(rescue(store, TABLE, row)), pending: cells(pending(store, TABLE, row)) };
}

/** Run `actions` on `nodes` fresh nodes and return every node's views of every row it holds (see the file header). */
export function viewsAfter(nodes: number, actions: readonly ViewAction[]): NodeViews[] {
  const w = new StampedWorld(nodes, FIXED, { drop: 0, duplicate: 0 });
  const handed = new Set<number>();
  for (const x of actions) {
    if ("settle" in x) { w.sent.forEach((_, k) => handed.add(k)); w.settle(); continue; }
    if ("deliverStep" in x) {
      const { from, to, step, only } = x.deliverStep, dot = `n${from}:${step}`;
      const msg = w.sent.find((m) => m.from === `n${from}` && m.to === `n${to}` && m.items.some(([, u]) => u.some((c) => stampKey(c.stamp) === dot)));
      const picked = (key: string) => { const p = parseAddress(key); return !only || only.includes(p.field) || only.includes(`${p.row}/${p.field}`); };
      const items = (msg?.items ?? []).filter(([key]) => picked(key)).map(([key, u]) => [key, u.filter((c) => stampKey(c.stamp) === dot)] as [string, Unit]).filter(([, u]) => u.length);
      if (items.length) w.ingest(w.nodes[to]!, items);
      continue;
    }
    if ("deliver" in x) {
      w.sent.forEach((m, k) => { if (!handed.has(k) && m.from === `n${x.deliver.from}` && m.to === `n${x.deliver.to}`) { handed.add(k); w.ingest(w.nodes[x.deliver.to]!, m.items); } });
      continue;
    }
    const n = w.nodes[x.node]!, a = { table: TABLE, row: x.row ?? "a" };
    const chosen = (names: string[]) => rescue(n.store, a.table, a.row).filter((c) => names.includes(`${stampKey(c.cell.stamp)}@${c.field}`));
    if ("create" in x) w.local(n, "create", (st, sp) => createRow(st, a, sp, x.create));
    else if ("write" in x) {
      const writes: readonly FieldWrite[] = "field" in x.write ? [x.write] : x.write;
      w.local(n, "write", (st, sp) => writes.reduce((acc, f) => writeField(acc, { ...a, field: f.field }, sp, "removed" in f ? { deleted: true } : { value: f.value }), st));
    }
    else if ("purge" in x) w.local(n, "purge", (st, sp) => deleteRow(st, a, sp));
    else if ("dismiss" in x) w.settleRescue(n, a, chosen(x.dismiss));
    else w.settleRescue(n, a, chosen(x.recover), { table: TABLE, row: x.to });
  }
  return w.nodes.map((n, i) => ({ node: i, rows: Object.fromEntries(rowKeys(n.store, TABLE).map(({ row }) => [row, rowViews(n.store, row)])) }));
}
