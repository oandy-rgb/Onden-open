// A session's saves and the ways its token ends (cancel, deadline, failure, a new claim): what a save wrote is derived with
// the save, so revoking the token loses nothing, and the revoked token still does nothing more.
//
// SAFETY: skips entirely unless DATABASE_URL points at a *_test database.

import { afterAll, describe, expect, it } from "vitest";
import { pool, q } from "../db.js";
import { appendEvent, cancel, claimSession, expireOverdue, finish, markDelivered, startSession } from "../services/agentSessions.js";
import { resolveBearerActor } from "../services/agentTokens.js";
import { _resetDispatcherQueueForTests, awaitAllDispatchers, queueDispatcher, runDispatcherCatchup } from "../services/dispatcherQueue.js";
import { updateNode } from "../services/nodeUpdate.js";
import { UnauthorizedError } from "../spine/actor.js";
import type { ActorCtx } from "../types.js";
import { agentWorld, sessionActor } from "./helpers/agentSessionFixture.js";
import { persistActor } from "./helpers/persistActor.js";

const isTestDb = /_test\b/.test(process.env.DATABASE_URL ?? "");

afterAll(async () => { await pool.end(); });

type World = Awaited<ReturnType<typeof agentWorld>>;

async function startedSession(w: World) {
  const nodeId = await w.note(`@${w.handle} 整理進度\n\n後面一段`);
  const { session } = await startSession(w.ws, { actor: w.owner, nodeId, target: { blockText: `@${w.handle} 整理進度` } });
  return { nodeId, session };
}

/** Holds the note's queue of after-commit work until the returned function is called. */
function holdQueue(w: World, nodeId: string): () => void {
  let release = () => {};
  const held = new Promise<void>((resolve) => { release = resolve; });
  void queueDispatcher({ workspaceId: w.ws, nodeId, actorId: w.owner.id, label: "test.hold" }, () => held);
  return release;
}

const save = async (w: World, nodeId: string, actor: ActorCtx, add: string) =>
  updateNode(w.ws, nodeId, { markdown: `${await w.body(nodeId)}\n\n${add}` }, { actor, source: "agent" });

const attributes = async (nodeId: string) => Object.fromEntries(
  (await q<{ key: string; value: string }>(`SELECT key, value FROM node_attributes WHERE node_id = $1`, [nodeId])).rows.map((r) => [r.key, r.value]));
const writers = async (nodeId: string) => (await q<{ actor_id: string; key: string }>(
  `SELECT actor_id::text, payload->>'key' AS key FROM domain_events WHERE event_type = 'ATTRIBUTE_SET' AND target_id = $1 ORDER BY id`, [nodeId])).rows;
const failures = async (nodeId: string) =>
  (await q(`SELECT payload FROM domain_events WHERE event_type = 'DISPATCHER_FAILED' AND target_id = $1`, [nodeId])).rows;

const ENDINGS: Array<[string, (w: World, sessionId: string, runner: ActorCtx) => Promise<unknown>]> = [
  ["cancel", (w, id) => cancel(id, { actor: w.owner })],
  ["deadline", async (_w, id) => {
    await q(`UPDATE agent_sessions SET deadline_at = now() - interval '1 second' WHERE id = $1`, [id]);
    await expireOverdue();
  }],
  ["finish failed", (_w, id, runner) => finish(id, { actor: runner, status: "failed" })],
  ["finish completed", (_w, id, runner) => finish(id, { actor: runner, status: "completed", markdown: "好了" })],
];

