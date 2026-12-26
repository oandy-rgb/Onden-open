// A page whose writes count on this device (lib/hostCapabilities.ts "localNode"; the backend in this browser answers /api):
// docs/architecture/proposals/local-node-account-mode-2026-12-07.md §3.2–3.4, §8, step 5b. The real local copy module runs here
// (lib/localDb.ts, which refuses on such a page), so a path that still leans on sql.js shows up as the failure it would be.
//   - a write is answered by this device's backend: no queue row, never "queued";
//   - a refusal by that backend keeps what was typed, in this browser's storage, without a "could not be saved" notice;
//   - no answer at all is "not saved on this device", the request kept for a retry, never "queued";
//   - search and the online-only writes do not take the browser's network for this device's backend.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ api: vi.fn(), toast: vi.fn() }));
vi.mock("../lib/api", async (original) => ({ ...await original<typeof import("../lib/api")>(), api: (...args: unknown[]) => mocks.api(...args) }));
vi.mock("../lib/appStore", async (original) => ({ ...await original<typeof import("../lib/appStore")>(), addToast: (...args: unknown[]) => mocks.toast(...args) }));

import { ApiError, noWorkspaceData, type ContentNode } from "../lib/api";
import { bindAccountStorage } from "../lib/accountStorage";
import { resetAppState, setOnline } from "../lib/appStore";
import { declareHost } from "../lib/hostCapabilities";
import { setLocalePref } from "../lib/i18n";
import { submitWrite, forgetAbandonedAttempts, takeInLeftWrites } from "../lib/data/writeQueue";
import { getRecoveryWrites } from "../lib/data/writeRecovery";
import { PREFS, getPref, setPref } from "../lib/prefs";

const started: string[] = [];
const note = { method: "PATCH" as const, path: "/api/nodes/n1", body: '{"markdown":"typed on the phone"}' };

