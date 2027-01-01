// Small-scope exhaustive check of the REAL merge core (spine/stampedMerge): every interleaving of a few local changes and of the deliveries of the
// messages they send, on the simulator's own world (helpers/stampedSim/world.ts StampedWorld) and judged by the simulator's own checks. No seed, no
// random step generator: the same sizes always run the same interleavings. The properties are those of
// docs/architecture/proposals/sync-exchange-properties-2026-12-01.md (XS3 no silent loss, XS4 no resurrection, XE1 convergence; XT1–XT4, XT7 for the
// tree), the abstract models of the same rules are docs/architecture/models/exchange.qnt and tree.qnt. Two halves, each an `Alphabet` (below): one note,
// and a tree of notes in spaces.
//
// The one-note alphabet (helpers/stampedSim/exhaustive.ts noteHalf): on each node, make note "a" (only when the node does not hold it alive: a first creation,
// a derived id made on a second node, or a note made again after a permanent delete: a new generation), change its title, change its slug (a field the creation
// does not set), put a card on it and take it off (a row that belongs to the note), delete it for good, set aside the first write of its rescue list; and
// deliver one message (one node's local change, sent to one other node) that has not been delivered yet. A run is checked after every node has had every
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
//   STAMPED_EXHAUSTIVE_NODES  nodes (default 2)       STAMPED_EXHAUSTIVE_OPS  local changes per run (default 5)
//   STAMPED_EXHAUSTIVE_TREE_NODES, STAMPED_EXHAUSTIVE_TREE_OPS  the same for the tree half (default 2 nodes, 3 changes)
// The larger sizes (one note: 3 nodes and 4 changes, 2 nodes and 6; the tree: 3 nodes and 3 changes, 2 nodes and 4) take minutes to hours and run in the
// daily schedule (ci.yml scheduled-unit, each with `-t` for its half), not here. The one-note walk in pieces (below its own describe) has its own sizes. STAMPED_EXHAUSTIVE_SHARD=<i>/<n> walks one of n shares of the one-note
// half, for running a large size as n processes side by side.
//
// The one-note half is judged by generations (docs/architecture/proposals/permanent-delete-redesign-2026-12-03.md §6.2, batch 1): a write is ended only when its
// generation is dead and that generation's delete held it, or a person set it aside (helpers/stampedSim/runner.ts endedByDelete, from the log); nothing fails,
// at every size (the old judge's issue #2212 and its 186 interleavings are gone with the rule they came from). Whether the checks would see a broken core is
// stampedExhaustivePlanted.test.ts: the proposal's negative controls, each planted and each turning this walk red. Nothing fails in the tree half either, at
// every size: the 4.9 view reads the tree after the 4.10 cut, as the space does (see its describe). Pure memory; no database.
import { beforeAll, describe, expect, it } from "vitest";
import type { StampedWorld } from "./helpers/stampedSim/world.js";
import { CheckedWorld, type TreeKind, type TreeOp, applyTreeOp, cutTree, isTrashed, parentOf, resetTreeIds, seedSpaces, shownTrashed, trashAcrossCut, treeForTrash, treeNotes, treeOps, treeView } from "./helpers/stampedSim/tree.js";
import { trashOrphanedChildren } from "../spine/stampedMerge/rules/trash.js";
import type { ShownParents } from "../spine/stampedMerge/rules/space.js";
import { NOTE, resetUnique } from "./helpers/stampedSim/domain.js";
import { checkAgainstOracle, checkCausality, checkConvergence, checkNoLoss } from "./helpers/stampedSim/runner.js";
import { FIXED, type Alphabet, type NoteAct, describeActs, explore, noteHalf, report } from "./helpers/stampedSim/exhaustive.js";
import { createRow, parseAddress } from "../spine/stampedMerge/store.js";

const NODES = Number(process.env.STAMPED_EXHAUSTIVE_NODES ?? 2), OPS = Number(process.env.STAMPED_EXHAUSTIVE_OPS ?? 5);
const TREE_NODES = Number(process.env.STAMPED_EXHAUSTIVE_TREE_NODES ?? 2), TREE_OPS = Number(process.env.STAMPED_EXHAUSTIVE_TREE_OPS ?? 3);

