// #2361: the sign-in check at start-up (lib/sessionStore, GET /get-session) has a deadline. On a Wi-Fi with no way out a
// request is neither answered nor failed until the connection times out; the check waited for that, and LoginGate
// stayed on 「Loading…」. Failed instead, it is "cannot reach the server" and LoginGate opens the account this device
// last verified, offline (LoginGateSessionFailure.test.tsx). Runs the real client (lib/auth-client) over a fetch that never answers.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const asked: Array<{ url: string; method: string; signal: AbortSignal | null }> = [];

beforeEach(() => {
  asked.length = 0;
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  // better-auth's client (signing in) keeps the fetch it was created with: stub it before importing.
  vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => {
    const signal = init?.signal ?? null;
    asked.push({ url: String(input), method: init?.method ?? "GET", signal });
    return new Promise<Response>((_, reject) => { signal?.addEventListener("abort", () => reject(signal.reason)); });
  });
  vi.resetModules();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** lib/auth-client's SESSION_CHECK_DEADLINE_MS (not exported). */
const SESSION_CHECK_DEADLINE_MS = 15_000;

describe("the sign-in check on a network that never answers", () => {
  it("fails after SESSION_CHECK_DEADLINE_MS instead of waiting for the connection to time out", async () => {
    const { authClient } = await import("../lib/auth-client");
    let outcome: unknown = "waiting";
    void authClient.getSession().then((r) => { outcome = r.error ? "failed" : "answered"; }, () => { outcome = "failed"; });
    await vi.advanceTimersByTimeAsync(SESSION_CHECK_DEADLINE_MS - 1_000);
    expect(outcome).toBe("waiting");
    expect(asked.map((r) => new URL(r.url).pathname)).toEqual(["/api/auth/get-session"]);
    await vi.advanceTimersByTimeAsync(1_500);
    expect(outcome).toBe("failed");
  });

  it("leaves signing in alone: a sign-in keeps waiting for its answer", async () => {
    const { authClient } = await import("../lib/auth-client");
    await import("../lib/authActions"); // loaded on use: have it, so the clock below only times the request
    let outcome: unknown = "waiting";
    void authClient.signIn.email({ email: "a@example.test", password: "test input" }).then(() => { outcome = "settled"; }, () => { outcome = "settled"; });
    await vi.advanceTimersByTimeAsync(5 * SESSION_CHECK_DEADLINE_MS);
    expect(asked.map((r) => [r.method, new URL(r.url).pathname])).toEqual([["POST", "/api/auth/sign-in/email"]]);
    expect(outcome).toBe("waiting");
  });
});
