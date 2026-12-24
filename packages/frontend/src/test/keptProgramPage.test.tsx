// The page's end of the program kept on a device (lib/keptProgram.ts) against a stand-in Service Worker: when the notes get
// its space, what is said afterwards, and what is said about a newer build.
import { cleanup, render, screen } from "@testing-library/react";
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BridgeSaveState } from "@onden/markdown";
import KeptProgramLine from "../browserApp/KeptProgramLine";
import { downloadProgramNow, fetchNewerProgram, makeRoomForNotes, switchToDownloadedProgram, takeNewerWithoutKeeping } from "../lib/keptProgram";
import { clearModuleState } from "../lib/moduleState";
import { pageNeedsUpdate } from "../lib/newVersion";

const mocks = vi.hoisted(() => ({ reload: vi.fn() }));
vi.mock("../lib/api", async (importOriginal) => ({ ...(await importOriginal<typeof import("../lib/api")>()), reloadPage: mocks.reload }));

const save = (more: Partial<BridgeSaveState>): BridgeSaveState => ({ store: "opfs", lastSavedAt: 1, lastCopyMs: 1, lastCopyBytes: 1, unsaved: true, changes: 1, failed: true, journal: true, journalSkipped: 0, ...more });

const asked: string[] = [];
/** What `update()` does: "nothing" (the host still serves the same worker), a newer worker that fails to install at once,
 *  or one that installs whole. */
let onUpdate: "nothing" | "fails" | "installs" = "nothing";
/** The worker's answer to whether the host serves the whole page now. */
let hostServes = true;
/** The build the worker that serves this page says it is ("dev" is this page's own in tests). */
let servedBuild = "dev";
/** A downloaded worker waiting to take over: asked, it agrees, but the browser changes over only later. */
let waitingWorker: null | { postMessage: (message: { ask: string }, ports: MessagePort[]) => void } = null;
let changeWorker = () => {};
const slowToTakeOver = { postMessage: (message: { ask: string }, ports: MessagePort[]) => { asked.push(message.ask); ports[0].postMessage({ state: "taking-over" }); } };

function standIn() {
  const controller = {
    postMessage: (message: { ask: string }, ports: MessagePort[]) => {
      asked.push(message.ask);
      ports[0].postMessage(message.ask === "status" ? { state: "ready", build: servedBuild } : { state: message.ask === "host-serves-page" ? (hostServes ? "serves" : "unreachable") : "none" });
    },
  };
  const registration = Object.assign(new EventTarget(), {
    installing: null as null | EventTarget, waiting: waitingWorker,
    update: async () => {
      if (onUpdate === "nothing") return;
      const worker = Object.assign(new EventTarget(), { state: onUpdate === "fails" ? "redundant" : "installed" });
      registration.installing = worker;
      registration.dispatchEvent(new Event("updatefound"));
      registration.installing = null; // thrown away before update() answered
    },
  });
  Object.defineProperty(navigator, "serviceWorker", { configurable: true, value: { controller, getRegistration: async () => registration, addEventListener: (_type: string, listener: () => void) => { changeWorker = listener; }, removeEventListener: () => {} } });
}

beforeEach(async () => { waitingWorker = null; servedBuild = "dev"; sessionStorage.clear(); asked.length = 0; onUpdate = "nothing"; hostServes = true; mocks.reload.mockReset(); standIn(); await clearModuleState("all"); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); Reflect.deleteProperty(navigator, "serviceWorker"); });

describe("a save that failed", () => {
  it.each([
    ["the database is damaged", save({ damage: "saved-copy-intact" })],
    ["the storage refused a write for another reason", save({})],
  ])("keeps the program when %s", async (_why, state) => {
    const again = vi.fn();
    await act(() => makeRoomForNotes(state, again));
    expect(asked).toEqual([]);
    expect(again).not.toHaveBeenCalled();
  });

  it("gives the notes the program's space when there is none left, saves again, and says just that", async () => {
    const again = vi.fn();
    render(<KeptProgramLine />);
    await act(() => makeRoomForNotes(save({ full: true }), again));
    expect(asked).toEqual(["release"]);
    expect(again).toHaveBeenCalledTimes(1);
    const said = screen.getByText(/does not open without a network/).textContent ?? "";
    expect(said).toContain("was removed to make room for your notes");
    expect(said).not.toContain("kept as before");
  });
});