const NOTE_HALF = noteHalf(NODES, OPS);
/** STAMPED_EXHAUSTIVE_SHARD=<i>/<n>: walk the i-th of n shares of the one-note half (helpers/stampedSim/exhaustive.ts `explore`); n processes together walk all of it. */
/** A value that does not name a share (`4/4`, `a/4`) throws: else every subtree below the share depth would be skipped and the shorter prefixes would pass alone. */
function shardOf(text: string | undefined): { index: number; count: number } | undefined {
  if (text === undefined || text === "") return undefined;
  const m = /^(\d+)\/(\d+)$/.exec(text), index = Number(m?.[1]), count = Number(m?.[2]);
  if (!m || count < 1 || index >= count) throw new Error(`STAMPED_EXHAUSTIVE_SHARD=${text}: expected <i>/<n> with 0 ≤ i < n`);
  return { index, count };
}
const shard = shardOf(process.env.STAMPED_EXHAUSTIVE_SHARD);
/** No failure is a known issue's, in either half. */
const NONE_KNOWN = () => () => false;

describe(`every interleaving of ${OPS} changes to one note on ${NODES} nodes (make, title, slug, card on and off, delete for good, make again, set aside; any delivery order)`, () => {
  // walked once for the tests (vitest shuffles their order); the larger daily sizes take minutes
  let result: ReturnType<typeof explore<NoteAct>> | undefined;
  beforeAll(() => { result = explore(NOTE_HALF, NONE_KNOWN, { shard }); }, 14_400_000);
  const run = () => result!;

  it("runs every interleaving and says how many", () => {
    const r = run();
    report(shard ? `one note, share ${shard.index + 1} of ${shard.count}` : "one note", NOTE_HALF, r);
    expect(r.checked).toBeGreaterThan(0);
  });

  it("no interleaving fails: every write is a head of its generation, rescued, pending, seen by a later write of its generation, or ended by its generation's delete or a person", () => {
    expect(run().failing.map((f) => `${describeActs(NOTE_HALF, f.acts)}: ${f.failures.slice(0, 2).join("; ")}`)).toEqual([]);
  });
});

// ── one note, delivered in pieces and checked after every step ───────────────────────────────────────────
// Proposal §6.2 「送達」 and §7 batch 1: the walk above hands a local change over whole (out of causal order, but never split), and judges a run only once it is
// settled. Here every unit of a message (one field, the row's life events `*`, or its set-asides) is its own delivery, in any order, and every node's view is
// checked after EVERY action, the deliveries after the last change included (runner.ts checkViewsNow: a write a node was handed leaves its view only when a
// delete or a set-aside that held it is there too, so a delete ends only what its deleter held (XS3) and with no delete nothing a node was handed is gone; every
// head shown is of the node's current generation and not ended). The alphabet adds the rename (title and slug under one stamp: two units of one change, which
// arrive apart here) and leaves out the card. Settled runs are judged as above.
//   STAMPED_EXHAUSTIVE_PIECES_NODES, STAMPED_EXHAUSTIVE_PIECES_OPS  the size (default 2 nodes, 4 changes, 35 s); 3 × 3 and 2 × 5 run in the daily schedule
//   (ci.yml scheduled-unit; 2 and 44 minutes), 3 × 4 (more than 15 hours) nowhere. STAMPED_EXHAUSTIVE_SHARD shares this walk the same way (select the describe with `-t "on its own"`).
const PIECES_NODES = Number(process.env.STAMPED_EXHAUSTIVE_PIECES_NODES ?? 2), PIECES_OPS = Number(process.env.STAMPED_EXHAUSTIVE_PIECES_OPS ?? 4);
export const PIECES_KINDS: readonly NoteAct[] = ["note.derived", "note.title", "note.slug", "note.rename", "note.purge", "rescue.dismiss"];
const PIECES_HALF = noteHalf(PIECES_NODES, PIECES_OPS, PIECES_KINDS, { pieces: true, everyStep: true });

