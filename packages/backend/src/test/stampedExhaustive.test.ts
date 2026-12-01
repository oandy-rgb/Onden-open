// Small-scope exhaustive check of the REAL merge core (spine/stampedMerge): every interleaving of a few local changes and of the deliveries of the
// messages they send, on the simulator's own world (helpers/stampedSim/world.ts StampedWorld) and judged by the simulator's own checks. No seed, no
// random step generator: the same sizes always run the same interleavings. The properties are those of
// docs/architecture/proposals/sync-exchange-properties-2026-12-01.md (XS3 no silent loss, XS4 no resurrection, XE1 convergence), the abstract model
// of the same rules is docs/architecture/models/exchange.qnt.
//
// The alphabet: on each node, make note "a" (only when the node does not hold it live: a first creation, a derived id made on a second node, or a
// note made again over a permanent delete), change its title, change its slug (a field the creation does not set), delete it for good; and deliver
// one message (one node's local change, sent to one other node) that has not been delivered yet. A run is checked after every node has had every
// message and has told every other node everything it holds (StampedWorld.settle), so every prefix that ends in a local change is a run.
//
// Interleavings that are the same are run once (why it is the same state): two neighbouring actions on DIFFERENT nodes touch different stores and
// clocks, so swapping them gives the same world (a delivery of a message the previous action sent cannot be swapped and is never skipped). Only the
// order in which the lower node acts first is kept. The lexicographically smallest form of every class of equivalent interleavings has no neighbouring
// pair the other way round, so every class is still run (some classes more than once). The values a change writes carry a counter (domain.ts), so two
// equivalent runs can hold other texts; every check here judges structure (who wrote what having seen what), never a text.
//
//   STAMPED_EXHAUSTIVE_NODES  nodes (default 2)       STAMPED_EXHAUSTIVE_OPS  local changes per run (default 5: the smallest size with a failing interleaving today)
// The larger sizes (3 nodes and 4 changes, 2 nodes and 6) take minutes and run in the daily schedule, not here.
//
// What fails today: issue #2212 (a re-creation carries the delete's `seen`, ONE number per device for the whole row; stampedMergeFindings.test.ts
// findings 1, 2 and 4). Each failure is judged on its own against the mechanism, from the log (issue2212Mark): a lost write (finding 1), a write
// ended by a delete that is a head again, or a write whose overwrite came back (finding 4) counts only when a re-creation's number covers that very write; a replay in another order that differs
// (finding 2) only when a re-creation whose number covers a field write was itself deleted again; a field's heads that differ from the oracle (the
// message names no write) only when the run holds a field write a re-creation's number covers. Every other failure, convergence included, is a new
// class and fails the test, also in a run that holds #2212 (the planted control below shows it). The `it.fails` turns red the day nothing fails,
// which is the signal to make it an ordinary test; a new class shows up in the test before it either way. Pure memory; no database.
import { beforeAll, describe, expect, it } from "vitest";
import type { Rng } from "./helpers/distSim/rng.js";
import { StampedWorld, type Msg } from "./helpers/stampedSim/world.js";
import { NOTE, applyStampedOp, resetUnique, type OpKind } from "./helpers/stampedSim/domain.js";
import { checkAgainstOracle, checkCausality, checkConvergence, checkNoLoss, checkOrderFree } from "./helpers/stampedSim/runner.js";
import { checkAcrossDeletes } from "./helpers/stampedPlanted/checks.js";
import { STAR, addressKey, rowOf } from "../spine/stampedMerge/store.js";
import { type Cell, covers, stampKey } from "../spine/stampedMerge/unit.js";

const NODES = Number(process.env.STAMPED_EXHAUSTIVE_NODES ?? 2), OPS = Number(process.env.STAMPED_EXHAUSTIVE_OPS ?? 5);

/** No randomness anywhere: the network hands messages over oldest first and never loses one; checkOrderFree's replay order is this fixed permutation. */
const FIXED: Rng = { next: () => 0, int: () => 0, pick: (xs) => xs[0]!, chance: () => false };

type Act = { t: "op"; node: number; kind: OpKind } | { t: "deliver"; msg: number };
/** The fixed choices of each kind of change: note "a" (NOTE_POOL[0]), a title of its own (q ≥ 0.4), slug "s2". */
const KINDS: { kind: OpKind; p: [number, number, number]; live: boolean }[] = [
  { kind: "note.derived", p: [0, 0, 0], live: false },
  { kind: "note.title", p: [0, 0.9, 0], live: true },
  { kind: "note.slug", p: [0, 0.9, 0], live: true },
  { kind: "note.purge", p: [0, 0, 0], live: true },
];
const pOf = (kind: OpKind) => KINDS.find((k) => k.kind === kind)!.p;

