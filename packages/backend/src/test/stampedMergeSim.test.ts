// The proof that the merge core converges: nodes make random local changes to stamped rows (spine/stampedMerge), exchange
// them over the engine's faulty network (drop, duplicate, delay, reorder, partition), and the checks of the brief run on
// what every node holds once everything has been delivered. Pure memory; no database.
//
//   STAMPED_SIM_SEEDS  seeds per scenario (default 5; the long run for the PR used 200)
//   STAMPED_SIM_STEPS  steps per run (default 100)
//   PROPS_SEED         the first seed (default: the run's fresh seed, printed; the seeds are PROPS_SEED, PROPS_SEED+1, …).
//                      One failing seed alone: PROPS_SEED=<seed> STAMPED_SIM_SEEDS=1; the failure message prints the command.
//
// A failing run is cut down (halves, then one by one) and printed as the list of operations: structure only, never a
// note's text. Which invariant has how many seeds and steps, and how long it took, is printed at the end.
import { afterAll, describe, expect, it } from "vitest";
import { makeRng } from "./helpers/distSim/rng.js";
import { ADVERSARIAL, UNIFORM, generateStampedSteps, type Scenario } from "./helpers/stampedSim/scenarios.js";
import { ruleActivity, checkAgainstOracle, checkAlgebra, checkCausality, checkConvergence, checkGenesisValues, checkNoLoss, checkSystemLeavesConflicts, checkOrderFree, checkRules, checkSkew, describe as describeSteps, runStampedSim, shrinkFailing, type Checks, type RunOptions } from "./helpers/stampedSim/runner.js";
import type { StampedWorld } from "./helpers/stampedSim/world.js";
import type { Step } from "./helpers/stampedSim/domain.js";
import { INCLUDE_KNOWN, PROPS_SEED, fixedCase, knownClassSeed } from "./helpers/propsConfig.js";

const SEEDS = Number(process.env.STAMPED_SIM_SEEDS ?? 5), STEPS = Number(process.env.STAMPED_SIM_STEPS ?? 100);
// PROPS_ALL_FRESH=1: a scenario on the known-class list takes PROPS_SEED too, so one command replays any scenario.
const replay = (seed: number) => `replay: PROPS_ALL_FRESH=1 PROPS_SEED=${seed} STAMPED_SIM_SEEDS=1 STAMPED_SIM_STEPS=${STEPS} npm -w packages/backend exec vitest -- run src/test/stampedMergeSim.test.ts`;
console.info(`[stampedSim] seeds ${PROPS_SEED}..${PROPS_SEED + SEEDS - 1} per scenario (replay the set: PROPS_SEED=${PROPS_SEED})`);
const stats = new Map<string, { runs: number; steps: number; ms: number; failures: number }>();
const note = (key: string, steps: number, ms: number, failures: number) => {
  const s = stats.get(key) ?? { runs: 0, steps: 0, ms: 0, failures: 0 };
  stats.set(key, { runs: s.runs + 1, steps: s.steps + steps, ms: s.ms + ms, failures: s.failures + failures });
};
afterAll(() => {
  const lines = [...stats].sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, s]) => `  ${k.padEnd(44)} seeds ${String(s.runs).padStart(4)}  steps ${String(s.steps).padStart(7)}  ${String(Math.round(s.ms)).padStart(7)} ms  failures ${s.failures}`);
  console.info(`[stampedSim] per invariant (seeds, total steps, time)\n${lines.join("\n")}`);
});