describe.skipIf(!isTestDb)("what a session saved, when its token ends", () => {
  it.each(ENDINGS)("%s: the attributes of its save are there, and the token does nothing more", async (name, end) => {
    const w = await agentWorld(`ends${name.replace(" ", "")}`);
    const { nodeId, session } = await startedSession(w);
    const delivered = (await markDelivered(session.id, w.agent.tokenScope!.tokenId))!;
    const runner = await sessionActor(delivered, w.agent);
    await appendEvent(session.id, { actor: runner, seq: 1, kind: "ack", text: "hi" });

    const release = holdQueue(w, nodeId);
    await save(w, nodeId, runner, "[status:: mid]");
    await end(w, session.id, runner);
    release();
    await awaitAllDispatchers();

    expect(await attributes(nodeId)).toEqual({ status: "mid" });
    expect(await failures(nodeId)).toEqual([]);
    await expect(save(w, nodeId, runner, "[later:: no]")).rejects.toBeInstanceOf(UnauthorizedError);
    expect(await attributes(nodeId)).toEqual({ status: "mid" });
  });

  it("a new claim: the earlier claim's save keeps its attributes and its token does nothing more", async () => {
    const w = await agentWorld("endsreclaim");
    const { nodeId, session } = await startedSession(w);
    const first = await claimSession(session.id, { actor: w.agent });
    const runner = (await resolveBearerActor(first.mcp.token, w.ws))!;

    const release = holdQueue(w, nodeId);
    await save(w, nodeId, runner, "[status:: mid]");
    await claimSession(session.id, { actor: w.agent });
    release();
    await awaitAllDispatchers();

    expect(await attributes(nodeId)).toEqual({ status: "mid" });
    expect(await failures(nodeId)).toEqual([]);
    await expect(save(w, nodeId, runner, "[later:: no]")).rejects.toBeInstanceOf(UnauthorizedError);
  });

  it("a session's save does not take over a value another writer's waiting save gave", async () => {
    const w = await agentWorld("endsother");
    const { nodeId, session } = await startedSession(w);
    const delivered = (await markDelivered(session.id, w.agent.tokenScope!.tokenId))!;
    const runner = await sessionActor(delivered, w.agent);

    const release = holdQueue(w, nodeId);
    await save(w, nodeId, w.owner, "[owner:: ann]");
    await save(w, nodeId, runner, "[status:: mid]");
    await cancel(session.id, { actor: w.owner });
    release();
    await awaitAllDispatchers();

    expect(await attributes(nodeId)).toEqual({ owner: "ann", status: "mid" });
    expect((await writers(nodeId)).sort((a, b) => a.key.localeCompare(b.key))).toEqual([
      { actor_id: w.owner.id, key: "owner" }, { actor_id: w.agent.id, key: "status" }]);
  });

  it("a session's save over an older base: a value it puts back is derived, so the attribute says what the text says", async () => {
    const w = await agentWorld("endsstalebase");
    const { nodeId, session } = await startedSession(w);
    const delivered = (await markDelivered(session.id, w.agent.tokenScope!.tokenId))!;
    const runner = await sessionActor(delivered, w.agent);
    await updateNode(w.ws, nodeId, { markdown: "工作 [status:: a]" }, { actor: w.owner });
    await awaitAllDispatchers();
    const read = await w.body(nodeId);
    await updateNode(w.ws, nodeId, { markdown: "工作 [status:: b]" }, { actor: w.owner });
    await awaitAllDispatchers();
    expect(await attributes(nodeId)).toEqual({ status: "b" });

    await updateNode(w.ws, nodeId, { markdown: "工作很多 [status:: a]" }, { actor: runner, source: "agent", baseMarkdown: read });
    await awaitAllDispatchers();

    expect(await w.body(nodeId)).toBe("工作很多 [status:: a]");
    expect(await attributes(nodeId)).toEqual({ status: "a" });
    expect(await failures(nodeId)).toEqual([]);
  });

  it("the process dies with a session in the middle of its work: the next start derives each waiting save's own values, under its own writer", async () => {
    const w = await agentWorld("endskilled");
    const { nodeId, session } = await startedSession(w);
    const delivered = (await markDelivered(session.id, w.agent.tokenScope!.tokenId))!;
    const runner = await sessionActor(delivered, w.agent);
    const second = await persistActor(w.ws, { id: "", name: `Second ${w.stamp}`, role: "editor", type: "human" });
    await q(`INSERT INTO space_members (space_id, actor_id, permission) VALUES ($1, $2::uuid, 'edit')`, [w.space, second.id]);

    holdQueue(w, nodeId); // never released: what waits behind it is what the dead process leaves
    await save(w, nodeId, w.owner, "[owner:: ann] [status:: from-owner]");
    await updateNode(w.ws, nodeId, { markdown: `${await w.body(nodeId)}\n\n[extra:: only-second]` }, { actor: second });
    await updateNode(w.ws, nodeId, { markdown: (await w.body(nodeId)).replace("from-owner", "mid") }, { actor: runner, source: "agent" });
    _resetDispatcherQueueForTests();

    await runDispatcherCatchup();
    await awaitAllDispatchers();

    expect(await attributes(nodeId)).toEqual({ owner: "ann", status: "mid", extra: "only-second" });
    expect((await writers(nodeId)).sort((a, b) => a.key.localeCompare(b.key))).toEqual([
      { actor_id: second.id, key: "extra" }, { actor_id: w.owner.id, key: "owner" }, { actor_id: w.agent.id, key: "status" }]);
    expect((await q(`SELECT 1 FROM dispatcher_pending WHERE node_id = $1`, [nodeId])).rows).toEqual([]);
    expect(await failures(nodeId)).toEqual([]);
  });
});
