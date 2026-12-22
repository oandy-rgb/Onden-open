// @vitest-environment jsdom
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { SplitDropHint } from "../components/splitView";
import { splitDrag } from "../lib/splitViewStore";

afterEach(() => { cleanup(); splitDrag.cancel(); });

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
    const { container } = render(<SplitDropHint />);
    act(() => splitDrag.begin({ kind: "note", id: "n", tab: "content" }, "tab"));
    const landing = () => container.querySelector(".split-drop--right")!;
    vi.spyOn(landing(), "getBoundingClientRect").mockReturnValue(new DOMRect(500, 0, 500, 700));
    expect(landing().hasAttribute("data-active")).toBe(false);
    act(() => { window.dispatchEvent(new MouseEvent("dragover", { clientX: 800 })); });
    expect(landing().hasAttribute("data-active")).toBe(true);
    act(() => { window.dispatchEvent(new MouseEvent("dragover", { clientX: 100 })); });
    expect(landing().hasAttribute("data-active")).toBe(false);
  });

  it("only accepts the visible landing, including a resize between moving and releasing", () => {
    const { container } = render(<SplitDropHint />);
    act(() => splitDrag.begin({ kind: "note", id: "n", tab: "content" }, "tab"));
    const hint = container.querySelector(".split-drop--right")!;
    const bounds = vi.spyOn(hint, "getBoundingClientRect").mockReturnValue(new DOMRect(870, 0, 360, 700));
    for (const [x, hit] of [[869, false], [870, true], [1229, true], [1230, false], [900, true]] as const) {
      act(() => splitDrag.move(x));
      expect(hint.hasAttribute("data-active")).toBe(hit);
    }
    bounds.mockReturnValue(new DOMRect(970, 0, 360, 700));
    act(() => { expect(splitDrag.drop(900)).toBe(false); });
  });

  it("shows the left landing instead when the right pane's own header is dragged", () => {
    const { container } = render(<SplitDropHint />);
    act(() => splitDrag.begin({ kind: "note", id: "n", tab: "content" }, "right-header"));
    expect(container.querySelector(".split-drop--left")).toBeTruthy();
    expect(container.querySelector(".split-drop--right")).toBeNull();
  });
});
