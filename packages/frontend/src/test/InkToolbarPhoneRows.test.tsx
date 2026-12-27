// On a phone (a docked bar too narrow for one row, on a touch screen) InkToolbar leaves the drawing tools in the bar and
// puts the rest in 「⋯」; wherever it is not docked (the board) or not that narrow, nothing moves. What it looks like is
// e2e/browser-app/inkToolbarPhone.mjs.
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import InkToolbar from "../components/InkToolbar";
import PageMoreMenu from "../components/PageMoreMenu";
import { QUOTE_TOOL, SELECT_TOOL, TEXT_TOOL } from "../components/page";
import { MARK_TOOL } from "../components/pdf";

vi.mock("../lib/mediaQuery", async (original) => ({ ...await original<typeof import("../lib/mediaQuery")>(), isCoarsePointer: () => true }));

const widths = { bar: 342, row: 900 };
beforeEach(() => {
  widths.bar = 342;
  // jsdom lays nothing out: the bar's width, and a row wider than it.
  Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, get(this: HTMLElement) { return this.classList.contains("ink-note-toolbar") ? widths.bar : widths.bar - 100; } });
  Object.defineProperty(HTMLElement.prototype, "scrollWidth", { configurable: true, get: () => widths.row });
});
afterEach(() => {
  cleanup();
  delete (HTMLElement.prototype as { clientWidth?: number }).clientWidth;
  delete (HTMLElement.prototype as { scrollWidth?: number }).scrollWidth;
});

const onToolChange = vi.fn();
const onPaste = vi.fn();
function Bar({ docked = true, tool = "pen", more = true }: { docked?: boolean; tool?: string; more?: boolean }) {
  return <InkToolbar<"text" | "select" | "quote" | "mark">
    docked={docked} tool={tool as "pen"} onToolChange={onToolChange} trailingTools={[TEXT_TOOL, SELECT_TOOL, QUOTE_TOOL, MARK_TOOL]}
    color="#15130d" onColorChange={() => {}} sizeId="medium" onSizeChange={() => {}} canUndo canRedo onUndo={() => {}} onRedo={() => {}}
    paste={{ selecting: false, onPaste }}
    trailing={more ? <PageMoreMenu fingerDraws onToggleFingerDraws={() => {}} /> : undefined}
  />;
}
const barTools = () => [...document.querySelectorAll(".ink-note-toolbar [data-ink-tool]")].map((el) => el.getAttribute("data-ink-tool"));
const moreButton = () => document.querySelector<HTMLButtonElement>("[data-pdf-more]")!;
const items = () => [...document.querySelectorAll("[data-ink-more-item]")].map((el) => el.getAttribute("data-ink-more-item"));

describe("InkToolbar on a phone", () => {
  it("keeps the drawing tools and puts every other tool, the presets and paste in 「⋯」", () => {
    render(<Bar />);
    expect(barTools()).toEqual(["pen", "highlighter", "eraser", "hand", "text", "select"]);
    expect(document.querySelector("[data-ink-presets]")).toBeNull();
    fireEvent.click(moreButton());
    expect(items()).toEqual(["preset", "paste", "quote", "mark"]);
  });

  it.each(["quote", "mark"])("shows %s on 「⋯」 while it is in hand, ticked in the menu", (id) => {
    render(<Bar tool={id} />);
    expect(moreButton().getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(moreButton());
    expect(document.querySelector(`[data-ink-more-item="${id}"]`)!.getAttribute("aria-checked")).toBe("true");
  });

  it("opens the presets panel from 「⋯」, and pastes from it", () => {
    render(<Bar />);
    fireEvent.click(moreButton());
    fireEvent.click(document.querySelector('[data-ink-more-item="preset"]')!);
    expect(document.querySelector(".ink-preset-panel")).not.toBeNull();
    fireEvent.click(moreButton());
    expect(document.querySelector(".ink-preset-panel")).toBeNull();
    fireEvent.click(document.querySelector('[data-ink-more-item="paste"]')!);
    expect(onPaste).toHaveBeenCalledOnce();
  });

  it.each([
    ["a bar that is not docked (the board's)", { docked: false }, 342],
    ["a bar wider than a phone", {}, 800],
    ["a bar with no 「⋯」 to hold them", { more: false }, 342],
  ])("leaves everything in %s", (_name, props, width) => {
    widths.bar = width;
    render(<Bar {...props} />);
    expect(barTools()).toEqual(["pen", "highlighter", "eraser", "hand", "text", "select", "quote", "mark"]);
    expect(document.querySelector("[data-ink-presets]")).not.toBeNull();
  });
});
