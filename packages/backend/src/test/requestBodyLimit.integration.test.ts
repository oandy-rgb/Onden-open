// A server limits the body of a person's request itself (services/requestLimits.ts, #2053), at the same size the proxy does
// (docker/nginx/nginx.conf `client_max_body_size`), so a connection that does not come through the proxy gets no more. The
// routes the proxy lets through larger (media upload, backup upload, snapshot) and a device's own routes keep their own limits.
// One's own computer (the desktop app, the browser version) has no proxy and no such limit.
// A temporary session's bodies have their own check (services/participantSessions.ts readTemporarySessionBody; participantSessions.integration.test.ts).
//
// SAFETY: only runs against a *_test database; skips otherwise.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { randomUUID } from "node:crypto";
import { MAX_REQUEST_BYTES } from "@onden/markdown";
import { pool } from "../db.js";
import type { ActorCtx } from "../types.js";
import { isTestDatabase } from "./helpers/testDatabase.js";
import { standardWorld } from "./helpers/sessionWorld.js";

let ownWorkspace = "";
vi.mock("../db.js", async (original) => ({ ...await original<typeof import("../db.js")>(), getWorkspaceId: async () => ownWorkspace }));
let signedInAs: string | null = null;
vi.mock("../auth.js", () => ({
  auth: {
    handler: vi.fn(async () => new Response("noop", { status: 200 })),
    api: { getSession: vi.fn(async () => signedInAs ? { user: { id: signedInAs, name: "Person", email: `${signedInAs}@body-limit.test` } } : null) },
    $context: Promise.resolve({ runMigrations: async () => {} }),
  },
  configuredSocialProviders: [],
}));
const { app } = await import("../app.js");
const { createActor } = await import("../services/actors.js");

const SRC = join(import.meta.dirname, "..");
const sourceFiles = (dir: string): string[] => readdirSync(dir).flatMap((name) => {
  const path = join(dir, name);
  if (statSync(path).isDirectory()) return name === "test" ? [] : sourceFiles(path);
  return name.endsWith(".ts") ? [path] : [];
});

