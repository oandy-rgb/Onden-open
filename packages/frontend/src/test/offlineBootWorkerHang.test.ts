// #2361, the boot side: a tablet with a whole local copy reloaded on a Wi-Fi with no way out, and stayed on the boot
// spinner for minutes; when the network came back the page said "This device has no local copy" and the workspace
// check could not be passed. Here the REAL boot (lib/data/syncEngine) and the REAL page client of the copy
// (lib/localDb: liveness, restart, open) run against a fake worker that answers like a copy holding one note, or
// never answers at all; the server cannot be reached. The clock is fake, so "within N seconds" is exact.
//
// Division with the boot watchdog (#1980): that one bounds the boot's network waits (a bootstrap request that never
// answers) and shows the "taking longer than expected" card; this file bounds the waits on the copy's worker.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../lib/fileSystemStorage", () => ({
  getStoragePref: () => "opfs",
  getStoredDirHandle: vi.fn(async () => null),
  requestDirPermission: vi.fn(async () => false),
  readDbFromDir: vi.fn(async () => null),
  writeDbToDir: vi.fn(async () => {}),
}));
const apiMock = vi.fn();
vi.mock("../lib/api", async (orig) => {
  const real = await orig() as Record<string, unknown>;
  return { ...real, api: (...a: unknown[]) => apiMock(...a) };
});

import { boot, recheckWorkspace, refresh, sync, __resetSyncEngineForTests } from "../lib/data/syncEngine";
import { getAppState, resetAppState } from "../lib/appStore";
import { _resetLocalDbForTests } from "../lib/localDb";
import { _resetLocalCopyForTests, getLocalCopyState } from "../lib/localCopyState";
import { _resetDeviceStatusForTests } from "../lib/data/deviceStatus";
import { bindAccountStorage } from "../lib/accountStorage";
import { forgetWatermark } from "../lib/data/writePositions";

const cached = {
  bodies: "full",
  workspace: { id: "ws", name: "T", slug: "default", home_node_id: null },
  nodes: [{ id: "n1", title: "On this tablet", slug: "n1", markdown: "", node_type: "content", source_type: "manual", parent_id: null, hidden: false, order_key: "a0" }],
  edges: [], tasks: [], suggestions: [], events: [], actor_role: "admin", tags: [],
};
const queued = [{ id: 1, method: "PATCH", path: "/api/nodes/n1", body: JSON.stringify({ markdown: "written offline" }), idem_key: "k1", created_at: "2026-12-04T02:00:00Z", attempts: 0 }];

/** What a worker over that copy answers each call with (anything else: null). */
function answer(op: string, sentQueue: boolean): unknown {
  switch (op) {
    case "loadBootstrapList": return structuredClone(cached);
    case "loadBootstrapRelations": return { edges: [], pointers: [], tasks: [], suggestions: [], graph_positions: [] };
    case "loadAttributePage": return { rows: [], next: null };
    case "getWatermark": return { position: null, server: null };
    case "getLastEventId": return 7;
    case "getMembershipEpoch": return 0;
    case "getAllMembershipIds": return [];
    case "getLastFullRefresh": return Date.now();
    case "getPendingWrites": return sentQueue ? [] : structuredClone(queued);
    case "getRejectedWrites": return [];
    case "loadCanvases": return [];
    case "missingBodyIds": return { ids: [], next: null };
    case "heldNotesNowSent": return [];
    case "applySync": return null;
    default: return null;
  }
}

class FakeWorker {
  static hangNext = 0;
  static all: FakeWorker[] = [];
  static queueSent = false;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  onerror: ((ev: { message: string }) => void) | null = null;
  onmessageerror: (() => void) | null = null;
  readonly hung: boolean;
  terminated = false;
  ops: string[] = [];
  constructor() {
    FakeWorker.all.push(this);
    this.hung = FakeWorker.hangNext > 0;
    if (this.hung) FakeWorker.hangNext -= 1;
  }
  postMessage(msg: { id?: number; op?: string; ping?: number }) {
    if (this.hung || this.terminated) return;
    queueMicrotask(() => {
      if (this.terminated) return;
      if (msg.ping !== undefined) { this.onmessage?.({ data: { pong: msg.ping } }); return; }
      this.ops.push(msg.op!);
      if (msg.op === "clearPendingWrite") FakeWorker.queueSent = true;
      this.onmessage?.({ data: { id: msg.id, ok: true, result: answer(msg.op!, FakeWorker.queueSent) } });
    });
  }
  terminate() { this.terminated = true; }
}

