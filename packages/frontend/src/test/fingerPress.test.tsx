// @vitest-environment jsdom
// A finger on a page layer while "fingers only scroll" (lib/ink/fingerPress): a still tap always reacts, a press that
// moves is the browser's scroll, a press held for HOLD_MS then dragged picks text (劃線) or draws a frame (引用).

import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, act } from "@testing-library/react";
import type { InkRegion } from "@onden/markdown/ink";
import { createFingerPress } from "../lib/ink/fingerPress";
import { HOLD_MS, HOLD_SLOP } from "../lib/touchHold";
import "./helpers/offlineNetwork";
import { InkRegionLayer } from "../components/page";
import PdfMarkLayer from "../components/pdf/PdfMarkLayer";
import type { LoadedPdf } from "../components/pdf/usePdfDocument";

afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); });

describe("createFingerPress", () => {
  const down = (h: ReturnType<typeof createFingerPress>, id = 1) => h.down({ pointerId: id, clientX: 10, clientY: 10, currentTarget: null });
  function touchMove() {
    const ev = new Event("touchmove", { cancelable: true, bubbles: true });
    window.dispatchEvent(ev);
    return ev.defaultPrevented;
  }
  beforeEach(() => { vi.useFakeTimers(); });

  it("a still press that lets go is a tap", () => {
    const onTap = vi.fn(); const onHold = vi.fn();
    const f = createFingerPress({ onTap, onHold });
    down(f); vi.advanceTimersByTime(HOLD_MS - 1); f.up({ pointerId: 1, clientX: 10, clientY: 10 });
    expect(onTap).toHaveBeenCalledOnce(); expect(onHold).not.toHaveBeenCalled();
  });
  it("held still for HOLD_MS takes the finger and stops the page scroll; before that nothing is stopped", () => {
    const onTap = vi.fn(); const onHold = vi.fn();
    const f = createFingerPress({ onTap, onHold });
    down(f);
    expect(touchMove()).toBe(false);
    vi.advanceTimersByTime(HOLD_MS);
    expect(onHold).toHaveBeenCalledOnce();
    expect(touchMove()).toBe(true);
    f.up({ pointerId: 1, clientX: 40, clientY: 40 });
    expect(onTap).not.toHaveBeenCalled();
    expect(touchMove()).toBe(false);
  });
  it("moving past HOLD_SLOP before the hold is a scroll: no hold, no tap, nothing stopped", () => {
    const onTap = vi.fn(); const onHold = vi.fn();
    const f = createFingerPress({ onTap, onHold });
    down(f); f.move({ pointerId: 1, clientX: 10 + HOLD_SLOP, clientY: 10 });
    vi.advanceTimersByTime(HOLD_MS * 2);
    expect(touchMove()).toBe(false);
    f.up({ pointerId: 1, clientX: 10 + HOLD_SLOP, clientY: 10 });
    expect(onHold).not.toHaveBeenCalled(); expect(onTap).not.toHaveBeenCalled();
  });
  it("a resting fingertip that jitters inside HOLD_SLOP still holds", () => {
    const onHold = vi.fn();
    const f = createFingerPress({ onTap: vi.fn(), onHold });
    down(f); f.move({ pointerId: 1, clientX: 10 + HOLD_SLOP - 1, clientY: 10 });
    vi.advanceTimersByTime(HOLD_MS);
    expect(onHold).toHaveBeenCalledOnce();
    f.cancel();
  });
  it("cancel (a second finger, or the browser) drops the press, even a held one", () => {
    const onHold = vi.fn();
    const f = createFingerPress({ onTap: vi.fn(), onHold });
    down(f); f.cancel(); vi.advanceTimersByTime(HOLD_MS * 2);
    expect(onHold).not.toHaveBeenCalled();
    down(f); vi.advanceTimersByTime(HOLD_MS); f.cancel();
    expect(touchMove()).toBe(false);
  });
});

