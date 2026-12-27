// @vitest-environment jsdom
// A slow scroll is moving but not fast (components/pdf/viewMotion.ts).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { watchViewMotion } from "../components/pdf/viewMotion";

const view = document.createElement("div");
Object.defineProperty(view, "clientHeight", { value: 800 });
document.body.append(view);

/** A scroll event of the view at `at` ms with the view at `top`. */
function scroll(at: number, top: number) {
  view.scrollTop = top;
  const event = new Event("scroll");
  Object.defineProperty(event, "timeStamp", { value: at });
  view.dispatchEvent(event);
}

beforeEach(() => { vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] }); view.scrollTop = 0; });
afterEach(() => { vi.useRealTimers(); });

describe("the view's motion", () => {
  it("is fast until measured, slow under a view height a second, and fast again above it", () => {
    const motion = watchViewMotion();
    const told: boolean[] = [];
    motion.subscribe(() => told.push(motion.fast()));
    let at = 0, top = 0;
    const step = (px: number) => { at += 20; top += px; scroll(at, top); };
    step(0);
    expect(motion.fast()).toBe(true);
    for (let i = 0; i < 10; i++) step(8); // half a view a second
    expect(motion.moving()).toBe(true);
    expect(motion.fast()).toBe(false);
    for (let i = 0; i < 12; i++) step(40); // two and a half
    expect(motion.fast()).toBe(true);
    expect(told).toEqual([true, false, true]);
    vi.advanceTimersByTime(200);
    expect(motion.moving()).toBe(false);
    expect(motion.fast()).toBe(false);
    motion.stop();
  });

  it("a finger or a wheel with no scroll to measure is fast", () => {
    const motion = watchViewMotion();
    view.dispatchEvent(new Event("touchmove"));
    expect(motion.fast()).toBe(true);
    motion.stop();
  });
});