describe(`every interleaving of ${PIECES_OPS} changes to note a in pieces on ${PIECES_NODES} nodes, each unit of a change delivered on its own, every step checked (make, title, slug, rename, delete for good, make again, set aside)`, () => {
  let result: ReturnType<typeof explore<NoteAct>> | undefined;
  beforeAll(() => { result = explore(PIECES_HALF, NONE_KNOWN, { shard }); }, 14_400_000);
  const run = () => result!;

  it("runs every interleaving and says how many", () => {
    const r = run();
    report(shard ? `one note in pieces, share ${shard.index + 1} of ${shard.count}` : "one note in pieces", PIECES_HALF, r);
    expect(r.checked).toBeGreaterThan(0);
  });

  it("no step of any interleaving fails: no node's view loses a write it was handed before a delete or a set-aside that held it reached it, and every settled run passes the checks above", () => {
    expect(run().failing.map((f) => `${describeActs(PIECES_HALF, f.acts)}: ${f.failures.slice(0, 2).join("; ")}`)).toEqual([]);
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
/** The world after `steps` (each "n<node>:<name of the change>"), every message then delivered: a run written out by hand. */
function treeRun(steps: readonly string[]): StampedWorld {
  const w = TREE_HALF.start(), first = w.sent.length;
  for (const step of steps) {
    const [, node, name] = /^n(\d+):(.+)$/.exec(step)!;
    const n = w.nodes[Number(node)]!, op = TREE_HALF.choices(n).find((o) => TREE_HALF.name(o) === name);
    expect(op, `${step} is a change n${node} can make`).toBeDefined();
    TREE_HALF.apply(w, n, op!);
  }
  TREE_HALF.settle(w, new Set([...Array(first).keys()]));
  return w;
}
/** The smallest run of issue #2287: two moves that close a loop, and a trash of the note the 4.10 cut puts a note back under (c's former parent a). */
const ISSUE_2287 = ["n0:b under c", "n1:c under b", "n1:trash a"] as const;

describe(`every interleaving of ${TREE_OPS} moves and trash changes to a tree of three notes in two spaces on ${TREE_NODES} nodes (any delivery order)`, () => {
  let result: ReturnType<typeof explore<TreeOp>> | undefined;
  beforeAll(() => { result = explore(TREE_HALF, NONE_KNOWN); }, 3_600_000);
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

  // Issue #2287 was the only class that failed here (5 runs at this size, 93 at 3 nodes and 3 changes, 249 at 2 nodes and 4): the 4.9 view walked the merged
  // parents while the shown tree is the one after the 4.10 cut. The three views now read one tree (rules/space.ts), so every size runs this.
  it("no interleaving fails: every node shows the same tree, with no loop, every note in its parent's space, and no live note under a trashed one (XT1–XT4b)", () => {
    expect(run().failing.map((f) => `${describeActs(TREE_HALF, f.acts)}: ${f.failures.slice(0, 2).join("; ")}`)).toEqual([]);
  });
});

describe("the tree after the 4.10 cut is the one the 4.9 view reads (issue #2287)", () => {
  it("the smallest run of #2287: the cut puts c back under a, which is in the trash, so c (and b under it) are shown in the trash with a, on both nodes", () => {
    const w = treeRun(ISSUE_2287);
    for (const n of w.nodes) {
      expect(trashAcrossCut(n.store), n.id).toEqual([]);
      expect(cutTree(n.store).get("c"), `${n.id}: the cut puts c back where it was`).toBe("a");
      expect([...shownTrashed(n.store)].sort(), n.id).toEqual(["a", "b", "c"]);
    }
    expect(TREE_HALF.failures(w)).toEqual([]);
  });

  // The controls: the check above is not empty by construction. A view that walks the merged parents (the one before #2287) is caught on the same run, and so
  // is a write lost on one node.
  it("control: a 4.9 view that walks the merged parents leaves c live under a in the shown tree, and the check says so", () => {
    const s = treeRun(ISSUE_2287).nodes[0]!.store;
    // rules/trash.ts refuses parents with a loop, so that view is written out here: trashed when some note up the merged parents is
    const under = (id: string, walked = new Set<string>()): boolean => {
      const p = parentOf(s, id);
      return p !== null && !walked.has(p) && (isTrashed(s, p) || under(p, walked.add(p)));
    };
    const trashed = new Set(treeNotes(s).filter((id) => isTrashed(s, id) || under(id)));
    expect(trashAcrossCut(s, trashed)).toEqual(["b under a", "c under a"]);
  });

  it("control: a trash write lost on n1 is a failure", () => {
    const w = treeRun(ISSUE_2287);
    const n1 = w.nodes[1]!, victim = [...n1.store.keys()].find((k) => { const a = parseAddress(k); return a.table === NOTE && a.field === "trashed" && n1.store.get(k)!.some((c) => c.deleted); })!;
    const next = new Map(n1.store); next.delete(victim); n1.store = next;
    expect(TREE_HALF.failures(w)).toContain("(1) n1 differs from n0");
  });
});
