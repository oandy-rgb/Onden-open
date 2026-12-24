// usePopover watches the size of the surface that is on screen: after the surface is remounted (a modal opening or closing moves it to another host),
// it is the new element that is observed, so content that grows later is placed again.
import { render } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { usePopover } from "../components/ui/usePopover";

const observed: Element[] = [];
vi.mock("../lib/observeSize", () => ({ observeSize: (target: Element) => { observed.push(target); return () => {}; } }));

function Surface({ place }: { place: number }) {
  const pop = usePopover({ open: true, onClose: () => {}, at: { x: 0, y: 0 } });
  return <div key={place} ref={pop.popup} data-place={place} />;
}

describe("usePopover", () => {
  it("observes the remounted surface", () => {
    const view = render(<Surface place={1} />);
    view.rerender(<Surface place={2} />);
    expect(observed.at(-1)).toBe(view.container.querySelector("[data-place='2']"));
  });
});
