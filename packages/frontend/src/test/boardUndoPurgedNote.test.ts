// ⌘Z after cards came off a board, when one of their notes has since been permanently deleted: the server refuses a
// change that puts that card and names it, the writer sends the rest, and earlier steps can still be undone.
import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../lib/api", async (original) => ({
  ...await original<typeof import("../lib/api")>(),
  api: vi.fn(async (path: string, init?: unknown) => (await import("./helpers/canvasWorld")).canvasWorld.transport(path, init as never)),
}));
vi.mock("../lib/localDb", async () => ({ ...(await import("./helpers/canvasWorld")).canvasWorld.localDb }));

import { ApiError, type Bootstrap, type Canvas, type CanvasData, type ContentNode } from "../lib/api";
import { useBoardHistory } from "../hooks/useBoardHistory";
import { bindAccountStorage } from "../lib/accountStorage";
import { makeCanvasWriter } from "../lib/data/canvasWriter";
import { stopWriteRetry } from "../lib/data/writeQueue";
import { canvasWorld as world } from "./helpers/canvasWorld";
import { ownerData } from "./ownerData";

bindAccountStorage("u", "");
world.makeApiError = (status, body) => new ApiError(status, JSON.stringify(body ?? { error: "x" }));

const now = "2026-01-01T00:00:00.000Z";
const notes: ContentNode[] = ["n0", "n1", "n2"].map((id) => ({ id, title: id, slug: id, markdown: "", source_type: "manual", node_type: "content", created_at: now, updated_at: now }));

beforeEach(() => { stopWriteRetry(); world.reset(""); localStorage.clear(); });

describe("undo on a board after a note was permanently deleted", () => {
  it.each<[string, string[]]>([
    ["puts the other cards back", ["n1", "n2"]],
    ["has nothing to put back when it was the only card", ["n1"]],
  ])("%s, and the step before it can still be undone", async (_what, taken) => {
    let data: Bootstrap = { ...ownerData, nodes: notes, canvas_memberships: [] };
    let active: Canvas | null = null;
    const writer = makeCanvasWriter({
      online: true,
      get data() { return data; },
      setData: (update) => { data = typeof update === "function" ? update(data) : update; },
      get activeCanvas() { return active; },
      setActiveCanvas: (update) => { active = typeof update === "function" ? update(active) : update; },
      addToast: () => {},
    });
    const { id } = await writer.create("Board");
    const history = renderHook(() => useBoardHistory({ canvasId: id }));
    const save = (layout: CanvasData) => writer.save(id, layout);
    const nodes = notes.map((note, i) => ({ nodeId: note.id, x: i * 300, y: 0 }));
    const placed: CanvasData = { nodes };
    const moved: CanvasData = { nodes: nodes.map((card) => card.nodeId === "n0" ? { ...card, y: 50 } : card) };
    const removed: CanvasData = { nodes: moved.nodes.filter((card) => !taken.includes(card.nodeId)) };
    for (const [before, after] of [[placed, moved], [moved, removed]] as const) {
      if (before === placed) await save(placed);
      await save(after);
      act(() => history.result.current.push({ undo: async () => { await save(before); return true; }, redo: async () => { await save(after); return true; } }));
    }
    world.purge("n1");

    await act(async () => { expect(await history.result.current.undo()).toBe(true); });
    expect([...world.cards.keys()].sort()).toEqual(["n0", "n2"]);
    await act(async () => { expect(await history.result.current.undo()).toBe(true); });
    expect(world.cards.get("n0")?.y).toBe(0);
  });
});
