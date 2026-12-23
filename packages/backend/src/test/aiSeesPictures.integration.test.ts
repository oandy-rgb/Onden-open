// Pictures a tool returns (getNotePage, getAttachment) reach the model of an api session (services/agentRuntime/api/tools.ts):
// in the tool result over "/v1/messages", in a user message after the tool messages over "/v1/chat/completions". A model
// that takes no pictures is told so in their place and the session still answers; one session sends at most
// MAX_IMAGES_PER_SESSION pictures. Fake services record what they were sent; nothing reaches a real service.
// SAFETY: skips entirely unless DATABASE_URL points at a *_test database.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import sharp from "sharp";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { q } from "../db.js";
import { addCredential } from "../services/aiCredentials.js";
import { loadSession, startSession, type AgentSession } from "../services/agentSessions.js";
import { drainOutbox } from "../services/outbox.js";
import { MAX_IMAGES_PER_SESSION } from "../services/agentRuntime/api/limits.js";
import { MEDIA_DIR } from "../services/mediaStore.js";
import { agentWorld } from "./helpers/agentSessionFixture.js";
import { startFakeMessagesService, textMessage, toolUseMessage, usage } from "./helpers/fakeMessagesService.js";
import { seedQ } from "./helpers/seedQ.js";
import { smallPdf } from "./helpers/smallPdf.js";
import { isTestDatabase } from "./helpers/testDatabase.js";

const enabled = isTestDatabase();
const KEY = "sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789WXYZ";
const SECRET = "cd".repeat(32);
let fake: Awaited<ReturnType<typeof startFakeMessagesService>>;

beforeAll(async () => {
  if (!enabled) return;
  process.env.ONDEN_SECRET_KEY = SECRET;
  fake = await startFakeMessagesService();
  process.env.ONDEN_AI_BASE_URL_OVERRIDE = fake.url;
});
afterAll(async () => {
  if (enabled) await fake.close();
  delete process.env.ONDEN_SECRET_KEY;
  delete process.env.ONDEN_AI_BASE_URL_OVERRIDE;
});
beforeEach(() => {
  if (!enabled) return;
  fake.requests.length = 0; fake.state.script.length = 0; fake.state.fallback = null;
});

/** A role that runs through the API with `protocol`, a PDF note with pages, and a mention whose body shows a screenshot. */
async function world(label: string, protocol: "v1_messages" | "v1_chat_completions" = "v1_messages", baseUrl = fake.url) {
  const w = await agentWorld(label);
  const credential = await addCredential(w.ws, { label: "key", apiKey: KEY, baseUrl, protocol }, { actor: w.owner });
  await q(`UPDATE agent_runners SET default_runtime = 'api', api_credential_id = $2, api_model = 'test-model', api_cap_choice = 'unlimited' WHERE actor_id = $1`,
    [w.agent.id, credential.id]);
  mkdirSync(MEDIA_DIR, { recursive: true });
  const pdf = `${randomBytes(16).toString("hex")}.pdf`;
  const shot = `${randomBytes(16).toString("hex")}.png`;
  writeFileSync(join(MEDIA_DIR, pdf), smallPdf(2));
  writeFileSync(join(MEDIA_DIR, shot), await sharp({ create: { width: 32, height: 24, channels: 3, background: "#f80" } }).png().toBuffer());
  const pdfNote = await w.note("homework");
  await seedQ(`INSERT INTO node_attributes (workspace_id, node_id, key, value, value_type) VALUES ($1, $2, 'note_pages', $3, 'text')`,
    [w.ws, pdfNote, JSON.stringify({ version: 1, runs: [{ id: "r1", kind: "pdf", file: `/api/media/${pdf}`, from: 1, to: 2 }] })]);
  const text = `@${w.handle} 看一下第 1 頁\n\n![](/api/media/${shot})`;
  const nodeId = await w.note(text);
  const { session } = await startSession(w.ws, { actor: w.owner, nodeId, target: { blockText: `@${w.handle} 看一下第 1 頁` } });
  return { w, session, pdfNote, nodeId, shot };
}

