// @vitest-environment jsdom
// The boot watchdog: no loading screen between opening the app and the workspace spins forever. Real components, real
// protocol gate and reload guard; only the network edge (lib/api) and the local database are faked. The card and its
// button behind a real boot that gets no answer: bootFlowWatchdog.test.tsx.

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { Suspense } from "react";
import { render, screen, act, cleanup } from "@testing-library/react";
import { CLIENT_PROTOCOL } from "@onden/markdown";

vi.mock("../lib/api", async (importOriginal) => {
  const mod = await importOriginal<typeof import("../lib/api")>();
  return { ...mod, api: vi.fn(async () => ({})), apiFetch: vi.fn(async () => new Response("{}")) };
});
vi.mock("../lib/localDb", () => ({
  getPendingWrites: vi.fn(async () => []),
  flushLocalDbSync: vi.fn(async () => {}),
}));

vi.mock("../lib/lazyWithReload", async (orig) => ({ ...(await orig<typeof import("../lib/lazyWithReload")>()), BUILD_ID: "build-a" }));

import BootScreen from "../components/BootScreen";
import BootWatchdog from "../components/BootWatchdog";
import { lazyWithReload, chunkReloadPage, resetChunkReloadForTests } from "../lib/lazyWithReload";
import { noteServerProtocol, resetProtocolGate } from "../lib/protocolGate";
import { resetAppState } from "../lib/appStore";
import { setNewVersionAvailable } from "../lib/newVersion";
import { noteServerBuild } from "../lib/buildVersion";