/** The world after a list of actions (before settling), with which message each delivery was. */
function replay(acts: readonly Act[]): StampedWorld {
  resetUnique();
  const w = new StampedWorld(NODES, FIXED, { drop: 0, duplicate: 0 });
  for (const a of acts) {
    if (a.t === "op") applyStampedOp(w, w.nodes[a.node]!, a.kind, pOf(a.kind));
    else { const m = w.sent[a.msg]!; w.ingest(w.node(m.to), m.items); }
  }
  return w;
}
const nodeOf = (a: Act, sent: readonly Msg[]): number => (a.t === "op" ? a.node : Number(sent[a.msg]!.to.slice(1)));

/** The actions possible after `acts` on world `w`, less those a lower-node neighbour makes equivalent (see the file header). */
function next(acts: readonly Act[], w: StampedWorld, opsLeft: number, sentBefore: number): Act[] {
  const out: Act[] = [];
  if (opsLeft > 0) for (const n of w.nodes) for (const k of KINDS) if (rowOf(n.store, NOTE, "a").exists === k.live) out.push({ t: "op", node: Number(n.id.slice(1)), kind: k.kind });
  const delivered = new Set(acts.flatMap((a) => (a.t === "deliver" ? [a.msg] : [])));
  w.sent.forEach((m, i) => { if (m.to !== "*" && !delivered.has(i)) out.push({ t: "deliver", msg: i }); });
  const last = acts[acts.length - 1];
  if (!last) return out;
  const lastNode = nodeOf(last, w.sent);
  // a delivery of a message the last action sent depends on it; every other action on another node commutes with it
  const madeByLast = (a: Act) => a.t === "deliver" && last.t === "op" && a.msg >= sentBefore;
  return out.filter((a) => nodeOf(a, w.sent) >= lastNode || madeByLast(a));
}

/**
 * Which failures of a settled run are issue #2212, each judged on its own (see the file header). The number is the re-creation's `meta.seen`
 * (store.ts createRow: what the delete it was made over had seen, one number per device for the row); `droppedBySeen` ends every field write it covers.
 * A failure whose own subject is not covered by such a number is not #2212, whatever else the run holds.
 */
