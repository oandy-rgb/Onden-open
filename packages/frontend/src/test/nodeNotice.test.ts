// The save line of one of the owner's devices (browserApp/NodeNotice.tsx): kept here and sent to the server are two facts, and the
// line says how many changes are not sent (the backend's count, lib/data deviceSendState) until an exchange after the last change went through.
import { describe, expect, it } from "vitest";
import type { BridgeSaveState } from "@onden/markdown";
import { nodeLine } from "../browserApp/nodeLine";
import type { DeviceSendState, HubSync } from "../lib/data";

const NOW = Date.parse("2026-12-13T09:00:00Z");
const saved = { store: "opfs", unsaved: false, failed: false } as unknown as BridgeSaveState;
const sync = (over: Partial<HubSync>): HubSync => ({ standing: "synced", lastSyncAt: "2026-12-13T08:59:00Z", refusal: null, nextTryAt: null, stuckOn: null, unsent: 0, waitUntil: null, ...over });
/** What the store knows: the answer `s` to a question asked at `askedAt`, and the last write this page's backend took. */
const send = (s: HubSync | null, wroteAt: number | null = null, askedAt: number | null = s ? NOW - 1_000 : null): DeviceSendState => ({ sync: s, askedAt, wroteAt, unsentSince: null });
const NOT_SENT = "Kept on this device, not yet sent to your server and other devices.";

describe("the save line of one of the owner's devices", () => {
  it("not sent before the first exchange, and while the exchange's state is not known yet", () => {
    expect(nodeLine(saved, send(sync({ standing: "never", lastSyncAt: null })), true, NOW)).toMatchObject({ label: NOT_SENT, trouble: null, sent: false });
    expect(nodeLine(saved, send(null), true, NOW)).toMatchObject({ label: NOT_SENT, sent: false });
  });

  it("says how many changes the backend counts as not sent; none is sent", () => {
    expect(nodeLine(saved, send(sync({ unsent: 3 })), true, NOW)).toMatchObject({ label: "Kept on this device, 3 changes not yet sent to your server and other devices.", sent: false });
    expect(nodeLine(saved, send(sync({ unsent: 1 })), true, NOW).label).toBe("Kept on this device, 1 change not yet sent to your server and other devices.");
    const line = nodeLine(saved, send(sync({ unsent: 0 })), true, NOW);
    expect(line.sent).toBe(true);
    expect(line.label).toMatch(/^Kept on this device and sent to your server\. Synced · /);
  });

  it("a write after the question of the last answer is not sent, even when that answer counted none", () => {
    expect(nodeLine(saved, send(sync({}), NOW - 500, NOW - 1_000), true, NOW)).toMatchObject({ label: NOT_SENT, sent: false });
    expect(nodeLine(saved, send(sync({}), NOW - 2_000, NOW - 1_000), true, NOW).sent).toBe(true);
  });

  it("a change still being written out here is not sent", () => {
    expect(nodeLine({ ...saved, unsaved: true } as BridgeSaveState, send(sync({})), true, NOW).sent).toBe(false);
  });

  it("an exchange that failed or stopped is trouble, with the reason in words (no code)", () => {
    const line = nodeLine(saved, send(sync({ standing: "retrying", refusal: "peer_unreachable", unsent: 2 })), true, NOW);
    expect(line.trouble).toMatch(/^Kept on this device, 2 changes not yet sent to your server and other devices\. Cannot reach your server/);
    expect(line.trouble).not.toMatch(/peer_/);
    expect(nodeLine(saved, send(sync({ standing: "stopped", refusal: "peer_revoked" })), true, NOW).trouble).toMatch(/removed from your devices/);
  });

  it("the server unreachable with nothing waiting says what is written stays here, only where the browser promised to keep it", () => {
    const unreachable = send(sync({ standing: "retrying", refusal: "peer_unreachable", unsent: 0 }));
    expect(nodeLine(saved, unreachable, true, NOW).trouble).toBe("Can't reach your server. What you write is kept on this device.");
    expect(nodeLine(saved, unreachable, false, NOW).trouble).not.toMatch(/is kept on this device/);
  });

  it("a change that could not be kept in this browser says so first: it is on neither", () => {
    const line = nodeLine({ ...saved, failed: true } as BridgeSaveState, send(sync({})), true, NOW);
    expect(line.trouble).toMatch(/could not be saved in this browser.*not on your server yet either/);
    expect(line.sent).toBe(false);
  });
});

describe("a device whose browser did not promise to keep its storage (hostCan(\"keepsSavesHere\") false)", () => {
  // owner 2026-12-13 (#2639 comment 7670193482): a commit here is a save confirmation only where the browser promised to keep it
  it("never says 「已存在這台」, and what is not sent is trouble", () => {
    const line = nodeLine(saved, send(sync({ standing: "never", lastSyncAt: null })), false, NOW);
    expect(line.label).not.toMatch(/^Kept on this device/);
    expect(line.label).toMatch(/has not promised to keep it, and not yet sent/);
    expect(line.trouble).toBe(line.label);
    expect(line.sent).toBe(false);
    expect(nodeLine(saved, send(sync({ unsent: 3 })), false, NOW).label).toBe("In this browser, which has not promised to keep it: 3 changes not yet sent to your server and other devices.");
  });

  it("once sent, says it is on the server, not that it is kept here", () => {
    const line = nodeLine(saved, send(sync({ unsent: 0 })), false, NOW);
    expect(line.sent).toBe(true);
    expect(line.label).toMatch(/^Sent to your server; this browser has not promised to keep its own copy\./);
    expect(line.trouble).toBeNull();
  });
});

describe("what counts as a change of this page's (lib/browserAppBridge.ts onPageWrite)", () => {
  it("a write the page's backend took, not a read, a refused write, or the exchange's own requests", async () => {
    const { installFetchBridge, onPageWrite } = await import("../lib/browserAppBridge");
    const { pageOrigin } = await import("../lib/api");
    const realFetch = window.fetch;
    const realEventSource = window.EventSource;
    try {
      installFetchBridge({ request: async (request: Request) => new Response("{}", { status: request.url.endsWith("/refused") ? 403 : 200 }) } as never);
      let heard = 0;
      const stop = onPageWrite(() => { heard++; });
      const at = (path: string) => new URL(path, pageOrigin()).href;
      await fetch(at("/api/nodes"), { method: "POST", body: "{}" });
      await fetch(at("/api/nodes/1"));
      await fetch(at("/api/nodes/refused"), { method: "PATCH", body: "{}" });
      await fetch(at("/api/peer/hub/exchange"), { method: "POST" });
      await Promise.resolve();
      expect(heard).toBe(1);
      stop();
    } finally {
      window.fetch = realFetch;
      window.EventSource = realEventSource;
    }
  });
});
