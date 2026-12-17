import { describe, expect, it } from "vitest";
import { createClient, takeQuestion } from "./protocol.mjs";

/** A fetch that records each URL and answers what `reply` says. */
function recorder(reply: (url: string) => unknown = () => ({ sessions: [] })) {
  const urls: string[] = [];
  const fetch = (async (url: string) => {
    urls.push(url);
    return new Response(JSON.stringify(reply(url)), { status: 200 });
  }) as unknown as typeof globalThis.fetch;
  return { urls, fetch };
}

describe("the answerer's report about itself", () => {
  it("keeps JPEG capability and managed identity together on the shared claim path", async () => {
    const r = recorder(() => ({ session: { id: "s1" }, mcp: { token: "session" } }));
    const client = createClient({ baseUrl: "https://x.test", connectionCode: "c", fetch: r.fetch, report: { mode: "managed", tool: "Claude Code", host: "laptop" } });
    expect((await takeQuestion(client, "s1", true)).kind).toBe("started");
    expect(Object.fromEntries(new URL(r.urls[0]!).searchParams)).toEqual({ image: "jpeg", answerer_mode: "managed", answerer_tool: "Claude Code", answerer_host: "laptop" });
  });
  it("a managed answerer names its tool and computer on every poll and claim", async () => {
    const r = recorder();
    const client = createClient({ baseUrl: "https://x.test", connectionCode: "c", fetch: r.fetch, report: { mode: "managed", tool: "Claude Code", host: "laptop" } });
    await client.pending(25);
    await client.claim("s1");
    expect(r.urls[0]).toBe("https://x.test/api/mcp/sessions/pending?wait=25&answerer_mode=managed&answerer_tool=Claude+Code&answerer_host=laptop");
    expect(r.urls[1]).toBe("https://x.test/api/mcp/sessions/s1/claim?answerer_mode=managed&answerer_tool=Claude+Code&answerer_host=laptop");
  });

  it("a managed answerer also names the company behind its tool", async () => {
    const r = recorder();
    const { managedReport } = await import("./loop.mjs");
    const { createAdapters } = await import("./adapters/index.mjs");
    for (const adapter of createAdapters({ env: {} })) expect(adapter.provider, adapter.id).toMatch(/\S/);
    await createClient({ baseUrl: "https://x.test", connectionCode: "c", fetch: r.fetch, report: managedReport({ label: "Claude Code", provider: "Anthropic" }) }).pending(0);
    expect(new URL(r.urls[0]!).searchParams.get("answerer_provider")).toBe("Anthropic");
  });

  it("an external answerer names its service; no report adds nothing", async () => {
    const r = recorder();
    await createClient({ baseUrl: "https://x.test", connectionCode: "c", fetch: r.fetch, report: { mode: "external", name: "Muse 助手" } }).pending(0);
    await createClient({ baseUrl: "https://x.test", connectionCode: "c", fetch: r.fetch }).claim("s1");
    expect(new URL(r.urls[0]!).searchParams.get("answerer_name")).toBe("Muse 助手");
    expect(r.urls[1]).toBe("https://x.test/api/mcp/sessions/s1/claim");
  });
});
