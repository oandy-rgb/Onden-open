// The database against the model after EVERY step (helpers/stampedDbVsModel.ts says how): three nodes write at random through the routes (the generator of
// stampedSawThreeNodes, stampedBundleWorld.ts writeFor: notes made, edited, moved — cycles included —, trashed, untrashed, deleted for good, made again under
// their id; tags, values, cards, pointers and the other tables' rows) and exchange in random pairs, every direction; each node's model takes the same writes and
// exchanges. A red names the step, the node, what the step did, the first unit where the database leaves the model, and the replay command.
// A fresh seed each run (ONDEN_STEPWISE_SEED replays one); a red from a new seed is a finding, never a flake: do not run it again to get a green.
import { afterEach, beforeEach, describe, it } from "vitest";
import { RealNode } from "./helpers/distSim/realNode.js";
import { ALL_TABLES, makeRng, resetRowTurns, threePeers, writeFor, type Peer } from "./helpers/stampedBundleWorld.js";
import { Lockstep } from "./helpers/stampedDbVsModel.js";

const isTestDb = /_test\b/.test(process.env.DATABASE_URL ?? "");
const open: RealNode[] = [];
afterEach(async () => { for (const n of open.splice(0)) await n.close().catch(() => undefined); });
beforeEach(() => resetRowTurns());

const BASE = Number(process.env.ONDEN_STEPWISE_SEED ?? Date.now() % 1_000_000);
const HISTORIES = Number(process.env.ONDEN_STEPWISE_RUNS ?? 2);
const STEPS = Number(process.env.ONDEN_STEPWISE_STEPS ?? 80);
// the weights of stampedSawThreeNodes (purges, moves and remakes up), every table on
const WEIGHTS = { ...ALL_TABLES, create: 18, move: 16, purge: 14, recreate: 10, trash: 10, undelete: 4 };

/** One random history of `STEPS` steps: about three local writes to each exchange (writes made apart are what the merge has to judge), then every pair both ways until a round stores nothing. */
async function runHistory(seed: number, steps = STEPS): Promise<void> {
  const peers = await threePeers(open);
  const rng = makeRng(seed);
  const l = await Lockstep.start(peers);
  const writeOn = (p: Peer) => l.local(p, async () => { const trace: string[] = []; await writeFor(p, rng, 1, { weights: WEIGHTS, trace }); return trace[0] ?? null; });
  for (let i = 0; i < steps; i++) {
    const x = rng.pick(peers);
    if (rng.chance(0.75)) await writeOn(x);
    else await l.exchange(x, rng.pick(peers.filter((p) => p !== x)));
  }
  for (let r = 0; r < 3; r++) for (const x of peers) for (const y of peers) if (x !== y) await l.exchange(x, y);
  const c = l.coverage, kinds = l.log.map((line) => /^\d+\. [ABC]: (\w+)/.exec(line)?.[1] ?? "exchange");
  const count = (k: string) => kinds.filter((x) => x === k).length;
  console.log(`[stepwise] seed ${seed}: ${l.steps} steps (${count("exchange")} exchanges, ${count("purge")} purges, ${count("recreate")} made again, ${count("move")} moves, ${count("trash")} trashed, ${count("undelete")} untrashed); `
    + `${c.checks} checks over ${c.rows} rows: ${c.dead} dead, ${c.madeAgain} made again, ${c.rescue} rescue entries, ${c.pending} waiting, ${c.hanging} units of hanging rows`);
}

describe.skipIf(!isTestDb)("the database shows what the model shows, after every step of a random three-node history", () => {
  for (let k = 0; k < HISTORIES; k++) {
    const seed = BASE + k;
    it(`seed ${seed} (replay: ONDEN_STEPWISE_SEED=${seed} ONDEN_STEPWISE_RUNS=1 npx vitest run src/test/stampedDbVsModel.integration.test.ts)`, async () => {
      try { await runHistory(seed); } catch (e) { (e as Error).message = `seed ${seed} (replay: ONDEN_STEPWISE_SEED=${seed} ONDEN_STEPWISE_RUNS=1 npx vitest run src/test/stampedDbVsModel.integration.test.ts)\n${(e as Error).message}`; throw e; }
    }, 900_000);
  }
});
