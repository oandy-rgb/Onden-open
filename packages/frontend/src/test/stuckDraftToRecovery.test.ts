import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PendingWrite } from "../lib/localDb";
import { threeWayMergeBody } from "../../../backend/src/services/eventLog/bodyMerge";

// A queued draft the person moves to recovery because it was stuck left the queue without reaching the server, so the
// page must not call it saved (#2818). The real queue, drafts and recovery run; only the server and the disk are fakes.
const disk = vi.hoisted(() => ({ rows: [] as (PendingWrite & { rejection?: string })[], next: 1 }));
vi.mock("../lib/api", async (original) => ({ ...await original<typeof import("../lib/api")>(), api: vi.fn() }));
vi.mock("../lib/localDb", async (original) => ({
  ...await original<typeof import("../lib/localDb")>(),
  getPendingWrites: vi.fn(async () => disk.rows.filter((row) => row.rejection === undefined).map((row) => ({ ...row }))),
  addPendingWrite: vi.fn(async (method: string, path: string, body: string | null, idem_key: string | null) => {
    disk.rows.push({ id: disk.next++, method, path, body, idem_key, attempts: 0 });
  }),
  replacePendingWrite: vi.fn(async () => false),
  clearPendingWrite: vi.fn(async (id: number) => { disk.rows = disk.rows.filter((row) => row.id !== id); }),
  bumpPendingWriteAttempt: vi.fn(async (id: number) => ++disk.rows.find((row) => row.id === id)!.attempts),
  rejectPendingWrite: vi.fn(async (write: PendingWrite, reason: string) => {
    const row = disk.rows.find((each) => each.id === write.id)!;
    row.rejection = reason;
    return { ...row, rejection: reason };
  }),
  getRejectedWrites: vi.fn(async () => disk.rows.filter((row) => row.rejection !== undefined)),
  dismissRejectedWrite: vi.fn(async () => {}),
  catchUpWithOtherTabs: vi.fn(async () => {}),
  getOldestPendingWriteAt: vi.fn(async () => null),
  upsertNode: vi.fn(async () => {}),
  flushLocalDbSync: vi.fn(async () => {}),
}));

const { noWorkspaceData, api, ApiError } = await import("../lib/api");
const { resetAppState, getAppState, setData } = await import("../lib/appStore");
const { bindAccountStorage } = await import("../lib/accountStorage");
const { setPending, getPendingCount, STUCK_AFTER_ATTEMPTS } = await import("../lib/data/syncStatus");
const { flushPendingWrites, moveStuckWritesToRecovery, stopWriteRetry, getReplayRejectionRevision } = await import("../lib/data/writeQueue");
const { getRecoveryWrites, refreshRecoveryWrites, getQueuedToRecoveryRevision, removeRecoveryWrite } = await import("../lib/data/writeRecovery");
const { applyRemoteNode, resetDraftForNode, queuedDraftOutcome, saveDraft, typeIntoDraft, readOverviewDraft, __resetDraftStateForTests } = await import("../lib/data/draftActions");

const other = { id: "z", title: "Z", slug: "z", markdown: "z", source_type: "manual" as const, node_type: "content" as const };
const note = { id: "a", title: "A", slug: "a", markdown: "before", source_type: "manual" as const, node_type: "content" as const };

async function queueDraft(text: string) {
  vi.mocked(api).mockRejectedValue(new ApiError(500, "{}"));
  typeIntoDraft("a", { markdown: text });
  await saveDraft("a");
  expect(getAppState().saveStatus).toBe("queued");
}
const holding = (text: string) => getRecoveryWrites().filter((write) => write.body?.includes(text));

beforeEach(async () => {
  vi.mocked(api).mockReset();
  localStorage.clear();
  bindAccountStorage("unit-test-account", "");
  disk.rows = []; disk.next = 1;
  await refreshRecoveryWrites();
  setPending(0);
  __resetDraftStateForTests();
  resetAppState({ data: { ...noWorkspaceData, nodes: [note] }, selectedId: "a", online: true });
  resetDraftForNode(note);
});
afterEach(() => { stopWriteRetry(); __resetDraftStateForTests(); resetAppState(); });

