// Deleting a note sends its unsaved edit first (random sync e2e, 2026-11-23: "a line deleted on purpose is back").
// The fixed case: the editor holds an edit of the open note that the autosave has not sent yet (it waits 1.5 s), and
// the note is deleted inside that wait. The delete took the note out of the store at once, so the edit had no note to
// go to and was never sent; Undo then brought the note back as last saved, with the lines the person had removed.
// Rule: a note's delete goes after the edits of that note and of the notes under it, and is queued at once: the edits
// enter the write order first, without waiting for their answers (nodeMutations.deleteNode → drafts.sendEditsNow), and
// the delete does not overtake a write of anything it takes, nor do later writes overtake it (writeLifecycle).
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "@testing-library/react";
import { nodeActions, relationWriter } from "../lib/data";
import { inWriteOrder } from "../lib/data/writeLifecycle";
import { flushPendingSave, joinDraft, resetDraftForNode, typeIntoDraft, __resetDraftStateForTests } from "../lib/data/draftActions";
import { api, ApiError, noWorkspaceData, type ContentNode } from "../lib/api";
import { bindAccountStorage } from "../lib/accountStorage";
import { getAppState, resetAppState, setData, setOnline, setSelectedId } from "../lib/appStore";
import { setLocalePref } from "../lib/i18n";
import { addPendingWrite } from "../lib/localDb";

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

const SAVED = "seed 1\ntk0k003z";
const node = (id: string, order: number, markdown = ""): ContentNode =>
  ({ id, title: id, node_type: "content", parent_id: null, hidden: false, markdown, source_type: "manual", slug: id, sort_order: order }) as ContentNode;

const flush = () => new Promise((r) => setTimeout(r, 30));
type Call = { method: string; path: string; body: Record<string, unknown> | null };
let calls: Call[] = [];

beforeEach(async () => {
  localStorage.clear();
  bindAccountStorage("delete-sends-edit-test", "");
  setLocalePref("en");
  __resetDraftStateForTests();
  await flush();
  calls = [];
  vi.mocked(addPendingWrite).mockClear();
  vi.mocked(api).mockImplementation(async (path: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    const body = typeof init?.body === "string" ? JSON.parse(init.body) as Record<string, unknown> : null;
    calls.push({ method, path, body });
    if (method === "PATCH") return { ...node("s", 2, String(body?.markdown ?? "")) } as never;
    return {} as never;
  });
  window.history.replaceState(null, "", "/?view=notes");
  resetAppState({ online: true, bootstrapped: true, data: { ...noWorkspaceData, nodes: [node("a", 1), node("s", 2, SAVED), node("c", 3)], tags: [] } });
  act(() => setSelectedId("s"));
  resetDraftForNode(getAppState().data.nodes.find((n) => n.id === "s")!);
});

const writes = () => calls.filter((c) => c.method !== "GET" && c.path.startsWith("/api/nodes/s"));

