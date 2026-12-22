// The relations BETWEEN units of a row (or between a row and another row) that the merge core does not know about, checked after EVERY merge step of the pure
// simulator (helpers/stampedSim/world.ts: StampedWorld, its faulty network, spine/stampedMerge's mergeStore). The table of relations and the proposal:
// docs/architecture/proposals/merge-cross-field-invariants-2026-11-19.md. Pure memory; no database.
//
// The notes, the local changes and the relations live in helpers/stampedSim/tree.ts (shared with the exhaustive run, stampedExhaustive.test.ts): the units the
// database has for this (content_nodes.parent, .space, .sort, the trash, spaces.deleted), every local change made the way the product's write paths make it,
// and the relations checked after every merge step, on the node that merged:
//   R1 parent × space      a note is in its parent's space (db/schema.sql content_nodes_check_space: at COMMIT, so a red here is a stalled bundle on a database)
//   R2 space × spaces.deleted   no note, live or in the trash, in a deleted space after the view of a space's deletion (services/spaces.ts deleteSpace refuses it locally)
//   R3 parent (cycles)     no loop after the 4.10 view (rules/moveCycle.ts resolveMoveCycles)
//   R4 trash × parent      no live note under a trashed one after the 4.9 view, in the tree after the 4.10 cut (rules/trash.ts trashOrphanedChildren)
//
//   MERGE_INVARIANT_SEED   pins the seed of the random run (default: the run's fresh seed PROPS_SEED, scripts/lib/testSeed.mjs; printed)
//   MERGE_INVARIANT_RUNS   seeds per random run (default 12), MERGE_INVARIANT_STEPS steps per seed (default 160)
// A relation in KNOWN_OPEN is red today: the random run counts it and does not fail on it; its seed is pinned below as a fixed `itFailsBecause` (with a test beside it
// that says exactly what breaks with that seed, so the `itFailsBecause` cannot pass for another reason). When the fix lands the `itFailsBecause` turns: take the relation off the list.
import { describe, expect, it } from "vitest";
import { itFailsBecause } from "../../../../scripts/lib/expectedFailure.mjs";
import { makeRng, type Rng } from "./helpers/distSim/rng.js";
import type { StampedWorld, SimNode } from "./helpers/stampedSim/world.js";
import { type Relation, type TreeKind, CheckedWorld, applyTreeOp, deletionWritten, randomTreeOp, resetTreeIds, seedSpaces, spaceDeleted, trashView, treeNotes, treeSpaces, linkOf } from "./helpers/stampedSim/tree.js";
import { resolveMoveCycles } from "../spine/stampedMerge/rules/moveCycle.js";
import { fixedCase, seedFrom } from "./helpers/propsConfig.js";

/** Red today; each has a pinned seed below. // ratchet:list merge-cross-field-known-open */
const KNOWN_OPEN: readonly Relation[] = [];

type Kind = Exclude<TreeKind, "restore">;
const MIX: readonly [Kind, number][] = [["new", 5], ["reparent", 5], ["toSpace", 4], ["trash", 2], ["deleteSpace", 1]];
type Step = { t: "op"; node: number; kind: Kind; p: [number, number, number] } | { t: "deliver"; n: number } | { t: "gossip"; a: number; b: number };

function apply(w: StampedWorld, n: SimNode, kind: Kind, p: [number, number, number]): void {
  const op = randomTreeOp(n.store, kind, p);
  if (op) applyTreeOp(w, n, op);
}

function steps(rng: Rng, count: number, nodes: number): Step[] {
  const total = MIX.reduce((a, [, x]) => a + x, 0);
  const kind = (): Kind => { let x = rng.next() * total; for (const [k, wgt] of MIX) if ((x -= wgt) < 0) return k; return "new"; };
  const out: Step[] = [];
  // every node starts with three notes in S1, one under another (made on n0 and delivered to all)
  for (let i = 0; i < 3; i++) out.push({ t: "op", node: 0, kind: "new", p: [i / 3, i === 2 ? 0 : 0.9, 0] });
  out.push({ t: "deliver", n: 9999 });
  while (out.length < count) {
    const node = rng.int(nodes);
    for (let i = 0, k = 1 + rng.int(4); i < k; i++) out.push({ t: "op", node, kind: kind(), p: [rng.next(), rng.next(), rng.next()] });
    const turn = rng.next();
    if (turn < 0.2) out.push({ t: "deliver", n: 1 + rng.int(6) });
    else if (turn < 0.35) { const a = rng.int(nodes); out.push({ t: "gossip", a, b: (a + 1 + rng.int(nodes - 1)) % nodes }); }
  }
  return out;
}

function runSeed(seed: number, count: number, nodes = 3): CheckedWorld {
  resetTreeIds();
  const rng = makeRng(seed);
  const w = new CheckedWorld(nodes, makeRng(seed ^ 0x5bd1e995));
  // three spaces every node holds from the start (made on n0 and delivered with the first notes)
  seedSpaces(w, ["S1", "S2", "S3"]);
  for (const s of steps(rng, count, nodes)) {
    w.step++;
    if (s.t === "op") apply(w, w.nodes[s.node]!, s.kind, s.p);
    else if (s.t === "deliver") w.deliver(s.n);
    else if (s.a !== s.b) { const a = w.nodes[s.a]!, b = w.nodes[s.b]!; w.ingest(b, [...a.store]); w.ingest(a, [...b.store]); }
  }
  w.settle();
  return w;
}
const firstOf = (w: CheckedWorld, r: Relation) => w.broken.find((b) => b.relation === r);

