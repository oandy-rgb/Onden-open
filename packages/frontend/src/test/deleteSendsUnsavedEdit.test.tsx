// Deleting a note sends its unsaved edit first (random sync e2e, 2026-11-23: "a line deleted on purpose is back").
// The fixed case: the editor holds an edit of the open note that the autosave has not sent yet (it waits 1.5 s), and
// the note is deleted inside that wait. The delete took the note out of the store at once, so the edit had no note to
// go to and was never sent; Undo then brought the note back as last saved, with the lines the person had removed.
// Rule: a note's delete goes after that note's own edits, in the note's write order, and is queued at once: the edits
// enter it first, without waiting for their answers (nodeMutations.deleteNode → drafts.sendEditsNow).
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "@testing-library/react";
import { nodeActions } from "../lib/data";
import { flushPendingSave, resetDraftForNode, typeIntoDraft, __resetDraftStateForTests } from "../lib/data/draftActions";
import { api, ApiError, noWorkspaceData } from "../lib/api";
import type { ContentNode } from "@onden/contract";
import { bindAccountStorage } from "../lib/accountStorage";
import { getAppState, resetAppState, setSelectedId } from "../lib/appStore";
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
