// What the agent-session, suggestion and member writes store, column by column, and that they join the caller's transaction
// (be-raw-sql batch 3 moved them onto the typed builder `db`; docs/research/allowlist-empty-brief-2026-11-17.md「另外的規矩」):
//   1. a jsonb column (the session log's body) is stored as a jsonb object, not a JSON string;
//   2. bigint, timestamptz and text[]-built columns keep their types and values (suggestions, decisions, invites);
//   3. a rewritten write inside withTransaction() rolls back with it.
// Written to pass on the statements before the move as well as after.
//
// SAFETY: skips entirely unless DATABASE_URL points at a *_test database.

import { afterAll, describe, expect, it } from "vitest";
import { pool, q, withTransaction } from "../db.js";
import { resolveCurrentActor } from "../spine/currentActor.js";
import { appendEvent, loadSession, markDelivered, sessionLog, startSession } from "../services/agentSessions.js";
import { createSuggestions, rejectSuggestionItems } from "../services/aiSuggestions.js";
import { createActor } from "../services/actors.js";
import { agentWorld, sessionActor } from "./helpers/agentSessionFixture.js";
import { setAiWrite } from "./helpers/setAiWrite.js";

const isTestDb = /_test\b/.test(process.env.DATABASE_URL ?? "");
afterAll(async () => { await pool.end(); });

const one = async <T extends Record<string, unknown>>(text: string, params: unknown[]) => (await q<T>(text, params)).rows[0]!;
class Rollback extends Error {}
const rolledBack = (fn: () => Promise<unknown>) => withTransaction(async () => { await fn(); throw new Rollback(); }).catch((e: unknown) => {
  if (!(e instanceof Rollback)) throw e;
});

describe.skipIf(!isTestDb)("agent sessions: the log and the claim", () => {
  it("the log's body is a jsonb object; the ack and the log line roll back with the caller's transaction", async () => {
    const w = await agentWorld("store");
    const nodeId = await w.note(`@${w.handle} store`);
    const { session } = await startSession(w.ws, { actor: w.owner, nodeId, target: { blockText: `@${w.handle} store` } });
    const delivered = (await markDelivered(session.id, w.agent.tokenScope!.tokenId))!;
    expect(delivered.status).toBe("delivered");
    const runner = await sessionActor(delivered, w.agent);

    await rolledBack(() => appendEvent(session.id, { actor: runner, seq: 1, kind: "ack", text: "hi" }));
    expect((await q(`SELECT 1 FROM agent_session_events WHERE session_id = $1`, [session.id])).rows).toHaveLength(0);
    expect((await loadSession(session.id))!.status).toBe("delivered");

    await appendEvent(session.id, { actor: runner, seq: 1, kind: "ack", text: "hi" });
    await appendEvent(session.id, { actor: runner, seq: 2, kind: "action", tool: "getNode", targetId: "abc" });
    expect(await one(`SELECT pg_typeof(body)::text AS t, jsonb_typeof(body) AS j, body::text AS v, pg_typeof(created_at)::text AS ct
                        FROM agent_session_events WHERE session_id = $1 AND seq = 2`, [session.id]))
      .toEqual({ t: "jsonb", j: "object", v: `{"tool": "getNode", "target_id": "abc"}`, ct: "timestamp with time zone" });
    expect(await one(`SELECT status, pg_typeof(acked_at)::text AS t, acked_at IS NOT NULL AS acked FROM agent_sessions WHERE id = $1`, [session.id]))
      .toEqual({ status: "running", t: "timestamp with time zone", acked: true });
    const log = await sessionLog(session.id);
    expect(log.map((l) => [l.seq, l.kind, l.body])).toEqual([[1, "ack", { text: "hi" }], [2, "action", { tool: "getNode", target_id: "abc" }]]);
    expect(log[0]!.created_at).toBeInstanceOf(Date);
  });
});

