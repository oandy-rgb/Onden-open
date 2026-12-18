import { describe, expect, it } from "vitest";
import { createClient, ProtocolError } from "./protocol.mjs";
import { ADAPTER_IDS } from "./adapters/index.mjs";
import { runLoop } from "./loop.mjs";

const claim = { session: { id: "s1", deadline_at: new Date(Date.now() + 60_000).toISOString() }, rendered: { system: "S", messages: [{ role: "user", content: "q" }] }, mcp: { path: "/api/mcp/protocol", token: "ondt_session" } };

describe("loop states (what the desktop app shows)", () => {
  it.each(ADAPTER_IDS)("%s advertises only supported image input and explains claim refusals", async (id) => {
    const controller = new AbortController();
    const baseUrl = "http://127.0.0.1:1";
    const paths: string[] = [], logs: string[] = [];
    const client = createClient({ baseUrl, connectionCode: "test", fetch: async (url) => {
      if (String(url).includes("/pending?")) return Response.json({ sessions: [{ id: "s1" }] });
      paths.push(String(url));
      controller.abort();
      return Response.json({ error: "image_unsupported" }, { status: 409 });
    } });
    const adapter = { id, label: id, detect: async () => ({ ok: true as const, command: id }), run: async () => { throw new Error("refused claim"); } };
    await runLoop({ client, adapter, baseUrl, signal: controller.signal, log: line => logs.push(line) });
    const suffix = id === "codex" || id === "claude-code" ? "?image=jpeg" : "";
    expect(paths).toEqual([`${baseUrl}/api/mcp/sessions/s1/claim${suffix}`]);
    expect(logs.join(" ")).toContain("不支援圖片");
    expect(logs.join(" ")).not.toContain("別人領走");
  });

  it("reports waiting, answering, then waiting again", async () => {
    const controller = new AbortController();
    const states: string[] = [];
    let polls = 0;
    const client = {
      pending: async () => (++polls === 1 ? ["s1"] : (controller.abort(), [])),
      claim: async () => claim, event: async () => ({}), status: async () => ({ status: "running" }), finish: async () => ({}),
    };
    const adapter = { id: "x", label: "x", detect: async () => ({ ok: true as const, command: "x" }), run: async () => ({ ok: true as const, text: "a" }) };
    await runLoop({ client: client as never, adapter, baseUrl: "http://127.0.0.1:1", signal: controller.signal, onState: (s) => states.push(s), sleep: async () => {} });
    expect(states.filter((s, i) => s !== states[i - 1])).toEqual(["waiting", "answering", "waiting"]);
  });

  it("reports refused for 401 and unreachable for a network failure, sleeping 60 s and 15 s", async () => {
    const controller = new AbortController();
    const states: string[] = [];
    const waits: number[] = [];
    const errors = [new ProtocolError(401, "unauthorized"), new ProtocolError(0, "network")];
    const client = { pending: async () => { throw errors.shift() ?? (controller.abort(), new ProtocolError(0, "network")); } };
    const adapter = { id: "x", label: "x", detect: async () => ({ ok: true as const, command: "x" }), run: async () => ({ ok: false as const, reason: "empty" as const }) };
    await runLoop({ client: client as never, adapter, baseUrl: "http://127.0.0.1:1", signal: controller.signal, onState: (s) => states.push(s), sleep: async (ms) => { waits.push(ms); } });
    expect(states).toContain("refused");
    expect(states).toContain("unreachable");
    expect(waits.slice(0, 2)).toEqual([60_000, 15_000]);
  });

  it("streams tool actions and text deltas via /events, passes threadKey, and disposes adapter on exit", async () => {
    const controller = new AbortController();
    const events: unknown[] = [];
    let polls = 0;
    let disposed = false;
    let seenThreadKey: string | undefined;
    const richClaim = {
      ...claim,
      note: { id: "n1", space_id: "sp1" },
      agent: { actor_id: "ag1" },
      initiator: { actor_id: "u1" },
    };
    const client = {
      pending: async () => (++polls === 1 ? ["s1"] : (controller.abort(), [])),
      claim: async () => richClaim,
      event: async (_id: string, _key: string, ev: unknown) => { events.push(ev); return {}; },
      status: async () => ({ status: "running" }),
      finish: async () => ({}),
    };
    const adapter = {
      id: "x", label: "x",
      detect: async () => ({ ok: true as const, command: "x" }),
      run: async (input: { threadKey?: string; onProgress?: (ev: { kind: "action" | "message"; tool?: string; text?: string }) => void }) => {
        seenThreadKey = input.threadKey;
        input.onProgress?.({ kind: "action", tool: "getNode" });
        input.onProgress?.({ kind: "message", text: "Hello " });
        input.onProgress?.({ kind: "message", text: "world" });
        return { ok: true as const, text: "Hello world" };
      },
      dispose: async () => { disposed = true; },
    };
    await runLoop({ client: client as never, adapter, baseUrl: "http://127.0.0.1:1", signal: controller.signal, sleep: async () => {} });
    expect(seenThreadKey).toBe(JSON.stringify(["sp1", "n1", "ag1", "u1", "S"]));
    expect(events).toEqual([
      { seq: 0, kind: "ack" },
      { seq: 1, kind: "action", tool: "getNode" },
      { seq: 2, kind: "message", text: "Hello world" },
    ]);
    expect(disposed).toBe(true);
  });
});
