// Note "a" step by step on a StampedWorld, for the fixed cases of the store's generations (stampedLife.test.ts) and their negative controls
// (stampedExhaustivePlanted.test.ts, which runs the same cases with the core broken on purpose and must see them differ). Pure memory; no database.
import { expect } from "vitest";
import { StampedWorld, type SimNode } from "./world.js";
import { BASE_BODY, NOTE } from "./domain.js";
import { FIXED } from "./exhaustive.js";
import { checkAgainstOracle, checkCausality, checkConvergence, checkNoLoss } from "./runner.js";
import { checkAcrossDeletes } from "../stampedPlanted/checks.js";
import { type Store, createRow, deleteRow, effectiveUnit, mergeStore, rescue, storeText, writeField } from "../../../spine/stampedMerge/store.js";
import { type Unit, stampKey } from "../../../spine/stampedMerge/unit.js";

export const A = { table: NOTE, row: "a" };

/** A world of `nodes` nodes and a few words for what a person does to note "a" on one of them; `send` delivers the messages not delivered yet from one node to another. */
export function scene(nodes: number) {
  const w = new StampedWorld(nodes, FIXED, { drop: 0, duplicate: 0 });
  const delivered = new Set<number>();
  const at = (i: number): SimNode => w.nodes[i]!;
  const dot = () => stampKey(w.writes[w.writes.length - 1]!.cell.stamp);
  return {
    w, at,
    make: (i: number) => { w.local(at(i), "note.derived", (st, sp) => createRow(st, A, sp, { title: "固定a", body: BASE_BODY, parent: null })); return dot(); },
    title: (i: number, value = `標題${w.writes.length}`) => { w.local(at(i), "note.title", (st, sp) => writeField(st, { ...A, field: "title" }, sp, { value })); return dot(); },
    slug: (i: number, value = `s${w.writes.length}`) => { w.local(at(i), "note.slug", (st, sp) => writeField(st, { ...A, field: "slug" }, sp, { value })); return dot(); },
    body: (i: number, value: string) => { w.local(at(i), "note.body", (st, sp) => writeField(st, { ...A, field: "body" }, sp, { value })); return dot(); },
    /** A rename: the title and the slug in one write (one stamp). */
    rename: (i: number, title: string, slug: string) => {
      w.local(at(i), "note.rename", (st, sp) => writeField(writeField(st, { ...A, field: "title" }, sp, { value: title }), { ...A, field: "slug" }, sp, { value: slug }));
      return dot();
    },
    purge: (i: number) => { w.local(at(i), "note.purge", (st, sp) => deleteRow(st, A, sp)); return dot(); },
    /** Deliver every message from `from` to `to` not delivered yet, oldest first (`only`: just the messages of these local changes, by their dots). */
    send: (from: number, to: number, only?: readonly string[]) => {
      w.sent.forEach((m, k) => {
        if (delivered.has(k) || m.from !== `n${from}` || m.to !== `n${to}`) return;
        if (only && !m.items.some(([, u]) => u.some((c) => only.includes(stampKey(c.stamp))))) return;
        delivered.add(k);
        w.ingest(at(to), m.items);
      });
    },
  };
}

/** The local changes of a world, each once (a change is sent to every other node in one message each, with the same items). */
const changesOf = (w: StampedWorld) => [...new Set(w.sent.filter((m) => m.to !== "*").map((m) => m.items))];
function* permutations<T>(xs: readonly T[]): Generator<T[]> {
  if (xs.length <= 1) { yield [...xs]; return; }
  for (let i = 0; i < xs.length; i++) for (const rest of permutations([...xs.slice(0, i), ...xs.slice(i + 1)])) yield [xs[i]!, ...rest];
}
/**
 * Settle the world, run the simulator's checks (convergence and no merge write-back, the generational oracle, no input lost, causality, ended writes held
 * nowhere), and replay its local changes into a fresh node in EVERY order: each gives the store the settled nodes hold. Returns that store.
 */
export function settledInEveryOrder(w: StampedWorld): Store {
  const changes = changesOf(w);
  w.settle();
  expect([...checkConvergence(w), ...checkAgainstOracle(w), ...checkNoLoss(w), ...checkCausality(w), ...checkAcrossDeletes(w)]).toEqual([]);
  const want = storeText(w.nodes[0]!.store);
  let orders = 0;
  for (const order of permutations(changes)) {
    const probe = new StampedWorld(1, FIXED, { drop: 0, duplicate: 0, maxSkewMs: Number.MAX_SAFE_INTEGER });
    for (const items of order) probe.ingest(probe.nodes[0]!, items);
    expect(storeText(probe.nodes[0]!.store), `order ${orders}`).toBe(want);
    expect(probe.mergeWriteBacks).toEqual([]);
    orders++;
  }
  expect(orders).toBeGreaterThan(1);
  return w.nodes[0]!.store;
}
export const heads = (s: Store, field: string) => (effectiveUnit(s, { ...A, field }) ?? []).map((c) => stampKey(c.stamp));
export const rescued = (s: Store) => rescue(s, A.table, A.row).map((x) => `${stampKey(x.cell.stamp)}@${x.field}`).sort();
/** Every cell of note "a" the store holds anywhere (heads, rescue, pending, or its own units). */
export const heldAnywhere = (s: Store, d: string) => [...s].some(([k, u]) => k.startsWith(`${NOTE}\u0001a\u0001`) && (u as Unit).some((c) => stampKey(c.stamp) === d));

