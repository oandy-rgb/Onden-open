// The 「功能」 panel says once, in a small line, when its task list is not yet what the server holds; it never redraws
// for a keystroke. The tasks come from useTasksRead (which may include a task this device just added), the line from its status.
import "./helpers/offlineNetwork";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { noWorkspaceData, type ContentNode, type NodeTask } from "../lib/api";
import { resetAppState, setAppState } from "../lib/appStore";
import { setLocalePref } from "../lib/i18n";
import { useNoteFunctions } from "../hooks/useNoteFunctions";
import InfoFunctions from "../components/InfoFunctions";
import { noteUnconfirmed, refreshPendingCount, settleUnconfirmed } from "../lib/data/syncStatus";
import { getPendingWrites } from "../lib/localDb";
import { SLOW_UNCONFIRMED_MS, useShownStatus } from "../lib/data";
import { loadNoteFunctionModules } from "./helpers/noteFunctionModules";
await loadNoteFunctionModules();

vi.mock("../lib/localDb", async (original) => ({ ...await original<typeof import("../lib/localDb")>(), getPendingWrites: vi.fn(async () => []) }));

const note = { id: "n1", title: "Plan", node_type: "content", parent_id: null, hidden: false, markdown: "", class_tag_ids: [], label_tag_ids: [] } as unknown as ContentNode;
const nav = { openNote: vi.fn(), setMode: vi.fn(), openCanvas: vi.fn() };
const task = (id: string, node_id: string): NodeTask => ({ id, node_id, title: id, status: "todo" });
const noRow = [] as never[];

function open(tasks: NodeTask[]) {
  resetAppState({ bootstrapped: true, online: true, data: { ...noWorkspaceData, actor_role: "admin", actor_is_owner: true, nodes: [note], tasks, workspace: { ...noWorkspaceData.workspace, id: "ws", modules: ["tasks"] } } });
  let renders = 0;
  const run = vi.fn();
  const hook = renderHook(() => { renders += 1; return useNoteFunctions(note, nav, run); });
  return { ...hook, renders: () => renders };
}
const savingNote = { idemKey: "k-save", method: "PATCH", path: "/api/nodes/n1", body: "{}" };

beforeEach(() => { act(() => setLocalePref("en")); });
afterEach(() => { act(() => settleUnconfirmed("k-save")); cleanup(); });

