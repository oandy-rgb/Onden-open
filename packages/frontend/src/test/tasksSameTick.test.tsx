// After a save, the 「功能」 panel, Tasks, journal and timeline (and Next up) show the
// same tasks in the same render when the delta requested by the "rows" notice arrives (lib/data/taskChanges.ts), whoever wrote the
// rows (this tab, or another device whose bundle the server took in). They do not wait for the 1.5 s echo window of the "changed"
// broadcast (lib/liveInvalidation.ts ECHO_MS), and typing alone never re-reads.
//
// The server's side (the trigger names the note, the stream passes on only what the person may read) is pinned by the backend's
// rowsChangedNotify tests; here the re-read (lib/data/syncEngine.ts syncForChange → /api/sync) answers with what the server would.
import "./helpers/offlineNetwork";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { ApiError, noWorkspaceData, type ContentNode, type NodeTask } from "../lib/api";
import { memoryQueue } from "./helpers/memoryQueue";
import * as localDb from "../lib/localDb";
import { addPendingWrite, applySync, clearPendingWrite, getPendingWrites } from "../lib/localDb";
import { noteWriter, tagWriter, taskWriter } from "../lib/data/domainWriters";
import { flushPendingWrites, stopWriteRetry } from "../lib/data/writeQueue";
import { takeSavedTasks } from "../lib/data/serverTruth";
import { forgetWatermark, startWatermarkFrom } from "../lib/data/writePositions";
import { setData, getAppState, getNode, resetAppState, setAppState } from "../lib/appStore";
import { __idleSyncEngineForTests, __resetSyncEngineForTests, forgetWorkspace, reconnect, sync } from "../lib/data/syncEngine";
import SyncStatus from "../components/SyncStatus";
import { STUCK_AFTER_ATTEMPTS, refreshPendingCount } from "../lib/data/syncStatus";
import { getRecoveryWrites, removeRecoveryWrite } from "../lib/data/writeRecovery";
import { useTasksRead } from "../lib/data/tasksRead";
import { useDayItems } from "../modules/daily/day/useDayItems";
import { setLocalePref } from "../lib/i18n";
import { todayId } from "../lib/localDate";
import type { LiveTick } from "../lib/liveEvents";
import { ECHO_MS, _resetLiveInvalidationForTests, noteLocalWrite } from "../lib/liveInvalidation";
import type { NoteFunctionRow } from "../modules";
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

const heldTasks = vi.hoisted(() => new Set<string>());
const readProjection = vi.hoisted(() => vi.fn());
const { live, server, patch, create, readDelta } = vi.hoisted(() => ({
  readDelta: vi.fn(),
  create: vi.fn(),
  patch: vi.fn(),
  live: { onTick: null as ((tick: LiveTick) => void) | null },
  server: { tasks: [] as NodeTask[], removed: [] as string[], rereads: 0 },
}));
vi.mock("../lib/liveEvents", () => ({
  isLiveConnected: () => true,
  subscribeLiveTicks: (onTick: (tick: LiveTick) => void) => { live.onTick = onTick; return () => { live.onTick = null; }; },
}));
// Substitute only the network and mirror. The real sync engine must apply the task delta.
vi.mock("../lib/api", async (original) => ({
  ...await original<typeof import("../lib/api")>(),
  api: async (path: string, init?: RequestInit) => {
    if (path === "/api/tasks/read" && init?.method === "PATCH") return patch(init);
    if (path === "/api/sync/nodes") {
      const { ids } = JSON.parse(String(init?.body));
      await readProjection(ids);
      return {
        epoch: 1, event_cursor: "0", nodes: [], attributes: { upsert: [], delete: [] }, edges: [],
        tasks: server.tasks.filter(row => ids.includes(row.id)),
      };
    }
    if (path.startsWith("/api/sync/membership")) return {
      epoch: 1, event_cursor: "0", ids: ["n1", "read"], next_cursor: null,
    };
    if (path === "/api/nodes" && init?.method === "POST") return create(init);
    if (path === "/api/nodes/n1" && init?.method === "PATCH") return patch(init);
    if (path === "/api/nodes/n1/tags/topic" && init?.method === "PUT") return {};
    if (path === "/api/me") return {};
    if (path !== "/api/sync") throw new Error(`Unexpected request: ${path}`);
    server.rereads += 1;
    return readDelta(JSON.parse(String(init?.body)).since) ?? { last_event_id: server.rereads, nodes: { upsert: [], delete: [] }, edges: { upsert: [], delete: [] },
      tasks: { upsert: server.tasks, delete: server.removed }, attributes: { upsert: [], delete: [] }, workspace: null };
  },
}));
vi.mock("../lib/localDb", async (original) => ({ ...await original<typeof import("../lib/localDb")>(),
  getAllMembershipIds: async () => ["n1", "read"], getMembershipEpoch: async () => 1, setMembershipEpoch: vi.fn(), holdRejectedTask: vi.fn(async (id: string) => { heldTasks.add(id); }), upsertTask: vi.fn(),
  dismissRejectedWrite: vi.fn(),
  rejectPendingWrite: vi.fn(async (write: localDb.PendingWrite, rejection: string) => {
    await clearPendingWrite(write.id, write.idem_key);
    return { ...write, rejection };
  }),
  wipeWorkspaceMirror: vi.fn(async () => {}), upsertNode: vi.fn(), addPendingWrite: vi.fn(), clearPendingWrite: vi.fn(),
  catchUpWithOtherTabs: async () => {}, getOldestPendingWriteAt: async () => null,
  getPendingWrites: vi.fn(async () => []), getWatermark: async () => ({ tasksToRead: [...heldTasks] }), getLastEventId: async () => server.rereads,
  applySync: vi.fn(async (delta: unknown) => delta),
}));

