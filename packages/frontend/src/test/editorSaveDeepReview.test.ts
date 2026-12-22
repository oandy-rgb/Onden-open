import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Deep review 2026-11-11 (docs/archive/deep-review-editor-2026-11-11.md): the smallest hand-built interleavings
// for the findings that reproduced. `itFailsBecause` pins the CORRECT behaviour: the suite stays green while the bug
// exists, and turns red (so the marker must go) the day it is fixed.
vi.mock("../lib/api", async (original) => ({ ...await original<typeof import("../lib/api")>(), api: vi.fn() }));
vi.mock("../lib/localDb", () => ({
  getPendingWrites: vi.fn(async () => []),
  addPendingWrite: vi.fn(async () => null),
  upsertNode: vi.fn(async () => null),
  flushLocalDbSync: vi.fn(async () => {}),
}));

const { noWorkspaceData, api } = await import("../lib/api");
const { resetAppState, getAppState, setData } = await import("../lib/appStore");
const { bindAccountStorage } = await import("../lib/accountStorage");
const { resetDraftForNode, saveDraft, flushPendingSave, typeIntoDraft, applyRemoteNode, __resetDraftStateForTests } = await import("../lib/data/draftActions");

const row = (id: string, markdown: string) => ({ id, title: id.toUpperCase(), slug: id, markdown, source_type: "manual" as const, node_type: "content" as const });
type Sent = { path: string; markdown?: string; base_markdown?: string };
const sent: Sent[] = [];
let serverBody: Record<string, string> = {};

beforeEach(() => {
  bindAccountStorage("unit-test-account", "");
  __resetDraftStateForTests();
  sent.length = 0;
  serverBody = { a: "base", b: "other" };
  vi.mocked(api).mockImplementation(async (path: string, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? "{}")) as Sent;
    sent.push({ ...body, path });
    const id = /nodes\/([^/]+)/.exec(path)![1]!;
    serverBody[id] = body.markdown ?? serverBody[id]!;
    return row(id, serverBody[id]!) as never;
  });
});
afterEach(() => { __resetDraftStateForTests(); resetAppState(); vi.mocked(api).mockReset(); });

function open(id: "a" | "b") {
  resetAppState({ data: { ...noWorkspaceData, nodes: [row("a", "base"), row("b", "other")] }, selectedId: id, online: true });
  resetDraftForNode(row(id, serverBody[id]!));
}

describe("editor save: findings that reproduced", () => {
  // E1. Between the store selecting B and the effect that calls resetDraftForNode, the editor still shows A. Text
  // typed for A in that gap (a late upload result via editNoteText, a composition ending) belongs to A: it is saved
  // there, neither written as B's body nor dropped. scheduleAutosaveIfDirty goes by editorNodeId, not by the selection.
  it("E1 typing tagged with the shown note, while the store already selects another, is saved to the shown note", async () => {
    open("a");
    // The store moved on (selectedId) but the effect that calls resetDraftForNode has not run yet.
    resetAppState({ data: { ...noWorkspaceData, nodes: [row("a", "base"), row("b", "other")] }, selectedId: "b", online: true });
    typeIntoDraft("a", { markdown: "base typed in A" });
    await flushPendingSave();
    // Saved to A, not only kept away from B: dropping the input would lose it.
    expect(sent.map((s) => [s.path, s.markdown])).toEqual([["/api/nodes/a", "base typed in A"]]);
  });

  // E2. The "typed back to the saved text" early return in flushPendingSave marks the note saved, but applyRemoteNode was
  // skipped while the draft was dirty and its effect only re-runs when the ROW text changes: the editor keeps the old
  // text, shown as saved, while the store holds the other device's newer body, until the next keystroke merges them.
  // Fix direction: on that early return (and after an accepted save), run applyRemoteNode(getNode(nodeId)) again.
  it("E2 a draft typed back to its base is shown as saved while the store holds a newer remote body", async () => {
    open("a");
    typeIntoDraft("a", { markdown: "base!" });
    // another device saves; the sync delta reaches the store; the editor's effect runs applyRemoteNode once.
    serverBody.a = "base\nremote line";
    setData((d) => ({ ...d, nodes: d.nodes.map((n) => n.id === "a" ? { ...n, markdown: serverBody.a! } : n) }));
    applyRemoteNode(row("a", serverBody.a!));
    typeIntoDraft("a", { markdown: "base" });
    await saveDraft("a");
    expect(getAppState().saveStatus).toBe("saved");
    expect(getAppState().overviewDraft).toBe(serverBody.a);
  });
});