describe("deleting a note with an edit the autosave has not sent yet", () => {
  it("sends the edit before the delete, so Undo brings the note back as it was left", async () => {
    typeIntoDraft("s", { markdown: "seed 1" }); // the line removed; the autosave would wait 1.5 s
    await act(async () => { expect(await nodeActions.delete("s")).toBe(true); });
    await flush();

    const sent = writes().map((c) => `${c.method} ${c.path}`);
    expect(sent).toEqual(["PATCH /api/nodes/s", "DELETE /api/nodes/s"]);
    const edit = writes()[0]!.body!;
    expect(edit.markdown).toBe("seed 1");
    expect(edit.base_markdown).toBe(SAVED);
  });

  it("an edit already saved is not sent again: the delete is the only write", async () => {
    await act(async () => { expect(await nodeActions.delete("s")).toBe(true); });
    await flush();
    expect(writes().map((c) => `${c.method} ${c.path}`)).toEqual(["DELETE /api/nodes/s"]);
  });

  it("an edit of ANOTHER note waiting in the editor does not hold up or change this note's delete", async () => {
    typeIntoDraft("s", { markdown: "seed 1" });
    await act(async () => { expect(await nodeActions.delete("c")).toBe(true); });
    await flush();
    expect(calls.filter((c) => c.path === "/api/nodes/c").map((c) => c.method)).toEqual(["DELETE"]);
    expect(writes()).toEqual([]); // the open note's edit still waits for its own autosave
  });

  it("an edit the server already refused is not sent again: the delete goes ahead on its own", async () => {
    const send = vi.mocked(api).getMockImplementation()!;
    vi.mocked(api).mockImplementation(async (path: string, init?: RequestInit) => {
      if (init?.method === "PATCH") {
        calls.push({ method: "PATCH", path, body: null });
        throw new ApiError(422, JSON.stringify({ error: "field_invalid" }));
      }
      return send(path, init);
    });
    typeIntoDraft("s", { markdown: "seed 1" });
    await act(async () => { expect(await flushPendingSave()).toBe(false); }); // refused once
    await flush();
    calls = [];

    await act(async () => { expect(await nodeActions.delete("s")).toBe(true); });
    await flush();
    expect(writes().map((c) => `${c.method} ${c.path}`)).toEqual(["DELETE /api/nodes/s"]);
  });

  it("queues the delete the moment it is pressed, behind the note's unsent edit, without waiting for that edit's answer", async () => {
    // Random sync e2e (seed 1606509451, round 2): rename, delete at once, and the tab went offline before the rename's
    // answer came back. The delete waited for that answer before it was queued, so it was not in the queue when the
    // connection dropped. The note's write lane already sends the two in order; the delete need not wait.
    let answer!: (value: unknown) => void;
    const send = vi.mocked(api).getMockImplementation()!;
    vi.mocked(api).mockImplementation(async (path: string, init?: RequestInit) => {
      if (init?.method === "PATCH") {
        calls.push({ method: "PATCH", path, body: JSON.parse(String(init.body)) as Record<string, unknown> });
        return new Promise((resolve) => { answer = resolve; }) as never;
      }
      return send(path, init);
    });
    typeIntoDraft("s", { title: "renamed" });
    let deleted: Promise<boolean> | null = null;
    act(() => { deleted = nodeActions.delete("s"); });
    await flush();

    // The rename is still unanswered; the delete is already a queue row, after the rename's.
    const queued = vi.mocked(addPendingWrite).mock.calls.map(([method, path]) => `${method} ${path}`);
    expect(queued).toEqual(["PATCH /api/nodes/s", "DELETE /api/nodes/s"]);
    expect(writes().map((c) => `${c.method} ${c.path}`)).toEqual(["PATCH /api/nodes/s"]);

    answer({ ...node("s", 2, SAVED), title: "renamed" });
    await act(async () => { expect(await deleted!).toBe(true); });
    await flush();
    expect(writes().map((c) => `${c.method} ${c.path}`)).toEqual(["PATCH /api/nodes/s", "DELETE /api/nodes/s"]);
    expect(writes()[0]!.body!.title).toBe("renamed");
  });

  it("a newer edit already saving, waiting behind a save still in flight, is handed over too: both edits, then the delete, all queued at once", async () => {
    const answers: Array<(value: unknown) => void> = [];
    const send = vi.mocked(api).getMockImplementation()!;
    vi.mocked(api).mockImplementation(async (path: string, init?: RequestInit) => {
      if (init?.method === "PATCH") {
        const body = JSON.parse(String(init.body)) as Record<string, unknown>;
        calls.push({ method: "PATCH", path, body });
        return new Promise((resolve) => { answers.push(() => resolve(node("s", 2, String(body.markdown)))); }) as never;
      }
      return send(path, init);
    });
    typeIntoDraft("s", { markdown: "seed 1" });
    act(() => { void flushPendingSave(); }); // in flight, unanswered
    await flush();
    typeIntoDraft("s", { markdown: "seed" }); // newer
    act(() => { void flushPendingSave(); }); // its autosave already ran: it waits behind the first save's answer
    await flush();
    expect(writes().map((c) => c.body!.markdown)).toEqual(["seed 1"]); // still waiting, not sent
    let deleted: Promise<boolean> | null = null;
    act(() => { deleted = nodeActions.delete("s"); });
    await flush();

    const queued = vi.mocked(addPendingWrite).mock.calls.map(([method, path, body]) => `${method} ${path} ${method === "PATCH" ? JSON.parse(String(body)).markdown : ""}`.trim());
    expect(queued).toEqual(["PATCH /api/nodes/s seed 1", "PATCH /api/nodes/s seed", "DELETE /api/nodes/s"]);

    while (answers.length) { answers.shift()!(undefined); await flush(); }
    await act(async () => { expect(await deleted!).toBe(true); });
    expect(writes().map((c) => `${c.method} ${c.path}`)).toEqual(["PATCH /api/nodes/s", "PATCH /api/nodes/s", "DELETE /api/nodes/s"]);
    expect(writes()[1]!.body!.base_markdown).toBe("seed 1"); // built on the first save's text
  });
});

