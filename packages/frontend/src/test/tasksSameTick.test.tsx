// After a save, the four screens that list tasks — the 「功能」 panel, the Tasks page, the journal's day marks and Next up — show the
// same tasks in the same render, as soon as the database's own "rows" notice arrives (lib/data/taskChanges.ts), whoever wrote the
// rows (this tab, or another device whose bundle the server took in). They do not wait for the 1.5 s echo window of the "changed"
// broadcast (lib/liveInvalidation.ts ECHO_MS), and typing alone never re-reads.
//
// The server's side (the trigger names the note, the stream passes on only what the person may read) is pinned by the backend's
// rowsChangedNotify tests; here the re-read (lib/data/syncEngine.ts syncForChange → /api/sync) answers with what the server would.
import "./helpers/offlineNetwork";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";
import { noWorkspaceData, type ContentNode, type NodeTask } from "../lib/api";
import { getAppState, resetAppState, setAppState } from "../lib/appStore";
import { setLocalePref } from "../lib/i18n";
import { todayId } from "../lib/localDate";
import type { LiveTick } from "../lib/liveEvents";
import { ECHO_MS, _resetLiveInvalidationForTests, noteLocalWrite } from "../lib/liveInvalidation";
import { useNoteFunctions } from "../hooks/useNoteFunctions";
import { useNextUp } from "../hooks/useNextUp";
import { useTaskBoard } from "../modules/tasks/useTaskBoard";
import { useDayMarks } from "../modules/daily/useDayMarks";
import { useGridDays } from "../modules/daily/day/useGridDays";
// No remote overlays: exercise the grid's actual local task collection and filtering.
vi.mock("../modules/daily/day/useDayLens", () => ({ useDayLens: () => ({ lens: null, failed: false }) }));
vi.mock("../modules/daily/day/useFocusOfDay", () => ({ useFocusOfDay: () => null }));
vi.mock("../hooks/useExternalEvents", () => ({ useExternalEvents: () => [] }));
import { loadNoteFunctionModules } from "./helpers/noteFunctionModules";
await loadNoteFunctionModules();

const { live, server } = vi.hoisted(() => ({
  live: { onTick: null as ((tick: LiveTick) => void) | null },
  server: { tasks: [] as unknown[], rereads: 0 },
}));
vi.mock("../lib/liveEvents", () => ({
  isLiveConnected: () => true,
  subscribeLiveTicks: (onTick: (tick: LiveTick) => void) => { live.onTick = onTick; return () => { live.onTick = null; }; },
}));
// The re-read: what /api/sync would bring back, applied to the store a moment later (an answer is never synchronous).
vi.mock("../lib/data/syncEngine", async (original) => ({
  ...await original<typeof import("../lib/data/syncEngine")>(),
  syncForChange: () => {
    server.rereads += 1;
    void Promise.resolve().then(() => setAppState((s) => ({ data: { ...s.data, tasks: server.tasks as NodeTask[] } })));
  },
}));
vi.mock("../lib/localDb", async (original) => ({ ...await original<typeof import("../lib/localDb")>(), getPendingWrites: vi.fn(async () => []) }));

const note = { id: "n1", title: "讀書", node_type: "content", parent_id: null, hidden: false, markdown: "", class_tag_ids: [], label_tag_ids: [] } as unknown as ContentNode;
const nav = { openNote: vi.fn(), setMode: vi.fn(), openCanvas: vi.fn() };
const today = () => todayId();
const task = (id: string, extra: Partial<NodeTask> = {}): NodeTask => ({ id, node_id: "n1", title: id, status: "todo", when_date: today(), time: "23:58", ...extra } as NodeTask);

