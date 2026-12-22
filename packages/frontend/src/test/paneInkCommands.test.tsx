import { act, render } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { PaneCommandsActive } from "../lib/paneCommands";
import { emitPenShortcut } from "../lib/penShortcutBridge";
import { usePenShortcutTool } from "../lib/ink";
import { openStickerPanel, stickerPanelAvailable } from "../lib/stickerPanelRequest";
import StickerPanelButton from "../components/stickers/StickerPanelButton";

vi.mock("../components/stickers/StickerPanel", () => ({ default: () => null }));

function Paper({ change }: { change: () => void }) {
  usePenShortcutTool("pen", change);
  return <StickerPanelButton surface="page" onPlace={() => true} />;
}

function pair(active: "left" | "right" | "text", left: () => void, right: () => void) {
  return <>
    <PaneCommandsActive.Provider value={active === "left"}><Paper change={left} /></PaneCommandsActive.Provider>
    <PaneCommandsActive.Provider value={active === "right"}><Paper change={right} /></PaneCommandsActive.Provider>
  </>;
}

it("a pen shortcut goes to the active page even when it mounted second", () => {
  const left = vi.fn(), right = vi.fn();
  const view = render(pair("right", left, right));
  expect(emitPenShortcut()).toBe(true);
  expect(right).toHaveBeenCalledOnce();
  expect(left).not.toHaveBeenCalled();
  view.rerender(pair("left", left, right));
  expect(emitPenShortcut()).toBe(true);
  expect(left).toHaveBeenCalledOnce();
  expect(right).toHaveBeenCalledOnce();
  view.rerender(pair("text", left, right));
  expect(emitPenShortcut()).toBe(false);
});

it("the palette follows the active paper and offers no stickers for an adjacent text page", () => {
  const left = vi.fn(), right = vi.fn();
  const view = render(pair("left", left, right));
  const buttons = view.getAllByRole("button");
  act(() => openStickerPanel());
  expect(buttons.map(button => button.getAttribute("aria-expanded"))).toEqual(["true", "false"]);
  view.rerender(pair("right", left, right));
  act(() => openStickerPanel());
  expect(buttons.map(button => button.getAttribute("aria-expanded"))).toEqual(["false", "true"]);
  view.rerender(pair("text", left, right));
  expect(stickerPanelAvailable()).toBe(false);
  expect(buttons.every(button => button.getAttribute("aria-expanded") === "false")).toBe(true);
});