describe("a newer build the host announces", () => {
  it("is not spoken of while the host still serves the old worker", async () => {
    render(<KeptProgramLine />);
    expect(await act(() => fetchNewerProgram())).toBe(false);
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("that fails to install at once is said to be not kept", async () => {
    onUpdate = "fails";
    render(<KeptProgramLine />);
    expect(await act(() => fetchNewerProgram())).toBe(false);
    expect(screen.getByRole("button", { name: "Use the newer version now" })).toBeTruthy();
  });

  it("「use the newer version now」 keeps the kept build when the host does not serve the newer page whole, and says so", async () => {
    onUpdate = "fails";
    render(<KeptProgramLine />);
    await act(() => fetchNewerProgram());
    hostServes = false;
    await act(() => takeNewerWithoutKeeping());
    expect(asked).not.toContain("release");
    expect(mocks.reload).not.toHaveBeenCalled();
    expect(screen.getByText(/could not be reached just now, so this one stays/)).toBeTruthy();
    hostServes = true;
    await act(() => takeNewerWithoutKeeping());
    expect(asked.filter((question) => question === "release")).toHaveLength(1);
    expect(mocks.reload).toHaveBeenCalledTimes(1);
  });

  it("downloaded on request with data saver on, it is offered with the reload notice, not loaded by itself", async () => {
    Object.defineProperty(navigator, "connection", { configurable: true, value: { saveData: true } });
    try {
      onUpdate = "fails";
      render(<KeptProgramLine />);
      await act(() => fetchNewerProgram());
      expect(screen.getByRole("button", { name: "Download it now" })).toBeTruthy();
      onUpdate = "installs";
      await act(() => downloadProgramNow());
      expect(mocks.reload).not.toHaveBeenCalled();
      expect(pageNeedsUpdate()).toBe(true);
    } finally {
      Reflect.deleteProperty(navigator, "connection");
    }
  });
});

describe("a page's start when another build is about", () => {
  it("waits for a slow change and then loads again, asking the old worker nothing meanwhile", async () => {
    vi.useFakeTimers();
    waitingWorker = slowToTakeOver;
    standIn();
    const started = switchToDownloadedProgram(false);
    await vi.advanceTimersByTimeAsync(45_000);
    expect(asked).toEqual(["take-over"]);
    expect(mocks.reload).not.toHaveBeenCalled();
    changeWorker();
    expect(await started).toBe(true);
    vi.useRealTimers();
    expect(mocks.reload).toHaveBeenCalledTimes(1);
  });

  // A navigation made while the browser is stuck changing workers never finishes (seen in Chromium: the tab stayed blank).
  it("starts this build, and does not load again, when the change never comes", async () => {
    vi.useFakeTimers();
    waitingWorker = slowToTakeOver;
    standIn();
    const started = switchToDownloadedProgram(false);
    await vi.advanceTimersByTimeAsync(120_000);
    vi.useRealTimers();
    expect(await started).toBe(false);
    expect(mocks.reload).not.toHaveBeenCalled();
  });

  // It gets its turn while the other page is still loading again; asking then is what left the browser stuck.
  it("that waited for another tab does not ask the newer worker to take over", async () => {
    waitingWorker = slowToTakeOver;
    standIn();
    expect(await switchToDownloadedProgram(true)).toBe(false);
    expect(asked).toEqual(["status"]);
    expect(mocks.reload).not.toHaveBeenCalled();
  });

  it("a page that another tab's take-over left on a different worker reloads before it starts", async () => {
    expect(await switchToDownloadedProgram(false)).toBe(false);
    servedBuild = "newer";
    expect(await switchToDownloadedProgram(false)).toBe(true);
    expect(mocks.reload).toHaveBeenCalledTimes(1);
  });
});
