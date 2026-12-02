// Small-scope exhaustive check of the REAL merge core (spine/stampedMerge): every interleaving of a few local changes and of the deliveries of the
// messages they send, on the simulator's own world (helpers/stampedSim/world.ts StampedWorld) and judged by the simulator's own checks. No seed, no
// random step generator: the same sizes always run the same interleavings. The properties are those of
// docs/architecture/proposals/sync-exchange-properties-2026-12-01.md (XS3 no silent loss, XS4 no resurrection, XE1 convergence; XT1–XT4, XT7 for the
// tree), the abstract models of the same rules are docs/architecture/models/exchange.qnt and tree.qnt. Two halves, each an `Alphabet` (below): one note,
// and a tree of notes in spaces.
//
// The one-note alphabet: on each node, make note "a" (only when the node does not hold it live: a first creation, a derived id made on a second node, or a
// note made again over a permanent delete), change its title, change its slug (a field the creation does not set), delete it for good; and deliver
// one message (one node's local change, sent to one other node) that has not been delivered yet. A run is checked after every node has had every
// message and has told every other node everything it holds (StampedWorld.settle), so every prefix that ends in a local change is a run.
// The tree alphabet (helpers/stampedSim/tree.ts, the local changes and relations mergeCrossFieldSim.test.ts runs at random): move a note under another
// of its space or to the top, move it to the top of the other space, put it in the trash with its subtree, bring it back from the trash; the comment
// above TREE_HALF says what it starts from and how a run is judged.
//
// Interleavings that are the same are run once (why it is the same state): two neighbouring actions on DIFFERENT nodes touch different stores and
// clocks, so swapping them gives the same world (a delivery of a message the previous action sent cannot be swapped and is never skipped). Only the
// order in which the lower node acts first is kept. The lexicographically smallest form of every class of equivalent interleavings has no neighbouring
// pair the other way round, so every class is still run (some classes more than once). The values a change writes carry a counter (domain.ts), so two
// equivalent runs can hold other texts; every check here judges structure (who wrote what having seen what), never a text. The walk forks the world at
// each step (StampedWorld.fork) instead of replaying every prefix from the start: the same worlds, without the replay.
//
//   STAMPED_EXHAUSTIVE_NODES  nodes (default 2)       STAMPED_EXHAUSTIVE_OPS  local changes per run (default 5: the smallest size with a failing interleaving today)
//   STAMPED_EXHAUSTIVE_TREE_NODES, STAMPED_EXHAUSTIVE_TREE_OPS  the same for the tree half (default 2 nodes, 3 changes)
// The larger sizes (one note: 3 nodes and 4 changes, 2 nodes and 6; the tree: 3 nodes and 3 changes, 2 nodes and 4) take minutes and run in the daily
// schedule (ci.yml scheduled-unit, each with `-t` for its half), not here.
//
// What fails today: issue #2212 (a re-creation carries the delete's `seen`, ONE number per device for the whole row; stampedMergeFindings.test.ts
// findings 1, 2 and 4). Each failure is judged on its own against the mechanism, from the log (issue2212Mark): a lost write (finding 1), a write
// ended by a delete that is a head again, or a write whose overwrite came back (finding 4) counts only when a re-creation's number covers that very write; a replay in another order that differs
// (finding 2) only when a re-creation whose number covers a field write was itself deleted again; a field's heads that differ from the oracle (the
// message names no write) only when the run holds a field write a re-creation's number covers. Every other failure, convergence included, is a new
// class and fails the test, also in a run that holds #2212 (the planted control below shows it). The `it.fails` turns red the day nothing fails,
// which is the signal to make it an ordinary test; a new class shows up in the test before it either way. Nothing fails in the tree half at these sizes
// (see its describe). Pure memory; no database.
import { beforeAll, describe, expect, it } from "vitest";
import type { Rng } from "./helpers/distSim/rng.js";
import { StampedWorld, type Msg, type SimNode } from "./helpers/stampedSim/world.js";
import { CheckedWorld, type TreeKind, type TreeOp, applyTreeOp, resetTreeIds, seedSpaces, treeOps, treeView } from "./helpers/stampedSim/tree.js";
import { NOTE, applyStampedOp, resetUnique, type OpKind } from "./helpers/stampedSim/domain.js";
import { checkAgainstOracle, checkCausality, checkConvergence, checkNoLoss, checkOrderFree } from "./helpers/stampedSim/runner.js";
import { checkAcrossDeletes } from "./helpers/stampedPlanted/checks.js";
import { STAR, addressKey, createRow, parseAddress, rowOf } from "../spine/stampedMerge/store.js";
import { type Cell, covers, stampKey } from "../spine/stampedMerge/unit.js";

