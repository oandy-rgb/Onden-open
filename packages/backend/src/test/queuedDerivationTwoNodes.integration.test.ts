// A save's after-commit derivation on a node that, before it runs, takes another node's change bundle for the same note (services/nodes.ts
// syncQueuedNodeAttributes). Two nodes of this process (helpers/distSim/realNode.ts). What the derivation may write is the values its own save's text gave
// and the text the note shows now still gives: never the other node's, which were not this save's actor's text. The other node's writer derives those on its
// node and the attributes reach this one as the units they are.
// SAFETY: databases made from the migrated template (PGlite, or new databases on a `_test` server); nothing shared is touched.
import { afterEach, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { q } from "../db.js";
import { RealNode, onNode } from "./helpers/distSim/realNode.js";
import { buildSourceWorld, capture, fillFrom, openNode } from "./helpers/stampedWorld.js";
import { admit, exchange, markWorld, peerOf, type Peer } from "./helpers/stampedBundleWorld.js";
import { setModulesOn } from "./helpers/setModulesOn.js";
import { isTestDatabase } from "./helpers/testDatabase.js";
import { awaitAllDispatchers, queueDispatcher } from "../services/dispatcherQueue.js";
import { updateNode } from "../services/nodeUpdate.js";
import { createNote } from "../services/noteCreate.js";
import { readChangeBundle } from "../services/stampedBundle.js";
import { readHave, bundleOf } from "../spine/stampedBundle.js";
import { applyChangeBundle } from "../spine/stampedImport.js";
import { appendEvent, configureRunner, finish, markDelivered, setRunnerEnabled, startSession } from "../services/agentSessions.js";
import { persistActor } from "./helpers/persistActor.js";
import { sessionActor } from "./helpers/agentSessionFixture.js";
import { putInSpace } from "./helpers/spaceFixtures.js";

const open: RealNode[] = [];
afterEach(async () => { for (const n of open.splice(0)) await n.close().catch(() => undefined); });

async function pair(): Promise<{ a: Peer; b: Peer }> {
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
  return { a, b };
}

/** Holds the note's queue of after-commit derivations until `release()` (a save made meanwhile stays queued). */
function holdQueue(p: Peer, nodeId: string) {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  void queueDispatcher({ workspaceId: p.ws, nodeId, actorId: p.owner.id, label: "test.hold" }, () => gate);
  return release;
}
const attributes = (p: Peer, id: string) => onNode(p.node, async () =>
  (await q<{ key: string; value: string }>(`SELECT key, value FROM node_attributes WHERE node_id = $1 ORDER BY key`, [id])).rows);

describe.skipIf(!isTestDatabase())("a save's queued derivation meets a change bundle of the same note", () => {
  it("B's text arrives before B derived it: A's task writes only A's own values, under A's save; B's reach A as B's attributes", async () => {
    const { a, b } = await pair();
    const note = await onNode(a.node, async () => (await createNote({
      actor: a.owner, workspaceId: a.ws, title: `shared ${randomUUID().slice(0, 6)}`, spaceId: a.space, event: { uiContext: "test" },
      markdown: "First paragraph.\n\nSecond paragraph.\n\nThird paragraph.\n",
    })).node.id as string);
    for (let round = 0; round < 3; round++) { await exchange(a, b); await exchange(b, a); }
    expect(await onNode(b.node, async () => (await q(`SELECT 1 FROM content_nodes WHERE id = $1`, [note])).rows), "B holds the note").toHaveLength(1);

    // B writes the third paragraph; its bundle is read before B's own derivation has run (that waits behind the hold until the bundle is made)
    const have = await onNode(a.node, () => readHave(a.ws));
    const bundle = await onNode(b.node, async () => {
      const release = holdQueue(b, note);
      try {
        await updateNode(b.ws, note, { markdown: "First paragraph.\n\nSecond paragraph.\n\nThird paragraph. [status:: from-b] [extra:: only-b]\n" }, { actor: b.owner });
        return bundleOf(JSON.parse(JSON.stringify(await readChangeBundle(b.owner, b.ws, have, { realign: [], to: null, before: null }))));
      } finally { release(); }
    });

    // A writes the first paragraph; its derivation is still queued when B's bundle arrives (a merged view of both texts is then what the note shows)
    const saved = await onNode(a.node, async () => {
      const release = holdQueue(a, note);
      try {
        const result = await updateNode(a.ws, note, { markdown: "First paragraph. [owner:: ann] [status:: from-a]\n\nSecond paragraph.\n\nThird paragraph.\n" }, { actor: a.owner });
        await applyChangeBundle(a.ws, bundle);
        return result;
      } finally { release(); }
    });

    // A's task wrote A's own value that the merged text still gives (owner), not status (the merged text says from-b) and not B's extra
    expect(await attributes(a, note)).toEqual([{ key: "owner", value: "ann" }]);
    const caused = await onNode(a.node, async () => (await q<{ id: string }>(
      `SELECT id::text FROM domain_events WHERE event_type = 'ATTRIBUTE_SET' AND triggered_by_event_id = $1::bigint`, [saved.eventId])).rows);
    expect(caused, "what the save A made caused: its owner").toHaveLength(1);
    // B's attributes are B's: they reach A with B's exchange
    expect(await attributes(b, note)).toEqual([{ key: "extra", value: "only-b" }, { key: "status", value: "from-b" }]);
    for (let round = 0; round < 3; round++) { await exchange(b, a); await exchange(a, b); }
    const after = await attributes(a, note);
    expect(after.find((x) => x.key === "extra")).toEqual({ key: "extra", value: "only-b" });
    expect(after.find((x) => x.key === "status")).toEqual({ key: "status", value: "from-b" });
    expect(await attributes(b, note)).toEqual(after);
    await onNode(a.node, async () => {
      // none of B's values was ever written as a consequence of A's save, before or after the exchange
      const events = (await q<{ n: string }>(`SELECT count(*) AS n FROM domain_events WHERE event_type = 'ATTRIBUTE_SET' AND triggered_by_event_id = $1::bigint`, [saved.eventId])).rows[0]!.n;
      expect(Number(events)).toBe(1);
      await awaitAllDispatchers();
    });
  }, 600_000);

  it("a session's reply on A while B's text of the same note has come but B has not derived it: the reply's values are the agent's, B's value is B's, and both nodes end alike", async () => {
    const { a, b } = await pair();
    const handle = `h${randomUUID().slice(0, 5)}`;
    const note = await onNode(a.node, async () => (await createNote({
      actor: a.owner, workspaceId: a.ws, title: `answered ${randomUUID().slice(0, 6)}`, spaceId: a.space, event: { uiContext: "test" },
      markdown: `@${handle} 整理進度\n\nSecond paragraph.\n\nThird paragraph.\n`,
    })).node.id as string);
    for (let round = 0; round < 3; round++) { await exchange(a, b); await exchange(b, a); }

    // B's person writes the third paragraph with a value; the bundle is read before B has derived it
    const have = await onNode(a.node, () => readHave(a.ws));
    const bundle = await onNode(b.node, async () => {
      const release = holdQueue(b, note);
      try {
        await updateNode(b.ws, note, { markdown: `@${handle} 整理進度\n\nSecond paragraph.\n\nThird paragraph. [owner:: ann]\n` }, { actor: b.owner });
        return bundleOf(JSON.parse(JSON.stringify(await readChangeBundle(b.owner, b.ws, have, { realign: [], to: null, before: null }))));
      } finally { release(); }
    });

    // A: an agent answers the mention; B's text reaches A before the session ends, B's value is not derived on A
    const reply = await onNode(a.node, async () => {
      const agent = await persistActor(a.ws, { id: "", name: `Claude ${handle}`, role: "editor", type: "agent",
        tokenScope: { tokenId: "", allowedTools: null, access: "write", writeMode: "apply", expiresAt: null } });
      await q(`INSERT INTO space_members (space_id, actor_id, permission) VALUES ($1, $2::uuid, 'edit') ON CONFLICT DO NOTHING`, [a.space, agent.id]);
      await configureRunner(a.ws, agent.id, { handle }, { actor: a.owner });
      await setRunnerEnabled(a.ws, agent.id, true, { actor: a.owner });
      const { session } = await startSession(a.ws, { actor: a.owner, nodeId: note, target: { blockText: `@${handle} 整理進度` } });
      const delivered = (await markDelivered(session.id, agent.tokenScope!.tokenId))!;
      const runner = await sessionActor(delivered, agent);
      await appendEvent(session.id, { actor: runner, seq: 1, kind: "ack", text: "hi" });
      await applyChangeBundle(a.ws, bundle);
      return { agent, result: await finish(session.id, { actor: runner, status: "completed", markdown: "進度已整理。[status:: done]" }) };
    });

    const ownEvents = (p: Peer) => onNode(p.node, async () => (await q<{ key: string; actor_id: string; value: string }>(
      `SELECT payload->>'key' AS key, actor_id, payload->>'value' AS value FROM domain_events WHERE event_type = 'ATTRIBUTE_SET' AND target_id = $1 ORDER BY id`, [note])).rows);
    expect(await ownEvents(a), "on A, the agent derived its reply's value and nothing of B's text").toEqual([{ key: "status", actor_id: reply.agent.id, value: "done" }]);
    expect(await attributes(a, note)).toEqual([{ key: "status", value: "done" }]);
    // B derives its own, as its person; both nodes end with the same attributes
    await onNode(b.node, () => awaitAllDispatchers());
    expect(await ownEvents(b)).toEqual([{ key: "owner", actor_id: b.owner.id, value: "ann" }]);
    for (let round = 0; round < 3; round++) { await exchange(b, a); await exchange(a, b); }
    const after = await attributes(a, note);
    expect(after).toEqual([{ key: "owner", value: "ann" }, { key: "status", value: "done" }]);
    expect(await attributes(b, note)).toEqual(after);
  }, 600_000);
});
