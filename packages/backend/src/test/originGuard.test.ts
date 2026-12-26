// Cookie-authenticated writes and the MCP endpoint refuse a foreign Origin;
// Origin-less requests and reads are unaffected. A bearer request is not judged by
// Origin at all: a valid bearer passes, a made-up one is refused as unauthorized
// before the guard (bearerNeverFallsBackToCookie.integration.test.ts, against the database).

import { describe, it, expect, vi } from "vitest";

vi.mock("../auth.js", () => ({
  auth: {
    handler: vi.fn(async () => new Response("noop", { status: 200 })),
    api: { getSession: vi.fn(async () => null) },
    $context: Promise.resolve({ runMigrations: async () => {} }),
  },
}));
const { app } = await import("../app.js");

const ALLOWED = "http://localhost:4321"; // CORS_ORIGIN default under test
const send = async (path: string, init: { method?: string; origin?: string; bearer?: string; host?: string } = {}) => {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (init.origin) headers.origin = init.origin;
  if (init.bearer) headers.authorization = `Bearer ${init.bearer}`;
  if (init.host) headers.host = init.host;
  const res = await app.request(path, { method: init.method ?? "POST", headers, body: init.method === "GET" ? undefined : "{}" });
  return { status: res.status, body: await res.json().catch(() => ({})) as Record<string, unknown> };
};
const refused = (r: { status: number; body: Record<string, unknown> }) => r.status === 403 && r.body.error === "origin_not_allowed";

describe("origin guard", () => {
  it("refuses a cookie write from a foreign origin", async () => {
    expect(refused(await send("/api/nodes", { origin: "https://evil.example" }))).toBe(true);
    expect(refused(await send("/api/nodes", { method: "DELETE", origin: "https://evil.example" }))).toBe(true);
  });

  it("refuses the MCP endpoint from a foreign origin, even for a read method", async () => {
    expect(refused(await send("/api/mcp/protocol", { origin: "https://evil.example" }))).toBe(true);
    expect(refused(await send("/api/mcp/protocol", { method: "GET", origin: "https://evil.example" }))).toBe(true);
  });

  it("lets the listed origin and this server's own host through", async () => {
    expect(refused(await send("/api/nodes", { origin: ALLOWED }))).toBe(false);
    expect(refused(await send("/api/nodes", { origin: "https://notes.example", host: "notes.example" }))).toBe(false);
  });

  it("does not judge a bearer request, an Origin-less request or a read by Origin", async () => {
    expect(refused(await send("/api/mcp/protocol", { origin: "https://evil.example", bearer: "ondt_whatever" }))).toBe(false);
    expect(refused(await send("/api/nodes"))).toBe(false);
    expect(refused(await send("/api/nodes", { method: "GET", origin: "https://evil.example" }))).toBe(false);
  });

  it("does not take a lookalike host for the server's own", async () => {
    expect(refused(await send("/api/nodes", { origin: "https://notes.example.evil.example", host: "notes.example" }))).toBe(true);
  });
});

// The browser half: which origin may READ an answer made with the person's cookie (ASVS V3.4.2).
describe("CORS allow-list", () => {
  const allowOrigin = async (origin: string, method = "GET") => {
    const headers: Record<string, string> = { origin };
    if (method === "OPTIONS") headers["access-control-request-method"] = "DELETE";
    return (await app.request("/health", { method, headers })).headers.get("access-control-allow-origin");
  };

  it("names a listed origin, and no other, in Access-Control-Allow-Origin", async () => {
    for (const method of ["GET", "OPTIONS"]) {
      expect(await allowOrigin(ALLOWED, method)).toBe(ALLOWED);
      for (const origin of ["https://evil.example", "http://localhost.evil.example", "http://localhost:9999", "https://localhost:4321", "null"]) {
        expect(await allowOrigin(origin, method), `${method} ${origin}`).toBeNull();
      }
    }
  });

  // "*" with credentials would let any origin read with the person's cookie: a production server does not start with it.
  it("refuses to start in production with CORS_ORIGIN=\"*\"", async () => {
    const boot = async (origin: string) => {
      vi.stubEnv("NODE_ENV", "production");
      vi.stubEnv("CORS_ORIGIN", origin);
      vi.resetModules();
      try { await import("../app.js"); } finally { vi.unstubAllEnvs(); }
    };
    await expect(boot("*")).rejects.toThrow(/refused in production/);
    await expect(boot("https://notes.example.com")).resolves.toBeUndefined();
  }, 60_000);
});
