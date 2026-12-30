// Loading a board must not lose the first stroke, overwrite the stored drawing,
// or merge the old screen back into a history restore / read-only drawing.
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ReactFlowProvider } from "@xyflow/react";
import type { InkDocument } from "@onden/markdown/ink";
import { INK_COLORS } from "../components/InkToolbar";
import { INK_SIZES } from "../lib/inkSizes";
import { useInkPen } from "../hooks/useInkPen";
import { announceDrawingRestored } from "../lib/drawingChanges";
import type { BoardHistory, BoardHistoryEntry } from "../hooks/useBoardHistory";

const saved = vi.hoisted(() => vi.fn());
const keptRow = vi.hoisted(() => ({ drop: vi.fn() }));
const loads = vi.hoisted(() => ({ pending: [] as Array<(doc: InkDocument | null) => void> }));
vi.mock("../lib/data", async (original) => ({
  ...await original<typeof import("../lib/data")>(),
  saveInk: saved,
  keepUnsentInk: vi.fn(() => ({ kept: keptRow, written: Promise.resolve(true) })),
}));
vi.mock("../lib/ink/store", async (original) => ({
  ...await original<typeof import("../lib/ink/store")>(),
  loadInkPage: vi.fn(() => new Promise<InkDocument | null>((resolve) => loads.pending.push(resolve))),
}));

const stroke = (id: string) => ({ id, points: [[20, 20, 0.5], [60, 40, 0.5]] as Array<[number, number, number]>, color: "#000", size: 2, toolId: "pen" });
const doc = (...ids: string[]): InkDocument => ({ version: 1, strokes: ids.map(stroke), erased: {}, page: { width: 1000 } });

function pointer(type: string, y: number): Event {
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.assign(event, { pointerId: 1, pointerType: "mouse", button: 0, clientX: type === "pointerdown" ? 20 : 60, clientY: type === "pointerdown" ? y : y + 20, pressure: 0.5, getCoalescedEvents: () => [] });
  Object.defineProperty(event, "timeStamp", { value: type === "pointerdown" ? 1000 : type === "pointermove" ? 1020 : 1040 });
  return event;
}

async function openBoard(penActive = true) {
  const { default: CanvasInkLayer } = await import("../components/CanvasInkLayer");
  let active = penActive;
  const undoStack: BoardHistoryEntry[] = [];
  const history: BoardHistory = {
    push: (entry) => { undoStack.push(entry); },
    batch: (fn) => fn(),
    undo: async () => undoStack.pop()?.undo() ?? false,
    redo: async () => false,
    canUndo: true, canRedo: false,
  };
  function Host() {
    const pen = useInkPen({ color: INK_COLORS[0].value, sizeId: INK_SIZES[1].id });
    return <ReactFlowProvider><CanvasInkLayer canvasId="c1" boardHistory={history} penActive={active} spaceHeld={false} pen={pen} /></ReactFlowProvider>;
  }
  const view = render(<Host />);
  await waitFor(() => expect(view.container.querySelector(".canvas-ink-capture")).toBeTruthy());
  const capture = view.container.querySelector(".canvas-ink-capture") as HTMLElement;
  Object.assign(capture, { setPointerCapture: () => {}, releasePointerCapture: () => {} });
  return { view, capture, activate: () => { active = true; view.rerender(<Host />); }, undo: async () => { await history.undo(); } };
}

function draw(capture: HTMLElement, y = 20): void {
  act(() => {
    capture.dispatchEvent(pointer("pointerdown", y));
    capture.dispatchEvent(pointer("pointermove", y));
    capture.dispatchEvent(pointer("pointerup", y));
  });
}

function leave(): void {
  act(() => window.dispatchEvent(new Event("pagehide")));
}

