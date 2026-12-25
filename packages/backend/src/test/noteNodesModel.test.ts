// Two to four nodes that write one note and hear each other one way at a time, in random order (helpers/noteNodesModel.ts: the real unit merge
// and the real view of the heads, in memory). The histories the public CI draws through real routes, without a database.
// Replay a red run: NOTE_NODES_SEED=<n>.
import { describe, expect, it } from "vitest";
import { makeRng } from "./helpers/distSim/rng.js";
import { play, randomSteps, type Step } from "./helpers/noteNodesModel.js";
import { seedFrom } from "./helpers/propsConfig.js";

const SEED = seedFrom("NOTE_NODES_SEED");
const RUNS = 1500;

describe("nodes that hear each other in random order", () => {
  it("all show the same, and a word no save changed is shown or offered", () => {
    const seen = { merged: 0, conflict: 0, savedOverOffered: 0 };
    // half long histories on two to four nodes, half the first four steps of two nodes: in a long one a version soon waits, its heads name two bases and the
    // view of one shared base ('conflict') is seldom reached
    for (let i = 0; i < 2 * RUNS; i++) {
      const short = i >= RUNS;
      const nodes = short ? 2 : 2 + (i % 3);
      const all = randomSteps(makeRng(SEED + i), nodes);
      const steps = short ? all.slice(0, 4) : all;
      const { views, missing, offeredToASave, premises, units } = play(steps, nodes);
      const where = `NOTE_NODES_SEED=${SEED} run ${i}\n${JSON.stringify(steps)}`;
      for (const view of views) expect(view, where).toEqual(views[0]);
      expect(missing, where).toEqual([]);
      expect(premises, where).toEqual([]);
      // one set of heads on every node, whatever order they heard in and however often
      for (const unit of units) expect(unit, where).toEqual(units[0]);
      if (views[0]!.kind === "merged") seen.merged++;
      if (views[0]!.kind === "conflict") seen.conflict++;
      if (offeredToASave.length > 0) seen.savedOverOffered++;
    }
    expect(seen.merged, `NOTE_NODES_SEED=${SEED}`).toBeGreaterThan(0);
    expect(seen.conflict, `NOTE_NODES_SEED=${SEED}`).toBeGreaterThan(0);
    expect(seen.savedOverOffered, `NOTE_NODES_SEED=${SEED}`).toBeGreaterThan(0);
  });

  const [A, B, C] = [0, 1, 2];
  const save = (at: number, where: number, word: string): Step => ({ save: at, where, how: "before", word });

  // The history of the public CI's NOTE_MERGE_SEED=1893619882, cut to what it needs. By lines both words stay; by paragraphs
  // (PR #3211) B sees a conflict that shows its own paragraph, and its last save drops C's word.
  it("both change one paragraph, one of them then saves another: by lines both words stay", () => {
    const { views, missing } = play([save(C, 0.6, "Cw"), save(B, 0.6, "Bw"), { from: C, to: B }, save(B, 0, "Bx")], 3);
    expect(missing).toEqual([]);
    expect(views[0]!.text).toContain("Bw Cw Third paragraph.");
  });

  // A's version waits to be chosen (the heads name two bases). C's next save does not end it (migration 325).
  it("a save over a view that asks for a decision keeps the other side's words", () => {
    const steps = [save(A, 0.9, "Aw"), save(C, 0.3, "Cw1"), save(C, 0, "Cw2"), { from: A, to: C }, save(C, 0.6, "Cw3")];
    expect(play(steps, 3).missing).toEqual([]);
  });

  // Two nodes writing in turn, the later writer changing each round: copies of a kept version written again by each node come together.
  it("forty rounds in turn: the heads held grow by one text a round, not by copies", () => {
    const steps: Step[] = [save(A, 0.6, "Aw"), save(B, 0.6, "Bw"), { from: A, to: B }, { from: B, to: A }];
    for (let round = 0; round < 40; round++) {
      const [first, second] = round % 2 ? [B, A] : [A, B];
      steps.push(save(first, 0, `x${round}x`), save(second, 0, `y${round}y`), { from: A, to: B }, { from: B, to: A });
    }
    const { missing, mostHeads } = play(steps, 2);
    expect(missing).toEqual([]);
    expect(mostHeads).toBeLessThanOrEqual(2 * 43);
  });
});
