// The Journal's 「寫點什麼…」 and task boxes:
//  * a day started with 「寫點什麼…」 and left without a word is taken back (dayNotes.discardIfUntouched decides what
//    "untouched" means; useWriteDay asks once the person has left the note), and one with anything on it is kept;
//  * a tap on a task box in the day's preview ticks just that box.

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, renderHook, act, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const sendOrQueue = vi.fn();
vi.mock("../lib/data/writeQueue", async (original) => ({
  ...await original<typeof import("../lib/data/writeQueue")>(),
  submitWrite: async (r: { method: string; path: string; body: string | null }) => {
    const value = await sendOrQueue(r.method, r.path, r.body);
    return value === undefined ? { status: "queued" } : { status: "accepted", value };
  },
}));
vi.mock("../lib/localDb", async (original) => ({
  ...await original<typeof import("../lib/localDb")>(),
  upsertNode: async () => {}, removeNode: async () => {}, upsertAttribute: async () => {}, getPendingWrites: async () => [],
}));
const asked = vi.hoisted(() => vi.fn(async (_path: string, _init?: RequestInit) => ({ deleted: true })));
vi.mock("../lib/api", async (original) => ({ ...await original<typeof import("../lib/api")>(), api: asked }));
const editText = vi.hoisted(() => vi.fn(async () => "applied"));
vi.mock("../lib/data", async (original) => {
  const real = await original<typeof import("../lib/data")>();
  return { ...real, drafts: { ...real.drafts, editText } };
});

import { noWorkspaceData, type Bootstrap, type ContentNode } from "../lib/api";
import { getAppState, resetAppState, setAppState } from "../lib/appStore";
import { dayNotes } from "../lib/data";
import { makeDayNotes } from "../lib/data/dayNotes";
import type { DataCtx } from "../lib/data/types";
import { focusEditorWhenOpen, registerEditorControls } from "../lib/editorCaretStore";
import { useWriteDay } from "../modules/daily/useWriteDay";
import DayNoteBody from "../modules/daily/day/DayNoteBody";

const DAY = "2026-11-30";
const note = (over: Partial<ContentNode> = {}): ContentNode => ({
  id: "d1", title: DAY, slug: DAY, markdown: "", source_type: "manual", node_type: "content", ...over,
});

function deviceWith(nodes: ContentNode[]) {
  let state: Bootstrap = { ...noWorkspaceData, nodes };
  const ctx: DataCtx = {
    get data() { return state; }, online: true,
    setData: (update) => { state = typeof update === "function" ? update(state) : update; },
    addToast: vi.fn(), scheduleUserFolderSync: vi.fn(), refresh: vi.fn(async () => {}),
  };
  return { notes: makeDayNotes(ctx), nodes: () => state.nodes };
}
const deletes = () => asked.mock.calls.filter(([, init]) => init?.method === "DELETE").map(([path]) => path);

beforeEach(() => { resetAppState(); sendOrQueue.mockReset().mockResolvedValue(undefined); asked.mockClear(); editText.mockClear(); });
afterEach(() => vi.useRealTimers());

describe("discardIfUntouched", () => {
  it("takes back a day note with no text, no children and its date as title", async () => {
    const d = deviceWith([note()]);
    expect(await d.notes.discardIfUntouched("d1")).toBe(true);
    expect(deletes()).toEqual(["/api/nodes/d1?untouched=1"]);
    expect(d.nodes()).toHaveLength(0);
  });

  it("the server says it was touched (another device, a live-editing room): it stays here too", async () => {
    asked.mockResolvedValueOnce({ deleted: false });
    const d = deviceWith([note()]);
    expect(await d.notes.discardIfUntouched("d1")).toBe(false);
    expect(d.nodes().map((n) => n.id)).toEqual(["d1"]);
  });

  it.each([
    ["has text", [note({ markdown: "今天" })]],
    ["was renamed", [note({ title: "我的一天" })]],
    ["has a note under it", [note(), { ...note({ id: "c1", title: "捕捉", slug: "c1" }), parent_id: "d1" }]],
    ["is not a day note", [note({ title: "讀書筆記", slug: "x" })]],
  ])("keeps one that %s", async (_why, nodes) => {
    const d = deviceWith(nodes as ContentNode[]);
    expect(await d.notes.discardIfUntouched("d1")).toBe(false);
    expect(deletes()).toHaveLength(0);
    expect(d.nodes().some((n) => n.id === "d1")).toBe(true);
  });

  it("keeps one whose body has not been fetched (it may have text)", async () => {
    const d = deviceWith([note({ markdown: "", body_len: 12 })]);
    expect(await d.notes.discardIfUntouched("d1")).toBe(false);
    expect(deletes()).toHaveLength(0);
  });
});