function issue2212Mark(w: StampedWorld): (failure: string) => boolean {
  const rows = w.writes.filter((x) => x.address.field === STAR);
  const remakes = new Set(w.remakes.map((r) => r.dot));
  const numberOf = (c: Cell) => ((c.meta as { seen?: Record<string, number> } | undefined)?.seen) ?? {};
  const recreations = rows.filter((x) => remakes.has(stampKey(x.cell.stamp)) && !x.cell.deleted).map((x) => x.cell);
  const fieldWrites = w.writes.filter((x) => x.address.field !== STAR);
  const coveredByNumber = (c: Cell, by: Cell) => (numberOf(by)[c.stamp.origin] ?? -1) >= c.stamp.seq;
  const covered = new Set(fieldWrites.filter((x) => recreations.some((r) => coveredByNumber(x.cell, r))).map((x) => `${x.node} #${x.cell.stamp.seq}`));
  const deletes = rows.filter((x) => x.cell.deleted).map((x) => x.cell);
  const droppingRecreationDeletedAgain = recreations.some((r) => fieldWrites.some((x) => coveredByNumber(x.cell, r)) && deletes.some((d) => covers(d, r)));
  return (f) => {
    const write = /^\(3\) note\.\w+ by (n\d+ #\d+) is (neither kept|lost|a head again)/.exec(f) ?? /^\(4\) (n\d+ #\d+) replaced /.exec(f);
    if (write) return covered.has(write[1]!);
    if (/^\(1\) replaying \d+ messages in order/.test(f)) return droppingRecreationDeletedAgain;
    if (/^\(1\) the heads of a field in /.test(f)) return covered.size > 0;
    return false;
  };
}

/** The checks every settled run is judged by. */
const failuresOf = (w: StampedWorld): string[] => [
  ...checkConvergence(w), ...checkAgainstOracle(w), ...checkNoLoss(w), ...checkCausality(w), ...checkAcrossDeletes(w), ...checkOrderFree(w, FIXED, 1),
];

type Failure = { acts: Act[]; failures: string[]; /** the failures that are not #2212 (issue2212Mark) */ newClass: string[] };
/** Every interleaving up to `OPS` local changes; each prefix that ends in a local change is settled and checked. */
function explore(): { interleavings: number; checked: number; failing: Failure[] } {
  let interleavings = 0, checked = 0;
  const failing: Failure[] = [];
  const walk = (acts: Act[], opsLeft: number, sentBefore: number) => {
    interleavings++;
    const w = replay(acts);
    const sentNow = w.sent.length;
    const after = next(acts, w, opsLeft, sentBefore);
    if (acts[acts.length - 1]?.t === "op") {
      checked++;
      w.settle();
      const failures = failuresOf(w);
      if (failures.length) { const is2212 = issue2212Mark(w); failing.push({ acts: [...acts], failures, newClass: failures.filter((f) => !is2212(f)) }); }
    }
    if (opsLeft === 0) return; // a delivery after the last change only changes the order settle() delivers in, which checkOrderFree covers
    // the nodes are alike (none has anything before the first change, and every check treats them the same): the first change is made on n0
    for (const a of acts.length === 0 ? after.filter((x) => x.t === "op" && x.node === 0) : after) walk([...acts, a], a.t === "op" ? opsLeft - 1 : opsLeft, a.t === "op" ? sentNow : sentBefore);
  };
  walk([], OPS, 0);
  return { interleavings, checked, failing };
}

const describeActs = (acts: readonly Act[], sent: readonly Msg[]) =>
  acts.map((a) => (a.t === "op" ? `n${a.node}:${a.kind.replace("note.", "")}` : `deliver ${sent[a.msg]!.from}→${sent[a.msg]!.to}`)).join(", ");

describe(`every interleaving of ${OPS} changes to one note on ${NODES} nodes (make, title, slug, delete for good, make again; any delivery order)`, () => {
  // walked once for the three tests (vitest shuffles their order); the larger daily sizes take minutes
  let result: ReturnType<typeof explore> | undefined;
  beforeAll(() => { result = explore(); }, 3_600_000);
  const run = () => result!;

  it("runs every interleaving and says how many", () => {
    const r = run();
    const shortest = [...r.failing].sort((a, b) => a.acts.length - b.acts.length)[0];
    console.info(`[stampedExhaustive] ${NODES} nodes, ${OPS} changes: ${r.interleavings} interleavings walked, ${r.checked} runs settled and checked, ${r.failing.length} failing` +
      (shortest ? `; shortest failing (${shortest.acts.length} actions): ${describeActs(shortest.acts, replay(shortest.acts).sent)} — ${shortest.failures[0]}` : ""));
    const byKind = new Map<string, number>();
    for (const f of r.failing) for (const k of new Set(f.failures.map((x) => x.replace(/n\d+|#\d+|\d+/g, "·")))) byKind.set(k, (byKind.get(k) ?? 0) + 1);
    if (byKind.size) console.info(`[stampedExhaustive] failing interleavings by what failed:\n${[...byKind].sort(([, a], [, b]) => b - a).map(([k, n]) => `  ${String(n).padStart(6)}  ${k}`).join("\n")}`);
    expect(r.checked).toBeGreaterThan(0);
  });

  it("every failure of every interleaving is of the class of issue #2212, judged failure by failure: no new class", () => {
    const other = run().failing.filter((f) => f.newClass.length);
    expect(other.map((f) => `${describeActs(f.acts, replay(f.acts).sent)}: ${f.newClass.slice(0, 2).join("; ")}`)).toEqual([]);
  });

  // The control for the test above: a run that holds #2212, with a bug planted that has nothing to do with it. The failing run gets one more title
  // change on a node that holds the note live (a later sequence number than any re-creation's number covers) and is settled; then that title write is
  // taken out of every node's store. The run still fails as #2212, and the planted loss must be judged a new class.
  if (NODES === 2 && OPS === 5) it("planted control: a loss unrelated to #2212, in a run that holds #2212, is a new class", () => {
    const planted = run().failing.flatMap((f) => [0, 1].map((node) => {
      const before = replay(f.acts);
      if (!rowOf(before.nodes[node]!.store, NOTE, "a").exists) return undefined;
      const w = replay([...f.acts, { t: "op", node, kind: "note.title" }]);
      const victim = w.writes[w.writes.length - 1]!;
      w.settle();
      const is2212 = issue2212Mark(w);
      const heads = w.honest[0]!.store.get(addressKey(victim.address)) ?? [];
      return failuresOf(w).some(is2212) && heads.some((c) => stampKey(c.stamp) === stampKey(victim.cell.stamp)) ? { w, victim } : undefined;
    })).find((x) => x);
    expect(planted, "a #2212 run that takes one more title change").toBeDefined();
    const { w, victim } = planted!;
    const key = addressKey(victim.address), dot = stampKey(victim.cell.stamp);
    for (const n of w.nodes) { const u = n.store.get(key)!.filter((c) => stampKey(c.stamp) !== dot); const next = new Map(n.store); if (u.length) next.set(key, u); else next.delete(key); n.store = next; }
    const failures = failuresOf(w), is2212 = issue2212Mark(w);
    expect(failures.some(is2212), "the run still fails as #2212").toBe(true);
    expect(failures.filter((f) => !is2212(f))).toContain(`(3) note.title by ${victim.node} #${victim.cell.stamp.seq} is neither kept nor replaced by a write that saw it`);
  });

  // The signal that #2212 is fixed lives at the default size, the smallest that fails today; a larger or other size (the daily runs) may fail in other
  // ways or not at all (the smallest failing run has 5 changes, so 3 nodes and 4 changes fail nowhere), so there only the test above runs.
  if (NODES === 2 && OPS === 5) it.fails("issue #2212: no interleaving fails (the delete's seen is one number per device for the whole row: findings 1, 2, 4)", () => {
    expect(run().failing.length).toBe(0);
  });
});
