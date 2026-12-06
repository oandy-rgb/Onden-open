// The merge is a join, and every local change only grows the state (docs/decisions/sync-merge-is-join.md; docs/architecture/proposals/permanent-delete-redesign-
// 2026-12-03.md §6.5, batch 1), checked on REACHABLE states, not on arbitrary sets: the exhaustive walk of stampedExhaustive.test.ts (helpers/stampedSim/
// exhaustive.ts, the one-note alphabet with the rescue list's "存成新筆記" added) collects every node's store before and after each change and after each settled
// run, at 2 nodes × 4 changes and 3 nodes × 3. Over the distinct stores:
//   - idempotent: merge(S, S) = S, for every S;
//   - commutative, and merge leaves nothing neither side held (no write of its own) and the larger life: for each store, with the next few stores it can meet;
//   - associative: for each store, with triples of the next stores it can meet (no seed: the same pairs and triples every run).
// Two stores can meet only when every write they share is the same write: two branches of the walk give one stamp to different writes (n0's second change is a
// title in one and a delete in the other), which no run can hold together (the format refuses it: same stamp, other content). Each store carries the log of the
// branch it came from, and only stores whose logs agree on every common stamp are paired.
//   - each local change grows the state (S ≤ op S, i.e. merge(S, op S) = op S, either way round) and never makes the life smaller: every change the alphabet
//     allows (make, title, slug, card on, card off, delete for good, set aside one, keep the list as a new note), on every store.
// Pure memory; no database.
import { describe, expect, it } from "vitest";
import { explore, noteHalf, type NoteAct } from "./helpers/stampedSim/exhaustive.js";
import { BASE_BODY, CARD, NOTE } from "./helpers/stampedSim/domain.js";
import type { StampedWorld } from "./helpers/stampedSim/world.js";
import { type Store, addressKey, createRow, deleteRow, dismiss, effectiveUnit, mergeStore, recover, rescue, rowKeys, rowLife, storeText, writeField } from "../spine/stampedMerge/store.js";
import { type Stamp, canonical, isGenesis, stampKey } from "../spine/stampedMerge/unit.js";

const KINDS: NoteAct[] = ["note.derived", "note.title", "note.slug", "note.purge", "note.card", "note.uncard", "rescue.dismiss", "rescue.recover"];

/** A store the walk reached, with what each write of its branch was (stamp → the units it wrote and their cells). */
type Reached = { store: Store; log: ReadonlyMap<string, string> };
/** Every distinct store the walk reaches on any node (keyed by its text), in the order the walk reaches them. */
function reachable(nodes: number, ops: number): Reached[] {
  const seen = new Map<string, Reached>();
  const keep = (w: StampedWorld) => {
    const log = new Map<string, string>();
    for (const x of w.writes) { const d = stampKey(x.cell.stamp); log.set(d, `${log.get(d) ?? ""}|${addressKey(x.address)}=${canonical(x.cell)}`); }
    for (const x of w.nodes) { const t = storeText(x.store); if (!seen.has(t)) seen.set(t, { store: x.store, log }); }
  };
  const base = noteHalf(nodes, ops, KINDS);
  explore({ ...base, apply: (w, n, op) => { keep(w); base.apply(w, n, op); keep(w); }, failures: () => [], observe: keep }, () => () => false);
  return [...seen.values()];
}
/** Two stores can meet: every stamp both logs know is the same write. */
const canMeet = (...xs: Reached[]) => xs.every((a) => xs.every((b) => a === b || [...a.log].every(([d, w]) => !b.log.has(d) || b.log.get(d) === w)));