describe("useWriteDay", () => {
  const start = async (created: boolean) => {
    vi.spyOn(dayNotes, "openDay").mockResolvedValue(created
      ? { node: note(), created: true, status: "accepted" } : { node: note(), created: false });
    const discard = vi.spyOn(dayNotes, "discardIfUntouched").mockResolvedValue(true);
    const open = vi.fn((id: string) => setAppState({ selectedId: id }));
    const { result } = renderHook(() => useWriteDay(() => undefined, open));
    await act(async () => { await result.current.writeDay(DAY); });
    return { discard, open };
  };
  afterEach(() => vi.restoreAllMocks());

  it("takes the new note back once the person moves to another page", async () => {
    const { discard } = await start(true);
    await act(async () => { await new Promise((r) => setTimeout(r, 5)); });
    expect(discard).not.toHaveBeenCalled(); // still on the note
    await act(async () => { setAppState({ selectedId: "other" }); await new Promise((r) => setTimeout(r, 5)); });
    expect(discard).toHaveBeenCalledTimes(1);
    expect(discard).toHaveBeenCalledWith("d1");
    // Later moves do not ask again.
    await act(async () => { setAppState({ selectedId: "d1" }); setAppState({ selectedId: "z" }); await new Promise((r) => setTimeout(r, 5)); });
    expect(discard).toHaveBeenCalledTimes(1);
  });

  it("does not take back a note that was already there", async () => {
    const { discard } = await start(false);
    await act(async () => { setAppState({ selectedId: "other" }); await new Promise((r) => setTimeout(r, 5)); });
    expect(discard).not.toHaveBeenCalled();
    expect(getAppState().selectedId).toBe("other");
  });
});

describe("focusEditorWhenOpen", () => {
  it("focuses the editor the moment it opens, and not before; a cancelled wait never focuses", async () => {
    vi.useFakeTimers();
    const focusAt = vi.fn();
    const controls = { scrollTo: vi.fn(), focusAt, placeCaret: vi.fn(), replaceText: vi.fn() };
    focusEditorWhenOpen("n1", 7);
    vi.advanceTimersByTime(200);
    expect(focusAt).not.toHaveBeenCalled();
    registerEditorControls("n1", controls);
    vi.advanceTimersByTime(100);
    expect(focusAt).toHaveBeenCalledWith(7);
    vi.advanceTimersByTime(500);
    expect(focusAt).toHaveBeenCalledTimes(1);
    registerEditorControls("n1", null);

    const cancel = focusEditorWhenOpen("n2", 0);
    cancel();
    registerEditorControls("n2", controls);
    vi.advanceTimersByTime(500);
    expect(focusAt).toHaveBeenCalledTimes(1);
    registerEditorControls("n2", null);
  });
});

describe("DayNoteBody task boxes", () => {
  const md = "- [ ] 買牛奶\n- [x] 交作業\n- 其他";
  const draw = (open = vi.fn()) => {
    render(<DayNoteBody day={note({ markdown: md })} nodes={[]} onOpenNode={open} empty={null} />);
    return open;
  };

  it("a tap on a box ticks only that box and does not open the note", async () => {
    const open = draw();
    await userEvent.click(screen.getAllByRole("checkbox")[0]!);
    expect(open).not.toHaveBeenCalled();
    expect(editText).toHaveBeenCalledTimes(1);
    const [id, edit] = editText.mock.calls[0] as unknown as [string, (body: string) => string];
    expect(id).toBe("d1");
    expect(edit(md)).toBe("- [x] 買牛奶\n- [x] 交作業\n- 其他");
  });

  it("a tap on a ticked box clears it", async () => {
    draw();
    await userEvent.click(screen.getAllByRole("checkbox")[1]!);
    const [, edit] = editText.mock.calls[0] as unknown as [string, (body: string) => string];
    expect(edit(md)).toBe("- [ ] 買牛奶\n- [ ] 交作業\n- 其他");
  });

  it("a tap on the other words opens the note and ticks nothing", async () => {
    const open = draw();
    await userEvent.click(screen.getByText("其他"));
    expect(open).toHaveBeenCalledWith("d1");
    expect(editText).not.toHaveBeenCalled();
  });
});