// ---- 引用 over a handwriting page ----
const PAGE = { width: 1000, height: 1400 };
const rect = { left: 0, top: 0, width: 500, height: 700, right: 500, bottom: 700, x: 0, y: 0, toJSON: () => ({}) } as DOMRect;
function RegionHost({ stylusOnly, initial = null }: { stylusOnly: boolean; initial?: InkRegion | null }) {
  const [region, setRegion] = useState<InkRegion | null>(initial);
  return <InkRegionLayer pageKey="p" pageSize={PAGE} active stylusOnly={stylusOnly} region={region} onRegionChange={setRegion} onCopy={() => {}} notice={null} marked={null} />;
}
const ptr = (el: Element, type: string, x: number, y: number, id = 1) =>
  fireEvent(el, Object.assign(new Event(type, { bubbles: true, cancelable: true }), { clientX: x, clientY: y, pointerId: id, pointerType: "touch", button: 0, isPrimary: true }));
const frameOf = (c: HTMLElement) => c.querySelector<HTMLElement>(".ink-region-frame");

describe("引用 with a finger", () => {
  beforeEach(() => { vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(rect); });
  const start = (stylusOnly: boolean, initial: InkRegion | null = null) => {
    const { container } = render(<RegionHost stylusOnly={stylusOnly} initial={initial} />);
    vi.useFakeTimers();
    return { container, capture: container.querySelector("[data-ink-region-capture]")! };
  };
  const old = { page: "p", x: 600, y: 600, w: 200, h: 200 } as InkRegion;

  it.each([true, false])("a still finger tap puts the old frame away (only scroll: %s)", (stylusOnly) => {
    const { container, capture } = start(stylusOnly, old);
    ptr(capture, "pointerdown", 20, 20); ptr(capture, "pointerup", 20, 20);
    expect(frameOf(container)).toBeNull();
  });
  it("held HOLD_MS, then dragged: draws a frame and shows its bar", () => {
    const { container, capture } = start(true);
    ptr(capture, "pointerdown", 50, 100);
    act(() => { vi.advanceTimersByTime(HOLD_MS); });
    ptr(capture, "pointermove", 250, 200); ptr(capture, "pointerup", 250, 200);
    expect(frameOf(container)).not.toBeNull();
    expect(screen.getByRole("toolbar")).toBeTruthy();
  });
  it("moving past HOLD_SLOP while holding is a scroll: no frame, and the page scroll is not stopped", () => {
    const { container, capture } = start(true);
    ptr(capture, "pointerdown", 50, 100); ptr(capture, "pointermove", 50 + HOLD_SLOP, 100);
    act(() => { vi.advanceTimersByTime(HOLD_MS * 2); });
    const ev = new Event("touchmove", { cancelable: true }); window.dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(false);
    ptr(capture, "pointermove", 250, 200); ptr(capture, "pointerup", 250, 200);
    expect(frameOf(container)).toBeNull();
  });
  it("a second finger during the hold drops it (a pinch)", () => {
    const { container, capture } = start(true);
    ptr(capture, "pointerdown", 50, 100, 1); ptr(capture, "pointerdown", 300, 300, 2);
    act(() => { vi.advanceTimersByTime(HOLD_MS * 2); });
    ptr(capture, "pointermove", 250, 200, 1); ptr(capture, "pointerup", 250, 200, 1);
    expect(frameOf(container)).toBeNull();
  });
  it("when fingers draw, a direct drag frames at once (no hold)", () => {
    const { container, capture } = start(false);
    ptr(capture, "pointerdown", 50, 100); ptr(capture, "pointermove", 250, 200); ptr(capture, "pointerup", 250, 200);
    expect(frameOf(container)).not.toBeNull();
  });
});