const NODES = Number(process.env.STAMPED_EXHAUSTIVE_NODES ?? 2), OPS = Number(process.env.STAMPED_EXHAUSTIVE_OPS ?? 5);
const TREE_NODES = Number(process.env.STAMPED_EXHAUSTIVE_TREE_NODES ?? 2), TREE_OPS = Number(process.env.STAMPED_EXHAUSTIVE_TREE_OPS ?? 3);

/** No randomness anywhere: the network hands messages over oldest first and never loses one; checkOrderFree's replay order is this fixed permutation. */
const FIXED: Rng = { next: () => 0, int: () => 0, pick: (xs) => xs[0]!, chance: () => false };

/**
 * What one exhaustive run is made of: the world every interleaving starts from (the messages it already holds are delivered and never offered again),
 * the local changes a node may make on what it holds, and how a settled run is judged. The two halves below (one note; a tree of notes) are two of these.
 */
type Alphabet<Op> = {
  nodes: number;
  ops: number;
  /** A fresh world, after anything every node holds from the start. */
  start(): StampedWorld;
  choices(n: SimNode): Op[];
  apply(w: StampedWorld, n: SimNode, op: Op): void;
  /** Brings every node to hold everything (`StampedWorld.settle`, or a cheaper way that reaches the same: the tree half). */
  settle(w: StampedWorld, delivered: ReadonlySet<number>): void;
  failures(w: StampedWorld): string[];
  /** Told every settled run, for counting what the runs reached. */
  observe?(w: StampedWorld): void;
  name(op: Op): string;
  /** Every node starts alike (none holds anything, and every check treats them the same): the first change is made on n0 only. */
  alikeAtStart: boolean;
};
type Act<Op> = { t: "op"; node: number; op: Op } | { t: "deliver"; msg: number };

/** The world after a list of actions (before settling). */
function replay<Op>(alpha: Alphabet<Op>, acts: readonly Act<Op>[]): StampedWorld {
  const w = alpha.start();
  for (const a of acts) {
    if (a.t === "op") alpha.apply(w, w.nodes[a.node]!, a.op);
    else { const m = w.sent[a.msg]!; w.ingest(w.node(m.to), m.items); }
  }
  return w;
}
const nodeOf = <Op,>(a: Act<Op>, sent: readonly Msg[]): number => (a.t === "op" ? a.node : Number(sent[a.msg]!.to.slice(1)));

/** The actions possible after `acts` on world `w`, less those a lower-node neighbour makes equivalent (see the file header). */
function next<Op>(alpha: Alphabet<Op>, acts: readonly Act<Op>[], w: StampedWorld, opsLeft: number, sentBefore: number, firstMsg: number): Act<Op>[] {
  const out: Act<Op>[] = [];
  if (opsLeft > 0) for (const n of w.nodes) for (const op of alpha.choices(n)) out.push({ t: "op", node: Number(n.id.slice(1)), op });
  const delivered = new Set(acts.flatMap((a) => (a.t === "deliver" ? [a.msg] : [])));
  w.sent.forEach((m, i) => { if (i >= firstMsg && m.to !== "*" && !delivered.has(i)) out.push({ t: "deliver", msg: i }); });
  const last = acts[acts.length - 1];
  if (!last) return out;
  const lastNode = nodeOf(last, w.sent);
  // a delivery of a message the last action sent depends on it; every other action on another node commutes with it
  const madeByLast = (a: Act<Op>) => a.t === "deliver" && last.t === "op" && a.msg >= sentBefore;
  return out.filter((a) => nodeOf(a, w.sent) >= lastNode || madeByLast(a));
}

