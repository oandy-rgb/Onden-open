// Duplicating a note sends its unsaved edit first. The server copies its OWN text of the note, and the copy drawn here
// is the stored row, so an edit still waiting for its autosave (1.5 s) was in neither. The copy is written in the new
// note's write order, not the source's, so handing the edit over is not enough: it is made once the edit is answered.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "@testing-library/react";
import { nodeActions } from "../lib/data";
import { flushPendingSave, resetDraftForNode, roomSeam, typeIntoDraft, __resetDraftStateForTests } from "../lib/data/draftActions";
import { api, ApiError, noWorkspaceData, type ContentNode } from "../lib/api";
import { bindAccountStorage } from "../lib/accountStorage";
import { getAppState, resetAppState, setSelectedId } from "../lib/appStore";
import { setLocalePref } from "../lib/i18n";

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

const SAVED = "seed";
const source = { id: "s", title: "Source", node_type: "content", parent_id: null, hidden: false, markdown: SAVED, source_type: "manual", slug: "source" } as ContentNode;
const flush = () => new Promise((r) => setTimeout(r, 30));
type Call = { method: string; path: string; body: Record<string, unknown> | null };
let calls: Call[] = [];
let patch: (body: Record<string, unknown>) => Promise<unknown>;

beforeEach(async () => {
  localStorage.clear();
  bindAccountStorage("duplicate-sends-edit-test", "");
  setLocalePref("en");
  __resetDraftStateForTests();
  roomSeam.install(null as unknown as Parameters<typeof roomSeam.install>[0]); // one case installs a room
  await flush();
  calls = [];
  patch = async (body) => ({ ...source, markdown: String(body.markdown) });
  vi.mocked(api).mockImplementation(async (path: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    const body = typeof init?.body === "string" ? JSON.parse(init.body) as Record<string, unknown> : null;
    if (method !== "GET") calls.push({ method, path, body });
    return (method === "PATCH" ? patch(body!) : {}) as never;
  });
  window.history.replaceState(null, "", "/?view=notes");
  resetAppState({ online: true, bootstrapped: true, data: { ...noWorkspaceData, nodes: [source], tags: [] } });
  act(() => setSelectedId("s"));
  resetDraftForNode(source);
});

const sent = () => calls.map((c) => `${c.method} ${c.path}`);
const copy = () => getAppState().data.nodes.find((n) => n.id !== "s");

describe("duplicating a note with an edit the autosave has not sent yet", () => {
  it("sends the edit first, and the copy has the words just typed", async () => {
    typeIntoDraft("s", { markdown: "seed and more" });
    await act(async () => { await nodeActions.duplicate("s"); });
    await flush();
    expect(sent()).toEqual(["PATCH /api/nodes/s", "POST /api/nodes/s/duplicate"]);
    expect(copy()?.markdown).toBe("seed and more");
  });

  it("waits for both when an earlier save is still unanswered", async () => {
    const answers: Array<() => void> = [];
    patch = (body) => new Promise((resolve) => { answers.push(() => resolve({ ...source, markdown: String(body.markdown) })); });
    typeIntoDraft("s", { markdown: "seed one" });
    act(() => { void flushPendingSave(); });
    await flush();
    typeIntoDraft("s", { markdown: "seed one two" });
    let done!: Promise<void>;
    act(() => { done = nodeActions.duplicate("s"); });
    await flush();
    while (answers.length) { answers.shift()!(); await flush(); }
    await act(async () => { await done; });
    expect(sent()).toEqual(["PATCH /api/nodes/s", "PATCH /api/nodes/s", "POST /api/nodes/s/duplicate"]);
    expect(copy()?.markdown).toBe("seed one two");
  });

  it("makes no copy without those words when the server refuses them", async () => {
    patch = async () => { throw new ApiError(422, JSON.stringify({ error: "field_invalid" })); };
    typeIntoDraft("s", { markdown: "seed refused" });
    await act(async () => { await nodeActions.duplicate("s"); });
    await flush();
    expect(sent()).toEqual(["PATCH /api/nodes/s"]);
    expect(copy()).toBeUndefined();
  });

  it("a second press while the first still waits for the save makes no second copy", async () => {
    const answers: Array<() => void> = [];
    patch = (body) => new Promise((resolve) => { answers.push(() => resolve({ ...source, markdown: String(body.markdown) })); });
    typeIntoDraft("s", { markdown: "seed more" });
    let both!: Promise<void[]>;
    act(() => { both = Promise.all([nodeActions.duplicate("s"), nodeActions.duplicate("s")]); });
    await flush();
    while (answers.length) { answers.shift()!(); await flush(); }
    await act(async () => { await both; });
    expect(sent()).toEqual(["PATCH /api/nodes/s", "POST /api/nodes/s/duplicate"]);
  });

  it("says why there is no copy when a shared note's room has not stored the text", async () => {
    roomSeam.install({
      type: () => false, has: () => true, get: () => undefined, signedOut: () => {},
      settle: async () => [{ nodeId: "s", text: "typed" }],
    } as unknown as Parameters<typeof roomSeam.install>[0]);
    await act(async () => { await nodeActions.duplicate("s"); });
    await flush();
    expect(sent()).toEqual([]);
    expect(getAppState().toasts.map((toast) => toast.message)).toContain("Your latest text has not reached the server yet. Try again in a moment.");
  });
});
