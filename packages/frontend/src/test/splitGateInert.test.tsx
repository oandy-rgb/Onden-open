// @vitest-environment jsdom
// While access is being checked (the membership gate), both side-by-side panes are inert and hidden from assistive
// tech, and what was typed aimed at a field in either pane is delivered when the gate lifts.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent } from "@testing-library/react";
import { setAppState, setSelectedId } from "../lib/appStore";
import { loadNoteFunctionModules } from "./helpers/noteFunctionModules";
import { endSideBySide, prepareSideBySide, renderSideBySide } from "./helpers/sideBySide";

vi.mock("../lib/accountSession", () => ({ useAccountSession: () => null }));

await loadNoteFunctionModules();

beforeEach(() => prepareSideBySide());
afterEach(endSideBySide);

const gate = (membershipGated: boolean) => act(() => setAppState({ membershipGated }));
const buffer = () => document.querySelector(".gate-typing-buffer") as HTMLTextAreaElement;

describe("the membership gate over two panes", () => {
  it("makes both panes inert and hidden from assistive tech while access is checked, and only then", async () => {
    const { left, right } = await renderSideBySide();
    expect(left.closest("[inert]")).toBeNull();
    expect(right.closest("[inert]")).toBeNull();
    gate(true);
    for (const field of [left, right]) {
      expect(field.closest("[inert]")).not.toBeNull();
      expect(field.closest("[aria-hidden=true]")).not.toBeNull();
    }
    gate(false);
    expect(right.closest("[inert]")).toBeNull();
    expect(right.closest("[aria-hidden=true]")).toBeNull();
  });

  it("text typed aimed at a field in the right pane while access is checked lands in it when the check ends", async () => {
    const { right, left } = await renderSideBySide();
    right.focus();
    right.setSelectionRange(right.value.length, right.value.length);
    gate(true);
    expect(document.activeElement).toBe(buffer());
    fireEvent.change(buffer(), { target: { value: " typed during the check" } });
    expect(right.value).toBe("Right");
    gate(false);
    expect(right.value).toBe("Right typed during the check");
    expect(document.activeElement).toBe(right);
    expect(left.value).toBe("Left");
  });

  it("text typed for a note is dropped when the pane shows another note by the time the check ends", async () => {
    const { left } = await renderSideBySide();
    left.focus();
    left.setSelectionRange(left.value.length, left.value.length);
    gate(true);
    fireEvent.change(buffer(), { target: { value: " meant for the first note" } });
    // Back, or a landing, moves the left pane to another note while it is checked.
    act(() => setSelectedId("b"));
    gate(false);
    for (const field of document.querySelectorAll<HTMLTextAreaElement>(".obsidian-title-input")) expect(field.value).not.toContain("meant for");
    expect(document.querySelector(".split-left")!.getAttribute("data-pane-note")).toBe("b");
  });
});
