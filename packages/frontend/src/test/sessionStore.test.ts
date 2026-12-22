// lib/sessionStore: what LoginGate relies on, over a stubbed fetch — a 401 signs out, anything else keeps the last
// session, an unchanged answer keeps the same object, and the check runs again on the way back to the app and when
// another tab signs out.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const SESSION = { user: { id: "u1", name: "A", email: "a@example.test" }, session: { id: "s1" } };
const asked: Array<{ path: string; method: string }> = [];
let answer: () => Promise<Response>;
const json = (body: unknown, status = 200) => () => Promise.resolve(new Response(JSON.stringify(body), { status }));

beforeEach(() => {
  asked.length = 0;
  answer = json(SESSION);
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  vi.stubGlobal("fetch", (input: string, init?: RequestInit) => {
    asked.push({ path: new URL(input).pathname, method: init?.method ?? "GET" });
    return answer();
  });
  vi.resetModules();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function opened() {
  const store = await import("../lib/sessionStore");
  const off = store.subscribeSession(() => {});
  expect(store.sessionSnapshot()).toMatchObject({ data: null, isPending: true });
  await vi.advanceTimersByTimeAsync(0);
  await vi.waitFor(() => expect(store.sessionSnapshot().isPending).toBe(false));
  return { store, off };
}

describe("the session the app reads", () => {
  it("reads it once for the first listener, and keeps the same object while the answer is unchanged", async () => {
    const { store, off } = await opened();
    const first = store.sessionSnapshot().data;
    expect(first?.user.id).toBe("u1");
    await store.refetchSession();
    expect(store.sessionSnapshot().data).toBe(first);
    expect(asked).toEqual([{ path: "/api/auth/get-session", method: "GET" }, { path: "/api/auth/get-session", method: "GET" }]);
    off();
  });

  it("says signed out for a `null` answer and for a 401", async () => {
    answer = json(null);
    const { store, off } = await opened();
    expect(store.sessionSnapshot()).toMatchObject({ data: null, error: null });
    answer = json({ code: "UNAUTHORIZED" }, 401);
    await store.refetchSession();
    expect(store.sessionSnapshot().error).toMatchObject({ status: 401, code: "UNAUTHORIZED" });
    expect(store.sessionSnapshot().data).toBeNull();
    off();
  });

  it.each([
    ["a server error", () => json({}, 500)()],
    ["no answer", () => Promise.reject(new TypeError("offline"))],
    ["a captive portal's page", () => Promise.resolve(new Response("<html>sign in to the Wi-Fi</html>"))],
  ])("keeps the last session through %s, and reports it", async (_name, failing) => {
    const { store, off } = await opened();
    answer = failing;
    await store.refetchSession();
    expect(store.sessionSnapshot().data?.user.id).toBe("u1");
    expect(store.sessionSnapshot().error).toBeTruthy();
    expect(store.sessionSnapshot().error?.status).not.toBe(401);
    off();
  });

  it("asks again on the way back to the app, not twice within a few seconds", async () => {
    const { off } = await opened();
    window.dispatchEvent(new Event("online"));
    window.dispatchEvent(new Event("online"));
    await vi.advanceTimersByTimeAsync(1);
    expect(asked).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(6_000);
    window.dispatchEvent(new Event("online"));
    expect(asked).toHaveLength(3);
    off();
  });

  it("signs out with a POST, reads the session again, and tells the other tabs", async () => {
    const heard = new BroadcastChannel("onden-session");
    const told = new Promise((resolve) => { heard.onmessage = (event) => resolve(event.data); });
    const { store, off } = await opened();
    answer = json({ success: true });
    await expect(store.signOut()).resolves.toMatchObject({ error: null });
    expect(asked.map((r) => `${r.method} ${r.path}`)).toContain("POST /api/auth/sign-out");
    await expect(told).resolves.toBe("signout");
    heard.close();
    off();
  });

  it("reports a refused sign-out", async () => {
    const { store, off } = await opened();
    answer = json({}, 403);
    await expect(store.signOut()).resolves.toMatchObject({ error: { status: 403 } });
    off();
  });
});
