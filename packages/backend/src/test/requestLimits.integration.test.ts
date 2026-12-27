// What one person can send a server (services/requestLimits.ts, #2053): writes per minute. The number is far above the
// fastest ordinary writer (a long offline queue sent one request after another), and a refused write is a 429 that the
// app keeps and sends again (frontend classifyWriteFailure: "retryable"), so nothing typed is lost.
// SAFETY: only runs against a *_test database; skips otherwise.
import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { pool } from "../db.js";
import { isTestDatabase } from "./helpers/testDatabase.js";
import { standardWorld } from "./helpers/sessionWorld.js";

let ownWorkspace = "";
vi.mock("../db.js", async (original) => ({ ...await original<typeof import("../db.js")>(), getWorkspaceId: async () => ownWorkspace }));
let signedInAs: string | null = null;
vi.mock("../auth.js", () => ({
  auth: {
    handler: vi.fn(async () => new Response("noop", { status: 200 })),
    api: { getSession: vi.fn(async () => signedInAs ? { user: { id: signedInAs, name: "Person", email: `${signedInAs}@limits.test` } } : null) },
    $context: Promise.resolve({ runMigrations: async () => {} }),
  },
  configuredSocialProviders: [],
}));
// The ceiling is 18,000 writes; here the writes counter is the real one, made with room for three.
const ceilings = vi.hoisted(() => [] as number[]);
vi.mock("../services/agentTools/index.js", async (original) => {
  const real = await original<typeof import("../services/agentTools/index.js")>();
  return { ...real, InMemoryRateLimiter: class extends real.InMemoryRateLimiter {
    constructor(windowMs?: number, limit?: number) {
      const writesCeiling = limit !== undefined && limit >= 10_000;
      if (writesCeiling) ceilings.push(limit);
      super(windowMs, writesCeiling ? 3 : limit);
    }
  } };
});
const { app } = await import("../app.js");

const setHints = (key: string) => app.request("/api/me/prefs/hintsSeen", {
  method: "PUT", headers: { "content-type": "application/json", "Idempotency-Key": key }, body: JSON.stringify({ value: [key] }),
});

describe.skipIf(!isTestDatabase())("writes per person per minute", () => {
  let ownerExt = "";
  beforeAll(async () => {
    const w = await standardWorld("request-limits");
    ownWorkspace = w.ws;
    ownerExt = w.owner.ext;
    signedInAs = ownerExt;
  });
  afterEach(() => { vi.unstubAllEnvs(); vi.useRealTimers(); });
  afterAll(async () => { signedInAs = null; await pool.end(); });

  /** Write until refused: the person's minute is used up, whatever earlier tests left of it. */
  const useUpTheMinute = async () => {
    for (let i = 0; i < 4; i++) if ((await setHints(randomUUID())).status === 429) return;
    throw new Error("never refused");
  };

  it("the ceiling a server sets is 18,000 writes a minute", () => { expect(ceilings).toEqual([18_000]); });

  it("a write past the ceiling is 429 rate_limited with Retry-After, spends no idempotency key, and goes through once the minute has passed", async () => {
    await useUpTheMinute();
    const key = randomUUID();
    const refused = await setHints(key);
    expect(refused.status).toBe(429);
    expect(((await refused.json()) as { error: string }).error).toBe("rate_limited");
    expect(Number(refused.headers.get("Retry-After"))).toBeGreaterThan(0);
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 61_000 });
    const sent = await setHints(key);
    expect(sent.status).toBe(200);
    expect(await sent.json()).not.toMatchObject({ deduped: true });
  }, 60_000);

  it("reading is not counted: the same person still reads with the minute used up", async () => {
    await useUpTheMinute();
    expect((await app.request("/api/me/prefs/hintsSeen")).status).toBe(200);
  }, 60_000);

  it.each([["ONDEN_BROWSER_APP", "1"], ["ONDEN_DESKTOP_DATA_DIR", "/nowhere"]])("one's own computer (%s) has no ceiling", async (name, value) => {
    await useUpTheMinute();
    vi.stubEnv(name, value);
    expect((await setHints(randomUUID())).status).toBe(200);
  }, 60_000);
});
