// When this device cannot save its copy (the disk is full), the person sees it, and the notice goes away once saving
// works again. End to end, nothing between the disk and the screen mocked: the REAL local-copy worker
// (lib/localDbWorker, real sql.js) saves through the REAL snapshot adapter (lib/indexedDbStorage) onto a fake disk that
// can be full; its own messages reach the REAL page client (lib/localDb), and the REAL notice (components/DeviceNotices)
// shows it. The worker runs in-process behind a stand-in `Worker`; a new one is a fresh module registry, as a real
// worker restart is a fresh context.

import { beforeAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { FakeIdb, FakeKeyRange } from "./helpers/fakeIndexedDb";

vi.mock("sql.js", async (original) => {
  const real = await original<typeof import("sql.js")>();
  return { default: () => real.default() };
});

// The 「這次更新」 card shares the component; it is not what these tests are about (and would ask the server).
vi.mock("../hooks/useUnseenChanges", () => ({ useUnseenChanges: () => ({ unseen: [], markAllSeen: () => {} }) }));

import { setLocalePref } from "../lib/i18n";
import "../lib/i18n.zh-TW";
import DeviceNotices from "../components/DeviceNotices";
import * as localDb from "../lib/localDb";
import { setLocalCopyUnavailable } from "../lib/localCopyStatus";
import { _resetLocalCopyForTests, getLocalCopyState } from "../lib/localCopyState";
import { resetAppState } from "../lib/appStore";
import { bindAccountStorage } from "../lib/accountStorage";
import { bindDeviceStatus, _resetDeviceStatusForTests } from "../lib/data/deviceStatus";
import { loadDeviceNoticesShown } from "./helpers/lazyShellParts";

beforeAll(loadDeviceNoticesShown);

const NOTICE = /儲存空間滿了/;
const noticeShown = () => screen.queryByText(NOTICE) !== null;

const page = globalThis.self;
let disk: FakeIdb;
const workers: InProcessWorker[] = [];

/** `new Worker(...)` as the page makes it: the next `hangNext` workers never answer; the others run the real module. */
class InProcessWorker {
  static hangNext = 0;
  onmessage: null | ((event: { data: unknown }) => void) = null;
  onerror: null | ((event: { message: string }) => void) = null;
  onmessageerror: null | (() => void) = null;
  private stopped = false;
  private readonly receive: Promise<(event: { data: unknown }) => void>;

  constructor() {
    workers.push(this);
    if (InProcessWorker.hangNext > 0) {
      InProcessWorker.hangNext -= 1;
      this.receive = new Promise(() => {});
      return;
    }
    // The worker's `self`: its own onmessage / postMessage over the page's window (which the DOM's URL still reads).
    // Own properties, defined: the test environment's global postMessage / onmessage are accessors, so plain assignment
    // onto an object made from the window would set the page's, and every worker would share one channel.
    const scope = Object.create(page, {
      onmessage: { value: null, writable: true },
      postMessage: {
        value: (message: unknown) => {
          if (!this.stopped) queueMicrotask(() => this.onmessage?.({ data: structuredClone(message) }));
        },
      },
    }) as { onmessage: null | ((event: { data: unknown }) => void) };
    vi.resetModules();
    vi.stubGlobal("self", scope);
    this.receive = import("../lib/localDbWorker").then(() => scope.onmessage!);
  }

  postMessage(message: unknown): void {
    void this.receive.then((receive) => receive({ data: structuredClone(message) }));
  }

  terminate(): void { this.stopped = true; }
}

/** Let time pass: the worker's 2 s save debounce and its backoff run on these timers. */
const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  disk = new FakeIdb();
  disk.later = (run) => queueMicrotask(run); // every storage request completes on its own
  vi.stubGlobal("indexedDB", { open: (name: string, version?: number) => disk.open(name, version) });
  vi.stubGlobal("IDBKeyRange", FakeKeyRange);
  vi.stubGlobal("requestIdleCallback", undefined);
  vi.stubGlobal("Worker", InProcessWorker);
  bindAccountStorage("unit-test-account", "");
  setLocalePref("zh-TW");
  resetAppState();
  _resetLocalCopyForTests();
  setLocalCopyUnavailable(false);
  localDb._resetLocalDbForTests();
  _resetDeviceStatusForTests();
  bindDeviceStatus(); // as boot does: the copy's state reaches the store the notices read
  workers.length = 0;
  InProcessWorker.hangNext = 0;
});

