import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { boardController, useBoardControllerReady } from "../hooks/boardController";
import type { BoardWorkspace } from "../hooks/useBoardWorkspace";

const fakeBoard = (recolor: () => Promise<void> = vi.fn(async () => {})) => ({ setNodeColor: recolor }) as unknown as BoardWorkspace;

describe("boardController", () => {
  afterEach(() => { boardController.clear(); });

  it("a command asked before the board's code has loaded runs once it is published", async () => {
    const recolor = vi.fn(async () => {});
    let done = false;
    const run = boardController.whenReady().then((ready) => ready.setNodeColor("a", null)).then(() => { done = true; });
    await Promise.resolve();
    expect(recolor).not.toHaveBeenCalled();
    boardController.publish(fakeBoard(recolor));
    await run;
    expect(recolor).toHaveBeenCalledTimes(1);
    expect(done).toBe(true);
  });

  it("an act asked while the code is not here does not hold its caller, and runs when the code arrives", async () => {
    const recolor = vi.fn(async () => {});
    await boardController.perform((ready) => ready.setNodeColor("a", null), vi.fn());
    expect(recolor).not.toHaveBeenCalled();
    boardController.publish(fakeBoard(recolor));
    await vi.waitFor(() => expect(recolor).toHaveBeenCalledTimes(1));
  });

  it("an act asked with the code here is the caller's to wait for", async () => {
    let finish!: () => void;
    boardController.publish(fakeBoard(() => new Promise<void>((resolve) => { finish = resolve; })));
    let done = false;
    const run = boardController.perform((ready) => ready.setNodeColor("a", null), vi.fn()).then(() => { done = true; });
    await Promise.resolve();
    expect(done).toBe(false);
    finish();
    await run;
    expect(done).toBe(true);
  });

  it("answers at once when the board is already published, and waits again after it is cleared", async () => {
    const board = fakeBoard();
    boardController.publish(board);
    await expect(boardController.whenReady()).resolves.toBe(board);
    boardController.clear();
    let settled = false;
    void boardController.whenReady().then(() => { settled = true; });
    await Promise.resolve();
    expect(settled).toBe(false);
  });

  it("a screen that reads the board gets the latest published state", async () => {
    const first = fakeBoard();
    boardController.publish(first);
    const { result } = renderHook(() => useBoardControllerReady());
    expect(result.current).toBe(first);
    const second = fakeBoard();
    act(() => boardController.publish(second));
    expect(result.current).toBe(second);
  });
});