/** Every result of merging these stores in every order and every grouping. */
export function everyGrouping(stores: readonly Store[]): Set<string> {
  const memo = new Map<string, Set<string>>();
  const go = (idx: number[]): Map<string, Store> => {
    if (idx.length === 1) return new Map([[storeText(stores[idx[0]!]!), stores[idx[0]!]!]]);
    const out = new Map<string, Store>();
    // every split of the set into two non-empty parts, both ways round
    for (let mask = 1; mask < (1 << idx.length) - 1; mask++) {
      const l = idx.filter((_, i) => mask & (1 << i)), r = idx.filter((_, i) => !(mask & (1 << i)));
      for (const x of go(l).values()) for (const y of go(r).values()) { const m = mergeStore(x, y).store; out.set(storeText(m), m); }
    }
    return out;
  };
  const all = go(stores.map((_, i) => i));
  memo.set("all", new Set(all.keys()));
  return memo.get("all")!;
}

/**
 * §6.6, first case (PR #2335): 甲 makes the note, 乙 and 丙 get it; 乙 changes the title (b), 丙 gets b and changes it again (c); 甲 deletes it for good having seen
 * neither; 乙 and 丙 get the delete (b, c rescued); 丙 sets c aside. The four stores (乙, 丙 before and after, 甲) merged in every order and grouping.
 */
export function rescueCaseOne() {
  const s = scene(3); // 甲 n0, 乙 n1, 丙 n2
  s.make(0); s.send(0, 1); s.send(0, 2);
  const b = s.title(1, "b"); s.send(1, 2, [b]); const c = s.title(2, "c");
  s.purge(0);
  s.send(0, 1); s.send(0, 2);
  const yi4 = s.at(1).store, bing4 = s.at(2).store;
  s.w.settleRescue(s.at(2), A, rescue(bing4, A.table, A.row));
  const bing5 = s.at(2).store, jia = s.at(0).store;
  return { b, c, yi4, bing4, bing5, results: everyGrouping([yi4, bing4, bing5, jia]), end: mergeStore(mergeStore(mergeStore(yi4, bing4).store, bing5).store, jia).store };
}
/**
 * §6.6, second case: a rename b by 乙 writes the title and the slug in one write; 丙 gets it and changes only the title (c); 甲 deletes for good having seen
 * neither; 丙 sets aside the title c only. The stores merged in every order and grouping, and the world settled.
 */
export function rescueCaseTwo() {
  const s = scene(3);
  s.make(0); s.send(0, 1); s.send(0, 2);
  const b = s.rename(1, "b", "b-slug"); s.send(1, 2, [b]); const c = s.title(2, "c");
  s.purge(0);
  s.send(0, 1); s.send(0, 2);
  const bing = s.at(2).store;
  s.w.settleRescue(s.at(2), A, rescue(bing, A.table, A.row).filter((x) => x.field === "title"));
  const after = s.at(2).store;
  const results = everyGrouping([s.at(1).store, bing, after, s.at(0).store]);
  s.w.settle();
  return { b, c, bing, after, results, w: s.w };
}
/**
 * §6.6, fourth case (messages out of causal order): n0 makes the note, sets the title (a), renames it (b: the title and the slug in one write, the title b replacing
 * a) and sets the slug again (c, which had seen b's slug). n1 gets only the creation and the slug c, and deletes for good. n0 gets the delete. What n1 held of the
 * title is the creation only: the title b is rescued on n0 (a with it, replaced by b), though b's other cell, the slug, was held and ended.
 */
export function rescueCaseFour() {
  const s = scene(2);
  const made = s.make(0); s.title(0, "a"); const b = s.rename(0, "b", "b-slug"); const c = s.slug(0, "c");
  s.send(0, 1, [made, c]);
  const d = s.purge(1);
  s.send(1, 0);
  return { s, b, c, d, n0: s.at(0).store };
}
/**
 * §6.6, fifth case, the half a view shows (out of causal order; compaction is a later batch): n0 makes the note and sets the title y; n1 gets only the creation
 * and deletes for good; n0 gets the delete and sets y aside; n2 gets n0's three changes and not yet the delete. On n2 the generation is still alive, so the
 * set-aside ends nothing there yet: the title shows y. After the delete arrives the row is dead and the rescue list empty.
 */
export function rescueCaseFive() {
  const s = scene(3);
  const made = s.make(0); const y = s.title(0, "y");
  s.send(0, 1, [made]);
  const d = s.purge(1);
  s.send(1, 0);
  s.w.settleRescue(s.at(0), A, rescue(s.at(0).store, A.table, A.row));
  s.send(0, 2);
  const before = s.at(2).store;
  s.send(1, 2);
  return { s, y, d, before, after: s.at(2).store };
}