async function runToEnd(session: AgentSession): Promise<AgentSession> {
  const row = (await q<{ id: string }>(`SELECT id::text FROM outbox WHERE effect_kind = 'agent_session_run' AND payload->>'session_id' = $1`, [session.id])).rows[0]!;
  await drainOutbox({ id: row.id });
  for (let i = 0; i < 400; i++) {
    const now = (await loadSession(session.id))!;
    if (["completed", "failed", "cancelled"].includes(now.status)) return now;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error("session did not finish");
}

/** The image blocks in the tool results of a "/v1/messages" request. */
const imageBlocks = (body: any): any[] => body.messages.flatMap((m: any) => (Array.isArray(m.content) ? m.content : []))
  .filter((b: any) => b.type === "tool_result" && Array.isArray(b.content)).flatMap((b: any) => b.content.filter((c: any) => c.type === "image"));

/** A message calling `count` tools at once. */
const manyCalls = (name: string, input: (i: number) => Record<string, unknown>, count: number) => ({
  id: "msg_fake", type: "message", role: "assistant", model: "test-model", stop_reason: "tool_use", stop_sequence: null, usage: usage(),
  content: Array.from({ length: count }, (_, i) => ({ type: "tool_use", id: `toolu_many_${i}`, name, input: input(i) })),
});

describe.skipIf(!enabled)("the AI panel's model sees the pictures tools return", () => {
  it("v1Messages: a page of a PDF note goes to the model as an image block in the tool result", async () => {
    const { session, pdfNote } = await world("pic-msg");
    fake.state.script.push(() => toolUseMessage("getNotePage", { nodeId: pdfNote, page: 1 }), () => textMessage("第 1 頁有一個黑色方塊"));
    const done = await runToEnd(session);
    expect(done).toMatchObject({ status: "completed", reply_markdown: "第 1 頁有一個黑色方塊" });
    const images = imageBlocks(fake.requests[1]!.body);
    expect(images).toHaveLength(1);
    expect(images[0].source).toMatchObject({ type: "base64", media_type: "image/png" });
    const png = Buffer.from(images[0].source.data, "base64");
    expect((await sharp(png).metadata()).height).toBe(1600);
    expect(JSON.stringify(fake.requests[1]!.body)).toContain("Page 1 of 2: page 1 of the PDF file");
  });

  it("v1Messages: a screenshot getAttachment returns reaches the model too (it used to be dropped)", async () => {
    const { session, nodeId, shot } = await world("pic-att");
    fake.state.script.push(() => toolUseMessage("getAttachment", { nodeId, ref: `/api/media/${shot}` }), () => textMessage("橘色的圖"));
    expect(await runToEnd(session)).toMatchObject({ status: "completed" });
    const images = imageBlocks(fake.requests[1]!.body);
    expect(images).toHaveLength(1);
    expect((await sharp(Buffer.from(images[0].source.data, "base64")).metadata()).width).toBe(32);
  });

  it("v1ChatCompletions: the tool message says the picture follows, and a user message after it carries the picture", async () => {
    const requests: any[] = [];
    const script: Array<(body: any) => unknown> = [];
    const server: Server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => {
        res.setHeader("content-type", "application/json");
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
        requests.push(body);
        res.end(JSON.stringify(script.shift()?.(body) ?? { error: "no scripted reply" }));
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    process.env.ONDEN_AI_BASE_URL_OVERRIDE = url;
    try {
      const { session, pdfNote } = await world("pic-chat", "v1_chat_completions", url);
      script.push(
        () => ({ choices: [{ message: { content: null, tool_calls: [{ id: "c1", type: "function", function: { name: "getNotePage", arguments: JSON.stringify({ nodeId: pdfNote, page: 2 }) } }] }, finish_reason: "tool_calls" }], usage: { prompt_tokens: 10, completion_tokens: 2 } }),
        () => ({ choices: [{ message: { content: "看到了" }, finish_reason: "stop" }], usage: { prompt_tokens: 20, completion_tokens: 2 } }),
      );
      expect(await runToEnd(session)).toMatchObject({ status: "completed", reply_markdown: "看到了" });
      const messages = requests[1].messages;
      const tool = messages.findIndex((m: any) => m.role === "tool");
      expect(messages[tool].content).toContain("Page 2 of 2");
      expect(messages[tool].content).toContain("the next message");
      expect(messages[tool + 1].role).toBe("user");
      const image = messages[tool + 1].content.find((p: any) => p.type === "image_url");
      expect(image.image_url.url.startsWith("data:image/png;base64,")).toBe(true);
    } finally {
      process.env.ONDEN_AI_BASE_URL_OVERRIDE = fake.url;
      await new Promise<void>((r) => server.close(() => r()));
    }
  });

  it("a model that takes no pictures: the service refuses, the turn is asked again without them, the model is told why, and the session answers", async () => {
    const { session, pdfNote } = await world("pic-refused");
    fake.state.script.push(
      () => toolUseMessage("getNotePage", { nodeId: pdfNote, page: 1 }),
      (body) => (imageBlocks(body).length > 0 ? { status: 400 } : textMessage("unexpected")),
      () => toolUseMessage("getNotePage", { nodeId: pdfNote, page: 2 }),
      () => textMessage("這個模型看不到圖片"),
    );
    const done = await runToEnd(session);
    expect(done).toMatchObject({ status: "completed", reply_markdown: "這個模型看不到圖片" });
    // the first turn, the refused one with the picture, the same turn again without it (the model asks for page 2), the answer
    expect(fake.requests).toHaveLength(4);
    expect(imageBlocks(fake.requests[1]!.body)).toHaveLength(1);
    // the retry and every later request carry no picture, and say why in its place
    for (const request of fake.requests.slice(2)) {
      expect(imageBlocks(request.body)).toHaveLength(0);
      expect(JSON.stringify(request.body)).toContain("does not accept pictures");
    }
    expect(JSON.stringify(fake.requests[3]!.body).split("does not accept pictures").length - 1).toBe(2); // page 2 was not sent either
    expect(JSON.stringify(fake.requests[2]!.body)).toContain("Tell the person"); // so the model can pass it on
  });

  it("a session sends at most MAX_IMAGES_PER_SESSION pictures; the next one is a sentence saying so", async () => {
    const { session, pdfNote } = await world("pic-cap");
    const calls = MAX_IMAGES_PER_SESSION + 1;
    fake.state.script.push(() => manyCalls("getNotePage", (i) => ({ nodeId: pdfNote, page: (i % 2) + 1 }), calls), () => textMessage("夠了"));
    expect(await runToEnd(session)).toMatchObject({ status: "completed" });
    expect(imageBlocks(fake.requests[1]!.body)).toHaveLength(MAX_IMAGES_PER_SESSION);
    expect(JSON.stringify(fake.requests[1]!.body)).toContain("The picture was not sent");
  });
});