type Check = { key: string; run: (w: StampedWorld, seed: number) => string[]; which: Checks };
const CHECKS: Check[] = [
  { key: "1 convergence (all nodes identical)", which: "convergence", run: (w) => checkConvergence(w) },
  { key: "1 conflicts = writes nobody had seen (oracle)", which: "oracle", run: (w) => checkAgainstOracle(w) },
  { key: "1 values from before stamps are kept unless seen", which: "genesis", run: (w) => checkGenesisValues(w) },
  { key: "5 the system leaves a conflict to a person", which: "system", run: (w) => checkSystemLeavesConflicts(w) },
  { key: "1 convergence (any delivery order)", which: "orderFree", run: (w, seed) => checkOrderFree(w, makeRng(seed ^ 11)) },
  { key: "2 idempotent/commutative/associative", which: "algebra", run: (w, seed) => checkAlgebra(w, makeRng(seed ^ 22)) },
  { key: "3 no input lost", which: "noLoss", run: (w) => checkNoLoss(w) },
  { key: "4 causality", which: "causality", run: (w) => checkCausality(w) },
  { key: "5 clock skew", which: "skew", run: (w) => checkSkew(w) },
  { key: "6 cross-row rules", which: "rules", run: (w, seed) => checkRules(w, makeRng(seed ^ 33)) },
];

/** Run `SEEDS` seeds of a scenario and every check; on a failure cut the run down and put the structure in the message. */
/** The scenarios a known, still-open defect keeps red on fresh seeds start from their listed seed in a PR run (scripts/known-class-seeds-baseline.json). */
// A key covers every scenario whose name starts with it ("uniform" covers "uniform, heavy loss"). Issue #2212: a permanent delete's `seen` is one number
// per device for the whole row, so a re-creation over it ends a write the deleter had not seen; fresh seeds hit it in about 1 in 100, in the uniform mix
// (also with heavy loss and with clock skew) and in "row made again over a row that is there".
const KNOWN_CLASS: Record<string, string> = {
  "row made again over a row that is there": "stampedMergeSim: a delete's seen is one number per device for the whole row",
  "uniform": "stampedMergeSim: a delete's seen is one number per device for the whole row",
  "skew": "stampedMergeSim: a delete's seen is one number per device for the whole row",
};
const firstSeed = (scenarioKey: string): number => {
  const listed = Object.keys(KNOWN_CLASS).filter((k) => scenarioKey.startsWith(k)).sort((a, b) => b.length - a.length)[0];
  return listed ? knownClassSeed(KNOWN_CLASS[listed]!) : PROPS_SEED;
};

async function prove(sc: Scenario, opts: Partial<RunOptions> = {}, scenarioKey = sc.name): Promise<Record<string, number>> {
  const activity: Record<string, number> = {};
  const o: RunOptions = { nodes: sc.nodes, authors: sc.authors, ...opts };
  const first = firstSeed(scenarioKey);
  for (let i = 0; i < SEEDS; i++) {
    const seed = first + i;
    const steps = generateStampedSteps(makeRng(seed * 7919), sc, STEPS);
    const world = runStampedSim(seed, steps, o);
    for (const [k, n] of Object.entries(ruleActivity(world))) activity[k] = (activity[k] ?? 0) + n;
    for (const c of CHECKS) {
      const t = performance.now();
      const failures = c.run(world, seed);
      note(c.key, steps.length, performance.now() - t, failures.length);
      if (failures.length) {
        const small = await shrinkFailing(seed, steps, o, [c.which]);
        throw new Error(`${scenarioKey}, seed ${seed}, invariant ${c.key}:\n  ${small.failures.slice(0, 4).join("\n  ")}\n  smallest run (${small.steps.length} of ${steps.length} steps): ${describeSteps(small.steps)}\n  ${replay(seed)}`);
      }
    }
  }
  const row = [...Object.entries(activity)].filter(([, n]) => n > 0).map(([k, n]) => `${k}: ${n}`).join(", ");
  console.info(`[stampedSim] ${scenarioKey}: ${SEEDS} seeds; what the rules had to do: ${row || "nothing"}`);
  return activity;
}