type Failure<Op> = { acts: Act<Op>[]; failures: string[]; /** the failures no known issue accounts for */ newClass: string[] };
/** Every interleaving up to `alpha.ops` local changes; each prefix that ends in a local change is settled and checked. `known` says which failures of a run are a known issue's. */
function explore<Op>(alpha: Alphabet<Op>, known: (w: StampedWorld) => (failure: string) => boolean): { interleavings: number; checked: number; failing: Failure<Op>[] } {
  let interleavings = 0, checked = 0;
  const failing: Failure<Op>[] = [];
  const start = alpha.start(), firstMsg = start.sent.length;
  // `w` is the world after `acts` (a fork of its parent's with the last action applied: the same as replaying them, without replaying)
  const walk = (w: StampedWorld, acts: Act<Op>[], opsLeft: number, sentBefore: number) => {
    interleavings++;
    const sentNow = w.sent.length;
    const after = next(alpha, acts, w, opsLeft, sentBefore, firstMsg);
    if (acts[acts.length - 1]?.t === "op") {
      checked++;
      const settled = w.fork();
      alpha.settle(settled, new Set([...Array(firstMsg).keys(), ...acts.flatMap((a) => (a.t === "deliver" ? [a.msg] : []))]));
      const failures = alpha.failures(settled);
      alpha.observe?.(settled);
      if (failures.length) { const isKnown = known(settled); failing.push({ acts: [...acts], failures, newClass: failures.filter((f) => !isKnown(f)) }); }
    }
    if (opsLeft === 0) return; // a delivery after the last change only changes the order settle() delivers in, which checkOrderFree covers
    for (const a of acts.length === 0 && alpha.alikeAtStart ? after.filter((x) => x.t === "op" && x.node === 0) : after) {
      const child = w.fork();
      if (a.t === "op") alpha.apply(child, child.nodes[a.node]!, a.op);
      else { const m = child.sent[a.msg]!; child.ingest(child.node(m.to), m.items); }
      walk(child, [...acts, a], a.t === "op" ? opsLeft - 1 : opsLeft, a.t === "op" ? sentNow : sentBefore);
    }
  };
  walk(start, [], alpha.ops, firstMsg);
  return { interleavings, checked, failing };
}

