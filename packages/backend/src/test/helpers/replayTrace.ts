// Runs a recorded trace (helpers/operationTrace.ts) on a new world: the same route calls, row writes, permanent deletes and bundles, in order. The
// generator that drew them is not called. A step that fails here as it did when recorded throws (a refusal the recorded run took as part of itself does not); so does one that no longer goes the way the trace says
// (a route refusing what it took, a named row that is not there): the trace then no longer describes this product, and the error says at which step.
import type { ChangeBundle } from "../../spine/snapshotSql.js";
import { q } from "../../db.js";
import { onNode, type RealNode } from "./distSim/realNode.js";
import { NAMED, UUIDS, type Named, type Step, type Trace } from "./operationTrace.js";
import { bundleFor, manyPeers, purgeAsOwner, resendAll, rolesOf, take, withClockAhead, writeAsOwner, type Peer, type Peers } from "./stampedBundleWorld.js";

export class TraceDiverged extends Error {}

/** A new world of the trace's peers (their nodes pushed onto `open` for the caller to close), with every step run on it. */
export async function replayTrace(trace: Trace, open: RealNode[]): Promise<Peers> {
  const peers = await manyPeers(open, trace.peers.length);
  const byName = new Map(peers.map((p) => [p.name, p]));
  const here = new Map<string, string>();
  for (const [role, id] of Object.entries(trace.roles)) here.set(id, rolesOf(peers)[role]!);
  const bundles = new Map<number, ChangeBundle>();
  const peer = (name: string): Peer => byName.get(name)!;
  /** `value` with every recorded id put as this world has it (an id it has no other one for stays: the test chose it). */
  const ours = <T>(value: T): T => JSON.parse(JSON.stringify(value).replace(UUIDS, (id) => here.get(id) ?? id)) as T;
  const learn = async (names: Named | undefined) => {
    for (const [id, { table, name }] of Object.entries(names ?? {})) {
      if (here.has(id)) continue;
      const found = (await q<{ id: string }>(`SELECT id::text AS id FROM ${table} WHERE (${NAMED.find((n) => n.table === table)!.name})::text = $1`, [name])).rows;
      if (found.length !== 1) throw new TraceDiverged(`${table} holds ${found.length} rows named ${JSON.stringify(name)}, not one`);
      here.set(id, found[0]!.id);
    }
  };
  const run = async (step: Step) => {
    switch (step.k) {
      case "call": return onNode(peer(step.peer).node, async () => {
        await learn(step.names);
        let out: any;
        try {
          out = await peer(step.peer).call(step.method, ours(step.path), step.body === undefined ? undefined : ours(step.body));
        } catch (error) {
          if (step.refused && !step.stopped && (error as Error).message.includes(` → ${step.refused}: `)) return;
          throw error;
        }
        // A refusal that stopped the recorded run and is taken now is the finding fixed, not the trace left.
        if (step.refused && !step.stopped) throw new TraceDiverged(`${step.method} ${step.path} was refused (${step.refused}) when recorded and is taken now`);
        if (step.made && !here.has(step.made)) here.set(step.made, out.id);
      });
      case "sql": return onNode(peer(step.peer).node, async () => { await learn(step.names); await writeAsOwner(peer(step.peer), step.sql, ours(step.params)); });
      case "purge": return onNode(peer(step.peer).node, async () => { await learn(step.names); await purgeAsOwner(peer(step.peer), ours(step.ids)); });
      case "bundle": bundles.set(step.n, await bundleFor(peer(step.from), peer(step.to), step.pageBytes ? { pageBytes: step.pageBytes } : {})); return;
      case "take": await take(peer(step.to), bundles.get(step.n)!); return;
      case "resend": await resendAll(peer(step.from), peer(step.to)); return;
    }
  };
  for (const [i, step] of trace.steps.entries()) {
    try {
      await (step.aheadMs ? withClockAhead(step.aheadMs, () => run(step)) : run(step));
    } catch (error) {
      const where = `step ${i + 1} of ${trace.steps.length} (${step.k}${step.k === "call" ? ` ${step.method} ${step.path}` : ""}): ${(error as Error).message}`;
      throw error instanceof TraceDiverged ? new TraceDiverged(`the replay left the trace at ${where}`) : new Error(`the replay failed at ${where}`, { cause: error });
    }
  }
  return peers;
}
