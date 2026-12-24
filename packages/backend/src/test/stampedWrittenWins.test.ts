// The `written-wins` rule (spine/stampedMerge/unit.ts settleHeads) over random histories, in the database's form of a row (rows.ts mergeRow: only the winner of a
// unit is stored, so this is where an order could matter): three devices make one sticker apart (the same id, as an import of one file), write its fields, delete it
// for good, exchange now and then. After everyone has everyone's, each holds what the SET of writes says: gone if anyone deleted it for good; else each field is the
// latest value a person wrote, or, where nobody wrote it, the latest create's. Whatever the order, also when a copy is taken twice. No database.
import { describe, expect, it } from "vitest";
import { type Cell, type Json, type Stamp, type Unit, compareStamps, ruleOfField, sawOf, settleHeads } from "../spine/stampedMerge/unit.js";
import { heldOnlyByCreation, mergeRow, type RowState } from "../spine/stampedMerge/rows.js";
import { sourceOf } from "../spine/stampedMerge/dbUnits.js";
import { makeRng } from "./helpers/distSim/rng.js";
import { PROPS_SEED } from "./helpers/propsConfig.js";

const RULE = sourceOf("stickers").conflicts;
const FIELDS = Object.keys(sourceOf("stickers").fields);
const stamp = (origin: string, seq: number, wall: number): Stamp => ({ origin, seq, wall, counter: 0, author: origin, device: null });

type Log = { creates: { stamp: Stamp; values: Map<string, string> }[]; writes: { field: string; stamp: Stamp; value: string }[]; purged: boolean };
type Held = RowState | undefined;

const alive = (s: Held): boolean => !!s?.star && !s.star[0]!.deleted;
const unitOf = (s: RowState, field: string): Unit => s.own.get(field) ?? [{ stamp: s.star![0]!.stamp, saw: {}, deleted: false, value: s.creation.get(field)!, gen: 1 }];

/** `to` takes what `from` holds, and keeps it as a database does. */
function take(to: Held, from: Held): Held {
  if (!from) return to;
  const m = mergeRow(to, from, RULE);
  if ("rejected" in m) throw new Error(`rejected ${m.rejected}`);
  const own = new Map<string, Unit>(), creation = new Map<string, string | null>();
  const creations = new Set(m.star.map((h) => `${h.stamp.origin}:${h.stamp.seq}`));
  for (const [f, u] of m.fields) {
    if (heldOnlyByCreation(u, creations)) creation.set(f, u[0]!.value as string);
    else own.set(f, u);
  }
  if (!m.exists) for (const x of m.leftOver) own.set(x.field, x.cells);
  return { star: m.star, own, creation };
}

const latest = <T extends { stamp: Stamp }>(xs: readonly T[]): T | undefined => [...xs].sort((a, b) => compareStamps(b.stamp, a.stamp))[0];
const expected = (log: Log): Record<string, string> | null => log.purged ? null
  : Object.fromEntries(FIELDS.map((f) => [f, latest(log.writes.filter((w) => w.field === f))?.value ?? latest(log.creates)!.values.get(f)!]));
const shown = (s: Held): Record<string, Json> | null => alive(s) ? Object.fromEntries(FIELDS.map((f) => [f, unitOf(s!, f)[0]!.value])) : null;

function history(seed: number, purges: boolean): { states: Held[]; log: Log } {
  const rng = makeRng(seed);
  const states: Held[] = [undefined, undefined, undefined];
  const seq = [0, 0, 0];
  const log: Log = { creates: [], writes: [], purged: false };
  // the walls are drawn, not counted up: a create may be later or earlier than a write it never saw
  const at = (n: number, seen: Held): Stamp => {
    const after = Math.max(0, ...[...(seen?.star ?? []), ...[...(seen?.own.values() ?? [])].flat()].map((c) => c.stamp.wall));
    return stamp(`n${n}`, ++seq[n]!, Math.max(after + 1, 1_700_000_000_000 + rng.int(1000)));
  };
  for (let step = 0; step < 18; step++) {
    const n = rng.int(3), here = states[n];
    if (rng.chance(0.3)) { states[n] = take(here, states[rng.int(3)]); continue; }
    if (!here) {
      const s = at(n, here), values = new Map(FIELDS.map((f) => [f, `file ${f} ${n}`]));
      log.creates.push({ stamp: s, values });
      states[n] = { star: [{ stamp: s, saw: {}, deleted: false, value: {}, gen: 1 }], own: new Map(), creation: values };
    } else if (!alive(here)) continue;
    else if (purges && rng.chance(0.08)) {
      log.purged = true;
      states[n] = { star: [{ stamp: at(n, here), saw: sawOf(here.star), deleted: true, value: null, gen: 1 }], own: new Map(), creation: new Map() };
    } else {
      const field = FIELDS[rng.int(FIELDS.length)]!, s = at(n, here), value = `n${n} wrote ${seq[n]}`;
      log.writes.push({ field, stamp: s, value });
      const cell: Cell = { stamp: s, saw: sawOf(unitOf(here, field)), deleted: false, value, gen: 1 };
      const creation = new Map(here.creation);
      creation.delete(field);
      states[n] = { star: here.star, own: new Map(here.own).set(field, [cell]), creation };
    }
  }
  return { states, log };
}

/** Everyone takes everyone's, in an order of the seed's, some copies twice, until nothing moves. */
function exchangeAll(seed: number, states: Held[]): Held[] {
  const rng = makeRng(seed + 1_000_000);
  const out = [...states];
  for (let round = 0; round < 3; round++) {
    const pairs = [[0, 1], [1, 0], [0, 2], [2, 0], [1, 2], [2, 1]].map((p) => [rng.next(), p] as const).sort((a, b) => a[0] - b[0]);
    for (const [, [from, to]] of pairs) {
      out[to!] = take(out[to!], out[from!]);
      if (rng.chance(0.3)) out[to!] = take(out[to!], out[from!]);
    }
  }
  return out;
}

describe("written-wins, random histories of three devices", () => {
  for (const purges of [false, true]) {
    it(`every device ends with what the set of writes says (${purges ? "with" : "without"} permanent deletes)`, () => {
      for (let seed = PROPS_SEED; seed < PROPS_SEED + 500; seed++) {
        const { states, log } = history(seed, purges);
        if (!log.creates.length) continue;
        for (const [i, s] of exchangeAll(seed, states).entries()) expect(shown(s), `seed ${seed}, device ${i}`).toEqual(expected(log));
      }
    });
  }

  it("a create never beats a written value, whichever is later; two writes and two creates go by their stamps as before; a delete for good beats a create", () => {
    const cell = (origin: string, wall: number, saw: Record<string, number>, deleted = false): Cell => ({ stamp: stamp(origin, 2, wall), saw, deleted, value: deleted ? null : origin, gen: 1 });
    const rule = ruleOfField(RULE, "name");
    const written = cell("w", 1, { x: 1 }), created = cell("c", 9, {}), written2 = cell("v", 5, { y: 1 }), created2 = cell("d", 3, {}), gone = cell("g", 1, { z: 1 }, true);
    expect(settleHeads([created, written], rule)).toEqual([written]);
    expect(settleHeads([created, written2, written], rule)).toEqual([written2]);
    expect(settleHeads([created, created2], rule)).toEqual([created]);
    expect(settleHeads([created, gone], rule)).toEqual([gone]);
    expect(settleHeads([{ ...created, gen: 2 }, written], rule), "a new generation is not judged against the old one's").toHaveLength(2);
  });
});