const describeActs = <Op,>(alpha: Alphabet<Op>, acts: readonly Act<Op>[]) => {
  const sent = replay(alpha, acts).sent;
  return acts.map((a) => (a.t === "op" ? `n${a.node}:${alpha.name(a.op)}` : `deliver ${sent[a.msg]!.from}→${sent[a.msg]!.to}`)).join(", ");
};
/** The printed account of a run: how many interleavings, how many failed, and the failures grouped by what failed (numbers and names of nodes blanked). */
function report<Op>(label: string, alpha: Alphabet<Op>, r: ReturnType<typeof explore<Op>>): void {
  const shortest = [...r.failing].sort((a, b) => a.acts.length - b.acts.length)[0];
  console.info(`[stampedExhaustive] ${label}, ${alpha.nodes} nodes, ${alpha.ops} changes: ${r.interleavings} interleavings walked, ${r.checked} runs settled and checked, ${r.failing.length} failing` +
    (shortest ? `; shortest failing (${shortest.acts.length} actions): ${describeActs(alpha, shortest.acts)} — ${shortest.failures[0]}` : ""));
  const byKind = new Map<string, number>();
  for (const f of r.failing) for (const k of new Set(f.failures.map((x) => x.replace(/n\d+|#\d+|\d+/g, "·")))) byKind.set(k, (byKind.get(k) ?? 0) + 1);
  if (byKind.size) console.info(`[stampedExhaustive] ${label}: failing interleavings by what failed:\n${[...byKind].sort(([, a], [, b]) => b - a).map(([k, n]) => `  ${String(n).padStart(6)}  ${k}`).join("\n")}`);
}

// ── the one-note half ────────────────────────────────────────────────────────────────────────────────────
/** The fixed choices of each kind of change: note "a" (NOTE_POOL[0]), a title of its own (q ≥ 0.4), slug "s2". */
const KINDS: { kind: OpKind; p: [number, number, number]; live: boolean }[] = [
  { kind: "note.derived", p: [0, 0, 0], live: false },
  { kind: "note.title", p: [0, 0.9, 0], live: true },
  { kind: "note.slug", p: [0, 0.9, 0], live: true },
  { kind: "note.purge", p: [0, 0, 0], live: true },
];
const NOTE_HALF: Alphabet<OpKind> = {
  nodes: NODES, ops: OPS, alikeAtStart: true,
  start: () => { resetUnique(); return new StampedWorld(NODES, FIXED, { drop: 0, duplicate: 0 }); },
  choices: (n) => KINDS.filter((k) => rowOf(n.store, NOTE, "a").exists === k.live).map((k) => k.kind),
  apply: (w, n, kind) => applyStampedOp(w, n, kind, KINDS.find((k) => k.kind === kind)!.p),
  settle: (w) => { w.settle(); },
  /** The checks every settled run is judged by. */
  failures: (w) => [...checkConvergence(w), ...checkAgainstOracle(w), ...checkNoLoss(w), ...checkCausality(w), ...checkAcrossDeletes(w), ...checkOrderFree(w, FIXED, 1)],
  name: (kind) => kind.replace("note.", ""),
};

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

describe(`every interleaving of ${OPS} changes to one note on ${NODES} nodes (make, title, slug, delete for good, make again; any delivery order)`, () => {
  // walked once for the three tests (vitest shuffles their order); the larger daily sizes take minutes
  let result: ReturnType<typeof explore<OpKind>> | undefined;
  beforeAll(() => { result = explore(NOTE_HALF, issue2212Mark); }, 3_600_000);
  const run = () => result!;

  it("runs every interleaving and says how many", () => {
    const r = run();
    report("one note", NOTE_HALF, r);
    expect(r.checked).toBeGreaterThan(0);
  });

  it("every failure of every interleaving is of the class of issue #2212, judged failure by failure: no new class", () => {
    const other = run().failing.filter((f) => f.newClass.length);
    expect(other.map((f) => `${describeActs(NOTE_HALF, f.acts)}: ${f.newClass.slice(0, 2).join("; ")}`)).toEqual([]);
  });

  // The control for the test above: a run that holds #2212, with a bug planted that has nothing to do with it. The failing run gets one more title
  // change on a node that holds the note live (a later sequence number than any re-creation's number covers) and is settled; then that title write is
  // taken out of every node's store. The run still fails as #2212, and the planted loss must be judged a new class.
  if (NODES === 2 && OPS === 5) it("planted control: a loss unrelated to #2212, in a run that holds #2212, is a new class", () => {
    const planted = run().failing.flatMap((f) => [0, 1].map((node) => {
      const before = replay(NOTE_HALF, f.acts);
      if (!rowOf(before.nodes[node]!.store, NOTE, "a").exists) return undefined;
      const w = replay(NOTE_HALF, [...f.acts, { t: "op", node, op: "note.title" }]);
      const victim = w.writes[w.writes.length - 1]!;
      w.settle();
      const is2212 = issue2212Mark(w);
      const heads = w.honest[0]!.store.get(addressKey(victim.address)) ?? [];
      return NOTE_HALF.failures(w).some(is2212) && heads.some((c) => stampKey(c.stamp) === stampKey(victim.cell.stamp)) ? { w, victim } : undefined;
    })).find((x) => x);
    expect(planted, "a #2212 run that takes one more title change").toBeDefined();
    const { w, victim } = planted!;
    const key = addressKey(victim.address), dot = stampKey(victim.cell.stamp);
    for (const n of w.nodes) { const u = n.store.get(key)!.filter((c) => stampKey(c.stamp) !== dot); const next = new Map(n.store); if (u.length) next.set(key, u); else next.delete(key); n.store = next; }
    const failures = NOTE_HALF.failures(w), is2212 = issue2212Mark(w);
    expect(failures.some(is2212), "the run still fails as #2212").toBe(true);
    expect(failures.filter((f) => !is2212(f))).toContain(`(3) note.title by ${victim.node} #${victim.cell.stamp.seq} is neither kept nor replaced by a write that saw it`);
  });

  // The signal that #2212 is fixed lives at the default size, the smallest that fails today; a larger or other size (the daily runs) may fail in other
  // ways or not at all (the smallest failing run has 5 changes, so 3 nodes and 4 changes fail nowhere), so there only the test above runs.
  if (NODES === 2 && OPS === 5) it.fails("issue #2212: no interleaving fails (the delete's seen is one number per device for the whole row: findings 1, 2, 4)", () => {
    expect(run().failing.length).toBe(0);
  });
});

// ── the tree half ────────────────────────────────────────────────────────────────────────────────────────
// Two spaces and three notes every node holds from the start (made on n0 and delivered before the first change): a and b at the top of S1, c under a. The changes
// are the moves and the trash of helpers/stampedSim/tree.ts (the same local changes and the same relations as mergeCrossFieldSim.test.ts): move a note under
// another of its space or to the top, move it to the top of the other space, put it in the trash with its subtree, bring it back from the trash. Every choice a
// node's store allows is tried. A run is judged by the relations after every merge step (CheckedWorld: R1 a note in its parent's space, R2, R3 no loop after the
// 4.10 view, R4 no live note under a trashed one after the 4.9 view), by every node showing the same tree (the parents after the cut, the spaces, the trash),
// and by the store checks of the one-note half but the replay in another order (convergence, the oracle, no input lost, causality).
const TREE_KINDS: readonly TreeKind[] = ["reparent", "toSpace", "trash", "restore"];
const TREE_HALF: Alphabet<TreeOp> = {
  nodes: TREE_NODES, ops: TREE_OPS, alikeAtStart: false, // n0 made what every node starts with: its clock and numbers are not the others'
  start: () => {
    resetUnique(); resetTreeIds();
    const w = new CheckedWorld(TREE_NODES, FIXED, { drop: 0, duplicate: 0 });
    seedSpaces(w, ["S1", "S2"]);
    const made: [string, string | null][] = [["a", null], ["b", null], ["c", "a"]];
    w.local(w.nodes[0]!, "new", (st, sp) => made.reduce((acc, [id, parent]) => createRow(acc, { table: NOTE, row: id }, sp, { parent, space: "S1", sort: `k-${id}` }), st));
    for (const m of [...w.sent]) w.ingest(w.node(m.to), m.items);
    return w;
  },
  choices: (n) => treeOps(n.store, TREE_KINDS),
  apply: applyTreeOp,
  // Nothing is lost, duplicated or held back here (FIXED, no clock skew) and every change is sent to every other node, so delivering each message not delivered
  // yet, oldest first, gives every node every write; checkConvergence says so for each run. StampedWorld.settle would also gossip whole stores until nothing
  // changes, which costs most of a run and adds nothing that this half asks about (the one-note half keeps it).
  settle: (w, delivered) => { w.sent.forEach((m, i) => { if (!delivered.has(i) && m.to !== "*") w.ingest(w.node(m.to), m.items); }); },
  failures: (w) => {
    const views = w.nodes.map((n) => treeView(n.store));
    return [
      ...(w as CheckedWorld).broken.map((b) => `(T) ${b.relation} on ${b.node}${b.what ? `: ${b.what}` : ""}`),
      ...w.nodes.filter((_, i) => views[i]!.shown !== views[0]!.shown).map((n) => `(T) the tree ${n.id} shows is not the tree n0 shows`),
      ...w.nodes.flatMap((n, i) => views[i]!.acrossCut.map((x) => `(T) XT4b on ${n.id}, in the tree after the 4.10 cut: live ${x} in the trash`)),
      // no checkOrderFree: the walk itself delivers every message to every node in every order, and replaying them into a fresh node is what the one-note
      // half asks (it was a third of this half's time)
      ...checkConvergence(w), ...checkAgainstOracle(w), ...checkNoLoss(w), ...checkCausality(w),
    ];
  },
  observe: (w) => {
    const v = treeView(w.nodes[0]!.store);
    if (v.loopCut) treeReached.loops++;
    if (v.orphans) treeReached.orphans++;
    if (w.writes.some((x) => x.kind === "restore")) treeReached.restores++;
  },
  name: (op) => op.kind === "reparent" ? `${op.note} under ${op.to ?? "top"}` : op.kind === "toSpace" ? `${op.note} to ${op.to}` : "note" in op ? `${op.kind} ${op.note}` : op.kind,
};
/** How many settled runs of the tree half reached each view: a loop the 4.10 cut changed, a note the 4.9 view put in the trash, a restore. */
const treeReached = { loops: 0, orphans: 0, restores: 0 };
/**
 * Which failures of a settled tree run are issue #2287, each judged on its own: the 4.10 cut puts a note back under its former parent, which is in the
 * trash, while the 4.9 view (which walks the merged parents, the loop included) keeps the note live (XT4b). Only that message; every other failure of
 * the same run, a relation, another tree on another node or a store check, is a new class.
 */
const issue2287Mark = () => (f: string) => /^\(T\) XT4b on n\d+, in the tree after the 4\.10 cut: /.test(f);

describe(`every interleaving of ${TREE_OPS} moves and trash changes to a tree of three notes in two spaces on ${TREE_NODES} nodes (any delivery order)`, () => {
  let result: ReturnType<typeof explore<TreeOp>> | undefined;
  beforeAll(() => { result = explore(TREE_HALF, issue2287Mark); }, 3_600_000);
  const run = () => result!;

  it("runs every interleaving and says how many", () => {
    const r = run();
    report("tree", TREE_HALF, r);
    expect(r.checked).toBeGreaterThan(0);
  });

  it("the views the tree is judged after are reached at all (loops the 4.10 cut changes, notes the 4.9 view puts in the trash, restores)", () => {
    run();
    console.info(`[stampedExhaustive] tree: ${treeReached.loops} settled runs with a loop the 4.10 cut changed, ${treeReached.orphans} with a note the 4.9 view put in the trash, ${treeReached.restores} with a restore`);
    expect(treeReached.loops, "XT1 is only evidence if some run made a loop to cut").toBeGreaterThan(0);
    expect(treeReached.orphans, "XT4 is only evidence if some run left a live note under a trashed one").toBeGreaterThan(0);
    expect(treeReached.restores).toBeGreaterThan(0);
  });

  it("every failure of every interleaving is of the class of issue #2287, judged failure by failure: no new class", () => {
    const other = run().failing.filter((f) => f.newClass.length);
    expect(other.map((f) => `${describeActs(TREE_HALF, f.acts)}: ${f.newClass.slice(0, 2).join("; ")}`)).toEqual([]);
  });

  // The control for the test above: a run that fails as #2287, settled, and then the trash write of the note the cut puts a note back under is taken out
  // of n1's store. The run still fails as #2287 on n0, and n1 differing from n0 must be judged a new class.
  if (TREE_NODES === 2 && TREE_OPS === 3) it("planted control: a lost write, in a run that holds #2287, is a new class", () => {
    const f = run().failing.find((x) => x.failures.some(issue2287Mark()));
    expect(f, "a run that fails as #2287").toBeDefined();
    const w = replay(TREE_HALF, f!.acts);
    TREE_HALF.settle(w, new Set());
    const n1 = w.nodes[1]!, victim = [...n1.store.keys()].find((k) => { const a = parseAddress(k); return a.table === NOTE && a.field === "trashed" && n1.store.get(k)!.some((c) => c.deleted); })!;
    const next = new Map(n1.store); next.delete(victim); n1.store = next;
    const failures = TREE_HALF.failures(w);
    expect(failures.some(issue2287Mark()), "the run still fails as #2287").toBe(true);
    expect(failures.filter((x) => !issue2287Mark()(x))).toContain("(1) n1 differs from n0");
  });

  // The signal that #2287 is settled lives at the default size, the smallest that fails today (3 changes: two moves that close a loop, and a trash
  // of the former parent the cut puts a note back under). A larger size may fail in other ways, so there only the test above runs.
  if (TREE_NODES === 2 && TREE_OPS === 3) it.fails("issue #2287: no interleaving fails (the 4.9 view walks the merged parents, the 4.10 cut puts a note back under a trashed one: XT4b)", () => {
    expect(run().failing.length).toBe(0);
  });
});