beforeEach(() => {
  vi.stubGlobal("Worker", class { constructor(url: URL | string) { started.push(String(url)); } postMessage() {} terminate() {} });
  started.length = 0;
  bindAccountStorage("local-node-writes", "");
  localStorage.clear();
  setLocalePref("en");
  forgetAbandonedAttempts();
  mocks.api.mockReset();
  mocks.toast.mockReset();
  declareHost("localNode", "https://onden.example.ts.net");
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("a write on a localNode page", () => {
  it("is accepted by this device's backend: no queue, no local copy's worker", async () => {
    mocks.api.mockResolvedValue({ id: "n1" });
    const result = await submitWrite(note);
    expect(result).toMatchObject({ status: "accepted", where: "thisDevice", value: { id: "n1" } });
    expect(mocks.api).toHaveBeenCalledTimes(1);
    expect(started).toEqual([]);
    expect(mocks.toast).not.toHaveBeenCalled();
  });

  it("refused by this device's backend: what was typed is kept in this browser and survives a reload; only the refusal is said", async () => {
    mocks.api.mockRejectedValue(new ApiError(403, JSON.stringify({ error: "forbidden" })));
    await expect(submitWrite(note)).rejects.toBeInstanceOf(ApiError);
    const kept = getRecoveryWrites().find((write) => write.path === note.path);
    expect(kept).toMatchObject({ body: note.body, rejection: expect.any(String) });
    expect(kept?.unpersisted).toBeUndefined();
    // in this browser's storage, not only in memory: a reload finds it
    expect(getPref(PREFS.lostWrites) ?? "").toContain("typed on the phone");
    // never "Could not save on this device": that would be a second, wrong notice
    expect(mocks.toast.mock.calls.map(([text]) => String(text))).not.toContainEqual(expect.stringMatching(/Could not save on this device/i));
    expect(started).toEqual([]);
  });

  it("no answer from this device's backend is not saved here: never queued, the request kept for a retry", async () => {
    mocks.api.mockRejectedValue(new TypeError("Failed to fetch"));
    const outcome = await submitWrite(note).then((result) => result.status, (error: unknown) => (error as Error).name);
    expect(outcome).toBe("WriteStorageError");
    expect(getRecoveryWrites().find((write) => write.path === note.path)).toMatchObject({ body: note.body });
    expect(started).toEqual([]);
  });
});

describe("saves the page before left, sent by this one", () => {
  // Typed (A), undone (B), redone under a title too long to save (C, refused): A and B were on their way when the page
  // went. A holds C's words, and B takes them out again: C's card is then the only copy.
  it("a save handed over before a refused one does not clear the refused one's card", async () => {
    const base = "first line", words = "first line\nredone words";
    const left = (id: string, handed_at: number, body: object, more: object = {}) =>
      ({ method: "PATCH", path: note.path, body: JSON.stringify(body), id, idemKey: `key-${id}`, text: "", at: 1, handed_at, life: "the page before", ...more });
    setPref(PREFS.lostWrites, JSON.stringify([
      left("A", 1000, { markdown: words, base_markdown: base }, { exited: true }),
      left("B", 2000, { markdown: base, base_markdown: words }, { exited: true }),
      left("C", 3000, { title: "x".repeat(501), markdown: words, base_markdown: base }, { rejection: "The title is too long" }),
    ]));
    mocks.api.mockImplementation(async (_path: string, init: { body: string }) => ({ id: "n1", ...JSON.parse(init.body) as object }));
    await takeInLeftWrites();
    expect(mocks.api).toHaveBeenCalledTimes(2);
    expect(getRecoveryWrites().map((write) => write.id)).toEqual(["C"]);
  });
});

describe("a note save from the editor's writer on a localNode page", () => {
  it("refused by this device's backend: the typed text is in the recovery list, kept in this browser", async () => {
    const { makeNoteWriter } = await import("../lib/data/noteWriter");
    const { ownerData } = await import("./ownerData");
    const original = { id: "n1", title: "Original", markdown: "old body", slug: "original", source_type: "manual", node_type: "content" } as ContentNode;
    let state = { ...ownerData, nodes: [{ ...original }] };
    const ctx = {
      get data() { return state; }, online: true,
      setData: (update: unknown) => { state = typeof update === "function" ? (update as (s: typeof state) => typeof state)(state) : update as typeof state; },
      addToast: vi.fn(), scheduleUserFolderSync: vi.fn(), refresh: vi.fn(async () => {}),
    };
    mocks.api.mockRejectedValue(new ApiError(403, JSON.stringify({ error: "forbidden" })));
    await expect(makeNoteWriter(ctx as never).patch("n1", { markdown: "typed on the phone" })).rejects.toBeInstanceOf(ApiError);
    expect(getRecoveryWrites().find((write) => write.noteText?.markdown === "typed on the phone")).toMatchObject({ rejection: expect.any(String) });
    expect(getPref(PREFS.lostWrites) ?? "").toContain("typed on the phone");
    expect(started).toEqual([]);
  });
});

describe("the network off on a localNode page", () => {
  beforeEach(() => {
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    resetAppState({ data: { ...noWorkspaceData, nodes: [{ id: "k", title: "書單", node_type: "content", hidden: false, markdown: "", class_tag_ids: [], label_tag_ids: [], updated_at: "2026-12-01" }] as unknown as ContentNode[] } });
    setOnline(true); // this device's backend answered (the browser's network is not what it means here)
  });

  it("search asks this device's backend", async () => {
    const { reads } = await import("../lib/data");
    mocks.api.mockResolvedValue([{ id: "k", title: "書單", node_type: "content", snippet: null }]);
    const out = await reads.notes.search("書單");
    expect(mocks.api).toHaveBeenCalledWith(expect.stringContaining("/api/nodes/search"), expect.anything());
    expect(out).toMatchObject({ offline: false, rows: [{ id: "k" }] });
  });

  it("a one-character search has no local index to ask: the loaded notes answer, nothing fails", async () => {
    const { reads } = await import("../lib/data");
    const out = await reads.notes.search("書");
    expect(out.rows.map((row) => row.id)).toEqual(["k"]);
    expect(started).toEqual([]);
  });

  it("an online-only write (a setting, a structure change) goes to this device's backend", async () => {
    const { onlineOperation } = await import("../lib/data/domainWriters");
    mocks.api.mockResolvedValue({ ok: true });
    await expect(onlineOperation("settings:test", "needs a connection", (submit) => submit("/api/tags/t1/config", "{}", "PUT"))).resolves.toEqual({ ok: true });
    expect(started).toEqual([]);
  });
});

// owner 2026-12-13 (PR #2639 comment 7670193482): a commit here is a save confirmation only where the browser promised to keep
// this site's storage (hostCan("keepsSavesHere")); without that promise no screen tells a write as saved
describe("what a screen says about a write on a localNode page", () => {
  const NOT_KEPT = "In this browser, which has not promised to keep it, and not yet sent to your server and other devices.";

  async function createNote(kept: boolean | null): Promise<string[]> {
    const { declareStorageKept } = await import("../lib/hostCapabilities");
    declareStorageKept(kept);
    const { makeNodeMutations } = await import("../lib/data/nodeMutations");
    const { ownerData } = await import("./ownerData");
    let state = { ...ownerData, nodes: [] as ContentNode[] };
    const addToast = vi.fn();
    const ctx = {
      get data() { return state; }, online: true,
      setData: (update: unknown) => { state = typeof update === "function" ? (update as (s: typeof state) => typeof state)(state) : update as typeof state; },
      addToast, scheduleUserFolderSync: vi.fn(), refresh: vi.fn(async () => {}),
    };
    mocks.api.mockImplementation(async (_path: string, init?: RequestInit) => JSON.parse(String(init?.body ?? "{}")));
    await makeNodeMutations(ctx as never).createNode("書單", "markdown", 0);
    return addToast.mock.calls.map(([text]) => String(text));
  }

  it.each([false, null])("without the browser's promise (persist() answered %s) a created note is not told as created or saved", async (kept) => {
    const told = await createNote(kept);
    expect(told).not.toContainEqual(expect.stringMatching(/created|saved/i));
    expect(told).toContain(NOT_KEPT);
  });

  it("with the promise it is told as created", async () => {
    expect(await createNote(true)).toContain('"書單" created');
  });

  it("savedFor: this device's commit counts only with the promise; a queued write is never saved", async () => {
    const { declareStorageKept } = await import("../lib/hostCapabilities");
    const { savedFor } = await import("../lib/data/writeQueue");
    expect(savedFor({ status: "accepted", where: "thisDevice" })).toBe(false);
    expect(savedFor({ status: "accepted" })).toBe(false); // a writer's own shape without `where`: on this page it is this device's
    expect(savedFor({ status: "queued" })).toBe(false);
    declareStorageKept(true);
    expect(savedFor({ status: "accepted", where: "thisDevice" })).toBe(true);
    expect(savedFor({ status: "accepted" })).toBe(true);
  });

  it("the website's save state never says a commit here was synced", async () => {
    const { saveStatusKey } = await import("../modules/website/studio/designAutosave");
    expect(saveStatusKey("accepted")).toBe(NOT_KEPT);
    const { declareStorageKept } = await import("../lib/hostCapabilities");
    declareStorageKept(true);
    expect(saveStatusKey("accepted")).toBe("Website changes kept on this device");
    expect(saveStatusKey("queued")).toBe("Website changes saved locally");
  });
});
