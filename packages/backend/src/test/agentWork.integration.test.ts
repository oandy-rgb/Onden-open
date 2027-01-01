// The AI page's list (GET /api/agent-sessions without node_id): the reader's own requests across notes, only on
// notes they can still read, without the question or the answer.
//
// SAFETY: skips entirely unless DATABASE_URL points at a *_test database.

import { afterAll, describe, expect, it } from "vitest";
import { pool, q } from "../db.js";
import { appendEvent, cancel, finish, markDelivered, myWork, startSession } from "../services/agentSessions.js";
import { createSuggestions } from "../services/aiSuggestions.js";
import { seedQ } from "./helpers/seedQ.js";
import { persistActor } from "./helpers/persistActor.js";
import { agentWorld, sessionActor } from "./helpers/agentSessionFixture.js";

const isTestDb = /_test\b/.test(process.env.DATABASE_URL ?? "");

afterAll(async () => { await pool.end(); });

/** The list's cap (agentSessions.ts). */
const WORK_MAX = 50;
type World = Awaited<ReturnType<typeof agentWorld>>;

async function sent(w: World, text = "整理一下") {
  const markdown = `@${w.handle} ${text}`;
  const nodeId = await w.note(markdown);
  const { session } = await startSession(w.ws, { actor: w.owner, nodeId, target: { blockText: markdown } });
  return { nodeId, session };
}
const ids = async (w: World, actor = w.owner) => (await myWork(w.ws, { actor })).map((row) => row.session_id);

