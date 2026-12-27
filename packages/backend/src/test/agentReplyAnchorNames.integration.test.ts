// The reply block is found by the AI operator's name as written (services/agentReplyBlock.ts replyAnchorFor), also when the name holds
// characters a regular expression reads as something else.
//
// SAFETY: skips entirely unless DATABASE_URL points at a *_test database.

import { afterAll, describe, expect, it } from "vitest";
import { pool, q } from "../db.js";
import { replyAnchorFor } from "../services/agentReplyBlock.js";
import { appendEvent, finish, markDelivered, startSession } from "../services/agentSessions.js";
import { awaitAllDispatchers } from "../services/dispatcherQueue.js";
import { agentWorld, sessionActor } from "./helpers/agentSessionFixture.js";
import { seedQ } from "./helpers/seedQ.js";

const isTestDb = /_test\b/.test(process.env.DATABASE_URL ?? "");

afterAll(async () => { await pool.end(); });

const REPLY = "先看 (a|b) 這段。";

/** A note with the reply an operator called `name` left in it, and the session that wrote it. */
async function replied(tag: string, name: string) {
  const w = await agentWorld(tag);
  await seedQ(`UPDATE actors SET name = $2 WHERE id = $1`, [w.agent.id, name]);
  const mention = `@${w.handle} 幫我看`;
  const nodeId = await w.note(`${mention}\n\n後面一段`);
  const { session } = await startSession(w.ws, { actor: w.owner, nodeId, target: { blockText: mention } });
  const delivered = (await markDelivered(session.id, w.agent.tokenScope!.tokenId))!;
  const runner = await sessionActor(delivered, w.agent);
  await appendEvent(session.id, { actor: runner, seq: 1, kind: "ack", text: "hi" });
  await finish(session.id, { actor: runner, status: "completed", markdown: REPLY });
  await awaitAllDispatchers();
  // what a reply that waits as a suggestion keeps on its session, and what replyAnchorFor looks for when it is accepted
  await seedQ(`UPDATE agent_sessions SET reply_markdown = $2 WHERE id = $1`, [session.id, REPLY]);
  const { markdown } = (await q<{ markdown: string }>(`SELECT markdown FROM content_nodes WHERE id = $1`, [nodeId])).rows[0]!;
  return { ws: w.ws, sessionId: session.id, markdown };
}

describe.skipIf(!isTestDb)("finding an AI operator's reply block by its name", () => {
  it("finds the reply of an operator whose name holds regular-expression characters", async () => {
    const name = "Bot (v2.1) [a|b]+? ^$ {x} \\ *";
    const { ws, sessionId, markdown } = await replied("replyname", name);
    const found = await replyAnchorFor(ws, sessionId, markdown);
    expect(found?.text).toContain(`> **${name}** · `);
    expect(markdown.slice(found!.at, found!.at! + found!.text.length)).toBe(found!.text);
  });

  it("does not take a block under another name that the characters would match as a pattern", async () => {
    const { ws, sessionId, markdown } = await replied("replydot", "A.I");
    expect(await replyAnchorFor(ws, sessionId, markdown)).not.toBeNull();
    expect(await replyAnchorFor(ws, sessionId, markdown.replace("**A.I**", "**AxI**"))).toBeNull();
  });
});
