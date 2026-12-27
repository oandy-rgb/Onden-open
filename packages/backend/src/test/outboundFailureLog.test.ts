// A connection the server makes and that fails is recorded (ASVS 5.0 V16.3.4), a TLS failure included: by its code only,
// never the address, which can carry a key.
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { safeFetch } from "../services/safeFetch.js";
import { send } from "../services/agentRuntime/api/protocols/http.js";
import { callHub } from "../services/hubCall.js";

describe("a failed outbound connection", () => {
  let server: Server;
  let port = 0;
  let lines: string[] = [];
  // A server that speaks plain HTTP, asked over https: the TLS handshake fails.
  beforeAll(async () => {
    server = createServer((_req, res) => res.end("plain"));
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    port = (server.address() as AddressInfo).port;
  });
  afterAll(() => { server.close(); });
  beforeEach(() => {
    lines = [];
    vi.spyOn(console, "warn").mockImplementation((...args: unknown[]) => { lines.push(args.map(String).join(" ")); });
  });
  afterEach(() => { vi.restoreAllMocks(); });

  const only = (part: string) => {
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain(part);
    expect(lines[0]).not.toContain("private-key-in-path");
    expect(lines[0]).not.toContain("127.0.0.1");
  };

  it("safeFetch records a TLS failure with the codes and not the address", async () => {
    await expect(safeFetch(`https://127.0.0.1:${port}/private-key-in-path`, { allowPrivateAddresses: true })).rejects.toThrow();
    only("[outbound] fetch failed reason=network/");
    expect(lines[0]).toMatch(/reason=network\/(ERR_SSL|EPROTO)/);
  });

  it("safeFetch records an address it refuses", async () => {
    await expect(safeFetch("http://127.0.0.1/private-key-in-path", { allowPrivateAddresses: false })).rejects.toThrow();
    only("[outbound] fetch failed reason=forbidden_address");
  });

  it("a model request that cannot connect is recorded", async () => {
    await expect(send(`https://127.0.0.1:${port}/private-key-in-path`, { method: "GET", headers: {} })).rejects.toThrow();
    only("[outbound] model request failed reason=");
  });

  it("a call to the server this device joined that cannot connect is recorded", async () => {
    await expect(callHub(`https://127.0.0.1:${port}`, "/api/peer/private-key-in-path", { method: "GET" })).rejects.toThrow();
    only("[outbound] call to the server failed reason=");
  });
});
