// The algebra the merge claims (spine/stampedMerge/README.md: commutative, associative, idempotent), tested directly on random histories rather than case by case (review of PR #1758, note-cf D).
// A history: several nodes write one unit, some after merging another node's state (their `saw` covers it), some without ever hearing (concurrent), one with a genesis value, one with a clock far ahead.
// For the set of writes it produced: (a) EVERY order of merging them in (all permutations; 6 writes → 720) gives the same unit, element for element, and the same conflicts; (b) merging any write twice changes nothing;
// (c) merging two groups separately and then the two results gives the same as merging all (associativity). The row level (rows.ts) gets the same: every order of three nodes' states, a state merged with itself, and
// the grouping, compared by what the row shows and by what is stored of it. No database.
import { describe, expect, it } from "vitest";
import { type Cell, type Stamp, type Unit, canonical, conflictsOf, mergeUnit, writeUnit, GENESIS_STAMP_ORIGIN } from "../spine/stampedMerge/unit.js";
import { type Store, createRow, deleteRow, effectiveUnit, fieldsOf, mergeStore, rowOf, storeText, writeField, STAR, addressKey } from "../spine/stampedMerge/store.js";
import { mergeRow, type RowState } from "../spine/stampedMerge/rows.js";
import { makeRng } from "./helpers/distSim/rng.js";
import { PROPS_SEED } from "./helpers/propsConfig.js";

const T0 = 1_700_000_000_000;
const st = (origin: string, seq: number, wall: number): Stamp => ({ origin, seq, wall, counter: 0, author: origin, device: null });
const fold = (cells: readonly Cell[]): Unit | undefined => cells.reduce<Unit | undefined>((acc, c) => (acc ? mergeUnit(acc, [c]).unit : [c]), undefined);
const text = (u: Unit | undefined) => (u ? canonical(u) : "none");
const permutations = <T,>(xs: T[]): T[][] => (xs.length <= 1 ? [xs] : xs.flatMap((x, i) => permutations([...xs.slice(0, i), ...xs.slice(i + 1)]).map((p) => [x, ...p])));

/** The writes of a random history of `nodes` nodes over one unit. */
function history(seed: number): Cell[] {
  const rng = makeRng(seed);
  const local = new Map<string, Unit | undefined>();
  const seq = new Map<string, number>();
  const all: Cell[] = [];
  const nodes = ["a", "b", "c"];
  if (rng.chance(0.4)) for (const n of nodes) local.set(n, [{ stamp: { origin: GENESIS_STAMP_ORIGIN, seq: 0, wall: 0, counter: 0, author: null, device: null }, saw: {}, deleted: false, value: rng.chance(0.3) ? "other genesis" : "genesis" }]);
  let clock = T0;
  for (let i = 0; i < 6; i++) {
    const n = rng.pick(nodes);
    if (rng.chance(0.4)) { // hears from another node first
      const other = rng.pick(nodes.filter((x) => x !== n));
      const theirs = local.get(other);
      if (theirs) local.set(n, local.get(n) ? mergeUnit(local.get(n)!, theirs).unit : theirs);
    }
    const s = seq.get(n) ?? 0; seq.set(n, s + 1);
    clock += 1 + rng.int(4);
    const ahead = n === "c" && rng.chance(0.3) ? 30 * 60_000 : 0; // a clock far ahead
    const unit = writeUnit(local.get(n), st(n, s + 1, clock + ahead), rng.chance(0.15) ? { deleted: true } : { value: `${n}${i}` });
    local.set(n, unit);
    all.push(unit[0]!);
  }
  return all;
}

describe("the unit merge: commutative, associative, idempotent (direct)", () => {
  it("every order, a repeat, and any grouping give the same unit and the same conflicts", () => {
    for (let seed = PROPS_SEED; seed < PROPS_SEED + 25; seed++) {
      const cells = history(seed);
      const reference = fold(cells);
      for (const order of permutations(cells.slice(0, 6))) {
        const u = fold(order);
        expect(text(u), `seed ${seed}: an order`).toBe(text(reference));
        expect(canonical(conflictsOf(u!)), `seed ${seed}: conflicts`).toBe(canonical(conflictsOf(reference!)));
      }
      for (const c of cells) expect(text(fold([...cells, c, c])), `seed ${seed}: a write twice`).toBe(text(reference));
      for (let cut = 1; cut < cells.length; cut++) {
        const left = fold(cells.slice(0, cut))!, right = fold(cells.slice(cut))!;
        expect(text(mergeUnit(left, right).unit), `seed ${seed}: grouping at ${cut}`).toBe(text(reference));
        expect(text(mergeUnit(right, left).unit), `seed ${seed}: grouping at ${cut}, swapped`).toBe(text(reference));
      }
    }
  });
});