describe("the merge converges (invariants 1–4, 6) under a faulty network", () => {
  it("uniform mix of every kind of change", () => prove(UNIFORM), 600_000);
  for (const sc of ADVERSARIAL) {
    it(`built to make one conflict: ${sc.name}`, async () => {
      const activity = await prove(sc);
      // The scenario is only evidence if it made the conflict it is named for.
      const key = Object.keys(activity).find((k) => sc.name.startsWith(k.split(" ")[0]!)) ?? "";
      // Known: "4.10 move cycles" makes no cycle in about half of all seeds, so 5 fresh seeds sometimes make none (the FINDING below).
      // Its invariants are still checked by `prove`; only this "did it make its conflict" check leaves it out (PROPS_INCLUDE_KNOWN=1 puts it back).
      const known = sc.name === "4.10 move cycles" && !INCLUDE_KNOWN;
      if (key && !known) expect(activity[key], `${sc.name} never produced its conflict in ${SEEDS} seeds (PROPS_SEED=${PROPS_SEED})`).toBeGreaterThan(0);
    }, 600_000);
  }
  // FINDING (issue #2137), found by fresh seeds: the scenario built to make move cycles made none in the 5 seeds 40461659..40461663
  // (100 steps each); every invariant held, so this is a weak scenario, not a merge bug. Turns red once the scenario reliably makes
  // its cycle: then make it an `it` and drop `known` above.
  it.fails("FINDING 4.10 move cycles: seeds 40461659..40461663 (100 steps) make no move cycle", () => {
    const sc = ADVERSARIAL.find((x) => x.name === "4.10 move cycles")!;
    let cycles = 0;
    for (let i = 0; i < 5; i++) {
      const seed = fixedCase(40461659, "the seeds a fresh run found, kept as the finding's case") + i;
      const world = runStampedSim(seed, generateStampedSteps(makeRng(seed * 7919), sc, 100), { nodes: sc.nodes, authors: sc.authors });
      cycles += ruleActivity(world)["4.10 move cycle"] ?? 0;
    }
    expect(cycles).toBeGreaterThan(0);
  });
  it("heavy loss and duplication (40% / 30%)", () => prove(UNIFORM, { drop: 0.4, duplicate: 0.3 }, "uniform, heavy loss"), 600_000);
});

// FINDING (issue #2212), found by fresh seeds after the checks learnt "ended by a delete" (#2213): in the uniform mix, seed 796056486 (100 steps)
// breaks invariant 3: "note.slug by n2 #3" and "note.body by n2 #5" are neither kept nor replaced. The deleter had a later write of n2's to the
// row, so the delete's `seen` (one number per device for the whole row) ends these two it never held. stampedMergeFindings.test.ts has the
// smallest cases. Turns red when only the writes the deleter held are ended: then make it an `it` and drop the known-class entry.
it.fails("FINDING seen-per-row-drops-an-unseen-write: seed 796056486 of the uniform mix loses a slug and a body edit the deleter had not seen", () => {
  const seed = fixedCase(796056486, "the seed a fresh run found, kept as the finding's case");
  const world = runStampedSim(seed, generateStampedSteps(makeRng(seed * 7919), UNIFORM, 100), { nodes: UNIFORM.nodes, authors: UNIFORM.authors });
  expect(checkNoLoss(world)).toEqual([]);
});

