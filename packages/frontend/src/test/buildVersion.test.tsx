// "A newer version is out" (lib/buildVersion.ts): the server's X-Onden-Build
// against this page's build id, the reload that saves the open draft first, and
// the notice that offers it (components/DeviceNotices).

// The screens under test load data on mount; the network is down for the whole file (helpers/offlineNetwork.ts).
import "./helpers/offlineNetwork";
import { beforeAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react";

vi.mock("../lib/lazyWithReload", async (orig) => ({ ...(await orig<typeof import("../lib/lazyWithReload")>()), BUILD_ID: "build-a" }));

import { reloadForNewBuild, watchServerBuild } from "../lib/buildVersion";
import { isNewerServerBuild } from "../lib/lazyWithReload";
import { apiFetch, setClientTooOldListener, setServerBuildListener } from "../lib/api";
import { chunkReloadPage, resetChunkReloadForTests, setBeforeChunkReload } from "../lib/lazyWithReload";
import { getAppState, resetAppState } from "../lib/appStore";
import { setNewVersionAvailable, useNewVersionAvailable } from "../lib/newVersion";
import { bindAccountStorage } from "../lib/accountStorage";
import { resetProtocolGate } from "../lib/protocolGate";
import { SERVER_PROTOCOL_HEADER, CLIENT_PROTOCOL } from "@onden/markdown";
import DeviceNotices from "../components/DeviceNotices";
import CanvasNotePicker from "../components/CanvasNotePicker";
import { setLocalCopy, _resetLocalCopyForTests } from "../lib/localCopyState";
import { loadDeviceNoticesShown } from "./helpers/lazyShellParts";

beforeAll(loadDeviceNoticesShown);

describe("isNewerServerBuild", () => {
  it("a different server build is newer; the same, none, or a local build is not", () => {
    expect(isNewerServerBuild("build-b", "build-a", null)).toBe(true);
    expect(isNewerServerBuild("build-a", "build-a", null)).toBe(false);
    expect(isNewerServerBuild(null, "build-a", null)).toBe(false);
    expect(isNewerServerBuild("build-b", "dev", null)).toBe(false);
  });

  it("does not ask again for the server build the person already reloaded for", () => {
    expect(isNewerServerBuild("build-b", "build-a", "build-b")).toBe(false);
    expect(isNewerServerBuild("build-c", "build-a", "build-b")).toBe(true);
  });
});

const newVersionShown = () => renderHook(() => useNewVersionAvailable()).result.current;

describe("watching the server's build on API responses", () => {
  let reload: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    setNewVersionAvailable(false);
    window.sessionStorage.clear();
    resetAppState();
    resetChunkReloadForTests();
    reload = vi.spyOn(chunkReloadPage, "reload").mockImplementation(() => {});
    bindAccountStorage("u", "");
    watchServerBuild();
  });
  afterEach(() => {
    setServerBuildListener(null); setClientTooOldListener(null); resetProtocolGate();
    reload.mockRestore(); resetChunkReloadForTests(); vi.unstubAllGlobals();
  });

  const respondWith = (build: string | null) =>
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { headers: build ? { "X-Onden-Build": build } : {} })));

  it("flags a newer version when the server says another build", async () => {
    respondWith("build-b");
    await apiFetch("/api/health");
    expect(newVersionShown()).toBe(true);
  });

  it("offers the reload when the server refuses this page as too old (426), whatever the builds say", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response('{"error":"client_too_old"}', { status: 426, headers: { "X-Onden-Build": "build-a" } })));
    await apiFetch("/api/nodes/n", { method: "PATCH", body: "{}" });
    expect(newVersionShown()).toBe(true);
  });

  it("stays quiet for the same build, or a server that does not say", async () => {
    respondWith("build-a");
    await apiFetch("/api/health");
    respondWith(null);
    await apiFetch("/api/health");
    expect(newVersionShown()).toBe(false);
    await new Promise((r) => setTimeout(r, 0));
    expect(reload).not.toHaveBeenCalled();
  });

  // The workspace never reloads by itself (lib/buildVersion.ts): text typed into a box that is not a note draft (a search box,
  // the AI chat, a rename) lives only in that component, and no draft check can see it. The loading screens do
  // (bootFlowWatchdog.test.tsx): nothing is typed there yet.
  it("text typed into a search box stays when the server says another build: no reload, only the notice", async () => {
    render(<CanvasNotePicker canvasId="board" onAdd={vi.fn()} onAdded={vi.fn()} onClose={vi.fn()} />);
    const box = screen.getByLabelText("Search notes to add…") as HTMLInputElement;
    box.focus();
    fireEvent.change(box, { target: { value: "half a thought" } });
    respondWith("build-b");
    await act(async () => { await apiFetch("/api/health"); });
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    expect(reload).not.toHaveBeenCalled();
    expect(box.value).toBe("half a thought");
    expect(document.activeElement).toBe(box);
    expect(newVersionShown()).toBe(true);
    cleanup();
  });

  const serverSpeaksNewerProtocol = () =>
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { headers: { [SERVER_PROTOCOL_HEADER]: String(CLIENT_PROTOCOL + 1) } })));

  it("the server speaks a newer protocol, or refuses a write as too old (426): the notice, no reload", async () => {
    serverSpeaksNewerProtocol();
    await apiFetch("/api/spaces");
    resetProtocolGate();
    vi.stubGlobal("fetch", vi.fn(async () => new Response('{"error":"client_too_old"}', { status: 426 })));
    await apiFetch("/api/nodes/n", { method: "PATCH", body: "{}" }).catch(() => {});
    await new Promise((r) => setTimeout(r, 20));
    expect(reload).not.toHaveBeenCalled();
    expect(newVersionShown()).toBe(true);
  });
});

