// A runner's (mcp) answer to a question in the info panel reaches the panel while it is written: the progress events
// (routes/mcpSessions.ts) → the live channel → the stream the panel follows (routes/aiRuntime.ts).
//
// SAFETY: skips entirely unless DATABASE_URL points at a *_test database.

import { afterAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { Hono } from "hono";
import { pool, withTransaction } from "../db.js";
import { apiOnError } from "../httpError.js";
import aiRuntime from "../routes/aiRuntime.js";
import { beginLive, endLive, followPreview, pushPreview } from "../services/agentRuntime/api/liveRun.js";
import { appendEvent, claimSession, finish, loadSession, markDelivered } from "../services/agentSessions.js";
import { startPanelChat } from "../services/panelChat.js";
import type { ActorCtx } from "../types.js";
import { agentWorld, sessionActor } from "./helpers/agentSessionFixture.js";
import { persistActor } from "./helpers/persistActor.js";
import { makeSpace } from "./helpers/spaceFixtures.js";

const isTestDb = /_test\b/.test(process.env.DATABASE_URL ?? "");
afterAll(async () => { await pool.end(); });

async function question(label: string) {
  const w = await agentWorld(label);
  const nodeId = await w.note("講義：星期五交作業");
  const { sessionId } = await startPanelChat(w.ws, { actor: w.owner, agentActorId: w.agent.id, nodeId, text: "哪天交？", runtime: "mcp", requestId: randomUUID() });
  return { w, nodeId, sessionId };
}
/** Asking for the panel's stream as `who`, with the app's error mapping. */
function streamRequest(who: ActorCtx, sessionId: string): Promise<Response> {
  const app = new Hono<{ Variables: { actor: ActorCtx | null } }>();
  app.onError(apiOnError);
  app.use(async (c, next) => { c.set("actor", who); await next(); });
  app.route("/", aiRuntime);
  return Promise.resolve(app.request(`/selection-actions/${sessionId}/stream`));
}
/** The panel's stream as frames, read until the server ends it. */
function panelStream(owner: ActorCtx, sessionId: string) {
  return streamRequest(owner, sessionId).then(async (r) =>
    (await r.text()).split("\n").filter((l) => l.startsWith("data: ")).map((l) => JSON.parse(l.slice(6)) as Record<string, unknown>));
}
async function take(w: Awaited<ReturnType<typeof agentWorld>>, sessionId: string): Promise<ActorCtx> {
  const session = (await markDelivered(sessionId, w.agent.tokenScope!.tokenId))!;
  const actor = await sessionActor(session, w.agent);
  await appendEvent(sessionId, { actor, seq: 0, kind: "ack" });
  return actor;
}
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe.skipIf(!isTestDb)("a runner's answer in the panel, while it is written", () => {
  it("shows the text, starts it over when a new message replaces it, and drops it when the run fails", async () => {
    const { w, sessionId } = await question("stream-text");
    const actor = await take(w, sessionId);
    const frames = panelStream(w.owner, sessionId);
    await pause(100);
    await appendEvent(sessionId, { actor, seq: 1, kind: "message", text: "讓我先看看。" });
    await appendEvent(sessionId, { actor, seq: 2, kind: "message", text: "星期", replaces: true });
    await appendEvent(sessionId, { actor, seq: 3, kind: "message", text: "五。" });
    await finish(sessionId, { actor, status: "failed", failCode: "agent_error" });
    expect(await frames).toEqual([
      { kind: "text", text: "讓我先看看。" },
      { kind: "restart" },
      { kind: "text", text: "星期" },
      { kind: "text", text: "五。" },
      { kind: "end", status: "failed", fail_code: "agent_error" }, // the panel shows nothing of a failed turn
    ]);
    expect((await loadSession(sessionId))!.reply_markdown).toBeNull();
  });

  it("still reaches a panel that started following long before the question was picked up", async () => {
    const { w, sessionId } = await question("stream-late");
    const frames = panelStream(w.owner, sessionId);
    await pause(11_000); // longer than the wait for an API run to start
    const actor = await take(w, sessionId);
    await appendEvent(sessionId, { actor, seq: 1, kind: "message", text: "星期五。" });
    await finish(sessionId, { actor, status: "completed", markdown: "星期五。" });
    expect(await frames).toEqual([{ kind: "text", text: "星期五。" }, { kind: "end", status: "completed", fail_code: null }]);
  }, 30_000);

  it("gives the runner the open note with the id its tools take, and no note it may not read", async () => {
    const { w, nodeId } = await question("stream-note");
    const secret = await w.note("不該送出的內容");
    const { sessionId } = await startPanelChat(w.ws, { actor: w.owner, agentActorId: w.agent.id, nodeId, text: "再問", runtime: "mcp", requestId: randomUUID() });
    const { createToken } = await import("../services/agentTokens.js");
    const resident = await createToken(w.agent.id, { name: "r", access: "write", issuedBy: w.owner.id, allowedTools: null, expiresAt: null, sessionId: null });
    const { resolveCurrentActor } = await import("../spine/currentActor.js");
    const claimed = await claimSession(sessionId, { actor: await resolveCurrentActor({ id: w.agent.id, tokenScope: { tokenId: resident.id } }, w.ws) });
    const material = claimed.rendered.messages.at(-1)!.content;
    expect(material).toContain("講義：星期五交作業");
    expect(material).toContain(`(note, id ${nodeId})`);
    expect(material).not.toContain("不該送出的內容");
    expect(material).not.toContain(secret);
    expect(claimed.rendered.system).toContain("do not fetch it only to read it");
  });

  it("is not for anyone but the one who asked: another member who reads the note, or a token, gets not found and no text", async () => {
    const w = await agentWorld("stream-others");
    const asker = w.owner; // only the agent's owner starts a panel question
    const other = await persistActor(w.ws, { id: "", name: `Other ${w.stamp}`, role: "editor", type: "human" });
    const shared = await makeSpace(w.ws, `shared ${w.stamp}`,
      [{ id: w.owner.id, role: "manager" }, { id: w.agent.id, role: "editor" }, { id: other.id, role: "editor" }]);
    const nodeId = await w.note("講義：星期五交作業", shared);
    const { sessionId } = await startPanelChat(w.ws, { actor: asker, agentActorId: w.agent.id, nodeId, text: "哪天交？", runtime: "mcp", requestId: randomUUID() });
    const actor = await take(w, sessionId);
    const askerStream = streamRequest(asker, sessionId);
    await pause(100);
    await appendEvent(sessionId, { actor, seq: 1, kind: "message", text: "只給發問的人看" });
    const askerToken: ActorCtx = { ...asker, tokenScope: { tokenId: randomUUID(), allowedTools: null, access: "write", writeMode: "apply", expiresAt: null } };
    for (const who of [other, askerToken]) {
      const r = await streamRequest(who, sessionId);
      expect(r.status).toBe(404);
      expect(await r.text()).not.toContain("只給發問的人看");
    }
    await finish(sessionId, { actor, status: "completed", markdown: "只給發問的人看" });
    expect(await (await askerStream).text()).toContain("只給發問的人看"); // the asker's own stream did get it
  });

  it("closes the channel when the transaction that ends the run commits, and keeps it open when that rolls back", async () => {
    const sessionId = randomUUID();
    beginLive(sessionId);
    const seen: string[] = [];
    followPreview(sessionId, (event) => seen.push(event.kind));
    await expect(withTransaction(async () => {
      endLive(sessionId);
      expect(seen).toEqual([]); // not yet: followers would read the session before its end is saved
      throw new Error("rolled back");
    })).rejects.toThrow("rolled back");
    pushPreview(sessionId, "還在寫");
    expect(seen).toEqual(["text"]); // the rolled-back end did not close it
    await withTransaction(async () => {
      endLive(sessionId);
      expect(seen).toEqual(["text"]);
    });
    expect(seen).toEqual(["text", "end"]);
  });
});