describe("CanvasInkLayer loading boundaries", () => {
  beforeEach(() => {
    saved.mockReset();
    saved.mockResolvedValue({ status: "synced", stored: "", sent: "" });
    loads.pending = [];
    vi.stubGlobal("requestAnimationFrame", () => 1);
    vi.stubGlobal("cancelAnimationFrame", () => {});
  });
  afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

  it("keeps a stroke drawn before loading and saves it once against the loaded base", async () => {
    const { view, capture } = await openBoard();
    draw(capture);
    expect(saved).not.toHaveBeenCalled();
    act(() => loads.pending.shift()!(doc("old")));
    await waitFor(() => expect(saved).toHaveBeenCalledTimes(1));
    const [, value, base] = saved.mock.calls[0]!;
    expect(JSON.parse(JSON.stringify(value)).strokes.map((s: { id: string }) => s.id)).toEqual(expect.arrayContaining(["old"]));
    expect(base).toEqual(doc("old"));
    view.unmount();
  });

  it("keeps a pen-up stroke when leaving before the first load resolves", async () => {
    const { view, capture } = await openBoard();
    draw(capture);
    leave();
    expect(saved).toHaveBeenCalledTimes(1);
    const [, value, base] = saved.mock.calls[0]!;
    expect(value.strokes).toHaveLength(1);
    expect(base).toBeNull();
    view.unmount();
  });

  it("does not merge the pre-restore drawing into a restored version", async () => {
    const { view, capture } = await openBoard();
    await act(async () => {
      loads.pending.shift()!(doc("current"));
      await Promise.resolve();
    });
    draw(capture);
    act(() => announceDrawingRestored("c1"));
    await waitFor(() => expect(loads.pending).toHaveLength(1));
    act(() => loads.pending.shift()!(doc("restored")));
    await act(async () => { await Promise.resolve(); });
    draw(capture, 40);
    leave();
    const [, value] = saved.mock.calls.at(-1)!;
    const ids = JSON.parse(JSON.stringify(value)).strokes.map((s: { id: string }) => s.id);
    expect(ids).toContain("restored");
    expect(ids).not.toContain("current");
    view.unmount();
  });

  it("does not merge a pending stroke into a newer read-only drawing", async () => {
    const { view, capture } = await openBoard();
    draw(capture);
    act(() => loads.pending.shift()!({ ...doc("newer"), requires: ["future-feature"] }));
    await act(async () => { await Promise.resolve(); });
    leave();
    expect(saved).not.toHaveBeenCalled();
    view.unmount();
  });

  it("keeps an erase made while loading and merges its erased intervals", async () => {
    const { view, capture } = await openBoard();
    act(() => loads.pending.shift()!(doc("old")));
    await act(async () => { await Promise.resolve(); });
    act(() => announceDrawingRestored("c1"));
    await waitFor(() => expect(loads.pending).toHaveLength(1));
    fireEvent.click(view.getByRole("button", { name: "Eraser" }));
    draw(capture, 20);
    act(() => loads.pending.shift()!(doc("old")));
    await act(async () => { await Promise.resolve(); });
    await waitFor(() => expect(saved).toHaveBeenCalled());
    const [, value] = saved.mock.calls.at(-1)!;
    expect(value.erased.old).toEqual(expect.any(Array));
    view.unmount();
  });

  it("keeps an erase made during a history reload when leaving", async () => {
    const { view, capture } = await openBoard();
    act(() => loads.pending.shift()!(doc("old")));
    await act(async () => { await Promise.resolve(); });
    act(() => announceDrawingRestored("c1"));
    await waitFor(() => expect(loads.pending).toHaveLength(1));
    fireEvent.click(view.getByRole("button", { name: "Eraser" }));
    draw(capture, 20);
    leave();
    expect(saved).toHaveBeenCalledTimes(1);
    const [, value, base] = saved.mock.calls[0]!;
    expect(value.strokes.map((s: { id: string }) => s.id)).toContain("old");
    expect(value.erased.old).toEqual(expect.any(Array));
    expect(base).toEqual(doc("old"));
    view.unmount();
  });

  it("uses an empty base when history reload starts before the pen engine exists", async () => {
    const { view, activate } = await openBoard(false);
    act(() => loads.pending.shift()!(null));
    await act(async () => { await Promise.resolve(); });
    act(() => announceDrawingRestored("c1"));
    await waitFor(() => expect(loads.pending).toHaveLength(1));
    activate();
    await waitFor(() => expect(view.container.querySelector(".canvas-ink-capture")).toBeTruthy());
    const capture = view.container.querySelector(".canvas-ink-capture") as HTMLElement;
    Object.assign(capture, { setPointerCapture: () => {}, releasePointerCapture: () => {} });
    draw(capture);
    leave();
    expect(saved).toHaveBeenCalledTimes(1);
    expect(saved.mock.calls[0]![2]).toEqual(expect.objectContaining({ version: 1, strokes: [] }));
    view.unmount();
  });

  it("does not save or revive an untouched empty board when leaving before load", async () => {
    const { view } = await openBoard();
    leave();
    expect(saved).not.toHaveBeenCalled();
    view.unmount();
  });

  // The page may end before a row can be removed, so an undone stroke goes by a save under its row's key, not by a removal.
  it("sends the empty board under the kept row's key when a pre-load stroke is undone", async () => {
    const { view, capture, undo } = await openBoard();
    draw(capture);
    await act(async () => { await undo(); });
    leave();
    expect(saved).toHaveBeenCalledTimes(1);
    const [, value, base, options] = saved.mock.calls[0]!;
    expect(value.strokes).toEqual([]);
    expect(base).toBeNull();
    expect(options.kept).toBe(keptRow);
    view.unmount();
    expect(saved).toHaveBeenCalledTimes(1);
  });

  it("saves strokes drawn after pagehide when the layer remains mounted", async () => {
    const { view, capture } = await openBoard();
    act(() => loads.pending.shift()!(null));
    await act(async () => { await Promise.resolve(); });
    draw(capture, 20);
    leave();
    draw(capture, 60);
    view.unmount();
    expect(saved).toHaveBeenCalledTimes(2);
  });

  it("sends the drawing again under the kept row's key when a stroke drawn after coming back is undone", async () => {
    const { view, capture, undo } = await openBoard();
    draw(capture, 20);
    leave();
    draw(capture, 60);
    await act(async () => { await undo(); });
    leave();
    expect(saved).toHaveBeenCalledTimes(2);
    const [, value, , options] = saved.mock.calls[1]!;
    expect(value.strokes).toHaveLength(1);
    expect(options.kept).toBe(keptRow);
    view.unmount();
    expect(saved).toHaveBeenCalledTimes(2);
  });

  it("saves the remaining pre-load stroke once when pagehide is followed by unmount", async () => {
    const { view, capture, undo } = await openBoard();
    draw(capture, 20);
    draw(capture, 60);
    await act(async () => { await undo(); });
    leave();
    view.unmount();
    expect(saved).toHaveBeenCalledTimes(1);
    const [, value, base] = saved.mock.calls[0]!;
    expect(value.strokes).toHaveLength(1);
    expect(base).toBeNull();
  });
});
