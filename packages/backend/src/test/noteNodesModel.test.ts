// Two to four nodes that write one note and hear each other one way at a time, in random order (helpers/noteNodesModel.ts: the real unit merge
// and the real view of the heads, in memory). The histories the public CI draws through real routes, without a database.
// Replay a red run: NOTE_NODES_SEED=<n>.
import { describe, expect, it } from "vitest";
import { itFailsBecause } from "../../../../scripts/lib/expectedFailure.mjs";
import { makeRng } from "./helpers/distSim/rng.js";
import { play, randomSteps, type Step } from "./helpers/noteNodesModel.js";
import { INCLUDE_KNOWN, seedFrom } from "./helpers/propsConfig.js";

const SEED = seedFrom("NOTE_NODES_SEED");
const RUNS = 1500;

describe("nodes that hear each other in random order", () => {
  it("all show the same, and a word no save changed is shown or offered", () => {
    const seen = { merged: 0, conflict: 0, endedBySave: 0 };
    for (let i = 0; i < RUNS; i++) {
      const nodes = 2 + (i % 3);
      const steps = randomSteps(makeRng(SEED + i), nodes);
      const { views, missing, endedBySave } = play(steps, nodes);
      const where = `NOTE_NODES_SEED=${SEED} run ${i}\n${JSON.stringify(steps)}`;
      for (const view of views) expect(view, where).toEqual(views[0]);
      // KNOWN (below): what a save over a view ends is not asked for here. The change that makes a save keep the version nobody chose
      // (fix/save-keeps-undecided-version) takes this exclusion, the `endedBySave` count and the FINDING out together.
      expect(missing.filter((w) => INCLUDE_KNOWN || !endedBySave.includes(w)), where).toEqual([]);
      if (views[0]!.kind === "merged") seen.merged++;
      if (views[0]!.kind === "conflict") seen.conflict++;
      if (missing.length > 0) seen.endedBySave++;
    }
    expect(seen.merged, `NOTE_NODES_SEED=${SEED}`).toBeGreaterThan(0);
    expect(seen.conflict, `NOTE_NODES_SEED=${SEED}`).toBeGreaterThan(0);
    expect(seen.endedBySave, `NOTE_NODES_SEED=${SEED}`).toBeGreaterThan(0);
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

  // A's version waits to be chosen (the heads name two bases). C's next save ends it: in no node's text, and no view offers it.
  itFailsBecause(/expected \[ 'Aw' \] to deeply equal \[\]/)("FINDING: a save over a view that asks for a decision leaves the other side's words out", () => {
    const steps = [save(A, 0.9, "Aw"), save(C, 0.3, "Cw1"), save(C, 0, "Cw2"), { from: A, to: C }, save(C, 0.6, "Cw3")];
    expect(play(steps, 3).missing).toEqual([]);
  });
});
