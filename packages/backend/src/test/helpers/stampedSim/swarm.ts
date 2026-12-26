// Swarm over the uniform mix (scripts/lib/swarm.mjs) and what its runs are counted for. The built-to-conflict mixes are
// left whole, and so are the fixed cases, which call generateStampedSteps with the scenario itself.
import { makeRng } from "../distSim/rng.js";
import { swarmOn, type Tally } from "../propsConfig.js";
import { UNIFORM, type Scenario } from "./scenarios.js";
import type { OpKind, Step } from "./domain.js";
import type { StampedWorld } from "./world.js";
import { ruleActivity } from "./runner.js";

const KINDS = UNIFORM.mix.map(([kind]) => kind);
const NEEDS: Partial<Record<OpKind, readonly OpKind[]>> = {
  "note.restore": ["note.trash"], "tag.rename": ["tag.new"], "tag.trash": ["tag.new"], "view.rename": ["view.new"],
  "focus.end": ["focus.start"], "ref.config": ["ref.new"],
};

/**
 * Five seeds in a row take turns: one keeps the whole mix, and each of the other four leans on one of these groups (its
 * kinds are on and drawn four times as often; every other kind is on or off by chance). So any five consecutive seeds
 * reach every kind, and each rare state has a seed made for it.
 */
const FOCUS: ReadonlyArray<readonly OpKind[]> = [
  ["note.trash", "note.restore", "note.purge"],
  ["tag.new", "tag.rename", "tag.trash", "view.new", "view.rename"],
  ["note.slug", "note.publish", "note.system"],
  ["note.move", "focus.start", "focus.end", "ref.new", "ref.config"],
];
const LEAN = 4;

/** The scenario one seed runs. A function of the seed alone, so `PROPS_SEED=<seed> STAMPED_SIM_SEEDS=1` replays it. */
export function swarmScenario(sc: Scenario, seed: number): Scenario {
  const focus = FOCUS[(seed % (FOCUS.length + 1)) - 1];
  if (!focus) return sc;
  const rng = makeRng(seed ^ 0x2545f491);
  const draws = [1, ...KINDS.map(() => rng.next())];
  const on = new Set(swarmOn(KINDS, draws, { always: focus, needs: NEEDS }));
  return { ...sc, mix: sc.mix.filter(([kind]) => on.has(kind)).map(([kind, weight]) => [kind, focus.includes(kind) ? weight * LEAN : weight] as const) };
}

/** What one swarmed test must have reached: every kind of change drawn, and the network's three turns. Sure by the
 *  turns above (any five seeds), not by luck. */
export const SWARM_STATES: readonly string[] = [...KINDS.map((kind) => `drawn ${kind}`), "message delivered", "two nodes told each other everything", "clock moved on"];

/** What all the scenarios of a run together must have reached: a write of every kind of change (a restore or a focus end
 *  needs something to act on, which one scenario's five seeds do not always give), and every state the merge rules are
 *  about (runner.ts ruleActivity). The built-to-conflict scenarios make these many times over. */
export const RULE_STATES: readonly string[] = [
  ...KINDS.map((kind) => `change ${kind}`),
  "conflict left to a person", "row deleted for good",
  "4.2 same-name tags", "4.8 same-name views", "4.3 same slug", "4.4 running focus", "4.9a edit after delete", "4.9b orphan child",
  "4.9c rescue after a purge", "4.10 move cycle", "function_refs twice", "4.11 field conflicts", "4.12 body on both sides",
  "4.5 same id made twice", "genesis values that differ", "system writes beside a conflict",
];

export function countStampedRun(tally: Tally, w: StampedWorld, steps: readonly Step[]): void {
  for (const write of w.writes) tally.hit(`change ${write.kind}`);
  for (const s of steps) {
    if (s.t === "op") tally.hit(`drawn ${s.kind}`);
    else if (s.t === "deliver") tally.hit("message delivered", s.n);
    else if (s.t === "gossip") tally.hit("two nodes told each other everything");
    else tally.hit("clock moved on");
  }
  tally.hit("conflict left to a person", w.writes.filter((x) => x.conflictedBefore).length);
  tally.hit("row deleted for good", w.purges.length);
  for (const [state, n] of Object.entries(ruleActivity(w))) tally.hit(state, n);
}
