// A recorded run (helpers/operationTrace.ts) is replayed without the generator (helpers/replayTrace.ts).
//   - Every file of src/test/traces/ is a pinned finding: replayed on a new world and judged by the property it names (helpers/traceChecks.ts). To pin what
//     a random test found, move the file its red run wrote there.
//   - ONDEN_TRACE=<file> replays one more (the path a red run prints; a CI run's is in its test-results artifact, under traces/).
//   - The replayer itself: a run drawn here, replayed on two new worlds, leaves on each what the run left.
// SAFETY: databases made from the migrated template (PGlite, or new databases on a `_test` server); nothing shared is touched.
import { readFileSync, readdirSync } from "node:fs";
import { basename, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { RealNode, onNode } from "./helpers/distSim/realNode.js";
import { namedState } from "./helpers/namedState.js";
import { recording, traced, type Trace } from "./helpers/operationTrace.js";
import { PROPS_SEED } from "./helpers/propsConfig.js";
import { replayTrace, TraceDiverged } from "./helpers/replayTrace.js";
import { ALL_TABLES, bundleFor, exchange, makeRng, purgeAsOwner, resendAll, resetRowTurns, rolesOf, take, threePeers, withClockAhead, writeEachOp, writeEachRowKind, writeFor, type Peers } from "./helpers/stampedBundleWorld.js";
import { CHECKS } from "./helpers/traceChecks.js";

const isTestDb = /_test\b/.test(process.env.DATABASE_URL ?? "");
const open: RealNode[] = [];
const close = async () => { for (const n of open.splice(0)) await n.close().catch(() => undefined); };
afterEach(close);

const PINNED_DIR = resolve(fileURLToPath(import.meta.url), "../traces");
const pinned = [
  ...readdirSync(PINNED_DIR).filter((f) => f.endsWith(".json")).map((f) => resolve(PINNED_DIR, f)),
  ...(process.env.ONDEN_TRACE ? [resolve(process.env.ONDEN_TRACE)] : []),
];

const stateOf = async (peers: Peers) => Promise.all(peers.map(namedState));

/** A run that reaches every kind of step: route calls (refused ones too), row writes, a permanent delete of the node's own, bundles taken late, everything
 *  sent again, and a clock that runs ahead. */
async function drawRun(seed: number): Promise<{ trace: Trace; state: Awaited<ReturnType<typeof stateOf>> }> {
  resetRowTurns();
  const peers = await threePeers(open);
  const [a, b, c] = [peers[0]!, peers[1]!, peers[2]!];
  const rng = makeRng(seed);
  const trace = await traced({ check: "saw", seed, peers: peers.map((p) => p.name), roles: rolesOf(peers) }, async () => {
    for (const p of peers) await writeFor(p, rng, 25, { weights: ALL_TABLES });
    await writeEachOp(a, rng, ["tagMake", "tag", "untag", "point", "unpoint", "attr", "unattr", "trash", "purge", "recreate"]);
    await writeEachRowKind(a, rng);
    const late = await bundleFor(a, b);
    await writeFor(a, rng, 8, { weights: ALL_TABLES });
    await take(b, late);
    await exchange(a, b);
    await withClockAhead(60_000, () => writeFor(b, rng, 8, { weights: ALL_TABLES }));
    await exchange(b, c);
    const id = String((await onNode(c.node, () => c.call("POST", "/api/nodes", { title: "gone by hand", markdown: "x", space_id: c.space }))).id);
    await onNode(c.node, () => c.call("DELETE", `/api/nodes/${id}`));
    await onNode(c.node, () => purgeAsOwner(c, [id]));
    await resendAll(c, a);
  });
  return { trace, state: await stateOf(peers) };
}

describe.skipIf(!isTestDb)("a recorded run is replayed without the generator", () => {
  it(`a run of seed ${PROPS_SEED} (replay: PROPS_SEED=${PROPS_SEED}), written to JSON and replayed on two new worlds, leaves on each what the run left`, async () => {
    const run = await drawRun(PROPS_SEED);
    await close();
    const read = JSON.parse(JSON.stringify(run.trace)) as Trace;
    expect(new Set(read.steps.map((s) => s.k))).toEqual(new Set(["call", "sql", "purge", "bundle", "take", "resend"]));
    expect(read.steps.some((s) => s.aheadMs)).toBe(true);
    for (const time of ["first", "second"]) {
      expect(await stateOf(await replayTrace(read, open)), `the ${time} replay`).toEqual(run.state);
      await close();
    }
    // a trace the product no longer follows says at which step it left it, and does not pass for the finding
    const i = read.steps.findIndex((x) => x.k === "call" && x.method === "POST" && !x.refused);
    (read.steps[i] as { refused?: number }).refused = 409;
    const left = await replayTrace(read, open).then(() => null, (e) => e as Error);
    expect(left).toBeInstanceOf(TraceDiverged);
    expect(left!.message).toContain(`at step ${i + 1} of ${read.steps.length}`);
  }, 900_000);

  it("a run that a refusal stopped fails on replay at that step, and passes it once the product takes the write", async () => {
    const peers = await threePeers(open);
    const a = peers[0]!;
    let trace!: Trace;
    const stray = { title: "under nothing", markdown: "x", space_id: a.space, parent_id: "00000000-0000-4000-a000-000000000000" };
    await expect(traced({ check: "saw", seed: PROPS_SEED, peers: peers.map((p) => p.name), roles: rolesOf(peers) }, async () => {
      trace = recording()!.trace;
      await onNode(a.node, () => a.call("POST", "/api/nodes", stray));
    })).rejects.toThrow(" → 404: ");
    await close();
    const read = JSON.parse(JSON.stringify(trace)) as Trace;
    await expect(replayTrace(read, open)).rejects.toThrow(/the replay failed at step 1 of 1 .* → 404: /);
    await close();
    // the same step on a product that takes the write: the finding is gone, which is not leaving the trace
    delete (read.steps[0] as { body: { parent_id?: string } }).body.parent_id;
    await replayTrace(read, open);
  }, 900_000);

  for (const file of pinned) {
    it(`${basename(file)}: the steps it pins hold the property it names`, async () => {
      const trace = JSON.parse(readFileSync(file, "utf8")) as Trace;
      const check = CHECKS[trace.check];
      expect(check, `no property named ${trace.check} (helpers/traceChecks.ts)`).toBeDefined();
      await check!(await replayTrace(trace, open), basename(file));
    }, 900_000);
  }
});
