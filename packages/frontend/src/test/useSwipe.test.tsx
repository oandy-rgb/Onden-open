// The calendar's swipe: a quick flick pages; what else a finger does there does not (hooks/useSwipe).
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { useSwipe } from "../hooks/useSwipe";

function Surface({ onSwipe }: { onSwipe: (direction: -1 | 1) => void }) {
  return (
    <div {...useSwipe(onSwipe)}>
      <p>grid</p>
      <dialog open><p>sheet</p></dialog>
    </div>
  );
}

/** One finger from x to x+dx (and y+dy), still for `held` ms before it moves. */
function drag(target: Element, x: number, dx: number, { dy = 0, held = 0 } = {}) {
  const at = (cx: number, cy: number) => [{ clientX: cx, clientY: cy }];
  const clock = vi.spyOn(Event.prototype, "timeStamp", "get");
  clock.mockReturnValue(1000);
  fireEvent.touchStart(target, { touches: at(x, 300) });
  clock.mockReturnValue(1000 + held + 50);
  fireEvent.touchMove(target, { touches: at(x + dx, 300 + dy) });
  fireEvent.touchEnd(target, { changedTouches: at(x + dx, 300 + dy) });
  clock.mockRestore();
}

describe("useSwipe", () => {
  const surfaceOf393 = () => vi.spyOn(HTMLDivElement.prototype, "getBoundingClientRect").mockReturnValue({ left: 0, right: 393 } as DOMRect);

  it("a flick to the left is the next one, to the right the previous one", () => {
    surfaceOf393();
    const onSwipe = vi.fn();
    render(<Surface onSwipe={onSwipe} />);
    drag(screen.getByText("grid"), 300, -150);
    drag(screen.getByText("grid"), 200, 150);
    expect(onSwipe.mock.calls).toEqual([[1], [-1]]);
  });

  it("leaves alone the screen's edges, a scroll, a held finger and a sheet", () => {
    const onSwipe = vi.fn();
    render(<Surface onSwipe={onSwipe} />);
    const grid = screen.getByText("grid");
    surfaceOf393();
    drag(grid, 10, 150);
    drag(grid, 383, -150);
    drag(grid, 300, -100, { dy: 90 });
    drag(grid, 300, -150, { held: 500 });
    drag(screen.getByText("sheet"), 300, -150);
    expect(onSwipe).not.toHaveBeenCalled();
  });
});