const note = { id: "n1", title: "讀書", node_type: "content", parent_id: null, hidden: false, markdown: "", class_tag_ids: [], label_tag_ids: [] } as unknown as ContentNode;
const nav = { openNote: vi.fn(), setMode: vi.fn(), openCanvas: vi.fn() };
const today = () => todayId();
const task = (id: string, extra: Partial<NodeTask> = {}): NodeTask => ({ id, node_id: "n1", title: id, status: "todo", when_date: today(), time: "23:58", ...extra } as NodeTask);

/** How many tasks the panel's sentence names; undefined when it names none. */
const countSaid = (row: NoteFunctionRow | undefined): number | undefined => {
  const said = (row?.line ?? []).map((part) => (typeof part === "string" ? part : part.text)).join("");
  const found = /has (\d+) tasks?/.exec(said);
  return found ? Number(found[1]) : undefined;
};
type Seen = { panel: number | undefined; ids: string[]; board: string[]; planned: boolean; day: string[]; timeline: string[]; next: string | null };
/** Every render of each place that shows tasks (the panel sentence, the task read, the Tasks page, the day, the timeline, Next up), side by side. */
function openScreens(tasks: NodeTask[], nodes = [note]) {
  resetAppState({ bootstrapped: true, online: true, data: { ...noWorkspaceData, actor_id: "member", actor_role: "admin", actor_is_owner: true, nodes, tasks, workspace: { ...noWorkspaceData.workspace, id: "work", modules: ["tasks", "daily"] } } });
  const renders: Seen[] = [];
  const hook = renderHook(() => {
    const row = useNoteFunctions(note, nav, vi.fn()).rows.find((row) => row.id === "tasks");
    const read = useTasksRead({ noteId: note.id });
    const ids = read.value.map(item => item.id).sort();
    const day = useDayItems(today(), today()).items.flatMap(item => item.ref?.type === "task" ? [item.ref.id] : []).sort();
    const board = useTaskBoard({ online: true, onSelectNode: vi.fn(), onRefresh: vi.fn(), onError: vi.fn() }).items.map((item) => item.id).sort();
    const planned = useDayMarks(true).planned.has(today());
    const next = useNextUp()?.item.title ?? null;
    const timeline = useGridDays([today()], today(), today()).days[0]!.items.flatMap((item) => item.ref?.type === "task" ? [item.ref.id] : []).sort();
    const seen = { status: read.status, panel: countSaid(row), ids, board, planned, day, timeline, next };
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

const flush = () => act(async () => { await __idleSyncEngineForTests(); });

beforeEach(() => {
  memoryQueue({ addPendingWrite, getPendingWrites, clearPendingWrite });
  heldTasks.clear();
  readProjection.mockReset();
  patch.mockReset();
  readDelta.mockReset();
  create.mockReset();
  forgetWatermark();
  act(() => setLocalePref("en"));
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(`${new Date().toISOString().slice(0, 10)}T12:00:00`));
  server.tasks = []; server.removed = []; server.rereads = 0;
});
afterEach(async () => { cleanup(); await __resetSyncEngineForTests(); _resetLiveInvalidationForTests(); vi.useRealTimers(); });

describe("tasks: every screen agrees as soon as the save is committed", () => {
  const ctx = {
    get data() { return getAppState().data; }, online: true, setData,
    addToast: vi.fn(), scheduleUserFolderSync: vi.fn(), refresh: vi.fn(async () => {}),
  };

  it("shows the accepted rows together before any notification, including removal of the last task", async () => {
    const { result, renders } = openScreens([]);
    await flush();
    const start = renders.length;
    await act(async () => takeSavedTasks(ctx, note.id, ctx.data, { head: "10", rows: [task("saved")] }));
    expect(result.current).toMatchObject({ panel: 1, board: ["saved"], next: "saved", planned: true });
    expect(applySync).toHaveBeenLastCalledWith(expect.objectContaining({ last_event_id: 0, head_event_id: "10" }));
    await act(async () => takeSavedTasks(ctx, note.id, ctx.data, { head: "11", rows: [] }));
    expect(result.current).toMatchObject({ panel: undefined, board: [], next: null, planned: false });
    for (const seen of renders.slice(start)) {
      expect(seen.timeline).toEqual(seen.board);
      expect(seen.day).toEqual(seen.board);
      expect(seen.ids).toEqual(seen.board);
      expect(seen.panel ?? 0).toBe(seen.board.length);
      expect(seen.panel ?? 0).toBe(seen.board.length);
    }
    expect(server.rereads).toBe(0);
  });

  it("an online body save replaces the task on every screen from the delayed PATCH alone", async () => {
    const old = task("old", { title: "Read" });
    const saved = task("new", { title: "Review" });
    const markdown = "- [ ] Review {task}";
    const { result, renders } = openScreens([old], [{ ...note, markdown: "- [ ] Read {task}" }]);
    await flush();
    const start = renders.length;
    const showing = (row: NodeTask) => ({
      panel: 1, ids: [row.id], board: [row.id], day: [row.id], timeline: [row.id], next: row.title,
    });
    let release!: () => void;
    const delayed = new Promise<void>(resolve => { release = resolve; });
    patch.mockImplementationOnce(async () => {
      await delayed;
      return { ...note, markdown, saved_tasks: { head: "10", rows: [saved] } };
    });
    let saving!: ReturnType<typeof noteWriter.patch>;
    try {
      await act(async () => {
        saving = noteWriter.patch(note.id, { markdown });
        await vi.waitFor(() => expect(patch).toHaveBeenCalledOnce());
      });
      expect(JSON.parse(patch.mock.calls[0]![0].body)).toMatchObject({ markdown, return_tasks: true });
      expect(result.current).toMatchObject({ status: "pending", ...showing(old) });
      for (const view of renders.slice(start)) expect(view).toMatchObject(showing(old));
    } finally {
      await act(async () => { release(); await saving; });
    }
    expect((await saving).status).toBe("accepted");
    expect(result.current).toMatchObject({ status: "current", ...showing(saved) });
    // A render can still show the old task while the local copy settles. Once the new one appears, no screen may revert.
    let expected = old;
    for (const view of renders.slice(start)) {
      if (view.ids.includes(saved.id)) expected = saved;
      expect(view).toMatchObject(showing(expected));
    }
    expect(await getPendingWrites()).toEqual([]);
    expect(server.rereads).toBe(0);
  });

  it("takes the tasks in a new note's first body on replay before a sync", async () => {
    const { result } = openScreens([], []);
    await flush();
    await act(async () => {
      setAppState({ online: false });
      expect((await noteWriter.create({ id: note.id, title: note.title, markdown: "- [ ] saved {task}" })).status).toBe("queued");
    });
    expect(result.current).toMatchObject({ status: "offline", ids: [] });
    create.mockResolvedValueOnce({ ...note, saved_tasks: { head: "10", rows: [task("saved")] } });
    await act(async () => { setAppState({ online: true }); await flushPendingWrites(); });
    expect(await getPendingWrites()).toEqual([]);
    expect(result.current).toMatchObject({
      status: "current", panel: 1, ids: ["saved"], board: ["saved"],
      day: ["saved"], timeline: ["saved"], next: "saved",
    });
    expect(JSON.parse(create.mock.calls[0]![0].body)).toMatchObject({ return_tasks: true });
    expect(server.rereads).toBe(0);
  });

  it("never shows the creation's task when a queued body change replaces it", async () => {
    const { result, renders } = openScreens([], []);
    await flush();
    await act(async () => {
      setAppState({ online: false });
      await noteWriter.create({ id: note.id, title: note.title, markdown: "- [ ] first {task}" });
      await noteWriter.patch(note.id, { markdown: "- [ ] later {task}" });
    });
    expect((await getPendingWrites()).map(write => write.method)).toEqual(["POST", "PATCH"]);
    create.mockResolvedValueOnce({ ...note, saved_tasks: { head: "10", rows: [task("first")] } });
    patch.mockResolvedValueOnce({ id: note.id, saved_tasks: { head: "11", rows: [task("later")] } });
    vi.mocked(applySync).mockClear();
    await act(async () => { setAppState({ online: true }); await flushPendingWrites(); });
    expect(applySync).toHaveBeenCalledOnce();
    expect(renders.some(view => view.ids.includes("first"))).toBe(false);
    expect(result.current).toMatchObject({ status: "current", ids: ["later"], board: ["later"] });
    expect(await getPendingWrites()).toEqual([]);
  });

  it.each(["", "- [ ] saved {task}"])("accepts an older server's reply when creating a note with body %j", async markdown => {
    const { result } = openScreens([], []);
    await flush();
    create.mockResolvedValueOnce({ ...note, markdown });
    await act(async () => {
      expect((await noteWriter.create({ id: note.id, title: note.title, markdown })).status).toBe("accepted");
    });
    expect(JSON.parse(create.mock.calls[0]![0].body).return_tasks).toBe(markdown ? true : undefined);
    expect(getNode(note.id)?.markdown).toBe(markdown);
    expect(result.current).toMatchObject({ status: "current", ids: [] });
  });

  async function queueBodySave() {
    const screens = openScreens([task("old")]);
    await flush();
    await act(async () => {
      setAppState({ online: false });
      expect((await noteWriter.patch(note.id, { markdown: "- [ ] saved {task}" })).status).toBe("queued");
    });
    expect(screens.result.current).toMatchObject({ status: "offline", board: ["old"] });
    expect(patch).not.toHaveBeenCalled();
    vi.mocked(applySync).mockClear();
    return screens;
  }

  it.each([
    { later: false, interrupt: false },
    { later: true, interrupt: false },
    { later: false, interrupt: true },
  ])("a refused offline tick reads back the actual task (later edit $later, interrupted read $interrupt)", async ({ later, interrupt }) => {
    const original = task("read");
    const { result } = openScreens([original]);
    await flush();
    await act(async () => {
      setAppState({ online: false });
      expect((await taskWriter.patch("read", { status: "done" })).status).toBe("queued");
      if (later) expect((await taskWriter.patch("read", { title: "Revised" })).status).toBe("queued");
    });
    expect(result.current).toMatchObject({ status: "offline", next: null });
    expect(getAppState().data.tasks[0]?.status).toBe("done");
    const actual = later ? { ...original, title: "Revised" } : original;
    server.tasks = [original];
    patch.mockRejectedValueOnce(new ApiError(422, '{"error":"field_invalid"}'));
    if (later) patch.mockImplementationOnce(() => { server.tasks = [actual]; return actual; });
    // No change event for the refusal. The held id set is also unchanged.
    readDelta.mockImplementation(() => ({ membership_epoch: 1, last_event_id: 0,
      nodes: { upsert: [], delete: [] }, edges: { upsert: [], delete: [] },
      tasks: { upsert: [], delete: [] }, attributes: { upsert: [], delete: [] }, workspace: null }));
    if (interrupt) {
      readProjection.mockRejectedValueOnce(new ApiError(503, "unavailable"));
      await act(async () => { expect(await reconnect()).toBe(false); });
      expect(await getPendingWrites()).toEqual([]);
      expect(readProjection).toHaveBeenCalledWith(["read"]);
      expect(getAppState().data.tasks[0]?.status).toBe("done");
    }
    await act(async () => { expect(await reconnect()).toBe(true); });
    expect(readProjection).toHaveBeenCalledTimes(interrupt ? 2 : 1);
    expect(await getPendingWrites()).toEqual([]);
    expect(patch).toHaveBeenCalledTimes(later ? 2 : 1);
    expect(getAppState().data.tasks).toEqual([actual]);
    expect(applySync).toHaveBeenCalledWith(expect.objectContaining({ tasks: { upsert: [actual], delete: [] } }));
    expect(result.current).toMatchObject({ status: "current", next: actual.title,
      board: ["read"], day: ["read"], timeline: ["read"] });
  });

  // Reading it now would fetch a row the queued rename has to hold back again, and check membership on every sync.
  it("leaves a refused task's reread until the later edit of the same task has been sent", async () => {
    const original = task("read");
    openScreens([original]);
    await flush();
    await act(async () => {
      setAppState({ online: false });
      await taskWriter.patch("read", { status: "done" });
      await taskWriter.patch("read", { title: "Revised" });
    });
    server.tasks = [original];
    patch.mockRejectedValueOnce(new ApiError(422, '{"error":"field_invalid"}'))
      .mockRejectedValue(new ApiError(503, "unavailable"));
    readDelta.mockImplementation(() => ({ membership_epoch: 1, last_event_id: 0,
      nodes: { upsert: [], delete: [] }, edges: { upsert: [], delete: [] },
      tasks: { upsert: [], delete: [] }, attributes: { upsert: [], delete: [] }, workspace: null }));
    try {
      await act(async () => { await reconnect(); });
      await act(async () => { await reconnect(); });
      expect(await getPendingWrites()).toHaveLength(1);
      expect(readProjection).not.toHaveBeenCalled();
      expect(getAppState().data.tasks[0]).toMatchObject({ title: "Revised" });
    } finally {
      stopWriteRetry();
    }
  });

  it("moving a stuck rename and tick to recovery restores the server row and keeps the typed title", async () => {
    const original = task("read");
    const { result } = openScreens([original]);
    await flush();
    await act(async () => {
      setAppState({ online: false });
      await taskWriter.patch("read", { title: "Read chapter seven" });
      await taskWriter.patch("read", { status: "done" });
    });
    const pending = await getPendingWrites();
    expect(pending).toHaveLength(2);
    pending[0]!.attempts = STUCK_AFTER_ATTEMPTS;
    server.tasks = [original];
    readDelta.mockImplementation(() => ({ membership_epoch: 1, last_event_id: 0,
      nodes: { upsert: [], delete: [] }, edges: { upsert: [], delete: [] },
      tasks: { upsert: [], delete: [] }, attributes: { upsert: [], delete: [] }, workspace: null }));
    await act(async () => { setAppState({ online: true }); await refreshPendingCount("server"); });
    render(<SyncStatus onSyncNow={sync} />);
    await act(async () => { fireEvent.click(screen.getByText("Move to recovery")); });
    await flush();
    expect(await getPendingWrites()).toEqual([]);
    expect(patch).not.toHaveBeenCalled();
    const cards = getRecoveryWrites();
    expect(cards.map(write => write.text)).toEqual(["Read chapter seven", ""]);
    expect(getAppState().data.tasks).toEqual([original]);
    expect(readProjection).toHaveBeenCalledWith(["read"]);
    // The server row is current, but the recovery entries still signal an unsaved edit.
    expect(result.current).toMatchObject({ status: "failed", next: "read" });
    await act(async () => { for (const card of cards) await removeRecoveryWrite(card.id); });
    expect(result.current).toMatchObject({ status: "current", next: "read" });
  });

  it("a lost reply and a deduplicated retry leave the task replacement to reconnect sync", async () => {
    const { result, renders } = await queueBodySave();
    const [write] = await getPendingWrites();
    expect(write?.idem_key).toBeTruthy();
    const setLastEventId = vi.spyOn(localDb, "setLastEventId").mockResolvedValue(undefined);
    const bump = vi.spyOn(localDb, "bumpPendingWriteAttempt").mockResolvedValue(1);
    // The first PATCH committed. Its response (including saved_tasks) never reached this tab.
    patch.mockRejectedValueOnce(new TypeError("Failed to fetch")).mockResolvedValueOnce({ deduped: true });
    try {
      await act(async () => { await flushPendingWrites(); });
      expect(await getPendingWrites()).toEqual([write]);
      expect(result.current).toMatchObject({ status: "offline", ids: ["old"] });

      let release!: () => void;
      const paused = new Promise<void>(resolve => { release = resolve; });
      readDelta.mockImplementation(async (since: number) => {
        await paused;
        return { last_event_id: 1, nodes: { upsert: [], delete: [] }, edges: { upsert: [], delete: [] },
          tasks: since === 0 ? { upsert: [task("saved")], delete: ["old"] } : { upsert: [], delete: [] },
          attributes: { upsert: [], delete: [] }, workspace: null };
      });
      let rejoining!: Promise<boolean>;
      try {
        await act(async () => {
          rejoining = reconnect();
          await vi.waitFor(() => expect(readDelta).toHaveBeenCalledWith(0));
        });
        expect(patch.mock.calls.map(([init]) => init.body)).toEqual([write!.body, write!.body]);
        expect(patch.mock.calls.map(([init]) => new Headers(init.headers).get("Idempotency-Key")))
          .toEqual([write!.idem_key, write!.idem_key]);
        expect(await getPendingWrites()).toEqual([]);
        expect(applySync).not.toHaveBeenCalled();
        expect(setLastEventId).not.toHaveBeenCalled();
        expect(getAppState().data.tasks.map(row => row.id)).toEqual(["old"]);
        expect(result.current).toMatchObject({ status: "loading", ids: [], board: [] });
      } finally {
        await act(async () => { release(); await rejoining; });
      }
      expect(await rejoining).toBe(true);
      expect(readDelta.mock.calls).toEqual([[0], [1]]);
      expect(setLastEventId).toHaveBeenCalledWith(1);
      expect(patch).toHaveBeenCalledTimes(2);
      expect(result.current).toMatchObject({ status: "current", ids: ["saved"], board: ["saved"],
        panel: 1, day: ["saved"], timeline: ["saved"], next: "saved" });
      for (const view of renders) {
        expect(view.ids).toEqual(view.board);
        expect(view.ids).toEqual(view.timeline);
        expect(view.ids).toEqual(view.day);
      }
    } finally {
      stopWriteRetry();
      bump.mockRestore();
      setLastEventId.mockRestore();
    }
  });

  it("keeps the body and its replay key on account_changed until the original account can save", async () => {
    const { result } = await queueBodySave();
    const [queued] = await getPendingWrites();
    const original = { ...queued };
    expect(original.idem_key).toBeTruthy();
    patch.mockRejectedValueOnce(new ApiError(401, '{"error":"account_changed"}'));
    await act(async () => { await flushPendingWrites(); });
    expect(await getPendingWrites()).toEqual([original]);
    expect(applySync).not.toHaveBeenCalled();
    expect(result.current).toMatchObject({ board: ["old"], day: ["old"], timeline: ["old"] });

    patch.mockResolvedValueOnce({ id: note.id, saved_tasks: { head: "10", rows: [task("saved")] } });
    await act(async () => { await flushPendingWrites(); });
    expect(patch.mock.calls.map(([init]) => new Headers(init.headers).get("Idempotency-Key")))
      .toEqual([original.idem_key, original.idem_key]);
    expect(await getPendingWrites()).toEqual([]);
    expect(result.current).toMatchObject({ board: ["saved"], day: ["saved"], timeline: ["saved"] });
  });

  it("discards a replay answer after another request revoked workspace access", async () => {
    const { result, renders } = await queueBodySave();
    patch.mockImplementationOnce(() => {
      forgetWorkspace();
      return { id: note.id, saved_tasks: { head: "10", rows: [task("saved")] } };
    });
    await act(async () => { await flushPendingWrites(); });
    expect(getAppState().accessRevoked).toBe("removed");
    expect(await getPendingWrites()).toEqual([]);
    expect(applySync).not.toHaveBeenCalled();
    expect(renders.some(view => view.ids.includes("saved"))).toBe(false);
    expect(result.current).toMatchObject({ ids: [], board: [], day: [], timeline: [] });
  });

  it("keeps a successful replay in its original workspace even when the actor and note ids still match", async () => {
    const { result, renders } = await queueBodySave();
    patch.mockImplementationOnce(() => {
      // Hold the task references fixed so only the workspace check can exclude the old answer.
      setData(state => ({ ...state, workspace: { ...state.workspace, id: "another" } }));
      return { id: note.id, saved_tasks: { head: "10", rows: [task("saved")] } };
    });
    await act(async () => { await flushPendingWrites(); });
    expect(getAppState().data.workspace.id).toBe("another");
    expect(await getPendingWrites()).toEqual([]);
    expect(applySync).not.toHaveBeenCalled();
    expect(renders.some(view => view.ids.includes("saved"))).toBe(false);
    expect(result.current).toMatchObject({ ids: ["old"], board: ["old"], day: ["old"], timeline: ["old"] });
  });

  it("acknowledges a replay without applying tasks behind the position announced by another tab", async () => {
    const { result, renders } = await queueBodySave();
    patch.mockImplementationOnce(() => {
      startWatermarkFrom({ position: "20", server: "s1" });
      return { id: note.id, saved_tasks: { head: "19", server_id: "s1", rows: [task("saved")] } };
    });
    await act(async () => { await flushPendingWrites(); });
    expect(patch).toHaveBeenCalledOnce();
    expect(await getPendingWrites()).toEqual([]);
    expect(applySync).not.toHaveBeenCalled();
    expect(renders.some(view => view.ids.includes("saved"))).toBe(false);
    expect(result.current).toMatchObject({ ids: ["old"], board: ["old"], day: ["old"], timeline: ["old"] });
  });

  it("takes the tasks from an offline body save when the queue sends it, before a sync or rows notification", async () => {
    const { result } = await queueBodySave();
    patch.mockResolvedValueOnce({ id: note.id, saved_tasks: { head: "10", rows: [task("saved")] } });
    await act(async () => { setAppState({ online: true }); await flushPendingWrites(); });
    expect(patch).toHaveBeenCalledOnce();
    expect(JSON.parse(patch.mock.calls[0]![0].body)).toMatchObject({ return_tasks: true });
    expect(await getPendingWrites()).toEqual([]);
    expect(result.current).toMatchObject({
      status: "current", panel: 1, ids: ["saved"], board: ["saved"],
      day: ["saved"], timeline: ["saved"], next: "saved",
    });
    expect(server.rereads).toBe(0);
  });

  it("applies the tasks from a queued body before sync even when the same note gets a tag next", async () => {
    const { result } = await queueBodySave();
    await act(async () => {
      expect((await tagWriter.apply(note.id, "topic")).status).toBe("queued");
    });
    expect((await getPendingWrites()).map(write => write.path)).toEqual(["/api/nodes/n1", "/api/nodes/n1/tags/topic"]);
    patch.mockResolvedValueOnce({ id: note.id, saved_tasks: { head: "10", rows: [task("saved")] } });
    await act(async () => { setAppState({ online: true }); await flushPendingWrites(); });
    expect(await getPendingWrites()).toEqual([]);
    expect(getNode(note.id)?.label_tag_ids).toContain("topic");
    expect(result.current).toMatchObject({
      status: "current", panel: 1, ids: ["saved"], board: ["saved"],
      day: ["saved"], timeline: ["saved"], next: "saved",
    });
    expect(server.rereads).toBe(0);
  });

  it("takes a queued body's tasks when the next PATCH only renames the host note", async () => {
    const { result } = await queueBodySave();
    await act(async () => {
      expect((await noteWriter.patch(note.id, { title: "Books" })).status).toBe("queued");
    });
    const writes = await getPendingWrites();
    expect(writes).toHaveLength(2);
    expect(JSON.parse(writes[1]!.body!)).toEqual({ title: "Books" });
    patch.mockResolvedValueOnce({ id: note.id, saved_tasks: { head: "10", rows: [task("saved")] } })
      .mockResolvedValueOnce({ id: note.id, title: "Books" });
    await act(async () => { setAppState({ online: true }); await flushPendingWrites(); });
    expect(await getPendingWrites()).toEqual([]);
    expect(getNode(note.id)?.title).toBe("Books");
    expect(result.current).toMatchObject({
      status: "current", panel: 1, ids: ["saved"], board: ["saved"],
      day: ["saved"], timeline: ["saved"], next: "saved",
    });
    expect(server.rereads).toBe(0);
  });

  it.each([
    null, '{"title":', "null", "[]", "{}", '{"title":42}', '{"title":" "}', JSON.stringify({ title: "a\0b" }),
    '{"title":"Books","title":"Again"}', '{"title":"Books","markdown":""}', '{"title":"Books","other":true}',
  ])("keeps the earlier tasks when the next note PATCH cannot be proved to be only a rename: %s", async body => {
    const { result } = openScreens([task("old")]);
    await flush();
    vi.mocked(applySync).mockClear();
    vi.mocked(getPendingWrites).mockResolvedValueOnce([{
      id: 1, method: "PATCH", path: "/api/nodes/n1", body, attempts: 0, idem_key: null,
    }]);
    await act(async () => takeSavedTasks(ctx, note.id, ctx.data, { head: "10", rows: [task("stale")] }));
    expect(applySync).not.toHaveBeenCalled();
    expect(result.current.ids).toEqual(["old"]);
  });

  it.each([
    ["DELETE", "tags/topic", null],
    ["PUT", "attributes/topic", '{"value":"books"}'],
    ["PUT", "position", '{"x":1,"y":2}'],
    ["POST", "duplicate", '{"id":"copy"}'],
  ] as const)("accepts saved tasks while %s %s waits on the same note", async (method, part, body) => {
    const { result } = openScreens([task("old")]);
    await flush();
    vi.mocked(getPendingWrites).mockResolvedValueOnce([{
      id: 1, method, path: `/api/nodes/n1/${part}`, body, attempts: 0, idem_key: null,
    }]);
    await act(async () => takeSavedTasks(ctx, note.id, ctx.data, { head: "10", rows: [task("saved")] }));
    expect(result.current.ids).toEqual(["saved"]);
  });

  it.each([
    ["PATCH", "/api/tasks/old"],
    ["PATCH", "/api/nodes/n1/tasks/old"],
    ["POST", "/api/nodes/n1/tasks"],
    ["POST", "/api/nodes/n1/split"],
    ["DELETE", "/api/nodes/n1"],
  ] as const)("keeps the current tasks while %s %s is waiting", async (method, path) => {
    const { result } = openScreens([task("old")]);
    await flush();
    vi.mocked(applySync).mockClear();
    vi.mocked(getPendingWrites).mockResolvedValueOnce([{ id: 1, method, path, body: '{"title":"Books"}', attempts: 0, idem_key: null }]);
    await act(async () => takeSavedTasks(ctx, note.id, ctx.data, { head: "10", rows: [task("stale")] }));
    expect(applySync).not.toHaveBeenCalled();
    expect(result.current.ids).toEqual(["old"]);
  });

  it("skips earlier queued answers and accepts an empty final task set without exposing an intermediate edit", async () => {
    const { result, renders } = openScreens([task("old")]);
    await flush();
    await act(async () => {
      setAppState({ online: false });
      await noteWriter.patch(note.id, { markdown: "- [ ] intermediate {task}" });
      await noteWriter.patch(note.id, { markdown: "no tasks" });
    });
    vi.mocked(applySync).mockClear();
    patch.mockResolvedValueOnce({ id: note.id, saved_tasks: { head: "10", rows: [task("intermediate")] } })
      .mockResolvedValueOnce({ id: note.id, saved_tasks: { head: "11", rows: [] } });
    await act(async () => { setAppState({ online: true }); await flushPendingWrites(); });
    expect(patch).toHaveBeenCalledTimes(2);
    expect(applySync).toHaveBeenCalledOnce();
    expect(applySync).toHaveBeenCalledWith(expect.objectContaining({ last_event_id: 0, head_event_id: "11" }));
    expect(result.current).toMatchObject({ status: "current", board: [], day: [], timeline: [], next: null });
    expect(renders.some(view => view.ids.includes("intermediate"))).toBe(false);
  });

  it("leaves a replay accepted when updating the local copy fails", async () => {
    const { result } = openScreens([task("old")]);
    await flush();
    await act(async () => {
      setAppState({ online: false });
      await noteWriter.patch(note.id, { markdown: "no tasks" });
    });
    vi.mocked(applySync).mockRejectedValueOnce(new Error("storage unavailable"));
    patch.mockResolvedValueOnce({ id: note.id, saved_tasks: { head: "10", rows: [] } });
    await act(async () => { setAppState({ online: true }); await flushPendingWrites(); });
    expect(getAppState().toasts).toContainEqual(expect.objectContaining({ kind: "error", message: "The change is saved, but its local copy could not be updated." }));
    expect(await getPendingWrites()).toEqual([]);
    expect(result.current.board).toEqual(["old"]);
  });

  it("does not delete a task with a pending edit or accept rows from a different host", async () => {
    openScreens([task("pending")]);
    await flush();
    const before = ctx.data;
    vi.mocked(getPendingWrites).mockResolvedValueOnce([{
      id: 1, method: "PATCH", path: "/api/tasks/pending", body: "{}", attempts: 0, idem_key: null,
    }]);
    await act(async () => takeSavedTasks(ctx, note.id, before, { head: "10", rows: [] }));
    await act(async () => takeSavedTasks(ctx, note.id, before, { head: "11", rows: [task("different", { node_id: "n2" })] }));
    expect(ctx.data.tasks).toBe(before.tasks);
  });

  it("keeps another note and refuses a late answer or one from a previous account", async () => {
    const elsewhere = task("other", { node_id: "n2" });
    openScreens([elsewhere, task("old")]);
    await flush();
    const before = ctx.data;
    startWatermarkFrom({ position: "20" });
    await act(async () => takeSavedTasks(ctx, note.id, before, { head: "19", rows: [] }));
    await act(async () => takeSavedTasks(ctx, note.id, { ...before, actor_id: "different" }, { head: "21", rows: [] }));
    expect(ctx.data.tasks).toBe(before.tasks);
    await act(async () => takeSavedTasks(ctx, note.id, before, { head: "21", rows: [task("new")] }));
    await act(async () => takeSavedTasks(ctx, note.id, before, { head: "22", rows: [] }));
    expect(ctx.data.tasks.map(row => row.id).sort()).toEqual(["new", "other"]);
  });

  it("a `{task}` saved in this tab shows on the panel, the Tasks page, the day and Next up in the same render", async () => {
    const { result, renders } = openScreens([]);
    await flush();
    expect(result.current).toMatchObject({ panel: undefined, board: [], planned: false, next: null });
    noteLocalWrite(); // this tab's own save: the "changed" echo of it is held back for ECHO_MS
    const startedAt = renders.length;
    // what the trigger sends for the `{task}` save: the new hidden note, named with the note it is written in (its parent)
    committed([task("讀完第九章")], "content_nodes", ["讀完第九章", "n1"]);
    await flush();
    expect(result.current).toMatchObject({ panel: 1, board: ["讀完第九章"], planned: true, timeline: ["讀完第九章"], next: "讀完第九章" });
    // no render in between showed the task on one screen and not on another
    for (const seen of renders.slice(startedAt)) {
      expect(seen.timeline).toEqual(seen.board);
      expect(seen.day).toEqual(seen.board);
      expect(seen.ids).toEqual(seen.board);
      expect(seen.panel ?? 0).toBe(seen.board.length);
      const shown = [seen.panel === 1, seen.board.length === 1, seen.planned, seen.next !== null];
      expect(new Set(shown).size, JSON.stringify(seen)).toBe(1);
    }
    expect(server.rereads).toBe(1);
  });

  it("replacing a task with another of the same title and date changes all identities together", async () => {
    const { result, renders } = openScreens([task("old", { title: "閱讀" })]);
    await flush();
    expect(result.current.ids).toEqual(["old"]);
    server.removed = ["old"];
    committed([task("new", { title: "閱讀" })], "content_nodes", ["new", "n1"]);
    await flush();
    expect(result.current.ids).toEqual(["new"]);
    for (const seen of renders) {
      expect(seen.ids).toHaveLength(1);
      expect(seen.board).toEqual(seen.ids);
      expect(seen.day).toEqual(seen.ids);
      expect(seen.timeline).toEqual(seen.ids);
    }
    expect(server.rereads).toBe(1);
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