describe("the panel's task list and its status", () => {
  it("shows the note's confirmed tasks, with no status line while current", async () => {
    const { result } = open([task("write", "n1"), task("elsewhere", "n2")]);
    await waitFor(() => expect(result.current.rows.find((row) => row.id === "tasks")?.badge?.n).toBe(1));
    expect(result.current.tasksStatus).toBe("current");
    render(<InfoFunctions node={note} rows={result.current.rows} tasksStatus={result.current.tasksStatus} />);
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("keeps a local task usable but waits for cached rows before naming a total and nearest date", async () => {
    const local = { ...task("write", "n1"), deadline: "2001-01-05" };
    const earlier = { ...task("read", "n1"), deadline: "2001-01-03" };
    const { result } = open([local]);
    act(() => setAppState({ cachedRelationsPending: true }));
    await waitFor(() => expect(result.current.rows.find(row => row.id === "tasks")?.details).toContain("write"));
    const panel = () => <InfoFunctions node={note} {...result.current} />;
    const { rerender } = render(panel());
    const card = screen.getByRole("button", { name: /^Tasks/ });
    expect(card).toHaveTextContent("Loading…");
    expect(card).not.toHaveTextContent(/1 task|nearest/);
    expect(screen.queryByLabelText("1 waiting")).toBeNull();
    fireEvent.click(card);
    expect(screen.getByText("write")).toBeVisible();
    expect(screen.getByRole("button", { name: "＋ Task" })).toBeVisible();

    act(() => setAppState((s) => ({ cachedRelationsPending: false, data: { ...s.data, tasks: [local, earlier] } })));
    rerender(panel());
    expect(card).toHaveTextContent("2 tasks, nearest Due 1/3");
    expect(screen.getByLabelText("2 waiting")).toBeVisible();
    expect(screen.getByText("read")).toBeVisible();
  });

  it("confirms the count when reading finishes even if no extra rows arrived", async () => {
    const { result } = open([task("write", "n1")]);
    act(() => setAppState({ cachedRelationsPending: true }));
    await waitFor(() => expect(result.current.rows.find(row => row.id === "tasks")?.details).toContain("write"));
    expect(result.current.rows.find(row => row.id === "tasks")?.badge).toBeUndefined();
    act(() => setAppState({ cachedRelationsPending: false }));
    expect(result.current.rows.find(row => row.id === "tasks")?.badge?.n).toBe(1);
  });

  it("says once that it is still saving, and the count stays the server's", async () => {
    const { result } = open([task("write", "n1")]);
    await waitFor(() => expect(result.current.rows.length).toBeGreaterThan(0));
    act(() => noteUnconfirmed(savingNote));
    expect(result.current.rows.find((row) => row.id === "tasks")?.badge?.n).toBe(1);
    const { rerender } = render(<InfoFunctions node={note} rows={result.current.rows} tasksStatus="pending" />);
    expect(screen.getAllByRole("status")).toHaveLength(1);
    expect(screen.getByRole("status").textContent).toBe("Still saving…");
    rerender(<InfoFunctions node={note} rows={result.current.rows} tasksStatus="current" />);
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("zh-TW says 還在儲存… without calling it a task", () => {
    act(() => setLocalePref("zh-TW"));
    render(<InfoFunctions node={note} rows={noRow} tasksStatus="pending" />);
    expect(screen.getByRole("status").textContent).toBe("還在儲存…");
  });

  it("uses its own sentence for offline and for a refused change, and none while loading", () => {
    const line = (tasksStatus: "offline" | "failed" | "loading") => {
      const view = render(<InfoFunctions node={note} rows={noRow} tasksStatus={tasksStatus} />);
      const text = screen.queryByRole("status")?.textContent ?? null;
      view.unmount();
      return text;
    };
    expect(line("offline")).toMatch(/Offline/);
    expect(line("failed")).toMatch(/Some changes were not accepted/);
    act(() => setLocalePref("zh-TW"));
    expect(line("failed")).toMatch(/有些修改未被接受/);
    expect(line("loading")).toBeNull();
  });

  it("does not redraw for a keystroke: only a saved change reaches the panel", async () => {
    const { result, renders } = open([task("write", "n1")]);
    await waitFor(() => expect(result.current.rows.length).toBeGreaterThan(0));
    await act(async () => {}); // let the panel's lazily loaded parts settle
    const before = renders();
    act(() => setAppState({ overviewDraft: "- [ ] read {task}" }));
    act(() => setAppState({ overviewDraft: "- [ ] read {task} now" }));
    expect(renders()).toBe(before);
  });

  describe("a save is only mentioned when it is slow", () => {
    // Open with real timers (the panel loads lazily), then hand the clock over.
    async function openAndFreeze(tasks: NodeTask[]) {
      const view = open(tasks);
      await waitFor(() => expect(view.result.current.rows.length).toBeGreaterThan(0));
      vi.useFakeTimers();
      return view;
    }
    afterEach(() => { vi.useRealTimers(); });

    it("never shows when the save is confirmed within the wait", async () => {
      const { result } = await openAndFreeze([task("write", "n1")]);
      const seen: string[] = [];
      act(() => noteUnconfirmed(savingNote));
      seen.push(result.current.tasksStatus);
      act(() => { vi.advanceTimersByTime(SLOW_UNCONFIRMED_MS - 1); });
      seen.push(result.current.tasksStatus);
      act(() => settleUnconfirmed("k-save"));
      act(() => { vi.advanceTimersByTime(SLOW_UNCONFIRMED_MS * 2); });
      seen.push(result.current.tasksStatus);
      expect(seen).toEqual(["current", "current", "current"]);
    });

    it("shows once the wait is over, and goes when the server confirms", async () => {
      const { result } = await openAndFreeze([task("write", "n1")]);
      act(() => noteUnconfirmed(savingNote));
      act(() => { vi.advanceTimersByTime(SLOW_UNCONFIRMED_MS); });
      expect(result.current.tasksStatus).toBe("pending");
      act(() => settleUnconfirmed("k-save"));
      expect(result.current.tasksStatus).toBe("current");
    });

    it("counts from the oldest unconfirmed write, not from a newer one", async () => {
      const { result } = await openAndFreeze([task("write", "n1")]);
      act(() => noteUnconfirmed(savingNote));
      act(() => { vi.advanceTimersByTime(SLOW_UNCONFIRMED_MS - 500); });
      act(() => noteUnconfirmed({ ...savingNote, idemKey: "k-save-2" }));
      act(() => { vi.advanceTimersByTime(500); });
      expect(result.current.tasksStatus).toBe("pending");
      act(() => { settleUnconfirmed("k-save-2"); });
    });

    it("keeps counting from the first time when the queue is read again", async () => {
      const { result } = await openAndFreeze([task("write", "n1")]);
      act(() => noteUnconfirmed(savingNote));
      act(() => { vi.advanceTimersByTime(SLOW_UNCONFIRMED_MS); });
      expect(result.current.tasksStatus).toBe("pending");
      // A drain ends elsewhere: the queue is re-read and still holds this write.
      vi.mocked(getPendingWrites).mockResolvedValueOnce([{ id: 1, method: "PATCH", path: "/api/nodes/n1", body: "{}", idem_key: "k-save", attempts: 0 }]);
      await act(async () => { await refreshPendingCount(); });
      expect(result.current.tasksStatus).toBe("pending");
      await act(async () => { vi.advanceTimersByTime(SLOW_UNCONFIRMED_MS); });
      expect(result.current.tasksStatus).toBe("pending");
    });

    it("shows offline at once", async () => {
      const { result } = await openAndFreeze([task("write", "n1")]);
      act(() => setAppState({ online: false }));
      act(() => noteUnconfirmed(savingNote));
      expect(result.current.tasksStatus).toBe("offline");
    });

    it("shows a refused save at once, however fresh", () => {
      const { result } = renderHook(() => useShownStatus({ status: "failed", unconfirmedSince: Date.now() }));
      expect(result.current).toBe("failed");
    });
  });
});
