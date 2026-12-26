// A seeded generator must be replayable: one seed, run twice on fresh databases, draws the same writes on the same rows. Otherwise a red seed found by
// the fresh-seed runs can neither be replayed nor pinned as a fixed case (docs/agents/testing.md, the seed rule). The rows a generator picks from are
// read back from a database whose ids the server or randomUUID made, so every seeded pick orders them by a name the run gave them
// (helpers/distSim/rng.ts inSeedOrder). This file runs the generator twice per seed and compares what it did, written in those names, never in ids.
// A new seed each run unless PROPS_SEED names one; it is printed.
// SAFETY: databases made from the migrated template (PGlite, or new databases on a `_test` server); nothing shared is touched.
import { afterEach, describe, expect, it } from "vitest";
import { namedState } from "./helpers/namedState.js";
import { RealNode, onNode } from "./helpers/distSim/realNode.js";
import { buildSourceWorld, capture, fillFrom, openNode } from "./helpers/stampedWorld.js";
import { ALL_TABLES, admit, exchange, makeRng, markWorld, peerOf, resetRowTurns, writeEachOp, writeEachRowKind, writeFor } from "./helpers/stampedBundleWorld.js";
import { setModulesOn } from "./helpers/setModulesOn.js";
import { PROPS_SEED } from "./helpers/propsConfig.js";

const SEED = PROPS_SEED;
console.log(`[seedReplay] seed ${SEED} (replay: PROPS_SEED=${SEED})`);

const isTestDb = /_test\b/.test(process.env.DATABASE_URL ?? "");
const open: RealNode[] = [];
afterEach(async () => { for (const n of open.splice(0)) await n.close().catch(() => undefined); });

/** One run of the generator from `seed`: A holds the world, B joins it by snapshot; A writes, B takes it and writes over A's rows too, A takes that and writes
 *  again, then each op and each row kind once (so every pick over rows with server-made ids is reached whatever the seed). Returns the trace and A's state. */
async function runOnce(seed: number): Promise<{ trace: string[]; state: Record<string, string[]> }> {
  resetRowTurns();
  const [na, nb] = [await openNode("a"), await openNode("b")];
  open.push(na, nb);
  const world = await buildSourceWorld(na);
  const a = peerOf("A", na, world);
  await markWorld(a);
  const cap = await capture(na, world, 12_000);
  await fillFrom(nb, world, cap);
  const b = peerOf("B", nb, world);
  await admit(a, b);
  await admit(b, a);
  for (const p of [a, b]) await onNode(p.node, () => setModulesOn(p.ws, null));
  const trace: string[] = [];
  const rng = makeRng(seed);
  await writeFor(a, rng, 30, { weights: ALL_TABLES, trace });
  await exchange(a, b);
  await writeFor(b, rng, 30, { weights: ALL_TABLES, trace });
  await exchange(b, a);
  await writeFor(a, rng, 20, { weights: ALL_TABLES, trace });
  await writeEachOp(a, rng, ["tagMake", "tag", "untag", "point", "unpoint", "attr", "unattr", "trash", "purge", "recreate"], trace);
  await writeEachRowKind(a, rng, trace);
  const state = await namedState(a);
  for (const n of open.splice(0)) await n.close();
  return { trace, state };
}

describe.skipIf(!isTestDb)("a seed decides what the generator picks (helpers/stampedBundleWorld.ts writeFor)", () => {
  it("two runs of one seed on fresh nodes make the same writes on the same rows, and leave the same rows", async () => {
    const first = await runOnce(SEED);
    const second = await runOnce(SEED);
    expect(second.trace).toEqual(first.trace);
    expect(second.state).toEqual(first.state);
    // the run reached picks among rows whose ids the server made (pointers, attributes, feeds, mutes, calendars, tags, actors): a pass is not an empty one.
    // These are reached whatever the seed (the last writes do each once); untag and recreate are counted, a seed may draw none that writes.
    const reached = (what: string) => first.trace.filter((line) => line.includes(`: ${what} `) && !line.endsWith("refused")).length;
    for (const what of ["unpoint", "unattr", "row feed", "row mute", "row calendar", "row moduleSettings", "row config", "row member",
      "row pref", "row review", "row focus", "row suggestion", "row binding", "row operator"]) {
      expect(reached(what), `no ${what} in\n${first.trace.join("\n")}`).toBeGreaterThan(0);
    }
    console.info(`[seedReplay] ${first.trace.length} writes; untag ${reached("untag")}, recreate ${reached("recreate")}, tag ${reached("tag")}`);
  }, 600_000);
});