describe("a queued draft that leaves the queue", () => {
  it("is not called saved when it was stuck and moved to recovery, which holds the words once", async () => {
    await queueDraft("words only this device has");
    for (let i = 0; i < STUCK_AFTER_ATTEMPTS; i++) await flushPendingWrites();
    await expect(moveStuckWritesToRecovery()).resolves.toBe(1);
    expect(getPendingCount()).toBe(0);
    expect(getAppState().saveStatus).toBe("rejected");
    expect(queuedDraftOutcome("a")).toBe("rejected");
    // Not a refusal: the workspace is not locked for a permission recheck while the server keeps failing.
    expect(getReplayRejectionRevision()).toBe(0);
    expect(holding("words only this device has")).toHaveLength(1);
  });

  /** The note on a server that merges with the backend's own three-way merge. */
  function server(markdown: string) {
    const held = { markdown, sent: [] as { markdown?: string; base_markdown?: string }[] };
    vi.mocked(api).mockReset().mockImplementation(async (_path, init) => {
      const body = JSON.parse(String(init!.body)) as { markdown: string; base_markdown: string };
      held.sent.push(body);
      held.markdown = threeWayMergeBody(body.base_markdown, body.markdown, held.markdown).merged;
      return { ...note, markdown: held.markdown };
    });
    return held;
  }
  async function moveStuck(text: string) {
    await queueDraft(text);
    for (let i = 0; i < STUCK_AFTER_ATTEMPTS; i++) await flushPendingWrites();
    await moveStuckWritesToRecovery();
    expect(getAppState().saveStatus).toBe("rejected");
  }
  async function refuse(text: string) {
    await queueDraft(text);
    vi.mocked(api).mockReset().mockRejectedValue(new ApiError(403, "Denied"));
    await flushPendingWrites();
    expect(getAppState().saveStatus).toBe("rejected");
  }

  it.each([["moved there as stuck", moveStuck], ["refused with 403", refuse]])(
    "is sent once by one press of retry after it was %s", async (_how, leave) => {
      await leave("words to retry");
      const held = server("before");
      await saveDraft("a");
      expect(held.sent).toEqual([expect.objectContaining({ markdown: "words to retry", base_markdown: "before" })]);
      expect(held.markdown).toBe("words to retry");
      expect(getAppState().saveStatus).toBe("saved");
    });

  it("does not double the words when the server had stored them and only answered 500", async () => {
    await moveStuck("stored, answered 500");
    const held = server("stored, answered 500");
    await saveDraft("a");
    // Made from the text before the queued save, so the server sees the same change it already has.
    expect(held.sent).toEqual([expect.objectContaining({ markdown: "stored, answered 500", base_markdown: "before" })]);
    expect(held.markdown).toBe("stored, answered 500");
    expect(getAppState().saveStatus).toBe("saved");
  });

  /** Another device's text reaches this one: the store has the server's note, and the open editor takes it. */
  function arrives(markdown: string) {
    const theirs = { ...note, markdown };
    setData((state) => ({ ...state, nodes: [theirs] }));
    return theirs;
  }
  it.each([
    ["changed again", "before\nfirst sentence, then a second"],
    ["deleted again", "before"],
  ])("offers no retry once another device's text is in the editor, so it cannot be doubled when it is %s", async (_what, later) => {
    await refuse("before\nwords of this device");
    applyRemoteNode(arrives("before\nfirst sentence"));
    expect(readOverviewDraft("a")?.markdown).toBe("before\nfirst sentence");
    expect(getAppState().saveStatus).not.toBe("rejected");
    const held = server(later);
    await saveDraft("a");
    expect(held.sent).toEqual([]);
    expect(held.markdown).toBe(later);
    expect(holding("words of this device")).toHaveLength(1);
  });

  it("offers no retry when the note is reopened on another device's text", async () => {
    await refuse("before\nwords of this device");
    resetDraftForNode(other);
    resetDraftForNode(arrives("before\nfirst sentence"));
    expect(getAppState().saveStatus).not.toBe("rejected");
    const held = server("before");
    await saveDraft("a");
    expect(held.sent).toEqual([]);
    expect(holding("words of this device")).toHaveLength(1);
  });

  it("keeps the retry when the note is reopened still showing the refused text", async () => {
    await refuse("words to keep");
    resetDraftForNode(other);
    resetDraftForNode(getAppState().data.nodes.find((each) => each.id === "a")!);
    expect(getAppState().saveStatus).toBe("rejected");
    const held = server("before");
    await saveDraft("a");
    expect(held.markdown).toBe("words to keep");
  });

  it("is sent from the last accepted text even after its recovery copy was discarded", async () => {
    await moveStuck("discarded copy");
    for (const write of getRecoveryWrites()) await removeRecoveryWrite(write.id);
    const held = server("before");
    await saveDraft("a");
    expect(held.sent).toEqual([expect.objectContaining({ markdown: "discarded copy", base_markdown: "before" })]);
  });

  it("sends a refused title again", async () => {
    vi.mocked(api).mockRejectedValue(new ApiError(503, "offline"));
    typeIntoDraft("a", { title: "New name" });
    await saveDraft("a");
    vi.mocked(api).mockReset().mockRejectedValue(new ApiError(403, "Denied"));
    await flushPendingWrites();
    const held = server("before");
    await saveDraft("a");
    expect(held.sent).toEqual([expect.objectContaining({ title: "New name" })]);
  });

  it("is saved once the server takes it", async () => {
    await queueDraft("offline text");
    vi.mocked(api).mockReset().mockResolvedValue({ ...note, markdown: "offline text" });
    await flushPendingWrites();
    expect(getPendingCount()).toBe(0);
    expect(getAppState().saveStatus).toBe("saved");
    expect(getRecoveryWrites()).toEqual([]);
  });

  it("counts a refused replay once", async () => {
    await queueDraft("refused text");
    const before = getReplayRejectionRevision(), kept = getQueuedToRecoveryRevision();
    vi.mocked(api).mockReset().mockRejectedValue(new ApiError(403, "Denied"));
    await flushPendingWrites();
    expect(getReplayRejectionRevision()).toBe(before + 1);
    expect(getQueuedToRecoveryRevision()).toBe(kept + 1);
    expect(getAppState().saveStatus).toBe("rejected");
    expect(holding("refused text")).toHaveLength(1);
  });
});
