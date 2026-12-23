// The answer is seen while it is written: the whole run against the fake tool and the fake server
// (loop → Claude Code adapter → the pull protocol), with the times the server received things.
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createClaudeCodeAdapter } from "./adapters/claudeCode.mjs";
import { runLoop } from "./loop.mjs";
import { createClient } from "./protocol.mjs";
import { CONNECTION_CODE, startFakeServer } from "./testing/fakeServer.mjs";
import { writeFakeTool } from "./testing/fakeTool.mjs";

// Run folders of this file's own: claudeCode.test.ts counts the ones in the shared temp folder.
const sharedTmp = process.env.TMPDIR;
beforeAll(async () => { process.env.TMPDIR = await mkdtemp(join(tmpdir(), "partial-runs-")); });
afterAll(() => { if (sharedTmp === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = sharedTmp; });

/** One question answered by the fake tool in `mode`: what the server received, in order. */
async function answerOnce(mode: string) {
  const dir = await mkdtemp(join(tmpdir(), "partial-"));
  const tool = await writeFakeTool(dir);
  const env = { ...process.env, FAKE_TOOL_RECORD: join(dir, "record.json") };
  await createClaudeCodeAdapter({ command: tool, env }).detect(); // the self-check, before any question
  const server = await startFakeServer();
  const controller = new AbortController();
  const client = createClient({ baseUrl: server.url, connectionCode: CONNECTION_CODE });
  const running = runLoop({
    client, adapter: createClaudeCodeAdapter({ command: tool, env: { ...env, FAKE_TOOL_MODE: mode } }), baseUrl: server.url,
    signal: controller.signal, waitSeconds: 0, sleep: (ms, signal) => new Promise((resolve) => {
      const timer = setTimeout(resolve, Math.min(ms, 50));
      signal?.addEventListener("abort", () => { clearTimeout(timer); resolve(undefined); });
    }),
  });
  const finished = () => server.requests.find((r) => r.path.endsWith("/finish"));
  while (!finished()) await new Promise((resolve) => setTimeout(resolve, 20));
  controller.abort();
  await running;
  await server.close();
  const events = server.requests.filter((r) => r.path.endsWith("/events"));
  const claimed = server.requests.find((r) => r.path.includes("/claim"))!;
  const messages = events.filter((r) => r.body.kind === "message");
  return {
    messages: messages.map(({ body: { seq: _seq, kind: _kind, ...rest } }) => rest),
    firstTextMs: messages[0] ? messages[0].at - claimed.at : null,
    finishMs: finished()!.at - claimed.at,
    finish: finished()!.body,
  };
}

describe("an answer appears while it is written (Claude Code)", () => {
  it("sends text before the answer is finished, and says when a new message replaces what was shown", async () => {
    const run = await answerOnce("stream");
    console.log(`[measure] first visible text ${run.firstTextMs} ms, answer finished ${run.finishMs} ms after claim`);
    expect(run.finish).toEqual({ status: "completed", result_markdown: "Friday: the report." });
    expect(run.messages).toEqual([
      { text: "Let me read the note." },
      { text: "Friday: ", replaces: true },
      { text: "the report." },
    ]);
    expect(run.finishMs - run.firstTextMs!).toBeGreaterThan(1500);
  }, 20_000);

  it("fails the question when a tool that is not Onden's is used after text was shown, and sends no more text", async () => {
    const run = await answerOnce("stream-refused");
    expect(run.messages).toEqual([{ text: "Let me read the note." }]);
    expect(run.finish).toEqual({ status: "failed", fail_code: "agent_error" }); // the server drops the shown text with the run
  }, 20_000);
});