beforeEach(() => {
  vi.useFakeTimers();
  sessionStorage.clear();
  resetChunkReloadForTests();
  resetProtocolGate();
  resetAppState();
  setNewVersionAvailable(false);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

/** BootWatchdog's limit: about 12 seconds without the screen changing. */
const BOOT_STALL_MS = 12_000;
const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const reloadButton = () => screen.queryByRole("button", { name: "Reload page" });

describe("boot watchdog", () => {
  it("shows no card while boot is moving (under the limit)", async () => {
    render(<BootScreen />);
    await advance(BOOT_STALL_MS - 1);
    expect(screen.queryByText("This is taking longer than expected")).toBeNull();
    expect(reloadButton()).toBeNull();
  });

  it("a code chunk whose download never ends ends in the same card", async () => {
    const Never = lazyWithReload(() => new Promise<{ default: () => null }>(() => {}));
    render(<Suspense fallback={<BootScreen />}><Never /></Suspense>);
    await advance(BOOT_STALL_MS);
    expect(reloadButton()).toBeTruthy();
  });

  it("a server on a newer build, heard during boot, reloads once by itself; the second time only offers the button", async () => {
    const reload = vi.spyOn(chunkReloadPage, "reload").mockImplementation(() => {});
    render(<BootScreen />);
    await act(async () => { noteServerBuild("build-b"); await vi.advanceTimersByTimeAsync(0); });
    expect(reload).toHaveBeenCalledTimes(1);
    expect(screen.getByText("A new version is out. Reloading…")).toBeTruthy();

    cleanup();
    resetChunkReloadForTests();
    resetAppState();
    setNewVersionAvailable(false);
    render(<BootScreen />);
    await act(async () => { noteServerBuild("build-b"); await vi.advanceTimersByTimeAsync(0); });
    expect(reload).toHaveBeenCalledTimes(1);
    expect(reloadButton()).toBeTruthy();
  });

  it("after the button reloaded for a server build, the next boot on that same build does not ask again", async () => {
    const reload = vi.spyOn(chunkReloadPage, "reload").mockImplementation(() => {});
    // The one automatic reload for this build already happened (mark from the page before).
    sessionStorage.setItem("onden.chunkReload", JSON.stringify({ build: "build-a", at: Date.now() }));
    render(<BootScreen />);
    await act(async () => { noteServerBuild("build-b"); await vi.advanceTimersByTimeAsync(0); });
    expect(screen.getByText("A new version is out")).toBeTruthy();
    await act(async () => { reloadButton()!.click(); await vi.advanceTimersByTimeAsync(0); });
    expect(reload).toHaveBeenCalledTimes(1);

    // The reloaded page is still on build-a while the server says build-b (the two sides were given different ids).
    cleanup();
    resetChunkReloadForTests();
    resetAppState();
    setNewVersionAvailable(false);
    render(<BootScreen />);
    await act(async () => { noteServerBuild("build-b"); await vi.advanceTimersByTimeAsync(0); });
    expect(screen.queryByText("A new version is out")).toBeNull();
    expect(reloadButton()).toBeNull();
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("a different build on an older server does not reload this page", async () => {
    const reload = vi.spyOn(chunkReloadPage, "reload").mockImplementation(() => {});
    render(<BootScreen />);
    await act(async () => {
      noteServerBuild("build-b");
      noteServerProtocol(String(CLIENT_PROTOCOL - 1));
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(reload).not.toHaveBeenCalled();
    expect(screen.queryByText("A new version is out. Reloading…")).toBeNull();
  });

  it("a newer protocol heard during boot reloads once by itself; the second time only offers the button", async () => {
    const reload = vi.spyOn(chunkReloadPage, "reload").mockImplementation(() => {});
    render(<BootScreen />);
    await act(async () => { noteServerProtocol(String(CLIENT_PROTOCOL + 1)); await vi.advanceTimersByTimeAsync(0); });
    expect(reload).toHaveBeenCalledTimes(1);
    expect(screen.getByText("A new version is out. Reloading…")).toBeTruthy();
    expect(reloadButton()).toBeNull();

    // The reloaded page is still too old (a frontend that was not rebuilt): no second automatic reload.
    cleanup();
    resetChunkReloadForTests();
    resetProtocolGate();
    render(<BootScreen />);
    await act(async () => { noteServerProtocol(String(CLIENT_PROTOCOL + 1)); await vi.advanceTimersByTimeAsync(0); });
    expect(reload).toHaveBeenCalledTimes(1);
    expect(screen.getByText("A new version is out")).toBeTruthy();
    expect(reloadButton()).toBeTruthy();
  });

  it("a stalled boot still reloads when the browser is offline: the reload is the remedy the card offers", async () => {
    const reload = vi.spyOn(chunkReloadPage, "reload").mockImplementation(() => {});
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    render(<BootScreen />);
    await advance(BOOT_STALL_MS);
    await act(async () => { reloadButton()!.click(); await vi.advanceTimersByTimeAsync(0); });
    expect(reload).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("Couldn't confirm your text is saved, so the page can't reload. Try again in a moment.")).toBeNull();
  });

  it("a failed boot also reloads offline, and a newer build's button offline says there is no network", async () => {
    const reload = vi.spyOn(chunkReloadPage, "reload").mockImplementation(() => {});
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    const { unmount } = render(<BootWatchdog failed>{null}</BootWatchdog>);
    await act(async () => { reloadButton()!.click(); await vi.advanceTimersByTimeAsync(0); });
    expect(reload).toHaveBeenCalledTimes(1);
    unmount();

    // The one automatic reload for this build already happened: the newer build's card offers the button.
    sessionStorage.setItem("onden.chunkReload", JSON.stringify({ build: "build-a", at: Date.now() }));
    render(<BootScreen />);
    await act(async () => { noteServerBuild("build-b"); await vi.advanceTimersByTimeAsync(0); });
    await act(async () => { reloadButton()!.click(); await vi.advanceTimersByTimeAsync(0); });
    expect(reload).toHaveBeenCalledTimes(1);
    expect(screen.getByText("No network right now, so the new version can't load. Reload once you're back online.")).toBeTruthy();
    expect(screen.queryByText("Couldn't confirm your text is saved, so the page can't reload. Try again in a moment.")).toBeNull();
  });
});