const offline = () => { throw new TypeError("Failed to fetch"); };

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
  FakeWorker.all = [];
  FakeWorker.hangNext = 0;
  FakeWorker.queueSent = false;
  vi.stubGlobal("Worker", FakeWorker);
  bindAccountStorage("u", "");
  forgetWatermark();
  resetAppState();
  _resetDeviceStatusForTests();
  apiMock.mockReset().mockImplementation(offline);
});
afterEach(async () => {
  _resetLocalDbForTests();
  _resetLocalCopyForTests();
  await __resetSyncEngineForTests().catch(() => {});
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** Run the boot with the clock moving; the seconds it took to leave the boot screen (bootstrapped), or null. */
async function bootFor(limitMs: number): Promise<number | null> {
  const started = Date.now();
  let leftAt: number | null = null;
  const run = boot();
  void run.catch(() => {});
  for (let t = 0; t <= limitMs && leftAt === null; t += 500) {
    if (getAppState().bootstrapped) leftAt = Date.now() - started;
    else await vi.advanceTimersByTimeAsync(500);
  }
  return leftAt === null ? null : leftAt / 1000;
}

describe("offline boot with a local copy whose worker hangs (#2361)", () => {
  it("control: a worker that answers opens the copy offline at once", async () => {
    const seconds = await bootFor(5_000);
    expect(seconds).not.toBeNull();
    expect(seconds!).toBeLessThan(1);
    expect(getAppState().data.nodes.map((n) => n.title)).toEqual(["On this tablet"]);
    expect(getAppState().online).toBe(false);
    expect(getAppState().membershipGated).toBe(false);
  });

  it("a worker that hangs while opening is replaced and the copy is shown within 25 seconds", async () => {
    FakeWorker.hangNext = 1;
    const seconds = await bootFor(60_000);
    expect(seconds).not.toBeNull();
    expect(seconds!).toBeLessThanOrEqual(25);
    expect(getAppState().data.nodes.map((n) => n.title)).toEqual(["On this tablet"]);
    expect(getLocalCopyState()).toBe("ok");
    expect(getAppState().online).toBe(false);
    expect(getAppState().membershipGated).toBe(false); // offline: the copy is usable, not behind the check
  });

  it("two that hang: the boot screen is left within 45 seconds and the page says the copy is not responding", async () => {
    FakeWorker.hangNext = 2;
    const seconds = await bootFor(120_000);
    expect(seconds).not.toBeNull();
    expect(seconds!).toBeLessThanOrEqual(45);
    expect(getLocalCopyState()).toBe("unresponsive"); // not "none": the copy and its queue are on disk
    expect(getAppState().localCopy).toBe("unresponsive"); // what DeviceNotices reads
  });

  it("then the workspace check, with the network back, restarts the worker and sends the queued write", async () => {
    FakeWorker.hangNext = 2;
    expect(await bootFor(120_000)).not.toBeNull();
    expect(getLocalCopyState()).toBe("unresponsive");
    const workersBefore = FakeWorker.all.length;
    const sent: string[] = [];
    apiMock.mockImplementation(async (path: string, init?: RequestInit) => {
      if (path === "/api/sync") return { last_event_id: 7, nodes: { upsert: [], delete: [] }, edges: { upsert: [], delete: [] }, tasks: { upsert: [], delete: [] }, attributes: { upsert: [], delete: [] }, workspace: null };
      if (path.startsWith("/api/nodes/") && init?.method === "PATCH") { sent.push(path); return { id: "n1" }; }
      if (path.startsWith("/api/canvases")) return [];
      if (path.startsWith("/api/bootstrap")) return structuredClone(cached);
      return {};
    });
    const check = recheckWorkspace();
    await vi.advanceTimersByTimeAsync(1_000);
    await check;
    expect(FakeWorker.all.length).toBe(workersBefore + 1); // a fresh worker, not just another download
    expect(FakeWorker.all.at(-1)!.ops[0]).toBe("initLocalDb");
    expect(getLocalCopyState()).toBe("ok");
    expect(sent).toEqual(["/api/nodes/n1"]);
  });
});

// The other half of the incident: once the page ran without its copy, every refresh failed with "This device has no
// local copy" and the workspace check could not be passed. A board was open; the refresh refills this device's copy of
// the open board, and that refill was refused.
describe("running without the copy, with a board open (#2361)", () => {
  it("a refresh and the workspace check still pass: the open board is shown from the server, not stored", async () => {
    FakeWorker.hangNext = 2;
    expect(await bootFor(120_000)).not.toBeNull();
    expect(getLocalCopyState()).toBe("unresponsive");
    FakeWorker.hangNext = 99; // a reopen would hang too: the page stays without its copy
    const board = { cards: [{ nodeId: "n1", x: 40, y: 0, width: 200, height: 100 }], sections: [] };
    apiMock.mockImplementation(async (path: string) => {
      if (path === "/api/sync") return { last_event_id: 9, nodes: { upsert: [], delete: [] }, edges: { upsert: [], delete: [] }, tasks: { upsert: [], delete: [] }, attributes: { upsert: [], delete: [] }, workspace: null };
      if (path.startsWith("/api/boards/n1")) return structuredClone(board);
      if (path.startsWith("/api/canvases")) return [];
      if (path.startsWith("/api/bootstrap")) return { ...structuredClone(cached), last_event_id: "9" };
      return {};
    });
    const { canvasWriter } = await import("../lib/data/domainWriters");
    await canvasWriter.select("n1").catch(() => {}); // offline and no copy: nothing to show yet, the board stays selected
    const failures = vi.spyOn(console, "warn").mockImplementation(() => {});
    const refreshing = refresh();
    await vi.advanceTimersByTimeAsync(1_000);
    await refreshing;
    expect(failures.mock.calls.filter((call) => String(call[0]).includes("refresh failed"))).toEqual([]);
    expect(getAppState().activeCanvas?.data.nodes.map((card) => [card.nodeId, card.x])).toEqual([["n1", 40]]);
    const checked = sync();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await checked).toEqual({ ok: true });
    expect(getAppState().membershipGated).toBe(false);
    await canvasWriter.select(null);
  });
});