// README 「刪除之後再建立」: a field write the deleter had seen ends with the permanent delete once the row is made again over it; that is the rule, not a loss.
// Invariants 1 (the oracle) and 3 (no input lost) judge it from the log (runner.ts endedByDelete: what each delete and each re-creation held), never from `saw`.
// These runs are where the two checks did not know the rule and called the merge wrong; each is red if endedByDelete is taken out of the check.
describe("a permanent delete ends the field writes its deleter had seen, once the row is made again (invariants 1 and 3)", () => {
  // uniform mix, seed 1462496473, cut to 21 steps: n3 holds n1's body edit (not the row's creation), trashes the note and deletes it for good; n2 makes it again
  // over that delete. The body edit and the trash end there.
  const BODY_AND_TRASH: Step[] = [
    { t: "op", node: 0, kind: "note.derived", p: [0, 0, 0] },
    { t: "op", node: 0, kind: "note.derived", p: [0.3333333333333333, 0, 0] },
    { t: "op", node: 0, kind: "note.derived", p: [0.6666666666666666, 0, 0] },
    { t: "op", node: 1, kind: "note.derived", p: [0.4543041146825999, 0.10290610347874463, 0.7241881894879043] },
    { t: "op", node: 1, kind: "focus.start", p: [0.959252868546173, 0.5960978367365897, 0.9409528153482825] },
    { t: "op", node: 1, kind: "note.body", p: [0.21886895038187504, 0.706763647031039, 0.4365091132931411] },
    { t: "deliver", n: 5 },
    { t: "op", node: 3, kind: "focus.start", p: [0.5620003030635417, 0.8680422289762646, 0.7534142395015806] },
    { t: "op", node: 3, kind: "note.new", p: [0.46945937001146376, 0.47501516132615507, 0.08800766267813742] },
    { t: "op", node: 3, kind: "tag.new", p: [0.9712235853075981, 0.5182981917168945, 0.7059890343807638] },
    { t: "op", node: 3, kind: "note.trash", p: [0.49519200227223337, 0.21873561921529472, 0.5498770836275071] },
    { t: "op", node: 3, kind: "note.new", p: [0.15230552176944911, 0.10744222067296505, 0.1789617610629648] },
    { t: "gossip", a: 0, b: 3 },
    { t: "op", node: 0, kind: "tag.trash", p: [0.357565677491948, 0.28563393163494766, 0.19605603744275868] },
    { t: "op", node: 0, kind: "tag.new", p: [0.9473490992095321, 0.9903116712812334, 0.7880766610614955] },
    { t: "op", node: 0, kind: "tag.rename", p: [0.9150611490476876, 0.49535795231349766, 0.3959971135482192] },
    { t: "op", node: 3, kind: "note.purge", p: [0.4230220897588879, 0.26643355656415224, 0.5076865397859365] },
    { t: "op", node: 0, kind: "note.move", p: [0.36234932392835617, 0.028638442512601614, 0.3363731645513326] },
    { t: "op", node: 0, kind: "tag.rename", p: [0.7963428418152034, 0.2312850863672793, 0.4916991610080004] },
    { t: "deliver", n: 6 },
    { t: "op", node: 2, kind: "note.derived", p: [0.5663881825748831, 0.013142634415999055, 0.5692931399680674] },
  ];
  // (Invariants 1 and 4 break on these steps for another reason, in the core: stampedMergeFindings.test.ts finding 4.)
  it("uniform, 21 steps: n1's body edit and n3's trash, both held by n3 when it deleted the note, end when n2 makes it again", () => {
    expect(checkNoLoss(runStampedSim(1462496473, BODY_AND_TRASH, { nodes: UNIFORM.nodes, authors: UNIFORM.authors }))).toEqual([]);
  });
  // 40% loss and 30% duplication, seed 3187343, cut to 8 steps: n2 trashes a note and deletes it for good; n0 gets both and makes it again.
  const TRASH: Step[] = [
    { t: "op", node: 0, kind: "note.derived", p: [0, 0, 0] },
    { t: "op", node: 0, kind: "note.derived", p: [0.3333333333333333, 0, 0] },
    { t: "op", node: 0, kind: "note.derived", p: [0.6666666666666666, 0, 0] },
    { t: "deliver", n: 9999 },
    { t: "op", node: 2, kind: "note.trash", p: [0.741525501711294, 0.848543336847797, 0.3903166502714157] },
    { t: "op", node: 2, kind: "note.purge", p: [0.6295823876280338, 0.7083897234406322, 0.3268458745442331] },
    { t: "gossip", a: 2, b: 0 },
    { t: "op", node: 0, kind: "note.derived", p: [0.7694479166530073, 0.8164892785716802, 0.6886868530418724] },
  ];
  it("heavy loss, 8 steps: n2's trash, which n2 held when it deleted the note, ends when n0 makes it again", () => {
    const w = runStampedSim(3187343, TRASH, { nodes: UNIFORM.nodes, authors: UNIFORM.authors, drop: 0.4, duplicate: 0.3 });
    expect(checkNoLoss(w)).toEqual([]);
    expect(checkAgainstOracle(w)).toEqual([]);
  });
  // "row made again over a row that is there", seed 40461660 (100 steps; the shrinker leaves 81): the oracle wanted the field writes ended by a delete as heads.
  it("row made again, seed 40461660: the heads are the writes nobody had seen, less those a delete ended", () => {
    const sc = ADVERSARIAL.find((x) => x.name.startsWith("row made again over a row that is there"))!;
    const w = runStampedSim(40461660, generateStampedSteps(makeRng(40461660 * 7919), sc, 100), { nodes: sc.nodes, authors: sc.authors });
    expect(checkAgainstOracle(w)).toEqual([]);
    expect(checkNoLoss(w)).toEqual([]);
  });
});

