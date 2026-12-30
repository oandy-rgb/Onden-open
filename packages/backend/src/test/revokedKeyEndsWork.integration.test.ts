// Taking an AI's key away also stops the work that key claimed: each claim runs on a key of its own, so revoking only the
// claiming one would leave the work reading and writing until its deadline.
//
// SAFETY: skips entirely unless DATABASE_URL points at a *_test database.

import { afterAll, describe, expect, it } from "vitest";
import { pool, q } from "../db.js";
import { changeTokenAccess, deleteToken, removeActor, revokeTokenOf } from "../services/actors.js";
import { claimSession, startSession } from "../services/agentSessions.js";
import { createToken, resolveBearerActor } from "../services/agentTokens.js";
import { UnauthorizedError } from "../spine/actor.js";
import { AuthorityError } from "../spine/authority.js";
import { updateNode } from "../services/nodeUpdate.js";
import { agentWorld } from "./helpers/agentSessionFixture.js";
import { persistActor } from "./helpers/persistActor.js";
import { setAiWrite } from "./helpers/setAiWrite.js";

const isTestDb = /_test\b/.test(process.env.DATABASE_URL ?? "");

afterAll(async () => { await pool.end(); });

type World = Awaited<ReturnType<typeof agentWorld>>;

async function asked(w: World) {
  const nodeId = await w.note(`@${w.handle} 整理進度`);
  const { session } = await startSession(w.ws, { actor: w.owner, nodeId, target: { blockText: `@${w.handle} 整理進度` } });
  return { nodeId, session };
}

const statusOf = async (sessionId: string) => (await q<{ status: string; fail_code: string | null }>(
  `SELECT status, fail_code FROM agent_sessions WHERE id = $1`, [sessionId])).rows[0]!;

const ENDINGS: Array<[string, (w: World, tokenId: string) => Promise<unknown>]> = [
  ["revoke", (w, tokenId) => revokeTokenOf(w.owner, w.agent.id, tokenId)],
  ["delete", (w, tokenId) => deleteToken(w.owner, w.agent.id, tokenId)],
];

describe.skipIf(!isTestDb)("an AI's key is taken away while it works", () => {
  it.each(ENDINGS)("%s: what that key claimed ends; another key's work and unclaimed work stay", async (name, end) => {
    const w = await agentWorld(`key${name}`);
    const other = await createToken(w.agent.id, { access: "write", allowedTools: null, expiresAt: null, issuedBy: w.owner.id, sessionId: null });
    const mine = await asked(w);
    const theirs = await asked(w);
    const waiting = await asked(w);
    await q(`UPDATE agent_runners SET max_concurrent = 3 WHERE actor_id = $1`, [w.agent.id]);
    const claim = await claimSession(mine.session.id, { actor: w.agent });
    await claimSession(theirs.session.id, { actor: (await resolveBearerActor(other.plaintext, w.ws))! });
    const running = (await resolveBearerActor(claim.mcp.token, w.ws))!;

    await end(w, w.agent.tokenScope!.tokenId);

    expect(await statusOf(mine.session.id)).toEqual({ status: "cancelled", fail_code: "connection_revoked" });
    expect(await resolveBearerActor(claim.mcp.token, w.ws)).toBeNull();
    await expect(updateNode(w.ws, mine.nodeId, { markdown: "after" }, { actor: running, source: "agent" }))
      .rejects.toBeInstanceOf(UnauthorizedError);
    expect((await statusOf(theirs.session.id)).status).toBe("delivered");
    expect((await statusOf(waiting.session.id)).status).toBe("queued");
  });

  it("the person who issued the key is removed: what it claimed ends", async () => {
    const w = await agentWorld("keyissuer");
    const member = await persistActor(w.ws, { id: "", name: `Member ${w.stamp}`, role: "editor", type: "human" });
    const key = await createToken(w.agent.id, { access: "write", allowedTools: null, expiresAt: null, issuedBy: member.id, sessionId: null });
    const { session } = await asked(w);
    await claimSession(session.id, { actor: (await resolveBearerActor(key.plaintext, w.ws))! });

    await removeActor(w.owner, member.id);

    expect(await statusOf(session.id)).toEqual({ status: "cancelled", fail_code: "connection_revoked" });
  });

  // The work's key can do no more than the key that claimed it can NOW (issue #3863).
  const NARROWED: Array<[string, (w: World, tokenId: string) => Promise<unknown>, new (...args: never[]) => Error]> = [
    ["made read-only", (w, tokenId) => changeTokenAccess(w.owner, w.agent.id, tokenId, { access: "read" }), AuthorityError],
    ["past its time", (_w, tokenId) => q(`UPDATE agent_tokens SET expires_at = now() - interval '1 second' WHERE id = $1`, [tokenId]), UnauthorizedError],
  ];

  it.each(NARROWED)("the claiming key is %s: what it claimed can write no more", async (name, narrow, refusal) => {
    const w = await agentWorld(`key${name.replace(/\W/g, "")}`);
    await setAiWrite(w.agent.id, "apply");
    const { nodeId, session } = await asked(w);
    const claim = await claimSession(session.id, { actor: w.agent });
    const running = (await resolveBearerActor(claim.mcp.token, w.ws))!;
    await updateNode(w.ws, nodeId, { markdown: "before" }, { actor: running, source: "agent" });

    await narrow(w, w.agent.tokenScope!.tokenId);

    await expect(updateNode(w.ws, nodeId, { markdown: "after" }, { actor: running, source: "agent" })).rejects.toBeInstanceOf(refusal);
    expect(await w.body(nodeId)).toBe("before");
  });

  it("a claim that signed in before the key was revoked takes nothing", async () => {
    const w = await agentWorld("keylate");
    const { session } = await asked(w);

    await revokeTokenOf(w.owner, w.agent.id, w.agent.tokenScope!.tokenId);

    await expect(claimSession(session.id, { actor: w.agent })).rejects.toBeInstanceOf(UnauthorizedError);
    expect((await statusOf(session.id)).status).toBe("queued");
  });
});