type Seen = { panel: number | undefined; board: string[]; planned: boolean; timeline: string[]; next: string | null };
/** Every render of the four screens, side by side. */
function openScreens(tasks: NodeTask[]) {
  resetAppState({ bootstrapped: true, online: true, data: { ...noWorkspaceData, actor_role: "admin", actor_is_owner: true, nodes: [note], tasks, workspace: { ...noWorkspaceData.workspace, modules: ["tasks", "daily"] } } });
  const renders: Seen[] = [];
  const hook = renderHook(() => {
    const panel = useNoteFunctions(note, nav, vi.fn()).rows.find((row) => row.id === "tasks")?.badge?.n;
    const board = useTaskBoard({ online: true, onSelectNode: vi.fn(), onRefresh: vi.fn(), onError: vi.fn() }).items.map((item) => item.id).sort();
    const planned = useDayMarks(true).planned.has(today());
    const next = useNextUp()?.item.title ?? null;
    const timeline = useGridDays([today()], today(), today()).days[0]!.items.flatMap((item) => item.ref?.type === "task" ? [item.ref.id] : []).sort();
    const seen = { panel, board, planned, timeline, next };
    renders.push(seen);
    return seen;
  });
  return { ...hook, renders };
}

/** The server holds `tasks` now; the database names `ids` in a change of `table` (what migration 257's trigger sends). */
function committed(tasks: NodeTask[], table: string, ids: string[]) {
  server.tasks = tasks;
  live.onTick?.({ kind: "rows", table, op: "insert", ids });
}

const flush = () => act(async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); });

beforeEach(() => {
  act(() => setLocalePref("en"));
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(`${new Date().toISOString().slice(0, 10)}T12:00:00`));
  server.tasks = []; server.rereads = 0;
});
afterEach(() => { cleanup(); _resetLiveInvalidationForTests(); vi.useRealTimers(); });

