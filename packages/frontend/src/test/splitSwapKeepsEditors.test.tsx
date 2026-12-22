// @vitest-environment jsdom
// Swapping the two panes keeps both editors mounted: the same elements stay in the page, so the caret, the
// undo history and text that is not saved yet are still there afterwards.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, waitFor } from "@testing-library/react";
import { drafts } from "../lib/data";
import { loadNoteFunctionModules } from "./helpers/noteFunctionModules";
import { endSideBySide, prepareSideBySide, renderSideBySide } from "./helpers/sideBySide";

vi.mock("../lib/accountSession", () => ({ useAccountSession: () => null }));

await loadNoteFunctionModules();

beforeEach(() => prepareSideBySide());
afterEach(endSideBySide);

describe("swapping the two panes", () => {
  it("keeps both editors, the caret and the unsaved text, and puts the panes in the other order", { timeout: 20_000 }, async () => {
    const { view, left, right } = await renderSideBySide();
    const content = (pane: string) => view.container.querySelector<HTMLElement>(`${pane} .cm-content`);
    const leftContent = await waitFor(() => { expect(content(".split-left")).not.toBeNull(); return content(".split-left")!; });
    const rightContent = await waitFor(() => { expect(content(".split-pane")).not.toBeNull(); return content(".split-pane")!; });

    // Unsaved text in both notes, and a caret in the right title (the pane in use).
    act(() => { drafts.type("a", { markdown: "left, not saved" }); drafts.type("b", { markdown: "right, not saved" }); });
    right.focus();
    right.setSelectionRange(2, 4);
    const root = view.container.querySelector(".split-root")!;
    expect(root.hasAttribute("data-swapped")).toBe(false);

    fireEvent.click(view.container.querySelector("[data-pane-swap]")!);
    await waitFor(() => expect(root.hasAttribute("data-swapped")).toBe(true));

    expect(content(".split-left")).toBe(leftContent);
    expect(content(".split-pane")).toBe(rightContent);
    expect(left.isConnected && right.isConnected).toBe(true);
    expect(document.activeElement).toBe(right);
    expect([right.selectionStart, right.selectionEnd]).toEqual([2, 4]);
    expect(drafts.read("a")?.markdown).toBe("left, not saved");
    expect(drafts.read("b")?.markdown).toBe("right, not saved");
    expect(rightContent.textContent).toContain("right, not saved");
  });
});