describe.skipIf(!isTestDatabase())("the size of a person's request", () => {
  let ownerExt = "";
  let owner: ActorCtx;
  beforeAll(async () => {
    const w = await standardWorld("body-limit");
    ownWorkspace = w.ws;
    ownerExt = w.owner.ext;
    owner = w.owner.ctx;
  });
  afterAll(async () => { await pool.end(); });

  const big = () => {
    const filler = "x".repeat(1024);
    const items = JSON.stringify(Array.from({ length: Math.ceil((MAX_REQUEST_BYTES + 1024 * 1024) / (filler.length + 3)) }, () => filler));
    const body = `{"value":${items}}`;
    expect(body.length).toBeGreaterThan(MAX_REQUEST_BYTES);
    return body;
  };
  const send = (body: BodyInit, headers: Record<string, string> = {}) =>
    app.request("/api/me/prefs/hintsSeen", { method: "PUT", headers: { "content-type": "application/json", ...headers }, body, duplex: "half" } as RequestInit);

  it("a body past the proxy's limit is 413 body_too_large, with its length stated or not", async () => {
    signedInAs = ownerExt;
    try {
      const body = big();
      const stated = await send(body, { "content-length": String(body.length) });
      expect(stated.status).toBe(413);
      expect(((await stated.json()) as { error: string }).error).toBe("body_too_large");
      const streamed = await send(new Blob([body]).stream());
      expect(streamed.status).toBe(413);
    } finally { signedInAs = null; }
  }, 120_000);

  it("on one's own computer the same body is read and judged by the route", async () => {
    signedInAs = ownerExt;
    vi.stubEnv("ONDEN_BROWSER_APP", "1");
    try {
      const res = await send(big());
      expect(res.status).toBe(400);
      expect(((await res.json()) as { error: string }).error).toBe("invalid_pref");
    } finally { signedInAs = null; vi.unstubAllEnvs(); }
  }, 120_000);

  /** A body of unstated length that counts how much of it the server took. */
  const counted = (megabytes: number) => {
    const state = { pulled: 0 };
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (state.pulled >= megabytes) return controller.close();
        state.pulled++;
        controller.enqueue(new Uint8Array(1024 * 1024));
      },
    });
    return { state, body };
  };
  const post = (path: string, init: RequestInit) => app.request(path, { method: "POST", duplex: "half", ...init } as RequestInit);
  const over = { "content-type": "application/json", "content-length": String(MAX_REQUEST_BYTES + 1) };
  const code = async (res: Response) => ((await res.json()) as { error?: string }).error;

  it("a caller who is not signed in is refused before the body is read", async () => {
    const { state, body } = counted(30);
    const res = await post("/api/nodes", { headers: { "content-type": "application/json" }, body });
    expect(res.status).toBe(401);
    expect(state.pulled).toBeLessThanOrEqual(1);
  });

  it("the report route anyone may post to stops at its own small size", async () => {
    const { state, body } = counted(30);
    const res = await post("/api/csp-report", { body });
    expect(res.status).toBe(413);
    expect(state.pulled).toBeLessThanOrEqual(2);
  });

  it.each(["/api/peer/pair/request", "/api/peer/pair/collect", "/api/auth/sign-in/email", "/api/invites/claim"])("%s, which takes a body before anyone is signed in, is held to the general size", async (path) => {
    const res = await post(path, { headers: over, body: "x" });
    expect([res.status, await code(res)]).toEqual([413, "body_too_large"]);
  });

  // A body taken before sign-in is checked there once; the check after the guard must not read the same stream again.
  it("an invite claim of ordinary size without a stated length is answered by the route, not a server error", async () => {
    const newcomer = `newcomer-${randomUUID()}`;
    const invited = await createActor(owner, async () => ({ name: "Newcomer", type: "human", email: `${newcomer}@body-limit.test` })) as { id: string; invite_token: string };
    signedInAs = newcomer;
    try {
      const body = new Blob([JSON.stringify({ token: invited.invite_token })]).stream();
      const res = await post("/api/invites/claim", { headers: { "content-type": "application/json" }, body });
      expect(res.status).toBe(200);
      expect(((await res.json()) as { actor: { id: string } }).actor.id).toBe(invited.id);
    } finally { signedInAs = null; }
  });

  // the routes with a larger or a separate check of their own are not cut to the general size here
  it.each([
    ["POST", "/api/media"], ["POST", "/api/backup/restore/upload"], ["POST", "/api/snapshot"],
    ["PUT", "/api/peer/media/0123456789abcdef0123456789abcdef.png"], ["POST", "/api/peer/push"],
  ])("%s %s keeps its own check", async (method, path) => {
    signedInAs = ownerExt;
    try {
      const res = await app.request(path, { method, headers: over, body: "x" });
      expect(await res.text()).not.toContain("body_too_large");
    } finally { signedInAs = null; }
  });

  it("only the upload of a device's file is excepted, by method: its other media requests are held to the general size", async () => {
    signedInAs = ownerExt;
    try {
      const res = await post("/api/peer/media/manifest", { headers: over, body: "x" });
      expect(await code(res)).toBe("body_too_large");
    } finally { signedInAs = null; }
  });

  it("only the upload route, the CSP report route, the device push and the general limit have a limit of their own in the backend (a bodyLimit( call)", () => {
    const users = sourceFiles(SRC).filter((file) => /\bbodyLimit\(/.test(readFileSync(file, "utf8"))).map((file) => relative(SRC, file).split("\\").join("/")).sort();
    // services/requestLimits.ts: the general one above.
    // routes/cspReport.ts: browsers post reports there with no session, so anyone can reach it; its 16 KB cap is not a limit on a person's request.
    // routes/peer.ts: a device's push (not a person's request) is capped at PEER_PUSH_MAX_BYTES = MAX_REQUEST_BYTES, the same bound nginx already holds /api/ to,
    // so it is no tighter than any other request; the cap only turns the proxy's bare 413 page into the coded refusal `peer_push_too_large` (#2631).
    expect(users).toEqual(["routes/cspReport.ts", "routes/media.ts", "routes/peer.ts", "services/requestLimits.ts"]);
  });
});
