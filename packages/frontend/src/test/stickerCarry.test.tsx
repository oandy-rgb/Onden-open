// Carrying a sticker out of the grid: a finger's hold lifts it, moving carries it, and where it is let go decides what happens.
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import StickerTile from "../components/stickers/StickerTile";
import { HOLD_MS } from "../lib/touchHold";

const art = { box: { w: 100, h: 100 }, ink: { strokes: [], shapes: [] }, texts: [], images: [] } as never;
const calls = { tap: vi.fn(), menu: vi.fn(), drop: vi.fn(), carry: vi.fn() };
/** The strip the panel folds into is everything above y = 200; the page is under it. */
const PAGE = { clientX: 50, clientY: 400 };
const PANEL = { clientX: 50, clientY: 40 };

const show = (props: Partial<Parameters<typeof StickerTile>[0]> = {}) => {
  const view = render(
    <div data-sticker-home>
      <StickerTile label="貓" art={art} blocked={null} picking={false} picked={false} draggable onTap={calls.tap} onMenu={calls.menu} onDrop={calls.drop} onCarry={calls.carry} {...props} />
    </div>,
  );
  return { ...view, tile: screen.getByRole("button", { name: "貓" }) };
};
const pointer = (type: "pointerDown" | "pointerMove" | "pointerUp" | "pointerCancel", target: Element | Window, at: typeof PAGE, pointerType = "touch") =>
  fireEvent[type](target, { pointerId: 1, isPrimary: true, button: 0, pointerType, ...at });
const lift = (tile: Element) => { pointer("pointerDown", tile, PANEL); act(() => { vi.advanceTimersByTime(HOLD_MS + 1); }); };
const ghost = () => document.querySelector("[data-sticker-carried]");

beforeEach(() => {
  vi.useFakeTimers();
  for (const fn of Object.values(calls)) fn.mockReset();
  document.elementFromPoint = (_x, y) => (y < 200 ? document.querySelector("[data-sticker-home]") : document.body);
});
afterEach(() => { vi.useRealTimers(); Reflect.deleteProperty(document, "elementFromPoint"); });

describe("carrying a sticker", () => {
  it("held, then moved onto the page: it is dropped where the finger let go, and no menu opens", () => {
    const { tile } = show();
    lift(tile);
    pointer("pointerMove", window, PAGE);
    expect(ghost()).not.toBeNull();
    expect(calls.carry).toHaveBeenLastCalledWith("page", expect.any(Function));
    pointer("pointerUp", window, PAGE);
    expect(calls.drop).toHaveBeenCalledWith({ x: 50, y: 400 });
    expect(calls.carry).toHaveBeenLastCalledWith(null, expect.any(Function));
    expect(calls.menu).not.toHaveBeenCalled();
    expect(ghost()).toBeNull();
  });

  it("brought back over the panel: nothing is placed", () => {
    const { tile } = show();
    lift(tile);
    pointer("pointerMove", window, PAGE);
    pointer("pointerMove", window, PANEL);
    pointer("pointerMove", window, { clientX: 80, clientY: 40 });
    expect(calls.carry).toHaveBeenLastCalledWith("panel", expect.any(Function));
    pointer("pointerUp", window, { clientX: 80, clientY: 40 });
    expect(calls.drop).not.toHaveBeenCalled();
    expect(calls.menu).not.toHaveBeenCalled();
  });

  it("held and let go in place: its menu opens once, though the browser sends its own contextmenu too", () => {
    const { tile } = show();
    lift(tile);
    fireEvent.contextMenu(tile, PANEL);
    pointer("pointerUp", window, PANEL);
    expect(calls.menu).toHaveBeenCalledTimes(1);
    expect(calls.drop).not.toHaveBeenCalled();
    expect(calls.carry).not.toHaveBeenCalled();
  });

  it("held and let go in place with no menu to open: the same as a tap", () => {
    const { tile } = show({ onMenu: undefined });
    lift(tile);
    pointer("pointerUp", window, PANEL);
    fireEvent.click(tile);
    expect(calls.tap).toHaveBeenCalledTimes(1);
    expect(calls.drop).not.toHaveBeenCalled();
  });

  it("moved before the hold is over: the list scrolls and nothing is carried", () => {
    const { tile } = show();
    pointer("pointerDown", tile, PANEL);
    pointer("pointerMove", window, { clientX: 50, clientY: 90 });
    act(() => { vi.advanceTimersByTime(HOLD_MS + 1); });
    pointer("pointerMove", window, PAGE);
    pointer("pointerUp", window, PAGE);
    for (const fn of Object.values(calls)) expect(fn).not.toHaveBeenCalled();
  });

  it("a mouse drags it without holding, and its right click opens the menu", () => {
    const { tile } = show();
    pointer("pointerDown", tile, PANEL, "mouse");
    pointer("pointerMove", window, PAGE, "mouse");
    pointer("pointerUp", window, PAGE, "mouse");
    expect(calls.drop).toHaveBeenCalledTimes(1);
    fireEvent.contextMenu(tile, PANEL);
    expect(calls.menu).toHaveBeenCalledTimes(1);
  });

  it("cancelled, or gone with its panel, while carried: nothing is placed", () => {
    const first = show();
    lift(first.tile);
    pointer("pointerMove", window, PAGE);
    act(() => calls.carry.mock.lastCall![1]());
    pointer("pointerUp", window, PAGE);
    expect(ghost()).toBeNull();
    lift(first.tile);
    pointer("pointerMove", window, PAGE);
    first.unmount();
    pointer("pointerUp", window, PAGE);
    expect(calls.drop).not.toHaveBeenCalled();
    expect(calls.carry).toHaveBeenLastCalledWith(null, expect.any(Function));
  });

  it("one that cannot be placed here is not carried, but a hold still opens its menu", () => {
    const { tile } = show({ draggable: false, blocked: "no" });
    lift(tile);
    pointer("pointerMove", window, PAGE);
    pointer("pointerUp", window, PAGE);
    expect(ghost()).toBeNull();
    expect(calls.drop).not.toHaveBeenCalled();
    lift(tile);
    pointer("pointerUp", window, PANEL);
    expect(calls.menu).toHaveBeenCalledTimes(1);
  });
});
