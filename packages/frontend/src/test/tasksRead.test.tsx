import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";

// useTasksRead against the real write path: a save of the note is unconfirmed while its request is out, confirmed when
// the server answers (the task count the server confirmed does not change by that), a refusal marks it failed without
// rolling the list back, and a send that cannot go through leaves it pending (online) or offline.

const { apiMock } = vi.hoisted(() => ({ apiMock: vi.fn() }));
vi.mock("../lib/api", async (importOriginal) => ({ ...(await importOriginal<typeof import("../lib/api")>()), api: apiMock }));
vi.mock("../lib/localDb", () => ({
  storeRejectedWrite: async (request: import("../lib/localDb").RejectedRequest, rejection: string) => ({ ...request, id: 901, attempts: 0, rejection }),
  addPendingWrite: vi.fn(async () => null),
  getPendingWrites: vi.fn(async () => []),
  clearPendingWrite: vi.fn(async () => {}),
  dismissRejectedWrite: vi.fn(async () => {}),
  getOldestPendingWriteAt: vi.fn(async () => null),
  catchUpWithOtherTabs: vi.fn(async () => {}),
}));

import { ApiError, noWorkspaceData, type NodeTask } from "../lib/api";
import { resetAppState, setAppState, setOnline } from "../lib/appStore";
import { setNewVersionAvailable } from "../lib/newVersion";
import { addPendingWrite, clearPendingWrite, getPendingWrites } from "../lib/localDb";
import { memoryQueue } from "./helpers/memoryQueue";
import { submitWrite } from "../lib/data/writeQueue";
import { refreshPendingCount } from "../lib/data/syncStatus";
import { useTasksRead, useWorkspaceTasksRead } from "../lib/data/tasksRead";
import { getRecoveryWrites, removeRecoveryWrite } from "../lib/data/writeRecovery";
import { createQuickTask, type QuickTaskFields } from "../modules/tasks/createQuickTask";

const task = (id: string, node_id: string): NodeTask => ({ id, node_id, title: id, status: "todo" });
/** What the panel's 「＋ 任務」 sends for a plain title into `note`. */
const panelTask = (title: string, note: { id: string; title: string }): QuickTaskFields => ({
  title, note, when_date: null, time: null, evening: false, someday: false, deadline: null, recur: null, recur_mode: "fixed", remind_at: null,
});
const saveNote = (id: string) => submitWrite({ method: "PATCH", path: `/api/nodes/${id}`, body: JSON.stringify({ markdown: "- [ ] read {task}" }) });

/** Starts a write whose request the test answers itself. Resolves once the request is out: `answer` replies to it,
 *  `written` settles when the write does. */
async function held(start: () => Promise<unknown>): Promise<{ answer: (value: unknown) => void; written: Promise<unknown> }> {
  let answer!: (value: unknown) => void;
  apiMock.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve; }));
  const written = start();
  await waitFor(() => expect(apiMock).toHaveBeenCalled());
  return { answer, written };
}

function start() {
  resetAppState({ bootstrapped: true, online: true, data: { ...noWorkspaceData, workspace: { ...noWorkspaceData.workspace, id: "ws" }, tasks: [task("t1", "mine"), task("t2", "other")] } });
  return renderHook(({ noteId }) => useTasksRead({ noteId }), { initialProps: { noteId: "mine" as string | null } });
}

beforeEach(async () => {
  apiMock.mockReset();
  memoryQueue({ addPendingWrite, getPendingWrites, clearPendingWrite });
  await refreshPendingCount(null);
  // Refusals are kept across a reload on purpose: each test starts with none.
  for (const held of getRecoveryWrites()) await removeRecoveryWrite(held.id);
});
afterEach(() => cleanup());

