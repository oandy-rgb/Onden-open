import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// A draft save only the offline queue accepted shows "queued". When the queue
// drains it becomes "saved" only if its replay was not refused: a refused
// replay also leaves the queue (it moves to recovery), so a drained queue
// alone never means saved (AGENTS.md: zero pending is not "all saved").
const replay = vi.hoisted(() => ({ rejections: 0, recovery: [] as { id: string; path: string; rejection?: string }[] }));
vi.mock("../lib/api", async (original) => ({ ...await original<typeof import("../lib/api")>(), api: vi.fn() }));
vi.mock("../lib/localDb", () => ({
  getPendingWrites: vi.fn(async () => []),
  addPendingWrite: vi.fn(async () => null),
  upsertNode: vi.fn(async () => null),
  flushLocalDbSync: vi.fn(async () => {}),
}));
vi.mock("../lib/data/writeQueue", async (original) => ({
  ...await original<typeof import("../lib/data/writeQueue")>(),
  getReplayRejectionRevision: () => replay.rejections,
}));
vi.mock("../lib/data/writeRecovery", async (original) => ({
  ...await original<typeof import("../lib/data/writeRecovery")>(),
  getRecoveryWrites: () => replay.recovery,
}));

const { noWorkspaceData, api, ApiError } = await import("../lib/api");
const { resetAppState, getAppState, setSelectedId } = await import("../lib/appStore");
const { bindAccountStorage } = await import("../lib/accountStorage");
const { setPending } = await import("../lib/data/syncStatus");
const { resetDraftForNode, queuedDraftOutcome, saveDraft, typeIntoDraft, __resetDraftStateForTests, joinDraft, readOverviewDraft, flushPendingSave, restoreOverviewDraft } = await import("../lib/data/draftActions");

const note = { id: "a", title: "A", slug: "a", markdown: "before", source_type: "manual" as const, node_type: "content" as const };

const other = { ...note, id: "b", slug: "b", title: "B" };
async function queueDraft(text: string, id = "a") {
  // The server is unavailable: the save is durably queued.
  vi.mocked(api).mockRejectedValueOnce(new ApiError(503, "unavailable"));
  typeIntoDraft(id, { markdown: text });
  await saveDraft(id);
  expect(getAppState().saveStatus).toBe("queued");
}

beforeEach(() => {
  // Tests run shuffled: a reply one test queued and did not use must not answer the next test's save.
  vi.mocked(api).mockReset();
  bindAccountStorage("unit-test-account", "");
  replay.rejections = 0; replay.recovery = [];
  setPending(0);
  __resetDraftStateForTests();
  resetAppState({ data: { ...noWorkspaceData, nodes: [note, other] }, selectedId: "a", online: true });
  resetDraftForNode(note);
});
afterEach(() => { __resetDraftStateForTests(); resetAppState(); });