const A = { table: NOTE, row: "a" };
let probeSeq = 0;
/** A stamp of a node that is in no store: later than anything the walk made. */
const probe = (): Stamp => ({ origin: "probe", seq: ++probeSeq, wall: 1_800_000_000_000 + probeSeq, counter: 0, author: "probe", device: null });
/** Every local change the alphabet allows on `s` (on note "a"), as the store after it; a change the store does not allow (the row not alive, nothing to set aside) is left out. */
function changes(s: Store): [string, Store][] {
  const out: [string, Store][] = [
    ["make", createRow(s, A, probe(), { title: "probe", body: BASE_BODY, parent: null })],
    ["title", writeField(s, { ...A, field: "title" }, probe(), { value: "probe title" })],
    ["slug", writeField(s, { ...A, field: "slug" }, probe(), { value: "probe-slug" })],
    ["card on", writeField(s, { ...A, field: CARD }, probe(), { value: "probe place" })],
    ["card off", effectiveUnit(s, { ...A, field: CARD })?.some((c) => !c.deleted) ? writeField(s, { ...A, field: CARD }, probe(), { deleted: true }) : s],
    ["delete for good", deleteRow(s, A, probe())],
    ["set aside one", dismiss(s, A, probe(), rescue(s, A.table, A.row).slice(0, 1))],
    ["keep as a new note", recover(s, A, probe(), rescue(s, A.table, A.row), { table: NOTE, row: `probe-copy-${probeSeq}` })],
  ];
  return out.filter(([, t]) => t !== s);
}
const m = (a: Store, b: Store) => mergeStore(a, b).store;
/** Every cell of `out` is a cell of `a` or of `b` (by unit and write): the merge made nothing of its own. */
function madeNothing(a: Store, b: Store, out: Store): boolean {
  const name = (k: string, c: { stamp: Stamp }) => `${k}\u0002${stampKey(c.stamp)}`;
  const held = new Set([...a, ...b].flatMap(([k, u]) => u.map((c) => (isGenesis(c) ? `${k}\u0002genesis` : name(k, c)))));
  return [...out].every(([k, u]) => u.every((c) => held.has(isGenesis(c) ? `${k}\u0002genesis` : name(k, c))));
}
const lifeOf = (s: Store) => rowKeys(s, NOTE).map((r) => `${r.row}=${rowLife(s, NOTE, r.row)}`).join(",");
const maxLives = (a: Store, b: Store) => {
  const rows = new Set([...rowKeys(a, NOTE), ...rowKeys(b, NOTE)].map((r) => r.row));
  return [...rows].sort().map((row) => `${row}=${Math.max(rowLife(a, NOTE, row), rowLife(b, NOTE, row))}`).join(",");
};

for (const [nodes, ops] of [[2, 4], [3, 3]] as const) describe(`the merge on every store the walk reaches (${nodes} nodes × ${ops} changes)`, () => {
  const reached = reachable(nodes, ops);
  const states = reached.map((r) => r.store);
  const N = states.length;
  /** For each store, the next `k` stores after it (in the walk's order) it can meet. */
  const partners = (i: number, k: number): number[] => { const out: number[] = []; for (let j = i + 1; j < N && out.length < k; j++) if (canMeet(reached[i]!, reached[j]!)) out.push(j); return out; };
  const pairs = Array.from({ length: N }, (_, i) => partners(i, 4).map((j) => [i, j] as const)).flat();
  const triples = pairs.flatMap(([i, j]) => partners(j, 3).filter((k) => canMeet(reached[i]!, reached[j]!, reached[k]!)).map((k) => [i, j, k] as const));

  it("reaches enough stores and pairs to say something (rows deleted, made again, rescued)", () => {
    console.info(`[stampedLifeAlgebra] ${nodes} nodes × ${ops} changes: ${N} distinct stores, ${pairs.length} pairs and ${triples.length} triples that can meet`);
    expect(N).toBeGreaterThan(100);
    expect(pairs.length).toBeGreaterThan(N);
    expect(triples.length).toBeGreaterThan(N);
    expect(states.some((s) => rowLife(s, NOTE, "a") >= 3)).toBe(true);
    expect(states.some((s) => rescue(s, NOTE, "a").length > 0)).toBe(true);
  });
  it("idempotent: merge(S, S) is S", () => {
    for (const s of states) expect(storeText(m(s, s))).toBe(storeText(s));
  });
  it("commutative; the merge makes nothing of its own; the life of each row is the larger of the two", () => {
    for (const [i, j] of pairs) {
      const a = states[i]!, b = states[j]!, ab = m(a, b);
      expect(storeText(ab), `pair ${i}, ${j}`).toBe(storeText(m(b, a)));
      expect(madeNothing(a, b, ab), `pair ${i}, ${j}`).toBe(true);
      expect(lifeOf(ab)).toBe(maxLives(a, b));
    }
  });
  it("associative", () => {
    for (const [i, j, k] of triples) {
      const a = states[i]!, b = states[j]!, c = states[k]!;
      expect(storeText(m(m(a, b), c)), `triple ${i}, ${j}, ${k}`).toBe(storeText(m(a, m(b, c))));
    }
  }, 120_000);
  it("every local change only grows the state: merge(S, op S) = op S either way round, and no row's life gets smaller", () => {
    let checked = 0;
    for (const s of states) for (const [what, t] of changes(s)) {
      expect(storeText(m(s, t)), what).toBe(storeText(t));
      expect(storeText(m(t, s)), what).toBe(storeText(t));
      expect(lifeOf(m(s, t)), what).toBe(maxLives(s, t));
      expect(rowLife(t, NOTE, "a")).toBeGreaterThanOrEqual(rowLife(s, NOTE, "a"));
      checked++;
    }
    expect(checked).toBeGreaterThan(N);
  }, 300_000);
});
