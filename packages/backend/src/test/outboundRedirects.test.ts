// A call this server makes to an address it was given does not follow a redirect somewhere else: the second server
// must never be asked. (Addresses a person pastes into a note are the intended exception and go through safeFetch,
// which checks every hop: safeFetch.test.ts. The model download follows only to its own hosts: modelFiles.test.ts.)
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { detectProtocol, protocolClient } from "../services/agentRuntime/api/protocols/index.js";
import { callHub } from "../services/hubCall.js";
import { buildStaticSite, StaticSiteUnavailable } from "../modules/website/publishing/staticSite.js";

const servers: Server[] = [];
async function serve(handler: (req: IncomingMessage, res: ServerResponse) => void): Promise<string> {
  const server = createServer((req, res) => { req.resume().on("end", () => handler(req, res)); });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}
afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => new Promise((r) => { s.closeAllConnections(); s.close(r); })));
});

/** A server that answers every request with a redirect to a second one; `reached` lists what the second one was asked. */
async function redirecting(status: number): Promise<{ from: string; reached: string[] }> {
  const reached: string[] = [];
  const elsewhere = await serve((req, res) => { reached.push(req.url ?? ""); res.end("{}"); });
  const from = await serve((req, res) => { res.writeHead(status, { location: `${elsewhere}${req.url}` }); res.end(); });
  return { from, reached };
}

describe("a redirected outbound call is not followed", () => {
  // 307 keeps the method, the body and the key header, so following it would hand the note text and the key on.
  it("to the AI service", async () => {
    const { from, reached } = await redirecting(307);
    const target = { baseUrl: from, apiKey: "test-key-123" };
    await expect(detectProtocol(target)).rejects.toMatchObject({ code: "api_unreachable" });
    for (const protocol of ["v1_messages", "v1_chat_completions"] as const) {
      await expect(protocolClient(protocol, target).listModels()).rejects.toMatchObject({ code: "api_unreachable" });
    }
    expect(reached).toEqual([]);
  });

  it("to the device's centre", async () => {
    const { from, reached } = await redirecting(307);
    await expect(callHub(from, "/api/peer/have", { method: "POST", credential: "c", json: {} }))
      .rejects.toMatchObject({ status: 503, code: "peer_unreachable" });
    expect(reached).toEqual([]);
  });

  it("to the site renderer", async () => {
    const { from, reached } = await redirecting(302);
    await expect(buildStaticSite({ workspaceId: "ws", ssrUrl: from })).rejects.toThrow(StaticSiteUnavailable);
    expect(reached).toEqual([]);
  });
});
