// #2361, the queue side: a local-copy worker that stops answering is replaced, and what this device queued (writes
// not yet sent) is still there for the fresh worker, whether the restart happens while the page opens the copy or
// when the workspace check asks again later. Runs the REAL page client (lib/localDb) against the REAL worker module
// (lib/localDbWorker, a real sql.js database) in-process, one fresh module per worker, over one stored copy that
// outlives the workers (a reload keeps IndexedDB). A hung worker is one that never answers anything, liveness
// pings included.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  _resetLocalDbForTests, addPendingWrite, getPendingWrites, openLocalCopy, reopenStalledLocalCopy,
} from "../lib/localDb";
import { _resetLocalCopyForTests, getLocalCopyState } from "../lib/localCopyState";
import { bindAccountStorage } from "../lib/accountStorage";

const disk = vi.hoisted(() => ({ bytes: null as ArrayBuffer | null }));
vi.mock("../lib/indexedDbStorage", () => ({
  idbLoad: async () => disk.bytes,
  idbSave: async (bytes: ArrayBuffer) => { disk.bytes = bytes.slice(0); },
  idbIsStale: async () => false,
  idbAdoptLegacy: async () => {},
  SnapshotStaleError: class extends Error {},
}));
vi.mock("sql.js", async (original) => {
  const real = await original<typeof import("sql.js")>();
  return { default: () => real.default() };
});

/** lib/localDb's liveness limit (LOCAL_DB_UNRESPONSIVE_MS, not exported). */
const LOCAL_DB_UNRESPONSIVE_MS = 20_000;

type Handler = (event: { data: unknown }) => void;

/** `new Worker(...)` as the page makes it: the next `hangNext` workers never answer; the others run the real module. */
class InProcessWorker {
  static hangNext = 0;
  static made: InProcessWorker[] = [];
  onmessage: Handler | null = null;
  onerror: ((ev: { message: string }) => void) | null = null;
  onmessageerror: (() => void) | null = null;
  readonly hung: boolean;
  terminated = false;
  private readonly ready: Promise<Handler> | null;
  constructor() {
    InProcessWorker.made.push(this);
    this.hung = InProcessWorker.hangNext > 0;
    if (this.hung) InProcessWorker.hangNext -= 1;
    // The worker module reaches its scope through the global `self` (onmessage, postMessage); the page's own code
    // reads `self` too (its location, its storage), so everything else is the window's.
    const port = Object.assign(Object.create(window) as object, {
      onmessage: null as Handler | null,
      postMessage: (msg: unknown) => { if (!this.terminated) queueMicrotask(() => this.onmessage?.({ data: structuredClone(msg) })); },
    });
    this.ready = this.hung ? null : (async () => {
      vi.resetModules();
      vi.stubGlobal("self", port);
      await import("../lib/localDbWorker");
      return port.onmessage!;
    })();
  }
  postMessage(msg: unknown) {
    if (this.hung || this.terminated) return;
    void this.ready!.then((handler) => { if (!this.terminated) handler({ data: structuredClone(msg) }); });
  }
  terminate() { this.terminated = true; }
}

/** A reload: the page's client starts over; the stored copy stays. */
function reload(): void {
  _resetLocalDbForTests();
  _resetLocalCopyForTests();
}

beforeAll(async () => { await (await import("sql.js")).default(); });
beforeEach(() => {
  disk.bytes = null;
  InProcessWorker.hangNext = 0;
  InProcessWorker.made = [];
  bindAccountStorage("u", "");
  vi.stubGlobal("Worker", InProcessWorker);
});
afterEach(() => {
  reload();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function queueOneWrite(): Promise<void> {
  await openLocalCopy();
  expect(getLocalCopyState()).toBe("ok");
  // Resolves once it is on disk (no journal here: a whole snapshot save).
  await addPendingWrite("PATCH", "/api/nodes/n1", JSON.stringify({ markdown: "written offline" }), "key-1");
  expect(disk.bytes).not.toBeNull();
}

const queuedPaths = async () => (await getPendingWrites()).map((w) => w.path);

describe("a local-copy worker that stops answering (#2361)", () => {
  it("hangs while the next page opens the copy: the fresh worker opens it with the queued write", async () => {
    await queueOneWrite();
    reload();
    InProcessWorker.hangNext = 1;
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
    const opening = openLocalCopy();
    await vi.advanceTimersByTimeAsync(LOCAL_DB_UNRESPONSIVE_MS + 5_000);
    await opening;
    vi.useRealTimers();
    expect(InProcessWorker.made.map((w) => ({ hung: w.hung, terminated: w.terminated })).slice(-2))
      .toEqual([{ hung: true, terminated: true }, { hung: false, terminated: false }]);
    expect(getLocalCopyState()).toBe("ok");
    expect(await queuedPaths()).toEqual(["/api/nodes/n1"]);
  });

  it("hangs twice: the page goes on without it, and the workspace check's retry reopens it with the queued write", async () => {
    await queueOneWrite();
    reload();
    InProcessWorker.hangNext = 2;
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
    const opening = openLocalCopy();
    await vi.advanceTimersByTimeAsync(2 * LOCAL_DB_UNRESPONSIVE_MS + 5_000);
    await opening;
    vi.useRealTimers();
    expect(getLocalCopyState()).toBe("unresponsive");
    expect(await queuedPaths()).toEqual([]); // not open: nothing is sent from it meanwhile
    expect(disk.bytes).not.toBeNull(); // and nothing replaced what is stored

    await expect(reopenStalledLocalCopy()).resolves.toBe(true);
    expect(getLocalCopyState()).toBe("ok");
    expect(await queuedPaths()).toEqual(["/api/nodes/n1"]);
  });
});