describe("tasks: the four screens agree as soon as the save is committed", () => {
  it("a `{task}` saved in this tab shows on the panel, the Tasks page, the day and Next up in the same render", async () => {
    const { result, renders } = openScreens([]);
    await flush();
    expect(result.current).toMatchObject({ panel: undefined, board: [], planned: false, next: null });
    noteLocalWrite(); // this tab's own save: the "changed" echo of it is held back for ECHO_MS
    const startedAt = renders.length;
    // what the trigger sends for the `{task}` save: the new hidden note, named with the note it is written in (its parent)
    committed([task("讀完第九章")], "content_nodes", ["讀完第九章", "n1"]);
    await flush();
    expect(result.current).toEqual({ panel: 1, board: ["讀完第九章"], planned: true, timeline: ["讀完第九章"], next: "讀完第九章" });
    // no render in between showed the task on one screen and not on another
    for (const seen of renders.slice(startedAt)) {
      expect(seen.timeline).toEqual(seen.board);
      const shown = [seen.panel === 1, seen.board.length === 1, seen.planned, seen.next !== null];
      expect(new Set(shown).size, JSON.stringify(seen)).toBe(1);
    }
    expect(server.rereads).toBeGreaterThan(0);
  });

  it("a change from another device, written back here, reaches the same screens the same way", async () => {
    const { result } = openScreens([task("舊的")]);
    await flush();
    // content_nodes names the task and its note (the task's parent): the receiving side's trigger, nothing this tab wrote
    committed([task("舊的"), task("從平板來的")], "content_nodes", ["從平板來的", "n1"]);
    await flush();
    expect(result.current.panel).toBe(2);
    expect(result.current.board).toEqual(["從平板來的", "舊的"]);
    expect(result.current.timeline).toEqual(result.current.board);
  });

  it("a change elsewhere re-reads once for all screens; a table that holds no task re-reads nothing", async () => {
    const elsewhere = task("別的筆記的任務", { node_id: "n9" });
    openScreens([elsewhere]);
    await flush();
    committed([elsewhere], "rss_mutes", ["n1"]);
    await flush();
    expect(server.rereads).toBe(0);
    committed([elsewhere], "node_attributes", [elsewhere.id]);
    await flush();
    // the Tasks page and the day read every task: one re-read, shared (the panel's note is not named)
    expect(server.rereads).toBe(1);
  });

  it("negative control: without the database's notice (no trigger), the echo of this tab's save holds the screens back", async () => {
    const { result } = openScreens([]);
    await flush();
    noteLocalWrite();
    server.tasks = [task("讀完第九章")];
    live.onTick?.({ kind: "changed", latest: 42 }); // all a page would hear without migration 257
    await flush();
    expect(result.current).toMatchObject({ panel: undefined, board: [], planned: false });
    expect(server.rereads).toBe(0);
    expect(ECHO_MS).toBeGreaterThan(1000);
  });

  it("saving the text of a note with no task, with only Next up on screen (the top bar), re-reads nothing on the rows notices", async () => {
    resetAppState({ bootstrapped: true, online: true, data: { ...noWorkspaceData, actor_role: "admin", actor_is_owner: true, nodes: [note], tasks: [task("寫")], workspace: { ...noWorkspaceData.workspace, modules: ["tasks", "daily"] } } });
    renderHook(() => useNextUp());
    await flush();
    server.tasks = [task("寫")];
    // what one autosave of note n2 (no task in it) makes the trigger send: its row, its lines, an attribute of it
    live.onTick?.({ kind: "rows", table: "content_nodes", op: "update", ids: ["n2"] });
    live.onTick?.({ kind: "rows", table: "block_nodes", op: "insert", ids: ["n2"] });
    live.onTick?.({ kind: "rows", table: "block_nodes", op: "update", ids: ["n2"] });
    live.onTick?.({ kind: "rows", table: "node_attributes", op: "update", ids: ["n2"] });
    await flush();
    // the save's own "changed" tick, after the echo window, is still the one pull that save makes (as before the rows notices)
    expect(server.rereads).toBe(0);
    // a task added there (a new hidden note under n2) is still heard at once
    live.onTick?.({ kind: "rows", table: "content_nodes", op: "insert", ids: ["新任務", "n2"] });
    await flush();
    expect(server.rereads).toBe(1);
  });

  it("saving the text of a note with no task, with only the info panel open on it, re-reads nothing on the rows notices", async () => {
    resetAppState({ bootstrapped: true, online: true, data: { ...noWorkspaceData, actor_role: "admin", actor_is_owner: true, nodes: [note], tasks: [], workspace: { ...noWorkspaceData.workspace, modules: ["tasks", "daily"] } } });
    renderHook(() => useNoteFunctions(note, nav, vi.fn()));
    await flush();
    // one autosave of the open note n1 (no task in it): its row, its lines, an attribute of it
    live.onTick?.({ kind: "rows", table: "content_nodes", op: "update", ids: ["n1"] });
    live.onTick?.({ kind: "rows", table: "block_nodes", op: "insert", ids: ["n1"] });
    live.onTick?.({ kind: "rows", table: "block_nodes", op: "update", ids: ["n1"] });
    live.onTick?.({ kind: "rows", table: "node_attributes", op: "update", ids: ["n1"] });
    await flush();
    expect(server.rereads).toBe(0);
    // a new task in another note is not this panel's
    live.onTick?.({ kind: "rows", table: "content_nodes", op: "insert", ids: ["別處的任務", "n9"] });
    await flush();
    expect(server.rereads).toBe(0);
    // a task added to n1 is heard at once
    server.tasks = [task("新任務")];
    live.onTick?.({ kind: "rows", table: "content_nodes", op: "insert", ids: ["新任務", "n1"] });
    await flush();
    expect(server.rereads).toBe(1);
  });

  it("typing alone re-reads nothing: the panel is not redrawn for a keystroke", async () => {
    const { renders } = openScreens([task("寫")]);
    await flush();
    const before = renders.length;
    act(() => setAppState({ overviewDraft: "- [ ] 打字中 {task" }));
    act(() => setAppState({ overviewDraft: "- [ ] 打字中 {task}" }));
    await flush();
    expect(server.rereads).toBe(0);
    expect(getAppState().data.tasks).toHaveLength(1);
    expect(renders.length - before).toBeLessThanOrEqual(2); // the board and day read the store, not the draft
  });
});
