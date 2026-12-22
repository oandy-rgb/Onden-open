// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const appendToNote = vi.fn();
vi.mock("../lib/data", async (importOriginal) => {
  const data = await importOriginal<typeof import("../lib/data")>();
  return { ...data, noteBodyEdits: { ...data.noteBodyEdits, appendToNote: (...args: unknown[]) => appendToNote(...args) } };
});
const toasts: string[] = [];
vi.mock("../lib/appStore", async (importOriginal) => ({ ...(await importOriginal<object>()), addToast: (message: string) => { toasts.push(message); } }));

import { SplitDropHint } from "../components/splitView";
import QuickNote from "../components/splitView/QuickNote";
import { splitDrag } from "../lib/splitViewStore";

afterEach(() => { cleanup(); splitDrag.cancel(); appendToNote.mockReset(); toasts.length = 0; });

describe("the landing shown while dragging", () => {
  it("appears over the right half while something is dragged, and goes on Esc", () => {
    render(<SplitDropHint />);
    expect(screen.queryByText("Drop to open on the right")).toBeNull();
    act(() => splitDrag.begin({ kind: "page", mode: "tasks" }, "function"));
    expect(screen.getByText("Drop to open on the right")).toBeTruthy();
    act(() => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })); });
    expect(screen.queryByText("Drop to open on the right")).toBeNull();
  });

  it("highlights only when the pointer is over the right half", () => {
    vi.stubGlobal("innerWidth", 1000);
    const { container } = render(<SplitDropHint />);
    act(() => splitDrag.begin({ kind: "note", id: "n", tab: "content" }, "tab"));
    const landing = () => container.querySelector(".split-drop--right")!;
    expect(landing().hasAttribute("data-active")).toBe(false);
    act(() => { window.dispatchEvent(new MouseEvent("dragover", { clientX: 800 })); });
    expect(landing().hasAttribute("data-active")).toBe(true);
    act(() => { window.dispatchEvent(new MouseEvent("dragover", { clientX: 100 })); });
    expect(landing().hasAttribute("data-active")).toBe(false);
    vi.unstubAllGlobals();
  });

  it("shows the left landing instead when the right pane's own header is dragged", () => {
    const { container } = render(<SplitDropHint />);
    act(() => splitDrag.begin({ kind: "note", id: "n", tab: "content" }, "right-header"));
    expect(container.querySelector(".split-drop--left")).toBeTruthy();
    expect(container.querySelector(".split-drop--right")).toBeNull();
  });
});

describe("記一下", () => {
  it("writes the line into the right note and empties the box once the write is accepted", async () => {
    appendToNote.mockResolvedValue({ status: "accepted", undo: vi.fn() });
    render(<QuickNote noteId="n1" />);
    fireEvent.change(screen.getByLabelText("Jot down"), { target: { value: "  remember this  " } });
    fireEvent.submit(screen.getByLabelText("Jot down").closest("form")!);
    await waitFor(() => expect(appendToNote).toHaveBeenCalledWith("n1", "remember this"));
    await waitFor(() => expect((screen.getByLabelText("Jot down") as HTMLInputElement).value).toBe(""));
  });

  it("keeps what was typed when the write fails", async () => {
    appendToNote.mockRejectedValue(new Error("refused"));
    render(<QuickNote noteId="n1" />);
    fireEvent.change(screen.getByLabelText("Jot down"), { target: { value: "keep me" } });
    fireEvent.submit(screen.getByLabelText("Jot down").closest("form")!);
    await waitFor(() => expect(appendToNote).toHaveBeenCalled());
    await waitFor(() => expect(toasts.length).toBe(1));
    expect((screen.getByLabelText("Jot down") as HTMLInputElement).value).toBe("keep me");
  });

  it("says when the line was only saved on this device", async () => {
    appendToNote.mockResolvedValue({ status: "queued", undo: vi.fn() });
    render(<QuickNote noteId="n1" />);
    fireEvent.change(screen.getByLabelText("Jot down"), { target: { value: "offline" } });
    fireEvent.submit(screen.getByLabelText("Jot down").closest("form")!);
    await waitFor(() => expect(toasts.length).toBe(1));
    expect(toasts[0]).toMatch(/device/);
  });

  const box = () => screen.getByLabelText("Jot down") as HTMLInputElement;
  const type = (value: string) => fireEvent.change(box(), { target: { value } });

  it("leaves a line with the note it was typed for when the pane shows another note, and when it closes", () => {
    const pane = render(<QuickNote noteId="n1" />);
    type("for the first");
    pane.rerender(<QuickNote noteId="n2" />);
    expect(box().value).toBe("");
    type("for the second");
    pane.unmount();
    const reopened = render(<QuickNote noteId="n1" />);
    expect(box().value).toBe("for the first");
    reopened.rerender(<QuickNote noteId="n2" />);
    expect(box().value).toBe("for the second");
  });

  it("empties only its own note's line when a write ends after the pane moved on", async () => {
    let accept = (_: unknown) => {};
    appendToNote.mockReturnValue(new Promise((resolve) => { accept = resolve; }));
    const pane = render(<QuickNote noteId="n1" />);
    type("for the first");
    fireEvent.submit(box().closest("form")!);
    pane.rerender(<QuickNote noteId="n2" />);
    expect(box().disabled).toBe(false);
    type("for the second");
    await act(async () => { accept({ status: "accepted", undo: vi.fn() }); });
    expect(box().value).toBe("for the second");
    pane.rerender(<QuickNote noteId="n1" />);
    expect(box().value).toBe("");
    expect(appendToNote.mock.calls).toEqual([["n1", "for the first"]]);
  });

  it("does not send a line twice while its write is on the way", () => {
    appendToNote.mockReturnValue(new Promise(() => {}));
    const pane = render(<QuickNote noteId="n1" />);
    type("once");
    fireEvent.submit(box().closest("form")!);
    pane.rerender(<QuickNote noteId="n2" />);
    pane.rerender(<QuickNote noteId="n1" />);
    fireEvent.submit(box().closest("form")!);
    expect(appendToNote).toHaveBeenCalledTimes(1);
  });

  it("does not send an empty line", () => {
    render(<QuickNote noteId="n1" />);
    fireEvent.submit(screen.getByLabelText("Jot down").closest("form")!);
    expect(appendToNote).not.toHaveBeenCalled();
  });
});
