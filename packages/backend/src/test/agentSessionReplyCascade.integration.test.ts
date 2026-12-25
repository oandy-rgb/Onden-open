// What follows an agent session's reply (finish → services/agentSessions.ts): the attributes the reply text
// writes are derived while the session's token is still good, and the token is revoked right after.
//
// SAFETY: skips entirely unless DATABASE_URL points at a *_test database.

import { afterAll, describe, expect, it, vi } from "vitest";
import { pool, q } from "../db.js";
import { finish, startSession } from "../services/agentSessions.js";
import { awaitAllDispatchers, queueDispatcher } from "../services/dispatcherQueue.js";
import { updateNode } from "../services/nodeUpdate.js";
import type { syncAuthorizedNodeAttributes } from "../services/nodes.js";
import { log } from "../logger.js";
import { resolveCurrentActor } from "../spine/currentActor.js";
import { UnauthorizedError } from "../spine/actor.js";
import { appendEvent, markDelivered } from "../services/agentSessions.js";
import { agentWorld, sessionActor } from "./helpers/agentSessionFixture.js";
import { seedQ } from "./helpers/seedQ.js";

// The one place a failure is put into the derivation a reply does at finish: after it has written, it throws (a JS error) or
// runs a statement that fails (a SQL error, which also puts the transaction into its error state).
const inject = vi.hoisted(() => ({ failure: null as null | "js" | "sql", calls: [] as Array<{ markdown: string; may: unknown }> }));
vi.mock("../services/nodes.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../services/nodes.js")>();
  return {
    ...real,
    syncAuthorizedNodeAttributes: async (...args: Parameters<typeof real.syncAuthorizedNodeAttributes>) => {
      inject.calls.push({ markdown: args[2], may: args[5] });
      await real.syncAuthorizedNodeAttributes(...args);
      const failure = inject.failure;
      inject.failure = null;
      if (failure === "js") throw new Error("injected failure");
      if (failure === "sql") await (await import("../db.js")).q("SELECT 1 / 0");
    },
  };
});

const isTestDb = /_test\b/.test(process.env.DATABASE_URL ?? "");

afterAll(async () => { await pool.end(); });

type World = Awaited<ReturnType<typeof agentWorld>>;
type MayWrite = NonNullable<Parameters<typeof syncAuthorizedNodeAttributes>[5]>;

/** A running session on a note whose mention asks a question. */
async function runningSession(w: World) {
  const nodeId = await w.note(`@${w.handle} 整理進度\n\n後面一段`);
  const { session } = await startSession(w.ws, { actor: w.owner, nodeId, target: { blockText: `@${w.handle} 整理進度` } });
  const delivered = (await markDelivered(session.id, w.agent.tokenScope!.tokenId))!;
  const runner = await sessionActor(delivered, w.agent);
  await appendEvent(session.id, { actor: runner, seq: 1, kind: "ack", text: "hi" });
  return { nodeId, session, runner };
}

const REPLY = "進度已整理。[status:: done]";
const REPLY_TWO = "進度已整理。[status:: done] [owner:: 小組]";
const failures = async (nodeId: string) =>
  (await q<{ payload: Record<string, unknown> }>(`SELECT payload FROM domain_events WHERE event_type = 'DISPATCHER_FAILED' AND target_id = $1`, [nodeId])).rows;
const attribute = async (nodeId: string, key: string) =>
  (await q<{ value: string; source: string }>(`SELECT value, source FROM node_attributes WHERE node_id = $1 AND key = $2`, [nodeId, key])).rows[0];