describe("useTasksRead", () => {
  it("a version hold keeps a write pending; real disconnection wins even with the notice, and reconnect is not confirmation", async () => {
    const { result } = start();
    let sent!: Awaited<ReturnType<typeof held>>;
    await act(async () => { sent = await held(() => saveNote("mine")); });
    const since = result.current.unconfirmedSince;
    try {
      act(() => { setNewVersionAvailable(true); setOnline(false, "update"); });
      expect(result.current.status).toBe("pending");
      act(() => setOnline(false));
      expect(result.current.status).toBe("offline");
      act(() => setOnline(true));
      expect(result.current.status).toBe("pending");
      expect(result.current.unconfirmedSince).toBe(since);
    } finally {
      await act(async () => { setNewVersionAvailable(false); sent.answer({}); await sent.written; });
    }
    expect(result.current.status).toBe("current");
  });
  it("gives the note's own tasks as the server confirmed them, current when nothing waits", () => {
    const { result } = start();
    expect(result.current.value.map((row) => row.id)).toEqual(["t1"]);
    expect(result.current.status).toBe("current");
  });

  it("is loading before the workspace has loaded", () => {
    const { result } = start();
    act(() => setAppState({ bootstrapped: false }));
    expect(result.current.status).toBe("loading");
  });

  it("distinguishes a failed first read from a real empty workspace, even offline", () => {
    resetAppState({ bootstrapped: true, online: false });
    const { result } = renderHook(() => [useTasksRead({ noteId: "mine" }), useWorkspaceTasksRead()]);
    expect(result.current.map(read => read.status)).toEqual(["loading", "loading"]);
    act(() => setAppState({ data: { ...noWorkspaceData, workspace: { ...noWorkspaceData.workspace, id: "ws" } } }));
    expect(result.current.map(read => read.status)).toEqual(["current", "current"]);
  });

  it("holds back cached rows while membership is checked or access is revoked", () => {
    const data = { ...noWorkspaceData, workspace: { ...noWorkspaceData.workspace, id: "ws" }, tasks: [task("t1", "mine")] };
    resetAppState({ bootstrapped: true, membershipGated: true, data });
    const { result } = renderHook(() => [useTasksRead({ noteId: "mine" }), useWorkspaceTasksRead()]);
    for (const read of result.current) expect(read).toMatchObject({ status: "loading", value: [] });
    act(() => setAppState({ membershipGated: false }));
    for (const read of result.current) expect(read).toMatchObject({ status: "current", value: data.tasks });
    act(() => setAppState({ accessRevoked: "removed" }));
    for (const read of result.current) expect(read).toMatchObject({ status: "loading", value: [] });
  });

  it("is pending while the note's save is on its way and current once the server answers, with the same tasks", async () => {
    const { result } = start();
    const before = result.current.value;
    let sent!: Awaited<ReturnType<typeof held>>;
    await act(async () => { sent = await held(() => saveNote("mine")); });
    expect(result.current.status).toBe("pending");
    expect(result.current.value).toEqual(before);
    await act(async () => { sent.answer({}); await sent.written; });
    expect(result.current.status).toBe("current");
    expect(result.current.value).toEqual(before);
  });

  it("is not pending for a save of another note (negative control)", async () => {
    const { result } = start();
    let sent!: Awaited<ReturnType<typeof held>>;
    await act(async () => { sent = await held(() => saveNote("other-note")); });
    expect(result.current.status).toBe("current");
    await act(async () => { sent.answer({}); await sent.written; });
  });

  it("stays pending when the send fails but can be retried, and is offline when the connection is down", async () => {
    apiMock.mockRejectedValue(new ApiError(503, "unavailable"));
    const { result } = start();
    await act(async () => { await saveNote("mine"); });
    expect(result.current.status).toBe("pending");
    act(() => setAppState({ online: false }));
    expect(result.current.status).toBe("offline");
    act(() => setAppState({ online: true }));
    apiMock.mockReset();
    apiMock.mockResolvedValue({});
    // Drained: the queue is empty again.
    const { clearPendingWrite: clear } = await import("../lib/localDb");
    for (const row of await getPendingWrites()) await clear(row.id, row.idem_key);
    await act(async () => { await refreshPendingCount(null); });
    expect(result.current.status).toBe("current");
  });

  it("is failed when the server refuses the save; the task list is not rolled back", async () => {
    apiMock.mockRejectedValueOnce(new ApiError(422, JSON.stringify({ error: "field_invalid" })));
    const { result } = start();
    const before = result.current.value;
    await act(async () => { await saveNote("mine").catch(() => {}); });
    expect(result.current.status).toBe("failed");
    expect(result.current.value).toEqual(before);
  });

  it("is pending while a task the note's panel adds (「＋ 任務」) is on its way, and offline while the connection is down", async () => {
    const { result } = start();
    let sent!: Awaited<ReturnType<typeof held>>;
    await act(async () => { sent = await held(() => createQuickTask(panelTask("new one", { id: "mine", title: "Mine" }))); });
    expect(result.current.status).toBe("pending");
    act(() => setAppState({ online: false }));
    expect(result.current.status).toBe("offline");
    act(() => setAppState({ online: true }));
    await act(async () => { sent.answer({ id: "x", node_id: "mine", title: "new one", status: "todo" }); await sent.written; });
    expect(result.current.status).toBe("current");
  });

  it("is failed when the server refuses a task the note's panel adds, though the refused row has left the list", async () => {
    apiMock.mockRejectedValueOnce(new ApiError(422, JSON.stringify({ error: "field_invalid" })));
    const { result } = start();
    await act(async () => { await createQuickTask(panelTask("refused", { id: "mine", title: "Mine" })).catch(() => {}); });
    expect(result.current.value.map((row) => row.id)).toEqual(["t1"]);
    expect(result.current.status).toBe("failed");
  });

  it("is not pending for a task added into another note (negative control)", async () => {
    const { result } = start();
    let sent!: Awaited<ReturnType<typeof held>>;
    await act(async () => { sent = await held(() => createQuickTask(panelTask("elsewhere", { id: "other", title: "Other" }))); });
    expect(result.current.status).toBe("current");
    await act(async () => { sent.answer({ id: "y", node_id: "other", title: "elsewhere", status: "todo" }); await sent.written; });
  });

  it("follows the note it is asked about", () => {
    const { result, rerender } = start();
    rerender({ noteId: "other" });
    expect(result.current.value.map((row) => row.id)).toEqual(["t2"]);
    rerender({ noteId: null });
    expect(result.current.value).toEqual([]);
    expect(result.current.status).toBe("current");
  });
});