// A delete takes the whole subtree to the trash, so the same rule holds for every note under the deleted one.
describe("deleting a note while a note under it has an edit not sent yet", () => {
  const under = (id: string, parent: string, markdown = ""): ContentNode => ({ ...node(id, 1, markdown), parent_id: parent });
  const sent = () => calls.filter((c) => c.method !== "GET" && c.path.startsWith("/api/nodes/"));
  const shown = () => sent().map((c) => `${c.method} ${c.path} ${c.method === "PATCH" ? String(c.body!.markdown) : ""}`.trim());

  /** `s` (open, holding SAVED) is a child of `p`, and `g` a child of `s`. */
  const nest = () => {
    __resetDraftStateForTests();
    resetAppState({ online: true, bootstrapped: true, data: { ...noWorkspaceData, nodes: [node("p", 1), under("s", "p", SAVED), under("g", "s", SAVED)], tags: [] } });
    act(() => setSelectedId("s"));
    resetDraftForNode(getAppState().data.nodes.find((n) => n.id === "s")!);
  };
  /** Each PATCH stays unanswered until released. */
  const holdPatches = () => {
    const answers: Array<() => void> = [];
    const send = vi.mocked(api).getMockImplementation()!;
    vi.mocked(api).mockImplementation(async (path: string, init?: RequestInit) => {
      if (init?.method !== "PATCH") return send(path, init);
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      calls.push({ method: "PATCH", path, body });
      return new Promise((resolve) => { answers.push(() => resolve(node(path.split("/").pop()!, 1, String(body.markdown)))); }) as never;
    });
    return async () => { while (answers.length) { answers.shift()!(); await flush(); } };
  };

  it("sends the edits of the child and the grandchild before the parent's delete", async () => {
    nest();
    joinDraft(getAppState().data.nodes.find((n) => n.id === "g")!);
    typeIntoDraft("s", { markdown: "seed 1" });
    typeIntoDraft("g", { markdown: "seed 2" });
    await act(async () => { expect(await nodeActions.delete("p")).toBe(true); });
    await flush();

    expect(shown()).toEqual(["PATCH /api/nodes/s seed 1", "PATCH /api/nodes/g seed 2", "DELETE /api/nodes/p"]);
  });

  it("the parent's delete waits its turn behind the child's saves still in flight, and is queued at once", async () => {
    nest();
    const release = holdPatches();
    typeIntoDraft("s", { markdown: "seed 1" });
    act(() => { void flushPendingSave(); }); // in flight, unanswered
    await flush();
    typeIntoDraft("s", { markdown: "seed" }); // newer, still in the editor
    let deleted: Promise<boolean> | null = null;
    act(() => { deleted = nodeActions.delete("p"); });
    await flush();

    const queued = vi.mocked(addPendingWrite).mock.calls.map(([method, path]) => `${method} ${path}`);
    expect(queued).toEqual(["PATCH /api/nodes/s", "PATCH /api/nodes/s", "DELETE /api/nodes/p"]);
    await release();
    await act(async () => { expect(await deleted!).toBe(true); });
    await flush();
    expect(shown()).toEqual(["PATCH /api/nodes/s seed 1", "PATCH /api/nodes/s seed", "DELETE /api/nodes/p"]);
  });

  it("a child moved out just before the delete is out first: its move waiting behind its own save is not overtaken", async () => {
    nest();
    const release = holdPatches();
    typeIntoDraft("s", { markdown: "seed 1" });
    act(() => { void flushPendingSave(); });
    await flush();
    act(() => { void nodeActions.assignToGroup("s", null); });
    let deleted: Promise<boolean> | null = null;
    act(() => { deleted = nodeActions.delete("p"); });
    await flush();
    await release();
    await act(async () => { expect(await deleted!).toBe(true); });
    await flush();

    expect(sent().map((c) => `${c.method} ${c.path} ${c.body && "parent_id" in c.body ? "moved" : ""}`.trim()))
      .toEqual(["PATCH /api/nodes/s", "PATCH /api/nodes/s moved", "DELETE /api/nodes/p"]);
  });

  const order = () => sent().map((c) => `${c.method} ${c.path}`);

  it("a write made right after the delete does not overtake it", async () => {
    nest();
    const release = holdPatches();
    typeIntoDraft("s", { markdown: "seed 1" });
    act(() => { void flushPendingSave(); });
    await flush();
    typeIntoDraft("s", { markdown: "seed" });
    act(() => { void nodeActions.delete("p"); });
    act(() => { void relationWriter.connect("a", "b", "knowledge_link"); });
    await flush();
    await release();
    await flush();

    expect(calls.filter((c) => c.method !== "GET").map((c) => `${c.method} ${c.path}`))
      .toEqual(["PATCH /api/nodes/s", "PATCH /api/nodes/s", "DELETE /api/nodes/p", "POST /api/edges"]);
  });

  it("removing a link and connecting it again while another save is unanswered keeps that order", async () => {
    nest();
    setData((d) => ({ ...d, edges: [{ id: "e1", source_node_id: "a", target_node_id: "b", edge_type: "knowledge_link" }] as typeof d.edges }));
    const release = holdPatches();
    act(() => { void nodeActions.rename("p", "renamed"); });
    await flush();
    act(() => { void relationWriter.remove("e1"); });
    act(() => { void relationWriter.connect("a", "b", "knowledge_link"); });
    await flush();
    await release();
    await flush();

    expect(calls.filter((c) => c.method !== "GET").map((c) => `${c.method} ${c.path}`))
      .toEqual(["PATCH /api/nodes/p", "DELETE /api/edges/e1", "POST /api/edges"]);
  });

  it("offline, a delete is queued while another note's lane is stuck with a save waiting behind it", async () => {
    nest();
    setData((d) => ({ ...d, nodes: [...d.nodes, node("x", 4)] }));
    let answer!: () => void; // released at the end: a lane held for good would hold up the other tests
    void inWriteOrder("node:x", () => new Promise<void>((resolve) => { answer = resolve; })); // an online operation not answering
    act(() => { void nodeActions.rename("x", "renamed"); });
    setOnline(false);
    let deleted: Promise<boolean> | null = null;
    act(() => { deleted = nodeActions.delete("p"); });

    await act(async () => { expect(await deleted!).toBe(true); });
    expect(vi.mocked(addPendingWrite).mock.calls.map(([method, path]) => `${method} ${path}`)).toContain("DELETE /api/nodes/p");
    expect(order()).toEqual([]);
    answer();
    await flush();
  });
});