describe("the row merge (rows.ts): the same on every order, with itself, and grouped", () => {
  const row = { table: "note", row: "n" };
  const stateOf = (store: Store): RowState => {
    const star = store.get(addressKey({ ...row, field: STAR }));
    const own = new Map<string, Unit>(), creation = new Map<string, string | null>();
    for (const f of fieldsOf(store, row.table, row.row)) {
      const unit = store.get(addressKey({ ...row, field: f }));
      if (unit) { const eff = effectiveUnit(store, { ...row, field: f })!; const stars = new Set((star ?? []).map((c) => `${c.stamp.origin}:${c.stamp.seq}`)); own.set(f, [...unit, ...eff.filter((c) => Object.keys(c.saw).length === 0 && stars.has(`${c.stamp.origin}:${c.stamp.seq}`) && canonical(c.value) !== canonical(eff[0]!.value) && !unit.some((u) => u.stamp.origin === c.stamp.origin && u.stamp.seq === c.stamp.seq))]); }
      else { const d = effectiveUnit(store, { ...row, field: f }); if (d) creation.set(f, d[0]!.value as string); }
    }
    return { star: star?.map((c): Cell => ({ ...c, value: c.deleted ? null : {} })), own, creation };
  };
  const shown = (r: ReturnType<typeof mergeRow>): string => ("rejected" in r ? `rejected ${r.rejected}` : `${r.exists}|${canonical(r.star)}|${[...r.fields].sort(([x], [y]) => (x < y ? -1 : 1)).map(([f, u]) => `${f}=${canonical(u)}`).join(";")}`);

  /** `purges`: the nodes may also delete the row for good and make it again. Both halves take such histories: the database form (rows.ts) keeps generations
   *  since batch 3 of the permanent-delete redesign (migration 262), as the store does. */
  function states(seed: number, purges: boolean): Store[] {
    const rng = makeRng(seed);
    const base = createRow(new Map(), row, st("s", 1, T0), { title: "t", body: "b" });
    const out: Store[] = [];
    for (const who of ["a", "b", "c"]) {
      let s = base, seq = 0, clock = T0 + 10;
      for (let i = 0; i < 3; i++) {
        seq++; clock += 1 + rng.int(5);
        const op = rng.int(10), stamp = st(who, seq, clock);
        const exists = rowOf(s, "note", "n").exists;
        s = !exists ? (op < 5 ? createRow(s, row, stamp, { title: `${who}new`, body: "x" }) : s)
          : op < 4 ? writeField(s, { ...row, field: "title" }, stamp, { value: `${who}${i}` })
          : op < 7 || !purges ? writeField(s, { ...row, field: "body" }, stamp, { value: `${who}b${i}` })
          : op < 9 ? deleteRow(s, row, stamp) : s;
      }
      out.push(s);
    }
    return out;
  }

  it("any order of two states, a state with itself, and the store the same writes make", () => {
    for (let seed = PROPS_SEED; seed < PROPS_SEED + 60; seed++) {
      const [a, b, c] = states(seed, true).map(stateOf) as [RowState, RowState, RowState];
      for (const [x, y] of [[a, b], [a, c], [b, c]] as const) expect(shown(mergeRow(x, y)), `seed ${seed}: commutative`).toBe(shown(mergeRow(y, x)));
      for (const x of [a, b, c]) expect(shown(mergeRow(x, x)), `seed ${seed}: idempotent`).toBe(shown(mergeRow(undefined, x)));
      // the merge of all three, in the store (where grouping is checked by storeText, bit for bit) in every order and grouping
      const [sa, sb, sc] = states(seed, true) as [Store, Store, Store];
      const all = [sa, sb, sc];
      const reference = storeText(mergeStore(mergeStore(sa, sb).store, sc).store);
      for (const order of permutations(all)) expect(storeText(order.reduce((acc, s) => mergeStore(acc, s).store)), `seed ${seed}: an order of three`).toBe(reference);
      expect(storeText(mergeStore(sa, mergeStore(sb, sc).store).store), `seed ${seed}: grouping`).toBe(reference);
    }
  });
});