describe("reloading for the new version", () => {
  let reload: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    setNewVersionAvailable(false);
    resetChunkReloadForTests();
    window.sessionStorage.clear();
    reload = vi.spyOn(chunkReloadPage, "reload").mockImplementation(() => {});
  });
  afterEach(() => { reload.mockRestore(); resetChunkReloadForTests(); });

  it("keeps the page and does not consume the version notice if the browser disconnects during a manual save", async () => {
    const network = vi.spyOn(navigator, "onLine", "get").mockReturnValue(true);
    try {
      setBeforeChunkReload(async () => { network.mockReturnValue(false); return { kind: "safe", recovered: [] }; });
      expect((await reloadForNewBuild()).kind).not.toBe("safe");
      expect(reload).not.toHaveBeenCalled();
      expect(window.sessionStorage.length).toBe(0);
    } finally { network.mockRestore(); }
  });

  it("saves the open draft first, then reloads", async () => {
    const order: string[] = [];
    setBeforeChunkReload(async () => { order.push("save"); return { kind: "safe", recovered: [] }; });
    reload.mockImplementation(() => { order.push("reload"); });
    expect((await reloadForNewBuild()).kind).toBe("safe");
    expect(order).toEqual(["save", "reload"]);
  });

  it("stays put when text lives only in memory, so it is not lost", async () => {
    setBeforeChunkReload(async () => ({ kind: "memory-only", notes: [{ title: "A", text: "words" }] }));
    expect((await reloadForNewBuild()).kind).toBe("memory-only");
    expect(reload).not.toHaveBeenCalled();
  });

  it("reloads with a notice after it when refused text sits in recovery", async () => {
    setBeforeChunkReload(async () => ({ kind: "safe", recovered: ["A"] }));
    expect((await reloadForNewBuild()).kind).toBe("safe");
    expect(reload).toHaveBeenCalledTimes(1);
    resetAppState();
    render(<DeviceNotices />);
    expect(getAppState().toasts.map((toast) => toast.message)).toEqual(["1 note(s) had changes that weren't saved. They are in the recovery panel."]);
    cleanup();
    resetAppState();
    render(<DeviceNotices />);
    expect(getAppState().toasts).toEqual([]); // told once
  });
});

describe("the notices", () => {
  let reload: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    setNewVersionAvailable(false);
    resetAppState();
    _resetLocalCopyForTests();
    resetChunkReloadForTests();
    reload = vi.spyOn(chunkReloadPage, "reload").mockImplementation(() => {});
  });
  afterEach(() => { reload.mockRestore(); });

  it("shows nothing when all is well", () => {
    render(<DeviceNotices />);
    expect(document.body.textContent).toBe("");
  });

  it("says the local copy is temporarily unavailable, or that there is none — in plain words", () => {
    resetAppState({ localCopy: "restarting" });
    const { rerender } = render(<DeviceNotices />);
    expect(document.body.textContent).toBe("Local copy temporarily unavailable");
    act(() => { resetAppState({ localCopy: "none" }); });
    rerender(<DeviceNotices />);
    expect(document.body.textContent).toBe("This device has no offline copy");
    setLocalCopy("ok");
  });

  it("offers the reload, and reloads when clicked", async () => {
    setNewVersionAvailable(true);
    render(<DeviceNotices />);
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "New version available — reload" })); });
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("offline, the stuck offline copy's reload still reloads: reopening the copy is the remedy", async () => {
    const network = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    try {
      resetAppState({ localCopy: "unresponsive" });
      render(<DeviceNotices />);
      await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Reload page" })); });
      expect(reload).toHaveBeenCalledTimes(1);
      expect(getAppState().toasts).toEqual([]);
    } finally { network.mockRestore(); }
  });

  it("offline, the new-version reload stays and says the network is the reason, not unsaved text", async () => {
    const network = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    try {
      const [toast] = await clickReload();
      expect(toast.message).toBe("No network right now, so the new version can't load. Reload once you're back online.");
    } finally { network.mockRestore(); }
  });

  const clickReload = async () => {
    setNewVersionAvailable(true);
    render(<DeviceNotices />);
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "New version available — reload" })); });
    expect(reload).not.toHaveBeenCalled();
    return getAppState().toasts;
  };

  it("names the note whose text lives only in memory, and offers to copy it", async () => {
    setBeforeChunkReload(async () => ({ kind: "memory-only", notes: [{ title: "Thesis", text: "my words" }] }));
    const [toast] = await clickReload();
    expect(toast.kind).toBe("error");
    expect(toast.message).toContain("Thesis");
    expect(toast.action?.label).toBe("Copy text");
    const writeText = vi.fn(async () => {});
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
    await act(async () => { toast.action!.onClick(); });
    expect(writeText).toHaveBeenCalledWith("my words");
    vi.unstubAllGlobals();
  });

  it("an untitled note is named 'Untitled', never by id", async () => {
    setBeforeChunkReload(async () => ({ kind: "memory-only", notes: [{ title: "", text: "x" }] }));
    expect((await clickReload())[0].message).toContain("Untitled");
  });

  it("each other reason has its own words", async () => {
    setBeforeChunkReload(async () => ({ kind: "local-queue", waiting: 3 }));
    const queue = (await clickReload())[0].message;
    cleanup(); resetAppState();
    setBeforeChunkReload(async () => ({ kind: "typing" }));
    const typing = (await clickReload())[0].message;
    cleanup(); resetAppState();
    setBeforeChunkReload(async () => ({ kind: "unknown" }));
    const unknown = (await clickReload())[0].message;
    expect(new Set([queue, typing, unknown]).size).toBe(3);
  });
});
