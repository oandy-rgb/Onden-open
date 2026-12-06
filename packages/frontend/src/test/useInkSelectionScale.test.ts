// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import type { PointerEvent as ReactPointerEvent } from "react";
import { useInkSelectionScale } from "../hooks/useInkSelectionScale";

// The corner of the whiteboard's selection box: the box follows the pointer (proportions kept), the ink scales once on release.
const BOX = { x1: 100, y1: 100, x2: 300, y2: 200 };
const setup = () => {
  const onScaled = vi.fn();
  const layer = document.createElement("div");
  vi.spyOn(layer, "getBoundingClientRect").mockReturnValue({ left: 0, top: 0, width: 800, height: 600, right: 800, bottom: 600, x: 0, y: 0, toJSON: () => ({}) } as DOMRect);
  const hook = renderHook(() => useInkSelectionScale({ layerRef: { current: layer }, viewportRef: { current: { x: 0, y: 0, zoom: 2 } }, boxOf: () => BOX, onScaled }));
  const handle = document.createElement("span");
  const fire = (type: string, clientX: number, clientY: number) => act(() => { handle.dispatchEvent(Object.assign(new Event(type), { clientX, clientY, pointerId: 1 })); });
  const down = () => act(() => hook.result.current.start("se")({ button: 0, pointerId: 1, currentTarget: handle, preventDefault() {}, stopPropagation() {} } as unknown as ReactPointerEvent<HTMLElement>));
  return { hook, onScaled, fire, down };
};

describe("useInkSelectionScale", () => {
  it("previews while the pointer moves and scales once on release (screen px ÷ zoom = board units)", () => {
    const { hook, onScaled, fire, down } = setup();
    down();
    fire("pointermove", 1000 / 1, 400); // 500, 200 board units: twice as wide (the wider pull wins)
    expect(hook.result.current.preview).toEqual({ x1: 100, y1: 100, x2: 500, y2: 300 });
    expect(onScaled).not.toHaveBeenCalled();
    fire("pointerup", 1000, 400);
    expect(hook.result.current.preview).toBeNull();
    expect(onScaled).toHaveBeenCalledExactlyOnceWith({ from: BOX, to: { x1: 100, y1: 100, x2: 500, y2: 300 } });
  });

  it("a cancelled pointer scales nothing and drops the preview", () => {
    const { hook, onScaled, fire, down } = setup();
    down();
    fire("pointermove", 800, 300);
    fire("pointercancel", 800, 300);
    expect(hook.result.current.preview).toBeNull();
    expect(onScaled).not.toHaveBeenCalled();
  });

  it("a press released without moving scales nothing", () => {
    const { onScaled, fire, down } = setup();
    down();
    fire("pointerup", 600, 400);
    expect(onScaled).not.toHaveBeenCalled();
  });
});