// ---- 劃線 over a PDF page ----
const TEXT_SIZE = { width: 1000, height: 1400 };
const LINE = "Before it. The chosen words here.";
const fakePdf = (text: string) => ({
  doc: {
    getPage: async () => ({
      getViewport: () => ({ width: 500, height: 700, convertToViewportPoint: (x: number, y: number) => [x, 700 - y] }),
      getTextContent: async () => ({ items: [{ str: text, transform: [10, 0, 0, 10, 50, 650], width: text.length * 6, hasEOL: true }] }),
    }),
  },
}) as unknown as LoadedPdf;
const pdfAt = (n: number) => ({ x: (50 + 6 * n) * 2, y: 98 });
const touch = (el: Element, type: "pointerDown" | "pointerMove" | "pointerUp", p: { x: number; y: number }, id = 2) =>
  fireEvent[type](el, { pointerId: id, pointerType: "touch", button: 0, clientX: p.x, clientY: p.y });

describe("劃線 with a finger", () => {
  async function setup(stylusOnly: boolean) {
    const { container } = render(<PdfMarkLayer pdf={fakePdf(LINE)} pageNumber={1} pageSize={TEXT_SIZE} near active stylusOnly={stylusOnly}
      marks={[{ key: "a", quote: { exact: "chosen words" }, remove: () => {} }]} onHighlight={() => {}} />);
    vi.spyOn(container.querySelector(".pdf-mark-layer")!, "getBoundingClientRect").mockReturnValue({ left: 0, top: 0, width: 1000, height: 1400, right: 1000, bottom: 1400, x: 0, y: 0, toJSON: () => ({}) } as DOMRect);
    await waitFor(() => expect(container.querySelectorAll("[data-pdf-mark]")).toHaveLength(1));
    await new Promise((r) => setTimeout(r, 10));
    const capture = container.querySelector("[data-pdf-mark-capture]")!;
    vi.useFakeTimers();
    return capture;
  }
  it.each([true, false])("a still finger tap on a mark opens its menu (only scroll: %s)", async (stylusOnly) => {
    const capture = await setup(stylusOnly);
    touch(capture, "pointerDown", pdfAt(18)); touch(capture, "pointerUp", pdfAt(18));
    expect(screen.getByRole("button", { name: "Remove" })).toBeTruthy();
  });
  it("held HOLD_MS, then dragged: picks the text and offers Mark", async () => {
    const capture = await setup(true);
    touch(capture, "pointerDown", pdfAt(11));
    act(() => { vi.advanceTimersByTime(HOLD_MS); });
    touch(capture, "pointerMove", pdfAt(20)); touch(capture, "pointerUp", pdfAt(20));
    expect(screen.getByRole("button", { name: "Mark" })).toBeTruthy();
  });
  it("moving past HOLD_SLOP while holding picks nothing", async () => {
    const capture = await setup(true);
    touch(capture, "pointerDown", pdfAt(11)); touch(capture, "pointerMove", { x: pdfAt(11).x + HOLD_SLOP, y: 98 });
    act(() => { vi.advanceTimersByTime(HOLD_MS * 2); });
    touch(capture, "pointerMove", pdfAt(20)); touch(capture, "pointerUp", pdfAt(20));
    expect(screen.queryByRole("button", { name: "Mark" })).toBeNull();
  });
  it("a second finger during the hold picks nothing", async () => {
    const capture = await setup(true);
    touch(capture, "pointerDown", pdfAt(11), 1); touch(capture, "pointerDown", { x: 900, y: 900 }, 2);
    act(() => { vi.advanceTimersByTime(HOLD_MS * 2); });
    touch(capture, "pointerMove", pdfAt(20), 1); touch(capture, "pointerUp", pdfAt(20), 1);
    expect(screen.queryByRole("button", { name: "Mark" })).toBeNull();
  });
  it("when fingers draw, a direct drag picks at once", async () => {
    const capture = await setup(false);
    touch(capture, "pointerDown", pdfAt(11)); touch(capture, "pointerMove", pdfAt(20)); touch(capture, "pointerUp", pdfAt(20));
    expect(screen.getByRole("button", { name: "Mark" })).toBeTruthy();
  });
});
