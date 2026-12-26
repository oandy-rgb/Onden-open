// 「寫點什麼…」 started a day note, the person typed, then left before the autosave (1.5 s) or before the server had the
// note at all. The empty-page clean-up (useWriteDay → dayNotes.discardIfUntouched) must never take such a note back:
//  * typed one character and left at once: the note stays and its text is sent, whether the editor lets go of the note
//    before or after the clean-up looks (the order is React's, not ours);
//  * typed in a live-editing room, whose text is not a draft of this editor: the same (owner report 2026-12-26: the page was
//    deleted under the word, which then came back as a refused change);
//  * the start itself only sits in the offline queue: the day's id is the same on every device, so a delete queued
//    behind it could remove another device's written page once the queue is sent. Nothing is deleted then;
//  * the start reached the server but the device is offline when the person leaves: a delete would only be queued, and
//    by the time it is sent another device may have written that day. Nothing is deleted or queued then either.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { dayNotes } from "../lib/data";
import { resetDraftForNode, typeIntoDraft, __resetDraftStateForTests } from "../lib/data/draftActions";
import { holdNoteForRoom } from "../lib/data/draftRoomHold";
import { api, noWorkspaceData, type ContentNode } from "../lib/api";
import { addPendingWrite } from "../lib/localDb";
import { bindAccountStorage } from "../lib/accountStorage";
import { getAppState, resetAppState, setOnline, setSelectedId } from "../lib/appStore";
import { setLocalePref } from "../lib/i18n";
import { useWriteDay } from "../modules/daily/useWriteDay";

vi.mock("../lib/localDb", async (original) => ({
  ...await original<typeof import("../lib/localDb")>(),
  getPendingWrites: vi.fn(async () => []),
  addPendingWrite: vi.fn(async () => {}),
  searchNodes: vi.fn(async () => []),
}));
vi.mock("../lib/api", async (orig) => {
  const real = await orig() as Record<string, unknown>;
  return { ...real, api: vi.fn(async () => ({})) };
});

const DAY = "2026-11-30";
const node = (id: string, title: string, markdown = ""): ContentNode =>
  ({ id, title, slug: id, node_type: "content", parent_id: null, hidden: false, markdown, source_type: "manual" }) as ContentNode;
const DAY_NOTE = node("d1", DAY);

const settle = () => new Promise((r) => setTimeout(r, 30));
type Call = { method: string; path: string; body: Record<string, unknown> | null };
let calls: Call[] = [];
/** What the server knows of the note (it answers `?untouched=1` by it). */
let serverHasWords = false;
const toDayNote = () => calls.filter((c) => c.method !== "GET" && c.path.startsWith("/api/nodes/d1")).map((c) => c.method);
const showInEditor = (id: string) => resetDraftForNode(getAppState().data.nodes.find((n) => n.id === id) ?? null);

beforeEach(async () => {
  localStorage.clear();
  bindAccountStorage("journal-write-leave-test", "");
  setLocalePref("en");
  __resetDraftStateForTests();
  await settle();
  calls = [];
  serverHasWords = false;
  vi.mocked(api).mockImplementation(async (path: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    const body = typeof init?.body === "string" ? JSON.parse(init.body) as Record<string, unknown> : null;
    calls.push({ method, path, body });
    if (method === "PATCH") return node("d1", DAY, String(body?.markdown ?? "")) as never;
    if (method === "DELETE") return { deleted: !serverHasWords } as never;
    return {} as never;
  });
  resetAppState({ online: true, bootstrapped: true, data: { ...noWorkspaceData, nodes: [DAY_NOTE, node("o1", "其他")], tags: [] } });
});
afterEach(() => vi.restoreAllMocks());

async function startDay(status: "accepted" | "queued") {
  vi.spyOn(dayNotes, "openDay").mockResolvedValue({ node: DAY_NOTE, created: true, status });
  const open = (id: string) => { setSelectedId(id); showInEditor(id); };
  const { result } = renderHook(() => useWriteDay(() => undefined, open));
  await act(async () => { await result.current.writeDay(DAY); });
}

