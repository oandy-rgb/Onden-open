// The browser version's worker can be opened from a page that is not a secure context (plain http on a LAN address), where
// `crypto.randomUUID` is missing. Its first import (browser/env.ts) puts the fallback in place, so the backend's own
// `crypto.randomUUID()` calls, node:crypto's stand-in (browser-shims/crypto.mjs) and the journal's naming of a create keep working.
// Here the worker's realm is this test's: randomUUID is taken away, then the worker's first import is loaded.
import { afterEach, describe, expect, it, vi } from "vitest";
import { isUuid } from "@onden/markdown";

const before = { ...process.env };
afterEach(() => {
  // The worker's first import also sets its environment; give the other tests theirs back.
  for (const key of Object.keys(process.env)) if (!(key in before)) delete process.env[key];
  Object.assign(process.env, before);
  // back to the realm's own randomUUID (it lives on Crypto.prototype; the test and the fallback set it on the object)
  delete (globalThis.crypto as { randomUUID?: unknown }).randomUUID;
});

describe("the browser worker in a page that is not a secure context", () => {
  it("has crypto.randomUUID once its first import ran, and the journal can name a create", async () => {
    Object.defineProperty(globalThis.crypto, "randomUUID", { value: undefined, configurable: true, writable: true });
    expect(typeof crypto.randomUUID).toBe("undefined");
    vi.resetModules();
    await import("../browser/env.js");
    expect(typeof crypto.randomUUID).toBe("function");
    expect(isUuid(crypto.randomUUID())).toBe(true);
    const { withCallerId } = await import("../browser/journal.js");
    const logged = withCallerId({ method: "POST", path: "/api/nodes", headers: [], body: new TextEncoder().encode('{"title":"a"}').buffer as ArrayBuffer });
    expect(isUuid((JSON.parse(new TextDecoder().decode(logged.body!)) as { id: string }).id)).toBe(true);
  });
});