describe("relations between units hold after every merge step (pure simulator)", () => {
  const RUNS = Number(process.env.MERGE_INVARIANT_RUNS ?? 12), STEPS = Number(process.env.MERGE_INVARIANT_STEPS ?? 160);
  const base = seedFrom("MERGE_INVARIANT_SEED");

  it(`random seeds (MERGE_INVARIANT_SEED=${base}): no relation outside KNOWN_OPEN breaks; the known ones are counted`, () => {
    const seen = new Map<Relation, number>();
    for (let i = 0; i < RUNS; i++) {
      const seed = (base + i) >>> 0;
      const w = runSeed(seed, STEPS);
      for (const b of w.broken) seen.set(b.relation, (seen.get(b.relation) ?? 0) + 1);
      const fresh = w.broken.find((b) => !KNOWN_OPEN.includes(b.relation));
      if (fresh) throw new Error(`seed ${seed} (replay: MERGE_INVARIANT_SEED=${seed} MERGE_INVARIANT_RUNS=1): ${fresh.relation} broken on ${fresh.node} at step ${fresh.step}: ${fresh.what}. A finding: pin it as a fixed itFailsBecause case, do not retry.`);
    }
    console.info(`[mergeCrossFieldSim] seeds ${base}..${base + RUNS - 1}, ${STEPS} steps: ${[...seen].map(([r, n]) => `${r}: ${n} merge steps`).join("; ") || "nothing broken"}`);
  }, 120_000);

  // Pinned from the random run above (seed and step printed by it). Each pair: what breaks with that seed today, exactly; and the relation holding, `itFailsBecause`.
  // Fixed since: the seed that broke it stays, as a test that it holds (R1: migration 218, a note's space follows its tree).
  const FIXED: readonly { relation: Relation; seed: number; how: string }[] = [
    { relation: "R1 parent × space", seed: fixedCase(1, "the seed that found this relation"), how: "the space a note is in is derived from its tree (rules/space.ts); only a note at the top has a written space that counts" },
    { relation: "R2 note in a deleted space", seed: fixedCase(2, "the seed that found this relation"), how: "a space's deletion is shown only while no note, live or in the trash, is in it; the deletion stays written (migrations 218 and 247 spaces_show_deleted)" },
    { relation: "R4 live note under a trashed one after the 4.9 view", seed: fixedCase(2, "the seed that found this relation"), how: "the 4.9 view asks whether the deleter had seen the write that put the note under its parent (a move too), and a note under one it trashes goes with it" },
  ];
  for (const f of FIXED) {
    it(`seed ${f.seed}: ${f.relation} holds after every merge step (${f.how})`, () => {
      expect(firstOf(runSeed(f.seed, 160), f.relation)).toBeUndefined();
    });
  }
  const PINNED: readonly { relation: Relation; seed: number; why: string }[] = [];
  for (const pin of PINNED) {
    it(`seed ${pin.seed}, today: ${pin.relation} breaks`, () => {
      const hit = firstOf(runSeed(pin.seed, 160), pin.relation);
      expect(hit, `seed ${pin.seed} no longer breaks ${pin.relation}: if a fix landed, take it off KNOWN_OPEN and turn the itFailsBecause below`).toBeDefined();
    });
    itFailsBecause(/to be undefined/)(`seed ${pin.seed}, desired: ${pin.relation} holds after every merge step (fails: ${pin.why})`, () => {
      expect(firstOf(runSeed(pin.seed, 160), pin.relation)).toBeUndefined();
    });
  }
  it("the views the relations are checked after are reached at all (the model makes loops to cut, notes to put in the trash, spaces whose deletion is kept)", () => {
    // not vacuous: across fixed seeds the model closes loops that the 4.10 view has to cut, makes notes the 4.9 view has to put in the trash, and deletes spaces another
    // node moved a note into
    let loops = 0, orphans = 0, kept = 0;
    for (let seed = fixedCase(1, "fixed seeds: whether the model reaches these views at all, not a random run (that is the one above)"); seed <= 40; seed++) {
      const s = runSeed(seed, 160).nodes[0]!.store, all = treeNotes(s);
      loops += resolveMoveCycles(all.map((id) => linkOf(s, id))).fixes.length;
      kept += treeSpaces(s).filter((id) => deletionWritten(s, id) && !spaceDeleted(s, id)).length;
      orphans += trashView(s).fixes.length;
    }
    console.info(`[mergeCrossFieldSim] seeds 1..40: ${loops} loops the 4.10 view cut, ${orphans} notes the 4.9 view put in the trash, ${kept} spaces whose deletion the view kept`);
    expect(loops, "R3 is only evidence if the 4.10 view had loops to cut").toBeGreaterThan(0);
    expect(orphans).toBeGreaterThan(0);
    expect(kept, "R2 is only evidence if the view of a space's deletion had a space to keep").toBeGreaterThan(0);
  }, 120_000);
});
