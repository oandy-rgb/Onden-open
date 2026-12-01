import { afterEach, describe, expect, it, vi } from "vitest";
import { act, render, screen } from "@testing-library/react";
import { paneSizeOf } from "../lib/paneSize";
import { usePaneSize } from "../hooks/usePaneSize";
import { BREAKPOINT_PX } from "../lib/mediaQuery";

describe("paneSizeOf: the class a pane's own width gives", () => {
  // 900 is the app's one breakpoint: `@media (max-width: 900px)` was the phone layout, so 900 is still "narrow" and
  // 901 is the first "wide". 600 is the phone sheets' width (lib/mediaQuery.ts), a window question, not a pane class.
  it.each([
    [599, "narrow"], [600, "narrow"], [601, "narrow"],
    [900, "narrow"], [901, "wide"], [1280, "wide"],
  ] as const)("a %ipx pane on a computer is %s", (width, size) => {
    expect(paneSizeOf(width, false)).toBe(size);
  });

  it("uses the same 900 as the stylesheet's @container pane (max-width: 900px)", () => {
    expect(BREAKPOINT_PX.mobile).toBe(900);
    expect(paneSizeOf(BREAKPOINT_PX.mobile, false)).toBe("narrow");
    expect(paneSizeOf(BREAKPOINT_PX.mobile + 1, false)).toBe("wide");
  });

  it("is `phone` whenever the window is in its phone layout, whatever the width", () => {
    for (const width of [0, 320, 599, 900, 901, 1280]) expect(paneSizeOf(width, true)).toBe("phone");
  });

  it("treats a width that is not known yet as wide (the first paint's layout), never as narrow", () => {
    for (const width of [0, -1, NaN]) expect(paneSizeOf(width, false)).toBe("wide");
  });
});

// A ResizeObserver the test drives: the real one reports on layout, which jsdom does not have.
let observers: { callback: ResizeObserverCallback; target: Element | null }[] = [];
function stubResizeObserver() {
  observers = [];
  vi.stubGlobal("ResizeObserver", class {
    private record: { callback: ResizeObserverCallback; target: Element | null };
    constructor(callback: ResizeObserverCallback) { this.record = { callback, target: null }; observers.push(this.record); }
    observe(target: Element) { this.record.target = target; }
    unobserve() {}
    disconnect() { this.record.target = null; }
  });
}
const report = (width: number) => act(() => {
  for (const o of observers) if (o.target) o.callback([{ contentRect: { width } } as ResizeObserverEntry], {} as ResizeObserver);
});

function Pane({ phoneShell }: { phoneShell: boolean }) {
  const pane = usePaneSize(phoneShell);
  return <section ref={pane.ref} data-testid="pane" data-pane-size={pane.size} />;
}

describe("usePaneSize: the class follows the pane's own box", () => {
  afterEach(() => { vi.unstubAllGlobals(); });

  it("changes class at the 900 boundary as the pane is resized, and ends up where the width says", () => {
    stubResizeObserver();
    render(<Pane phoneShell={false} />);
    const size = () => screen.getByTestId("pane").getAttribute("data-pane-size");
    expect(size()).toBe("wide"); // nothing measured yet
    report(450); expect(size()).toBe("narrow");
    report(901); expect(size()).toBe("wide");
    report(900); expect(size()).toBe("narrow");
    report(2000); expect(size()).toBe("wide");
  });

  it("stays `phone` in the phone layout however wide the box reports", () => {
    stubResizeObserver();
    render(<Pane phoneShell />);
    report(1200);
    expect(screen.getByTestId("pane").getAttribute("data-pane-size")).toBe("phone");
  });

  it("stops observing when the pane goes away", () => {
    stubResizeObserver();
    const { unmount } = render(<Pane phoneShell={false} />);
    expect(observers.some((o) => o.target)).toBe(true);
    unmount();
    expect(observers.every((o) => o.target === null)).toBe(true);
  });

  it("without a ResizeObserver (jsdom) falls back to the window's answer alone", () => {
    render(<Pane phoneShell={false} />);
    expect(screen.getByTestId("pane").getAttribute("data-pane-size")).toBe("wide");
  });
});