describe.skipIf(!isTestDb)("myWork", () => {
  it("lists an open request with the note's name, the AI and its last step, and neither question nor answer", async () => {
    const w = await agentWorld("work");
    const { nodeId, session } = await sent(w, "祕密問題");
    const delivered = (await markDelivered(session.id, w.agent.tokenScope!.tokenId))!;
    const runner = await sessionActor(delivered, w.agent);
    await appendEvent(session.id, { actor: runner, seq: 1, kind: "ack", text: "回覆內容不該出現" });
    await appendEvent(session.id, { actor: runner, seq: 2, kind: "action", tool: "getNote", targetId: nodeId });
    const [row, ...rest] = await myWork(w.ws, { actor: w.owner });
    expect(rest).toEqual([]);
    const title = (await q<{ title: string }>(`SELECT title FROM content_nodes WHERE id = $1`, [nodeId])).rows[0]!.title;
    expect(row).toMatchObject({ session_id: session.id, node_id: nodeId, title, kind: "mention", status: "running", step: { what: "read", title }, pending: null });
    expect(row!.agent_name).toContain("Claude");
    expect(JSON.stringify(row)).not.toMatch(/祕密問題|回覆內容/);
  });

  it("never lists another person's request, whoever asks", async () => {
    const w = await agentWorld("others");
    const { session } = await sent(w);
    const other = await persistActor(w.ws, { id: "", name: `Other ${w.stamp}`, role: "admin", type: "human" });
    expect(await ids(w, other)).toEqual([]);
    expect(await ids(w)).toEqual([session.id]);
  });

  it("drops a note the reader can no longer read, or that is in the trash", async () => {
    const w = await agentWorld("unreadable");
    const gone = await sent(w);
    const trashed = await sent(w);
    const kept = await sent(w);
    const elsewhere = (await q<{ id: string }>(
      `INSERT INTO spaces (workspace_id, name, kind, capabilities) VALUES ($1, $2, 'shared', '{}') RETURNING id::text`, [w.ws, `closed ${w.stamp}`])).rows[0]!.id;
    await seedQ(`UPDATE content_nodes SET space_id = $2 WHERE id = $1`, [gone.nodeId, elsewhere]);
    await seedQ(`UPDATE content_nodes SET deleted_at = now() WHERE id = $1`, [trashed.nodeId]);
    expect(await ids(w)).toEqual([kept.session.id]);
  });

  it("keeps what finished or failed today, not what was cancelled or ended before today", async () => {
    const w = await agentWorld("done");
    const done = await sent(w);
    const delivered = (await markDelivered(done.session.id, w.agent.tokenScope!.tokenId))!;
    await finish(done.session.id, { actor: await sessionActor(delivered, w.agent), status: "completed", markdown: "好了" });
    const failed = await sent(w);
    await q(`UPDATE agent_sessions SET status = 'failed', fail_code = 'timed_out', finished_at = now() WHERE id = $1`, [failed.session.id]);
    const old = await sent(w);
    await q(`UPDATE agent_sessions SET status = 'completed', finished_at = now() - interval '3 days' WHERE id = $1`, [old.session.id]);
    const stopped = await sent(w);
    await cancel(stopped.session.id, { actor: w.owner });
    const open = await sent(w);
    expect(await ids(w)).toEqual([open.session.id, failed.session.id, done.session.id]);
  });

  it("shows a mention sent again once, as its newest request", async () => {
    const w = await agentWorld("resend");
    const { nodeId, session } = await sent(w);
    await q(`UPDATE agent_sessions SET status = 'failed', fail_code = 'timed_out', finished_at = now() WHERE id = $1`, [session.id]);
    const again = await startSession(w.ws, { actor: w.owner, nodeId, target: { blockId: session.anchor_block_id! }, resend: true });
    expect(await ids(w)).toEqual([again.session.id]);
  });

  it("keeps the reader's request listed when another person sent the same mention again", async () => {
    const w = await agentWorld("resent-by-other");
    const { session } = await sent(w);
    await q(`UPDATE agent_sessions SET status = 'failed', fail_code = 'timed_out', finished_at = now() WHERE id = $1`, [session.id]);
    const other = await persistActor(w.ws, { id: "", name: `Other ${w.stamp}`, role: "admin", type: "human" });
    await q(`INSERT INTO agent_sessions (workspace_id, agent_actor_id, initiator_id, node_id, space_id, anchor_block_id, revision, prompt, lead_in, deadline_at, runtime, write_mode)
             SELECT workspace_id, agent_actor_id, $2, node_id, space_id, anchor_block_id, revision + 1, prompt, lead_in, deadline_at, runtime, write_mode
               FROM agent_sessions WHERE id = $1`, [session.id, other.id]);
    expect(await ids(w)).toEqual([session.id]);
  });

  it("drops a question whose conversation was cleared", async () => {
    const w = await agentWorld("cleared");
    const { session } = await sent(w);
    await q(`UPDATE agent_sessions SET kind = 'panel_chat', anchor_block_id = NULL, status = 'completed', finished_at = now(), chat_cleared_at = now() WHERE id = $1`, [session.id]);
    expect(await ids(w)).toEqual([]);
  });

  it("counts the places that still wait for a decision, on the note they are on", async () => {
    const w = await agentWorld("pending");
    const { nodeId, session } = await sent(w);
    await createSuggestions(w.ws, {
      actor: w.owner, proposer: { agentActorId: w.agent.id, sessionId: session.id }, nodeId,
      proposedMarkdown: `${await w.body(nodeId)}\n\n新的一段`,
    });
    const [row] = await myWork(w.ws, { actor: w.owner });
    expect(row!.pending).toEqual({ count: 1, node_id: nodeId });
    // places on a second note: the number is of the note the button opens (the one with most), not of all of them
    const second = await w.note("甲\n\n乙\n\n丙");
    await createSuggestions(w.ws, {
      actor: w.owner, proposer: { agentActorId: w.agent.id, sessionId: session.id }, nodeId: second,
      proposedMarkdown: "甲改\n\n乙\n\n丙改",
    });
    const [after] = await myWork(w.ws, { actor: w.owner });
    expect(after!.pending).toEqual({ count: 2, node_id: second });
  });

  it(`answers at most ${WORK_MAX} rows`, async () => {
    const w = await agentWorld("cap");
    const { session } = await sent(w);
    await q(`INSERT INTO agent_sessions (workspace_id, agent_actor_id, initiator_id, node_id, space_id, anchor_block_id, revision, prompt, lead_in, deadline_at, runtime, write_mode)
             SELECT workspace_id, agent_actor_id, initiator_id, node_id, space_id, 'x' || g, 1, prompt, lead_in, deadline_at, runtime, write_mode
               FROM agent_sessions, generate_series(1, $2) g WHERE id = $1`, [session.id, WORK_MAX + 5]);
    expect(await ids(w)).toHaveLength(WORK_MAX);
  });

  it("is for a person: a token gets nothing", async () => {
    const w = await agentWorld("token");
    await expect(myWork(w.ws, { actor: w.agent })).rejects.toMatchObject({ name: "AuthorityError" });
  });
});