describe.skipIf(!isTestDb)("the follow-up of a session's reply", () => {
  // REPLY uses a line the extractor reads (a `[key:: value]` in the reply block). A standalone `key:: value` line inside the
  // quote the reply is written as is NOT an attribute: the reply block is a blockquote.

  it("derives the reply's attributes as the session's agent, and leaves no failed automation behind", async () => {
    const w = await agentWorld("replycascade");
    const { nodeId, session, runner } = await runningSession(w);
    const result = await finish(session.id, { actor: runner, status: "completed", markdown: REPLY });
    await awaitAllDispatchers();

    expect(await attribute(nodeId, "status")).toEqual({ value: "done", source: "markdown" });
    expect(await failures(nodeId)).toEqual([]);
    // written by the session's agent, in the chain of the reply
    const set = (await q<{ actor_id: string; actor_type: string; triggered_by_event_id: string }>(
      `SELECT actor_id, actor_type, triggered_by_event_id::text FROM domain_events WHERE event_type = 'ATTRIBUTE_SET' AND target_id = $1`, [nodeId])).rows;
    expect(set).toEqual([{ actor_id: w.agent.id, actor_type: "ai_agent", triggered_by_event_id: result.session.reply_event_id }]);
    // the reply itself is reviewed as a reply-only session; its own derived write does not keep it in the inbox
    expect((await q(`SELECT decision FROM event_reviews WHERE event_id = $1`, [result.session.reply_event_id])).rows).toEqual([{ decision: "approved" }]);
    // nothing is left for the crash catch-up to replay (it would find the token revoked)
    expect((await q(`SELECT 1 FROM dispatcher_pending WHERE node_id = $1`, [nodeId])).rows).toHaveLength(0);
  });

  it("still ends the session's token with the reply: nothing more can be done with it", async () => {
    const w = await agentWorld("replyrevoked");
    const { nodeId, session, runner } = await runningSession(w);
    await finish(session.id, { actor: runner, status: "completed", markdown: REPLY });
    await awaitAllDispatchers();

    expect((await q(`SELECT 1 FROM agent_tokens WHERE session_id = $1 AND revoked_at IS NULL`, [session.id])).rows).toHaveLength(0);
    await expect(resolveCurrentActor(runner, w.ws)).rejects.toBeInstanceOf(UnauthorizedError);
    const before = (await q<{ n: string }>(`SELECT count(*) AS n FROM domain_events WHERE target_id = $1`, [nodeId])).rows[0]!.n;
    await expect(updateNode(w.ws, nodeId, { title: "撤銷後的寫入" }, { actor: runner, source: "agent" })).rejects.toBeInstanceOf(UnauthorizedError);
    expect((await q<{ n: string }>(`SELECT count(*) AS n FROM domain_events WHERE target_id = $1`, [nodeId])).rows[0]!.n).toBe(before);
  });

  it("a reply that sets no attribute derives nothing and a reply-only session is still reviewed", async () => {
    const w = await agentWorld("replyplain");
    const { nodeId, session, runner } = await runningSession(w);
    const { session: done } = await finish(session.id, { actor: runner, status: "completed", markdown: "沒有屬性的回答" });
    await awaitAllDispatchers();
    expect(await failures(nodeId)).toEqual([]);
    expect((await q(`SELECT 1 FROM node_attributes WHERE node_id = $1`, [nodeId])).rows).toHaveLength(0);
    expect((await q(`SELECT decision FROM event_reviews WHERE event_id = $1`, [done.reply_event_id])).rows).toEqual([{ decision: "approved" }]);
  });

  it("derives with the session's own authority: a note the agent can no longer write gets no attributes", async () => {
    const w = await agentWorld("replydenied");
    const { nodeId, session, runner } = await runningSession(w);
    // the agent leaves the space while it runs: the reply is refused (reply_rejected) and nothing is derived
    await q(`DELETE FROM space_members WHERE space_id = $1 AND actor_id = $2`, [w.space, w.agent.id]);
    const { session: done } = await finish(session.id, { actor: runner, status: "completed", markdown: REPLY });
    await awaitAllDispatchers();
    expect(done).toMatchObject({ status: "failed", fail_code: "reply_rejected" });
    expect(await attribute(nodeId, "status")).toBeUndefined();
    expect(await failures(nodeId)).toEqual([]);
  });
});