describe.skipIf(!isTestDb)("suggestions: what a proposal and a decision store", () => {
  it("bigint event ids, items in order, timestamptz decisions; a proposal rolls back with the caller's transaction", async () => {
    const w = await agentWorld("sugstore");
    await setAiWrite(w.agent.id, "suggest");
    const agent = await resolveCurrentActor({ id: w.agent.id, tokenScope: { tokenId: w.agent.tokenScope!.tokenId } }, w.ws);
    const base = "one\n\ntwo\n\nthree\n";
    const nodeId = await w.note(base);
    const input = { actor: agent, proposer: { agentActorId: agent.id, sessionId: null }, nodeId, baseMarkdown: base, proposedMarkdown: "ONE\n\ntwo\n\nTHREE\n", comments: [{ text: "why" }] };

    await rolledBack(() => createSuggestions(w.ws, input));
    expect((await q(`SELECT 1 FROM ai_edit_suggestions WHERE node_id = $1`, [nodeId])).rows).toHaveLength(0);

    const saved = await createSuggestions(w.ws, input);
    expect(saved).toMatchObject({ itemCount: 3, deduped: false });
    expect(await createSuggestions(w.ws, input)).toEqual({ suggestionId: saved.suggestionId, itemCount: 3, deduped: true });
    const row = await one<{ t: string; ev: string; created: string; session: string | null }>(
      `SELECT pg_typeof(created_event_id)::text AS t, created_event_id::text AS ev, session_id::text AS session,
              (SELECT id::text FROM domain_events WHERE event_type = 'AI_SUGGESTION_CREATED' AND payload->>'suggestion_id' = $1::text) AS created
         FROM ai_edit_suggestions WHERE id = $1::uuid`, [saved.suggestionId]);
    expect(row).toEqual({ t: "bigint", ev: row.created, created: row.created, session: null });
    const items = (await q<{ seq: number; kind: string; base_text: string; base_occurrence: number; new_text: string | null; status: string }>(
      `SELECT seq, kind, base_text, base_occurrence, new_text, status FROM ai_edit_suggestion_items WHERE suggestion_id = $1 ORDER BY seq`, [saved.suggestionId])).rows;
    expect(items.map((i) => [i.seq, i.kind, i.base_text, i.base_occurrence, i.status])).toEqual([
      [0, "replace", "one", 0, "pending"], [1, "replace", "three", 0, "pending"], [2, "comment", "", 0, "pending"],
    ]);
    expect(items[2]!.new_text).toBe("why");

    const rejected = await rejectSuggestionItems(w.ws, { actor: w.owner, suggestionId: saved.suggestionId!, itemIds: "all" });
    expect(rejected.rejected).toHaveLength(3);
    const decided = (await q<{ status: string; by: string; at: string; ev: string; ev_t: string; at_t: string }>(
      `SELECT status, decided_by::text AS by, pg_typeof(decided_at)::text AS at_t, decided_at IS NOT NULL AS at,
              pg_typeof(decided_event_id)::text AS ev_t, decided_event_id::text AS ev
         FROM ai_edit_suggestion_items WHERE suggestion_id = $1 ORDER BY seq`, [saved.suggestionId])).rows;
    const rejectedEvent = (await one<{ id: string }>(
      `SELECT id::text FROM domain_events WHERE event_type = 'AI_SUGGESTION_REJECTED' AND payload->>'suggestion_id' = $1`, [saved.suggestionId])).id;
    expect(decided).toEqual(Array(3).fill({ status: "rejected", by: w.owner.id, at_t: "timestamp with time zone", at: true, ev_t: "bigint", ev: rejectedEvent }));
  });
});

describe.skipIf(!isTestDb)("members: what an invite and a new agent store", () => {
  it("an invite keeps its expiry as timestamptz and writes apply; an agent starts in suggest", async () => {
    const w = await agentWorld("members");
    const email = `invite-${w.stamp}@example.test`;
    const invited = await createActor(w.owner, async () => ({ name: "Invited", type: "human", email })) as Record<string, unknown>;
    expect(invited).toMatchObject({ name: "Invited", type: "human", external_id: null, invite_email: email, invite_pending: true });
    expect(invited.created_at).toBeInstanceOf(Date);
    const stored = await one<{ t: string; same: boolean; mode: string }>(
      `SELECT pg_typeof(invite_expires_at)::text AS t, invite_expires_at = $2::timestamptz AS same, write_mode AS mode FROM actors WHERE id = $1`,
      [invited.id, invited.invite_expires_at]);
    expect(stored).toEqual({ t: "timestamp with time zone", same: true, mode: "apply" });
    const agent = await createActor(w.owner, async () => ({ name: "Helper", type: "agent" })) as Record<string, unknown>;
    expect(agent).toMatchObject({ type: "agent", invite_pending: false, invite_email: null, invite_expires_at: null });
    expect(await one(`SELECT write_mode AS mode FROM actors WHERE id = $1`, [agent.id])).toEqual({ mode: "suggest" });
  });
});