afterEach(() => {
  localDb._resetLocalDbForTests();
  setLocalCopyUnavailable(false);
  setLocalePref("system");
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** Open the copy, then fill the disk and change something: the next save fails. */
async function failASave(): Promise<void> {
  await act(async () => { await localDb.initLocalDb(); });
  disk.full = true;
  await act(async () => { await localDb.setLastEventId(1); });
  await wait(3_000);
}

describe("a local save that fails is shown", () => {
  it("the disk is full: the notice appears; space comes back: it goes away by itself", async () => {
    render(<DeviceNotices />);
    await failASave();
    expect(noticeShown()).toBe(true);
    expect(disk.refusedPuts.size).toBeGreaterThan(0);
    const text = screen.getByRole("status").textContent ?? "";
    expect(text).not.toMatch(/Quota|IndexedDB|JSON|onden|\{|_/);

    disk.full = false;
    await wait(5_000); // the first automatic retry is 4 s after the failure
    expect(noticeShown()).toBe(false);
  });

  // What is typed meanwhile is not this notice's job: with the journal refused too, a save goes to the server at once,
  // or to recovery offline (saveSurvivesKill.test.ts, "the disk is full").
  it("Retry, once space is back, saves at once and the notice goes away", async () => {
    render(<DeviceNotices />);
    await failASave();
    disk.full = false;
    fireEvent.click(screen.getByRole("button", { name: "重試" }));
    await wait(0); // well before the automatic retry
    expect(noticeShown()).toBe(false);
  });

  it("after the worker restarts, the notice still goes away once a save works", async () => {
    render(<DeviceNotices />);
    await failASave();
    expect(noticeShown()).toBe(true);

    // The worker stops answering and is replaced; the old one's timers go with it.
    vi.clearAllTimers();
    act(() => workers[0]!.onerror?.({ message: "stopped" }));
    disk.full = false;
    await act(async () => { await localDb.setLastEventId(2); });
    await wait(3_000);
    expect(workers).toHaveLength(2);
    expect(noticeShown()).toBe(false);
  });

  it("after the worker restarts with nothing new to save, Retry still clears the notice", async () => {
    render(<DeviceNotices />);
    await failASave();
    vi.clearAllTimers();
    act(() => workers[0]!.onerror?.({ message: "stopped" }));
    disk.full = false;

    fireEvent.click(screen.getByRole("button", { name: "重試" }));
    await wait(0);
    expect(workers).toHaveLength(2);
    expect(noticeShown()).toBe(false);
  });

  // A test that runs the worker in-process puts the page's `self` back when it ends, while the worker's timers may still
  // run: its messages must still go to its own scope (as a real worker's always do), not to whatever `self` is by then.
  it("the worker keeps talking through its own scope after the global `self` changes", async () => {
    render(<DeviceNotices />);
    await act(async () => { await localDb.initLocalDb(); });
    const elsewhere = vi.fn();
    vi.stubGlobal("self", { postMessage: elsewhere });
    disk.full = true;
    await act(async () => { await localDb.setLastEventId(1); });
    await wait(3_000);
    expect(noticeShown()).toBe(true);
    expect(elsewhere).not.toHaveBeenCalled();
  });

  it("a copy that stops answering says that instead, not both", async () => {
    render(<DeviceNotices />);
    await failASave();
    expect(noticeShown()).toBe(true);

    // The worker stops; the next two never answer while the page opens the copy again, so it goes on without one.
    vi.clearAllTimers();
    act(() => workers[0]!.onerror?.({ message: "stopped" }));
    InProcessWorker.hangNext = 2;
    let opened!: Promise<void>;
    act(() => { opened = localDb.openLocalCopy(); });
    await wait(45_000);
    await wait(45_000);
    await act(async () => { await opened; });
    expect(getLocalCopyState()).toBe("unresponsive");
    expect(noticeShown()).toBe(false);
    expect(screen.getByText(/離線副本沒有回應/)).toBeTruthy();
  });
});