describe.skipIf(!isTestDb)("a reply whose derivation fails", () => {
  it.each(["js", "sql"] as const)("keeps the reply, completes the session, writes no half of the attributes, and leaves one failure record (%s error)", async (failure) => {
    const w = await agentWorld(`replyfails${failure}`);
    const { nodeId, session, runner } = await runningSession(w);
    inject.failure = failure;
    const warned = vi.spyOn(log, "warn");
    const { session: done } = await finish(session.id, { actor: runner, status: "completed", markdown: REPLY_TWO });
    await awaitAllDispatchers();

    // the derivation that failed is the one inside the reply's save (a save by anyone else does none, and this is not called)
    expect(warned.mock.calls.filter(([, message]) => String(message).includes("not derived inside the save"))).toHaveLength(1);
    warned.mockRestore();
    expect(done).toMatchObject({ status: "completed" });
    expect(await w.body(nodeId)).toContain("進度已整理。");
    expect(await attribute(nodeId, "status")).toBeUndefined();
    expect(await attribute(nodeId, "owner")).toBeUndefined();
    expect((await q(`SELECT 1 FROM domain_events WHERE event_type = 'ATTRIBUTE_SET' AND target_id = $1`, [nodeId])).rows).toHaveLength(0);
    // the queued derivation that takes over cannot succeed (the token was revoked with the session): it only leaves the record
    expect((await failures(nodeId)).map((f) => ({ label: f.payload.label, error: f.payload.error }))).toEqual([{ label: "agent.session.reply.cascade", error: "unauthorized" }]);
    expect((await q(`SELECT 1 FROM dispatcher_pending WHERE node_id = $1`, [nodeId])).rows).toHaveLength(0);
    expect((await q(`SELECT 1 FROM agent_tokens WHERE session_id = $1 AND revoked_at IS NULL`, [session.id])).rows).toHaveLength(0);
  });
});

