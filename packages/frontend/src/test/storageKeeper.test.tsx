// Who can be asked to keep the notes when the device runs low on space (lib/storagePersist.ts StorageKeeper), and
// what the browser app's screens say for each answer. The Android app's WebView never agrees, so its screens tell
// the truth and offer no button to ask; an ordinary browser is asked as before (the negative control).
import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BridgeSaveState } from "@onden/markdown";
import type { WorkerClient } from "../lib/browserAppWorker";
import type { LocalOnlyStatus } from "../lib/localOnlyStatus";

const mocks = vi.hoisted(() => ({ platform: "web", status: null as LocalOnlyStatus | null, erase: vi.fn(), reload: vi.fn() }));

vi.mock("../lib/browserAppBridge", () => ({
  announceDownload: vi.fn(), eraseBrowserCopy: mocks.erase, removeSampleNotes: vi.fn(),
  readBrowserAppState: vi.fn(async () => ({ sampleNotes: 0, media: null })),
}));
vi.mock("../components/ConfirmDialog", () => ({ confirmDialog: async () => true }));
vi.mock("../lib/api", async (importOriginal) => ({ ...(await importOriginal<typeof import("../lib/api")>()), reloadPage: mocks.reload }));
vi.mock("../lib/localOnlyStatus", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../lib/localOnlyStatus")>()),
  setLocalOnlyStatus: (next: LocalOnlyStatus | null) => { mocks.status = next; },
}));

import { requestPersistentStorage, storageStatus } from "../lib/storagePersist";
import { diagnosticsReport } from "../lib/browserAppDiagnostics";
import TrialNotice from "../browserApp/TrialNotice";

const persist = vi.fn(async () => false);
const persisted = vi.fn(async () => false);
const SAVED: BridgeSaveState = { store: "opfs", unsaved: false, failed: false, lastSavedAt: 1, journal: true, journalSkipped: 0 } as BridgeSaveState;
const client = { lastSaveState: () => SAVED, onSaveState: () => () => {} } as unknown as WorkerClient;

beforeEach(() => {
  vi.clearAllMocks();
  mocks.platform = "web";
  vi.stubGlobal("Capacitor", { getPlatform: () => mocks.platform });
  mocks.status = null;
  vi.stubGlobal("navigator", { ...navigator, storage: { persist, persisted, estimate: async () => ({ usage: 1, quota: 10 }) } });
});
afterEach(() => { vi.unstubAllGlobals(); });

describe("what this page runs in", () => {
  it("the Android app is the WebView; a browser page is a browser", async () => {
    mocks.platform = "android";
    expect((await storageStatus()).keeper).toBe("android-webview");
    mocks.platform = "web";
    expect((await storageStatus()).keeper).toBe("browser");
  });
});

describe("asking to keep the notes", () => {
  it("in the Android app nobody is asked: the answer is no", async () => {
    mocks.platform = "android";
    expect(await requestPersistentStorage()).toBe(false);
    expect(persist).not.toHaveBeenCalled();
    expect(await storageStatus()).toMatchObject({ keeper: "android-webview", persistent: false });
  });

  it("negative control — a browser is still asked, and its answer is passed on", async () => {
    persist.mockResolvedValueOnce(true);
    expect(await requestPersistentStorage()).toBe(true);
    expect(persist).toHaveBeenCalledTimes(1);
    expect(await storageStatus()).toMatchObject({ keeper: "browser", persistent: false });
  });
});

async function openTrialDialog(): Promise<string> {
  render(<TrialNotice client={client} recovered={0} upgraded={0} media={"serving" as never} notesLost={false} />);
  await act(async () => { mocks.status?.open(); });
  await screen.findByText(/Everything is saved/);
  await act(async () => {});
  return document.body.textContent ?? "";
}

describe("the trial dialog", () => {
  it("in the Android app: says the system may clear the notes, and offers no button that cannot work", async () => {
    mocks.platform = "android";
    const text = await openTrialDialog();
    expect(text).toMatch(/the system may clear the notes kept in this app/);
    expect(text).not.toMatch(/has not agreed/);
    expect(screen.queryByRole("button", { name: "Ask the browser to keep my notes" })).toBeNull();
  });

  it("negative control — a browser that has not agreed is still named, with the button to ask again", async () => {
    const text = await openTrialDialog();
    expect(text).toMatch(/The browser has not agreed to keep this site's data/);
    expect(text).not.toMatch(/kept in this app/);
    expect(screen.getByRole("button", { name: "Ask the browser to keep my notes" })).toBeTruthy();
  });
});

describe("starting over", () => {
  it("an erase the browser refused is said, and the only way on reopens the page (its saving has stopped)", async () => {
    mocks.erase.mockRejectedValue(new Error("no"));
    await openTrialDialog();
    await act(async () => { screen.getByRole("button", { name: "Start over" }).click(); });
    expect(await screen.findByText(/The notes could not be erased/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Close" })).toBeNull();
    const reopen = screen.getByRole("button", { name: "Reopen" });
    expect((reopen as HTMLButtonElement).disabled).toBe(false);
    await act(async () => { reopen.click(); });
    expect(mocks.reload).toHaveBeenCalledOnce();
  });
});

describe("the diagnostics report", () => {
  const report = (keeper: "browser" | "android-webview") => diagnosticsReport({
    version: "v", browser: "b", save: SAVED, storage: { keeper, persistent: false, usedBytes: 1, quotaBytes: 10 },
    files: null, filesShown: true, lastBackupAt: null, now: 0,
  });

  it("the Android app says it cannot ask and may be cleared; a browser says what it answered", () => {
    expect(report("android-webview")).toMatch(/長期保留：否（Android App 無法要求保留/);
    expect(report("android-webview")).not.toMatch(/瀏覽器答應長期保留/);
    expect(report("browser")).toMatch(/系統答應長期保留：否/);
  });
});