describe("a queued draft once the queue drains", () => {
  it("keeps separate deadlines and does not flush when one view of a shared draft leaves", async () => {
    vi.useFakeTimers();
    try {
      const send = vi.mocked(api).mockClear();
      send.mockRejectedValueOnce(new ApiError(503, "offline")).mockRejectedValueOnce(new ApiError(503, "offline"));
      const leave = joinDraft(note);
      typeIntoDraft("a", { markdown: "first" });
      await vi.advanceTimersByTimeAsync(900);
      joinDraft(other);
      typeIntoDraft("b", { markdown: "second" });
      leave();
      await vi.advanceTimersByTimeAsync(599);
      expect(send).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(send.mock.calls.map(([path]) => path)).toEqual(["/api/nodes/a"]);
      expect(readOverviewDraft("b")?.markdown).toBe("second");
      await vi.advanceTimersByTimeAsync(900);
      expect(send.mock.calls.map(([path]) => path)).toEqual(["/api/nodes/a", "/api/nodes/b"]);
      expect(queuedDraftOutcome("b")).toBe("saved");
    } finally { vi.useRealTimers(); }
  });

  it("two views of one draft: the first leaving sends nothing and keeps the text; the last leaving sends it", async () => {
    vi.useFakeTimers();
    try {
      const send = vi.mocked(api).mockClear().mockRejectedValueOnce(new ApiError(503, "offline"));
      const leaveFirst = joinDraft(other);
      const leaveSecond = joinDraft(other);
      typeIntoDraft("b", { markdown: "typed in both views" });
      leaveFirst();
      await vi.advanceTimersByTimeAsync(0);
      expect(send).not.toHaveBeenCalled();
      expect(readOverviewDraft("b")?.markdown).toBe("typed in both views");
      leaveSecond();
      await vi.advanceTimersByTimeAsync(0);
      expect(send.mock.calls.map(([path]) => path)).toEqual(["/api/nodes/b"]);
    } finally { vi.useRealTimers(); }
  });

  it("keeps a refused second draft until explicit retry without resending the first", async () => {
    joinDraft(other);
    typeIntoDraft("b", { markdown: "keep" });
    vi.mocked(api).mockClear().mockRejectedValueOnce(new ApiError(403, "refused"));
    await saveDraft("b");
    await queueDraft("first");
    expect(await flushPendingSave()).toBe(false);
    expect(readOverviewDraft("b")?.markdown).toBe("keep");
    expect(api).toHaveBeenCalledTimes(2);
    vi.mocked(api).mockRejectedValueOnce(new ApiError(503, "offline"));
    await saveDraft("b");
    expect(vi.mocked(api).mock.calls.map(([path]) => path)).toEqual(["/api/nodes/b", "/api/nodes/a", "/api/nodes/b"]);
    expect(getAppState().overviewDraft).toBe("first");
  });

  it("keeps both receipts when switching notes and rejects only the refused replay", async () => {
    await queueDraft("first");
    setSelectedId("b");
    resetDraftForNode(other);
    expect(getAppState().saveStatus).toBe("saved");
    await queueDraft("second", "b");
    setSelectedId("a");
    resetDraftForNode(getAppState().data.nodes.find((n) => n.id === "a")!);
    expect(getAppState().saveStatus).toBe("queued");
    await saveDraft("a");
    expect(getAppState().saveStatus).toBe("queued");
    replay.rejections++;
    replay.recovery = [{ id: "r2", path: "/api/nodes/b", rejection: "No write permission" }];
    expect(queuedDraftOutcome("a")).toBe("saved");
    expect(queuedDraftOutcome("b")).toBe("rejected");
  });

  it("remembers a queue acknowledgement that arrives after leaving the note", async () => {
    vi.mocked(api).mockRejectedValueOnce(new ApiError(503, "unavailable"));
    typeIntoDraft("a", { markdown: "late" });
    const saving = saveDraft("a");
    setSelectedId("b");
    resetDraftForNode(other);
    await saving;
    expect(getAppState().saveStatus).toBe("saved");
    expect(queuedDraftOutcome("a")).toBe("saved");
    __resetDraftStateForTests();
    expect(queuedDraftOutcome("a")).toBe("rejected");
  });

  it("is saved when no replay was refused", async () => {
    await queueDraft("offline text");
    expect(queuedDraftOutcome("a")).toBe("saved");
  });

  it("is rejected when its own replay was refused", async () => {
    await queueDraft("offline text");
    replay.rejections = 1;
    replay.recovery = [{ id: "r1", path: "/api/nodes/a", rejection: "No write permission" }];
    expect(queuedDraftOutcome("a")).toBe("rejected");
  });

  it("is saved when only another note's replay was refused", async () => {
    await queueDraft("offline text");
    replay.rejections = 1;
    replay.recovery = [{ id: "r1", path: "/api/nodes/b", rejection: "No write permission" }];
    expect(queuedDraftOutcome("a")).toBe("saved");
  });

  it("stays rejected after the recovery copy is dismissed", async () => {
    await queueDraft("offline text");
    replay.rejections = 1;
    replay.recovery = [{ id: "r1", path: "/api/nodes/a", rejection: "No write permission" }];
    expect(queuedDraftOutcome("a")).toBe("rejected");
    replay.recovery = [];
    expect(queuedDraftOutcome("a")).toBe("rejected");
  });

  it("an older refusal of this note plus a new refusal of another note does not make it rejected", async () => {
    replay.recovery = [{ id: "old", path: "/api/nodes/a", rejection: "earlier" }];
    await queueDraft("offline text");
    replay.rejections = 1;
    replay.recovery = [...replay.recovery, { id: "new", path: "/api/nodes/b", rejection: "No write permission" }];
    expect(queuedDraftOutcome("a")).toBe("saved");
  });

  it("a receipt ends once its queue drains: another note queued later does not keep it waiting", async () => {
    await queueDraft("first");
    setPending(1);
    setPending(0); // the replay was accepted
    expect(getAppState().saveStatus).toBe("saved");
    setSelectedId("b");
    resetDraftForNode(other);
    await queueDraft("second", "b");
    setPending(1);
    setSelectedId("a");
    resetDraftForNode(getAppState().data.nodes.find((n) => n.id === "a")!);
    expect(getAppState().saveStatus).toBe("saved");
  });

  it("a later refused write to the note is not blamed on a draft whose replay was already accepted", async () => {
    await queueDraft("first");
    setPending(1);
    setSelectedId("b");
    resetDraftForNode(other);
    setPending(0); // the replay was accepted while another note was open
    // Later, a rename of A is refused on replay and moves to recovery.
    replay.rejections++;
    replay.recovery = [{ id: "rename", path: "/api/nodes/a", rejection: "No write permission" }];
    setSelectedId("a");
    resetDraftForNode(getAppState().data.nodes.find((n) => n.id === "a")!);
    expect(getAppState().saveStatus).toBe("saved");
  });

  it("a receipt whose replay was refused shows refused once its queue drains", async () => {
    await queueDraft("first");
    setPending(1);
    replay.rejections++;
    replay.recovery = [{ id: "r1", path: "/api/nodes/a", rejection: "No write permission" }];
    setPending(0);
    expect(getAppState().saveStatus).toBe("rejected");
    setSelectedId("b");
    resetDraftForNode(other);
    await queueDraft("second", "b");
    setPending(1);
    setSelectedId("a");
    resetDraftForNode(getAppState().data.nodes.find((n) => n.id === "a")!);
    expect(getAppState().saveStatus).toBe("rejected");
  });

  // A version restore the server accepted is the note's newest saved text, whatever an earlier offline
  // replay became; a restore that did not happen leaves the queued receipt's outcome as it was.
  it("shows saved after the server accepts a restore, even when an earlier queued replay was refused", async () => {
    await queueDraft("offline text");
    replay.rejections = 1;
    replay.recovery = [{ id: "r1", path: "/api/nodes/a", rejection: "No write permission" }];
    vi.mocked(api).mockClear().mockResolvedValueOnce({ node: { ...note, markdown: "offline text" } });
    const restored = { ...note, markdown: "restored", title: "A" };
    expect(await restoreOverviewDraft("a", async () => restored)).toBe(true);
    expect(getAppState().overviewDraft).toBe("restored");
    expect(getAppState().saveStatus).toBe("saved");
  });

  it("still shows saved after switching to another note and back once the server accepted a restore", async () => {
    await queueDraft("offline text");
    replay.rejections = 1;
    replay.recovery = [{ id: "r1", path: "/api/nodes/a", rejection: "No write permission" }];
    vi.mocked(api).mockClear().mockResolvedValueOnce({ node: { ...note, markdown: "offline text" } });
    const restored = { ...note, markdown: "restored", title: "A" };
    expect(await restoreOverviewDraft("a", async () => restored)).toBe(true);
    setSelectedId("b");
    resetDraftForNode(other);
    setSelectedId("a");
    resetDraftForNode({ ...note, markdown: "restored" });
    expect(getAppState().overviewDraft).toBe("restored");
    expect(getAppState().saveStatus).toBe("saved");
  });

  it("keeps the receipt of a write queued while the restore was on its way", async () => {
    await queueDraft("offline text");
    vi.mocked(api).mockClear().mockResolvedValueOnce({ node: { ...note, markdown: "offline text" } });
    const restored = { ...note, markdown: "restored", title: "A" };
    expect(await restoreOverviewDraft("a", async () => {
      // Typed and queued while the server was still answering the restore.
      vi.mocked(api).mockReset();
      await queueDraft("typed meanwhile");
      return restored;
    })).toBe(true);
    expect(getAppState().saveStatus).toBe("queued");
    // Reopening the note derives the status from the receipt again: that write still waits.
    setSelectedId("b");
    resetDraftForNode(other);
    setSelectedId("a");
    resetDraftForNode({ ...note, markdown: "typed meanwhile" });
    expect(getAppState().saveStatus).toBe("queued");
  });

  it("keeps the queued status when the restore itself did not happen", async () => {
    await queueDraft("offline text");
    vi.mocked(api).mockClear().mockResolvedValueOnce({ node: { ...note, markdown: "offline text" } });
    expect(await restoreOverviewDraft("a", async () => undefined)).toBe(true);
    expect(getAppState().overviewDraft).toBe("offline text");
    expect(getAppState().saveStatus).not.toBe("saved");
  });

  it("is never called saved for a note whose queued save it does not know", () => {
    expect(queuedDraftOutcome("other")).toBe("rejected");
  });
});