describe("leaving a day note 「寫點什麼…」 just started", () => {
  it.each([
    ["the editor lets go of the note at once", 0],
    ["the editor lets go of it after the clean-up looked", 15],
  ])("typed one character and left before the autosave: %s — the note stays and the character is sent", async (_how, editorAfterMs) => {
    await startDay("accepted");
    typeIntoDraft("d1", { markdown: "今" });
    await act(async () => {
      setSelectedId("o1");
      if (editorAfterMs === 0) showInEditor("o1");
      else setTimeout(() => showInEditor("o1"), editorAfterMs);
      await settle();
    });
    expect(toDayNote()).toEqual(["PATCH"]);
    expect(calls.find((c) => c.method === "PATCH")!.body!.markdown).toBe("今");
    const kept = getAppState().data.nodes.find((n) => n.id === "d1");
    expect(kept?.markdown).toBe("今");
  });

  it.each([
    ["the editor lets go of the note at once", 0],
    ["the editor lets go of it after the clean-up looked", 15],
  ])("typed one character in a live-editing room and left before the room stored it: %s — nothing is deleted", async (_how, editorAfterMs) => {
    await startDay("accepted");
    const room = holdNoteForRoom("d1")!;
    typeIntoDraft("d1", { markdown: "今" });
    await act(async () => {
      setSelectedId("o1");
      if (editorAfterMs === 0) showInEditor("o1");
      else setTimeout(() => showInEditor("o1"), editorAfterMs);
      await settle();
    });
    expect(toDayNote()).toEqual([]);
    room.release({ stored: true });
  });

  it("the room has stored the words, but this page's row does not have them yet: the server is asked, and the page stays", async () => {
    serverHasWords = true;
    await startDay("accepted");
    const room = holdNoteForRoom("d1")!;
    typeIntoDraft("d1", { markdown: "今天的事" });
    room.release({ stored: true });
    await act(async () => { setSelectedId("o1"); showInEditor("o1"); await settle(); });
    expect(calls.filter((c) => c.method === "DELETE").map((c) => c.path)).toEqual(["/api/nodes/d1?untouched=1"]);
    expect(getAppState().data.nodes.some((n) => n.id === "d1")).toBe(true);
  });

  it("left a live-editing room without a word: the empty page is taken back", async () => {
    await startDay("accepted");
    const room = holdNoteForRoom("d1")!;
    await act(async () => { setSelectedId("o1"); showInEditor("o1"); await settle(); });
    expect(toDayNote()).toEqual(["DELETE"]);
    room.release({ stored: true });
  });

  it("left without a word: the empty page is taken back", async () => {
    await startDay("accepted");
    await act(async () => { setSelectedId("o1"); showInEditor("o1"); await settle(); });
    expect(toDayNote()).toEqual(["DELETE"]);
  });

  it("the start is only queued (offline): leaving without a word deletes nothing", async () => {
    await startDay("queued");
    await act(async () => { setSelectedId("o1"); showInEditor("o1"); await settle(); });
    expect(toDayNote()).toEqual([]);
    expect(getAppState().data.nodes.some((n) => n.id === "d1")).toBe(true);
  });

  it("the start reached the server, then the device went offline: leaving without a word deletes nothing and queues nothing", async () => {
    await startDay("accepted");
    vi.mocked(addPendingWrite).mockClear();
    setOnline(false);
    await act(async () => { setSelectedId("o1"); showInEditor("o1"); await settle(); });
    expect(toDayNote()).toEqual([]);
    expect(vi.mocked(addPendingWrite).mock.calls.filter(([method]) => method === "DELETE")).toEqual([]);
    expect(getAppState().data.nodes.some((n) => n.id === "d1")).toBe(true);
  });
});