describe.skipIf(!isTestDb)("a reply and the saves around it end with the attributes of the final text", () => {
  /** Holds the note's queue of after-commit derivations until `release()`, so a save made meanwhile stays queued. */
  function holdQueue(w: World, nodeId: string) {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    void queueDispatcher({ workspaceId: w.ws, nodeId, actorId: w.owner.id, label: "test.hold" }, () => gate);
    return release;
  }
  const save = (w: World, nodeId: string, markdown: string) => updateNode(w.ws, nodeId, { markdown }, { actor: w.owner });
  const statusEvents = async (nodeId: string) =>
    Number((await q<{ n: string }>(`SELECT count(*) AS n FROM domain_events WHERE event_type = 'ATTRIBUTE_SET' AND target_id = $1`, [nodeId])).rows[0]!.n);

  it("a save still waiting in the queue does not put its older text over what the reply derived", async () => {
    const w = await agentWorld("orderold");
    const { nodeId, session, runner } = await runningSession(w);
    await awaitAllDispatchers();
    const release = holdQueue(w, nodeId);
    await save(w, nodeId, `[status:: todo]\n\n${await w.body(nodeId)}`);       // its derivation waits behind the hold
    await finish(session.id, { actor: runner, status: "completed", markdown: REPLY }); // the reply says done, after the todo
    release();
    await awaitAllDispatchers();

    expect(await w.body(nodeId)).toMatch(/^\[status:: todo\][\s\S]*\[status:: done\]/);
    expect(await attribute(nodeId, "status")).toEqual({ value: "done", source: "markdown" });
    expect(await failures(nodeId)).toEqual([]);
  });

  it("a save after the reply derives from its own text", async () => {
    const w = await agentWorld("orderafter");
    const { nodeId, session, runner } = await runningSession(w);
    await finish(session.id, { actor: runner, status: "completed", markdown: REPLY });
    await awaitAllDispatchers();
    expect(await attribute(nodeId, "status")).toMatchObject({ value: "done" });
    await save(w, nodeId, `${await w.body(nodeId)}\n\n[status:: blocked]`);
    await awaitAllDispatchers();

    expect(await attribute(nodeId, "status")).toEqual({ value: "blocked", source: "markdown" });
    expect(await failures(nodeId)).toEqual([]);
  });

  it("of two saves waiting in the queue the later text decides, and the earlier one's value is never written", async () => {
    const w = await agentWorld("ordertwo");
    const nodeId = await w.note("開頭");
    await awaitAllDispatchers();
    const release = holdQueue(w, nodeId);
    await save(w, nodeId, "開頭\n\n[status:: todo]");
    await save(w, nodeId, "開頭\n\n[status:: doing]");
    release();
    await awaitAllDispatchers();

    expect(await attribute(nodeId, "status")).toEqual({ value: "doing", source: "markdown" });
    expect(await statusEvents(nodeId)).toBe(1);
    expect(await failures(nodeId)).toEqual([]);
  });

  const keysOf = async (nodeId: string) =>
    (await q<{ key: string; value: string }>(`SELECT key, value FROM node_attributes WHERE node_id = $1 ORDER BY key`, [nodeId])).rows;
  const derivedBy = async (eventId: string) =>
    (await q<{ payload: Record<string, unknown> }>(`SELECT payload FROM domain_events WHERE event_type = 'ATTRIBUTE_SET' AND triggered_by_event_id = $1::bigint`, [eventId])).rows;

  it("a text that came without a derivation of its own (sync): the save's task derives the values its own text gave and the note still says, never the other text's", async () => {
    const w = await agentWorld("ordersync");
    const nodeId = await w.note("開頭");
    await awaitAllDispatchers();
    const release = holdQueue(w, nodeId);
    const mine = "[owner:: ann] [status:: from-a]\n\n開頭";
    const saved = await save(w, nodeId, mine);
    // the note now holds another writer's text on top of it, taken from another node: no save of this node queued a derivation for it
    await seedQ(`UPDATE content_nodes SET markdown = $2 WHERE id = $1`, [nodeId, `${mine}\n\n[status:: from-b] [extra:: only-b]`]);
    release();
    await awaitAllDispatchers();

    expect(await keysOf(nodeId)).toEqual([{ key: "owner", value: "ann" }]);
    expect((await derivedBy(saved.eventId!)).length).toBe(1);
    expect(await failures(nodeId)).toEqual([]);
  });

  it("a later save whose derivation fails does not take an earlier one's values with it", async () => {
    const w = await agentWorld("orderfail");
    const nodeId = await w.note("開頭");
    await awaitAllDispatchers();
    const release = holdQueue(w, nodeId);
    await save(w, nodeId, "[status:: todo]\n\n開頭");
    await updateNode(w.ws, nodeId, { markdown: "[status:: todo]\n\n開頭\n\n[owner:: bob]" }, { actor: w.agent, source: "agent" });
    // the agent's token ends before its derivation runs
    await q(`UPDATE agent_tokens SET revoked_at = now() WHERE id = $1`, [w.agent.tokenScope!.tokenId]);
    release();
    await awaitAllDispatchers();

    expect(await keysOf(nodeId)).toEqual([{ key: "status", value: "todo" }]); // the owner's, still in the text; bob's was the agent's to derive
    expect((await failures(nodeId)).map((f) => f.payload.error)).toEqual(["unauthorized"]); // and its failure is on record
  });

  const eventsOf = async (nodeId: string, key: string) =>
    (await q<{ actor_id: string; actor_type: string; triggered_by_event_id: string; value: string }>(
      `SELECT actor_id, actor_type, triggered_by_event_id::text, payload->>'value' AS value FROM domain_events
        WHERE event_type = 'ATTRIBUTE_SET' AND target_id = $1 AND payload->>'key' = $2 ORDER BY id`, [nodeId, key])).rows;

  it("a value another writer's save left waiting in the queue is not derived as the agent: the reply derives only its own", async () => {
    const w = await agentWorld("replyowner");
    const { nodeId, session, runner } = await runningSession(w);
    await awaitAllDispatchers();
    const release = holdQueue(w, nodeId);
    const ownerSave = await save(w, nodeId, `${await w.body(nodeId)}\n\n[owner:: ann]`); // the owner's text; its derivation waits behind the hold
    const result = await finish(session.id, { actor: runner, status: "completed", markdown: REPLY });
    release();
    await awaitAllDispatchers();

    expect(await keysOf(nodeId)).toEqual([{ key: "owner", value: "ann" }, { key: "status", value: "done" }]);
    // the reply's value is the agent's, in the chain of the reply; the owner's is the owner's, in the chain of the owner's save: it is still derived when its turn comes
    expect(await eventsOf(nodeId, "status")).toMatchObject([{ actor_id: w.agent.id, actor_type: "ai_agent", triggered_by_event_id: result.session.reply_event_id }]);
    expect(await eventsOf(nodeId, "owner")).toMatchObject([{ actor_id: w.owner.id, triggered_by_event_id: ownerSave.eventId }]);
    expect(await failures(nodeId)).toEqual([]);
  });

  it("the reply derives from the note as stored, leaving what the note already held before it", async () => {
    const w = await agentWorld("replystored");
    const { nodeId, session, runner } = await runningSession(w);
    const before = await w.body(nodeId);
    inject.calls.length = 0;
    await finish(session.id, { actor: runner, status: "completed", markdown: REPLY });
    expect(inject.calls).toHaveLength(1);
    expect(inject.calls[0]!.markdown).toBe(await w.body(nodeId)); // the stored body, not the text the save was asked for
    // `before`, the stored body, is what the choice is measured against: a value it holds is not the reply's to write, any other is
    const may = (inject.calls[0]!.may as MayWrite)(() => ({ held: before }));
    expect([may("held", before), may("held", "new")]).toEqual([false, true]);
  });

  const frontmatter = (status: string) => `---\nowner: ann\nstatus: ${status}\n---\n開頭`;

  it("frontmatter: of two saves each writing a key, a key the later save changed is the later writer's, the other the first's", async () => {
    const w = await agentWorld("ordermeta");
    const nodeId = await w.note("開頭");
    await awaitAllDispatchers();
    const release = holdQueue(w, nodeId);
    const first = await save(w, nodeId, frontmatter("todo"));
    const second = await updateNode(w.ws, nodeId, { markdown: frontmatter("done") }, { actor: w.agent, source: "agent", baseMarkdown: frontmatter("todo") });
    release();
    await awaitAllDispatchers();

    expect(await keysOf(nodeId)).toEqual([{ key: "owner", value: "ann" }, { key: "status", value: "done" }]);
    expect(await eventsOf(nodeId, "owner")).toMatchObject([{ actor_id: w.owner.id, triggered_by_event_id: first.eventId }]);
    expect(await eventsOf(nodeId, "status")).toMatchObject([{ actor_id: w.agent.id, triggered_by_event_id: second.eventId }]); // never the owner's `todo` first
    expect(await failures(nodeId)).toEqual([]);
  });

  it("frontmatter: a key the note's text no longer gives is not derived from the older save", async () => {
    const w = await agentWorld("ordermetagone");
    const nodeId = await w.note("開頭");
    await awaitAllDispatchers();
    const release = holdQueue(w, nodeId);
    const mine = `---\nowner: ann\nstatus: todo\n---\n開頭`;
    const saved = await save(w, nodeId, mine);
    await seedQ(`UPDATE content_nodes SET markdown = $2 WHERE id = $1`, [nodeId, `---\nowner: ann\n---\n開頭`]); // another writer's text: no `status` any more
    release();
    await awaitAllDispatchers();

    expect(await keysOf(nodeId)).toEqual([{ key: "owner", value: "ann" }]);
    expect((await derivedBy(saved.eventId!)).length).toBe(1);
  });

  it("an inline value and a frontmatter key of one name: the older save writes the one the note still gives", async () => {
    const w = await agentWorld("ordermix");
    const nodeId = await w.note("開頭");
    await awaitAllDispatchers();
    const release = holdQueue(w, nodeId);
    const saved = await save(w, nodeId, `---\nstatus: fm\n---\n開頭 [status:: inline] [x:: 1]`);
    await seedQ(`UPDATE content_nodes SET markdown = $2 WHERE id = $1`, [nodeId, `---\nstatus: fm2\n---\n開頭 [status:: inline] [x:: 1]`]); // only the frontmatter's value was changed by the other writer
    release();
    await awaitAllDispatchers();

    expect((await keysOf(nodeId)).find((k) => k.key === "x")).toEqual({ key: "x", value: "1" });
    // the inline `status` and `x`: two events, none for the frontmatter's `fm`, which the note no longer says
    expect((await derivedBy(saved.eventId!)).map((e) => `${e.payload.key}=${e.payload.value}/${e.payload.source}`).sort()).toEqual(["status=inline/markdown", "x=1/markdown"]);
  });
});
