// The headers every answer of this server carries (responseHeaders.ts): asked of the real app, with no database.

import { describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import { APP_CSP_REPORT_PATH } from "@onden/markdown/contract";
import { responseHeaders } from "../responseHeaders.js";
import { holdOpenStream } from "../routes/sseStream.js";

vi.mock("../auth.js", () => ({
  configuredSocialProviders: [],
  auth: {
    // What a sign-in answer looks like to the app: a response of its own, here a redirect whose headers cannot be edited in place.
    handler: vi.fn(async () => Response.redirect("https://notes.example/", 302)),
    api: { getSession: vi.fn(async () => null) },
    $context: Promise.resolve({ runMigrations: async () => {} }),
  },
}));
const { app } = await import("../app.js");

// A public list, a refused read, a refused write, a redirect, a browser report, a preflight; each with the status it
// must have, so a case cannot turn into some other answer unnoticed.
const answers = (): [string, number, Promise<Response> | Response][] => [
  ["a public answer", 200, app.request("/api/auth/providers")],
  ["a refused read", 401, app.request("/api/nodes")],
  ["a refused write", 403, app.request("/api/nodes", { method: "POST", headers: { origin: "https://elsewhere.example" } })],
  ["a redirect", 302, app.request("/api/auth/callback")],
  ["a report taken", 204, app.request(APP_CSP_REPORT_PATH, { method: "POST", body: "{}" })],
  ["a preflight", 204, app.request("/api/nodes", { method: "OPTIONS", headers: { origin: "http://localhost" } })],
];
/** Every answer above has the status named for it and `value` under `header`. */
const everyAnswerSends = async (header: string, value: string) => {
  for (const [name, status, pending] of answers()) {
    const res = await pending;
    expect(res.status, name).toBe(status);
    expect(res.headers.get(header), name).toBe(value);
  }
};

describe("headers on every answer of the server", () => {
  it("no answer may be kept by a browser or a cache unless its route says how", async () => {
    await everyAnswerSends("cache-control", "no-store");
  });
  it("no answer may be re-read as another content type", async () => {
    await everyAnswerSends("x-content-type-options", "nosniff");
  });
  it("no answer sends more than the origin to another site as referrer", async () => {
    await everyAnswerSends("referrer-policy", "strict-origin-when-cross-origin");
  });
  it("no answer may be framed", async () => {
    await everyAnswerSends("content-security-policy", "frame-ancestors 'none'");
  });
  it("keeps a route's own caching rule and its own content policy, with the framing rule beside the policy", async () => {
    const own = new Hono();
    own.use("*", responseHeaders());
    own.get("/picture", () => new Response("x", { headers: { "Cache-Control": "private, no-cache", "Content-Security-Policy": "sandbox" } }));
    const res = await own.request("/picture");
    expect(res.headers.get("cache-control")).toBe("private, no-cache");
    expect(res.headers.get("content-security-policy")).toBe("sandbox, frame-ancestors 'none'");
  });
  it("tells a browser not to keep what a held-open stream carried", async () => {
    const own = new Hono();
    own.use("*", responseHeaders());
    own.get("/stream", (c) => holdOpenStream(c, () => {}));
    const res = await own.request("/stream");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/event-stream");
    expect(res.headers.get("cache-control")).toBe("no-store");
    await res.body!.cancel();
  });
});
