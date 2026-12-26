import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "@testing-library/react";
import { beginTouchHold, createTouchPressGuard, HOLD_MS } from "../lib/touchHold";
import { trackPointerDrag } from "../lib/pointerDragSession";

// A hold belongs to the finger that started it, and takes its window listeners with it when it ends.

const event = (type: string, pointerId: number, x = 10, y = 10, isPrimary = pointerId === 1) =>
  new PointerEvent(type, { pointerType: "touch", pointerId, isPrimary, button: 0, clientX: x, clientY: y, cancelable: true });
const send = (type: string, pointerId: number, x?: number, y?: number) => act(() => { window.dispatchEvent(event(type, pointerId, x, y)); });
const lift = () => act(() => { vi.advanceTimersByTime(HOLD_MS); });
const touchMoveStopped = () => {
  const ev = new Event("touchmove", { cancelable: true });
  window.dispatchEvent(ev);
  return ev.defaultPrevented;
};
const callbacks = () => ({ onLift: vi.fn(), onDrag: vi.fn(), onRelease: vi.fn(), onAbort: vi.fn() });

beforeEach(() => { vi.useFakeTimers(); navigator.vibrate = vi.fn(() => true); });
afterEach(() => {
  send("pointercancel", 1);
  act(() => { vi.runOnlyPendingTimers(); });
  vi.useRealTimers();
});

describe("a held row and a second finger", () => {
  const hold = () => {
    const h = callbacks();
    beginTouchHold(event("pointerdown", 1), createTouchPressGuard(), h);
    return h;
  };

  it("its moving, lifting or being cancelled does nothing to the drag", () => {
    const h = hold();
    lift();
    send("pointermove", 2, 200, 400);
    send("pointerup", 2, 200, 400);
    send("pointercancel", 2);
    expect(h.onDrag).not.toHaveBeenCalled();
    expect(h.onRelease).not.toHaveBeenCalled();
    expect(h.onAbort).not.toHaveBeenCalled();
    expect(touchMoveStopped()).toBe(true); // no pinch or page scroll under the drag
    send("pointermove", 1, 10, 100);
    send("pointerup", 1, 10, 100);
    expect(h.onDrag).toHaveBeenCalledWith(10, 100);
    expect(h.onRelease).toHaveBeenCalledWith(10, 100, true);
  });

  it("its moving before the lift does not read as the first finger scrolling", () => {
    const h = hold();
    send("pointermove", 2, 200, 400);
    lift();
    expect(h.onLift).toHaveBeenCalled();
    expect(h.onAbort).not.toHaveBeenCalled();
  });

  it("holding another row does not start a second drag", () => {
    const first = hold();
    lift();
    const second = callbacks();
    expect(beginTouchHold(event("pointerdown", 2, 10, 200), createTouchPressGuard(), second)).toBe(true);
    lift();
    send("pointerup", 2, 10, 200);
    expect(second.onLift).not.toHaveBeenCalled();
    expect(first.onRelease).not.toHaveBeenCalled();
  });
});

describe("the window listeners go with the gesture", () => {
  it("pointercancel of the holding finger removes them", () => {
    const h = callbacks();
    beginTouchHold(event("pointerdown", 1), createTouchPressGuard(), h);
    lift();
    send("pointercancel", 1);
    send("pointerup", 1);
    expect(h.onAbort).toHaveBeenCalledTimes(1);
    expect(h.onRelease).not.toHaveBeenCalled();
    expect(touchMoveStopped()).toBe(false);
  });

  it("guard.cancel (the screen going away) removes them, once", () => {
    const h = callbacks();
    const guard = createTouchPressGuard();
    beginTouchHold(event("pointerdown", 1), guard, h);
    lift();
    guard.cancel();
    guard.cancel();
    send("pointermove", 1, 10, 100);
    send("pointerup", 1, 10, 100);
    expect(h.onAbort).toHaveBeenCalledTimes(1);
    expect(h.onDrag).not.toHaveBeenCalled();
    expect(h.onRelease).not.toHaveBeenCalled();
    expect(touchMoveStopped()).toBe(false);
  });

  it("a cancelled timeline drag (Esc) applies nothing when the finger lifts", () => {
    const onEnd = vi.fn();
    const onCancel = vi.fn();
    const run = trackPointerDrag(event("pointerdown", 1) as unknown as React.PointerEvent, { hold: true, onDrag: vi.fn(), onEnd, onCancel });
    lift();
    send("pointermove", 1, 10, 100);
    run?.cancel();
    send("pointerup", 1, 10, 100);
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onEnd).not.toHaveBeenCalled();
    expect(touchMoveStopped()).toBe(false);
  });
});