describe("a note's place (parent and order key, rules/place.ts) and a JSON column's keys: the same on every order, and never a parent of one write with a key of another", () => {
  const row = { table: "note", row: "n" };
  const KEY = "note.schema:key:"; // a JSON column's key as the row state names it (dbUnits.ts unitName)
  /** Three nodes start from one creation and each makes three writes: a move (parent and order key in ONE write, as migration 209 has every move do), a reorder (the key alone), or a key of a JSON column set or removed. */
  function states(seed: number): Store[] {
    const rng = makeRng(seed);
    const base = createRow(new Map(), row, st("s", 1, T0), { parent: "p0", sort: "a0" });
    const out: Store[] = [];
    for (const who of ["a", "b", "c"]) {
      let s = base, clock = T0 + 10;
      for (let seq = 1; seq <= 3; seq++) {
        clock += 1 + rng.int(5);
        const stamp = st(who, seq, clock), op = rng.int(10);
        if (op < 4) { s = writeField(s, { ...row, field: "parent" }, stamp, { value: `p${who}${seq}` }); s = writeField(s, { ...row, field: "sort" }, stamp, { value: `${who}${seq}` }); }
        else if (op < 7) s = writeField(s, { ...row, field: "sort" }, stamp, { value: `r${who}${seq}` });
        else s = writeField(s, { ...row, field: `${KEY}${rng.pick(["due", "owner"])}` }, stamp, rng.chance(0.3) ? { deleted: true } : { value: `${who}${seq}` });
      }
      out.push(s);
    }
    return out;
  }
  const shownRow = (s: Store) => { const v = rowOf(s, "note", "n"); return [...v.fields].sort(([x], [y]) => (x < y ? -1 : 1)).map(([f, u]) => `${f}=${canonical(u)}`).join(";"); };
  /** The key shown was set by the write that set the parent shown, or by a write that had seen it (its `saw` of the key's unit covers that write: the write of a move stamps both). */
  const placeIsOneWrite = (s: Store): boolean => {
    const v = rowOf(s, "note", "n"), p = v.fields.get("parent")![0]!, k = v.fields.get("sort")![0]!;
    return (k.stamp.origin === p.stamp.origin && k.stamp.seq === p.stamp.seq) || p.stamp.seq <= (k.saw[p.stamp.origin] ?? -1);
  };

  it("every order and grouping of three nodes' states shows the same place and keys, byte for byte, and the place is always one write's", () => {
    let mixedBefore = 0;
    for (let seed = PROPS_SEED; seed < PROPS_SEED + 80; seed++) {
      const all = states(seed);
      const ref = mergeStore(mergeStore(all[0]!, all[1]!).store, all[2]!).store;
      for (const order of permutations(all)) {
        const m = order.reduce((acc, s) => mergeStore(acc, s).store);
        expect(storeText(m), `seed ${seed}: stored`).toBe(storeText(ref));
        expect(shownRow(m), `seed ${seed}: shown`).toBe(shownRow(ref));
        expect(placeIsOneWrite(m), `seed ${seed}: the place is one write's`).toBe(true);
      }
      expect(shownRow(mergeStore(all[0]!, mergeStore(all[1]!, all[2]!).store).store), `seed ${seed}: grouping`).toBe(shownRow(ref));
      for (const s of all) expect(shownRow(mergeStore(ref, s).store), `seed ${seed}: a state again`).toBe(shownRow(ref));
      // the rule is not vacuous: merging the two units on their own (the largest stamp of each) would have mixed writers here
      const v = rowOf(ref, "note", "n");
      const plainKey = [...v.fields.get("sort")!].sort((x, y) => (x.stamp.wall - y.stamp.wall) || (x.stamp.origin < y.stamp.origin ? -1 : 1)).at(-1)!;
      const p = v.fields.get("parent")![0]!;
      if (!(plainKey.stamp.origin === p.stamp.origin && plainKey.stamp.seq === p.stamp.seq) && !(p.stamp.seq <= (plainKey.saw[p.stamp.origin] ?? -1))) mixedBefore++;
    }
    expect(mixedBefore, `seeds from PROPS_SEED=${PROPS_SEED}`).toBeGreaterThan(0);
  });

  it("the row merge (rows.ts) agrees: two nodes' states merged either way show the same place, one write's", () => {
    for (let seed = PROPS_SEED; seed < PROPS_SEED + 80; seed++) {
      const [a, b] = states(seed) as [Store, Store];
      const sa = { star: a.get(addressKey({ ...row, field: STAR })), own: new Map([...a].filter(([k]) => !k.endsWith("*")).map(([k, u]) => [k.split("\u0001")[2]!, u])), creation: new Map<string, string | null>() } as RowState;
      const sb = { star: b.get(addressKey({ ...row, field: STAR })), own: new Map([...b].filter(([k]) => !k.endsWith("*")).map(([k, u]) => [k.split("\u0001")[2]!, u])), creation: new Map<string, string | null>() } as RowState;
      const x = mergeRow(sa, sb), y = mergeRow(sb, sa);
      if ("rejected" in x || "rejected" in y) throw new Error("rejected");
      expect(canonical(x.fields.get("sort")), `seed ${seed}`).toBe(canonical(y.fields.get("sort")));
      const p = x.fields.get("parent")?.[0], k = x.fields.get("sort")?.[0];
      if (p && k) expect((k.stamp.origin === p.stamp.origin && k.stamp.seq === p.stamp.seq) || p.stamp.seq <= (k.saw[p.stamp.origin] ?? -1), `seed ${seed}: one write's`).toBe(true);
    }
  });
});
