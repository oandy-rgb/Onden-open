// Two real nodes of one workspace, driven through the note and tag routes (tag rename tests).
import { Hono } from "hono";
import { RealNode, onNode } from "./distSim/realNode.js";
import { buildSourceWorld, capture, fillFrom, openNode, type SourceWorld } from "./stampedWorld.js";
import { admit, exchange, markWorld, peerOf, type Peer } from "./stampedBundleWorld.js";
import { setModulesOn } from "./setModulesOn.js";
import { awaitAllDispatchers } from "../../services/dispatcherQueue.js";
import { apiOnError } from "../../httpError.js";
import nodesRouter from "../../routes/nodes.js";
import tagsRouter from "../../routes/tags.js";
import type { ActorCtx } from "../../types.js";

/** Two nodes holding one workspace. `open` collects them, for the caller to close. */
export async function pairOfNodes(open: RealNode[]): Promise<{ a: Peer; b: Peer; world: SourceWorld }> {
  const [na, nb] = [await openNode("a"), await openNode("b")];
  open.push(na, nb);
  const world = await buildSourceWorld(na);
  const a = peerOf("A", na, world);
  await markWorld(a);
  const cap = await capture(na, world, 12_000);
  await fillFrom(nb, world, cap);
  const b = peerOf("B", nb, world);
  await admit(a, b);
  for (const p of [a, b]) await onNode(p.node, () => setModulesOn(p.ws, null));
  return { a, b, world };
}

/** A third node that joins now from `from`'s snapshot, and trades with every node of `others` afterwards. */
export async function joinNode(open: RealNode[], world: SourceWorld, from: Peer, others: readonly Peer[]): Promise<Peer> {
  const node = await openNode("c");
  open.push(node);
  await fillFrom(node, world, await capture(from.node, world, 12_000));
  const joined = peerOf("C", node, world);
  for (const p of others) await admit(p, joined);
  await onNode(node, () => setModulesOn(joined.ws, null));
  return joined;
}

/** The note and tag routes of a node, as its owner; a request waits for what it sets off. */
export function routesOf(p: Peer) {
  const app = new Hono<{ Variables: { actor: ActorCtx | null } }>();
  app.onError(apiOnError);
  app.use("*", async (c, next) => { c.set("actor", p.owner); await next(); });
  app.route("/api/nodes", nodesRouter);
  app.route("/api/tags", tagsRouter);
  return (method: string, path: string, body?: unknown): Promise<any> => onNode(p.node, async () => {
    const res = await app.request(path, { method, headers: { "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    if (res.status >= 300) throw new Error(`${method} ${path} → ${res.status}: ${await res.text()}`);
    await awaitAllDispatchers();
    return res.json();
  });
}

export async function settleBoth(a: Peer, b: Peer): Promise<void> {
  for (let round = 0; round < 6; round++) {
    const stored = (await exchange(a, b)).stored + (await exchange(b, a)).stored;
    if (stored === 0) return;
  }
  throw new Error("still storing after 6 rounds");
}

export type TwoNodes = Awaited<ReturnType<typeof twoNodes>>;
export async function twoNodes() {
  const open: RealNode[] = [];
  const { a, b } = await pairOfNodes(open);
  return {
    peers: [a, b] as const,
    on: [routesOf(a), routesOf(b)] as const,
    settle: () => settleBoth(a, b),
    close: async () => { for (const n of open) await n.close().catch(() => undefined); },
  };
}