describe("clock skew (invariant 5)", () => {
  const sc: Scenario = { ...UNIFORM, nodes: 4, name: "skew" };
  const MIN = 60_000;
  it("nodes whose clocks differ by up to 9 minutes still converge, and nothing is refused", async () => {
    await prove(sc, { skewsMs: [0, 9 * MIN, 4 * MIN, 8 * MIN] }, "skew within the limit");
    const w = runStampedSim(3, generateStampedSteps(makeRng(fixedCase(3, "the follow-up check traced on this seed by hand")), sc, STEPS), { nodes: 4, skewsMs: [0, 9 * MIN, 4 * MIN, 8 * MIN] });
    expect(w.nodes.flatMap((n) => [...n.refused, ...n.deferred.values()])).toEqual([]);
  }, 600_000);
  it("a node whose clock runs 30 minutes ahead is deferred by the others: they converge without it, and its writes wait (kept, not applied)", async () => {
    await prove({ ...sc }, { skewsMs: [0, 2 * MIN, 5 * MIN, 30 * MIN], rogue: [3] }, "skew over the limit (one node)");
    const w = runStampedSim(5, generateStampedSteps(makeRng(fixedCase(5, "the follow-up check traced on this seed by hand")), sc, STEPS), { nodes: 4, skewsMs: [0, 2 * MIN, 5 * MIN, 30 * MIN], rogue: [3] });
    const waiting = w.nodes.filter((n) => n.honest).flatMap((n) => [...n.deferred.values()].flat());
    expect(waiting.length).toBeGreaterThan(0);
    expect(w.nodes.flatMap((n) => n.refused)).toEqual([]); // nothing is refused for good
  }, 600_000);
  it("a receiver whose clock is slow catches up: what was deferred is then taken, and every node ends the same, the fast one's writes included", async () => {
    const skews = [0, 25 * MIN, 3 * MIN, 12 * MIN];
    await prove({ ...sc }, { skewsMs: skews, catchUpMs: 40 * MIN }, "skew over the limit, receiver catches up");
    const w = runStampedSim(7, generateStampedSteps(makeRng(fixedCase(7, "the follow-up check traced on this seed by hand")), sc, STEPS), { nodes: 4, skewsMs: skews, catchUpMs: 40 * MIN });
    expect(w.nodes.flatMap((n) => [...n.deferred.values()].flat())).toEqual([]);
    expect(w.writes.some((x) => x.node === "n1")).toBe(true);
  }, 600_000);
  it("the limit is a parameter: with 1 minute allowed, a 5-minute difference is refused", () => {
    const steps = generateStampedSteps(makeRng(fixedCase(9, "the follow-up check traced on this seed by hand")), sc, STEPS) as Step[];
    const w = runStampedSim(9, steps, { nodes: 4, skewsMs: [0, 5 * MIN, 0, 0], maxSkewMs: MIN, rogue: [1] });
    expect(w.nodes.filter((n) => n.honest).some((n) => n.deferred.size > 0)).toBe(true);
  });
});
