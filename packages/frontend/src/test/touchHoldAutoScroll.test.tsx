import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "@testing-library/react";
import { createEdgeAutoScroll } from "../lib/touchHold";
import { trackPointerDrag } from "../lib/pointerDragSession";
/** lib/topBar.ts TOP_BAR_ATTR, written out: this file has to load on a build that has no such module (scripts/mistakesRed.mjs). */
const TOP_BAR_ATTR = "data-top-bar";

// Which layer a held row's edge drag scrolls, and where its edges are. jsdom has no layout: sizes are set by hand.

/** A box on screen; `overflow` + `scroll > client` make it a scroller. */
function box(el: HTMLElement, top: number, bottom: number, size: { scroll?: number; client?: number; overflow?: string } = {}) {
  el.getBoundingClientRect = () => ({ top, bottom, left: 0, right: 390, width: 390, height: bottom - top, x: 0, y: top, toJSON() {} }) as DOMRect;
  Object.defineProperty(el, "scrollHeight", { configurable: true, value: size.scroll ?? bottom - top });
  Object.defineProperty(el, "clientHeight", { configurable: true, value: size.client ?? bottom - top });
  if (size.overflow) el.style.overflowY = size.overflow;
}
function add(className: string, top: number, bottom: number, size?: Parameters<typeof box>[3]) {
  const el = document.createElement("div");
  el.className = className;
  box(el, top, bottom, size);
  document.body.appendChild(el);
  return el;
}

let frames: FrameRequestCallback[] = [];
const frame = () => { const run = frames; frames = []; run.forEach((cb) => cb(0)); };

/** A phone, scrolled halfway down a long list: the page's own box starts above the window and ends below it,
 *  the top bar covers 0–48 and the bottom bar 787–844. */
function phone() {
  const page = document.documentElement;
  box(page, -1500, 2500, { scroll: 4000, client: 844 });
  page.scrollTop = 1500;
  add("app-topbar", 0, 48).setAttribute(TOP_BAR_ATTR, "");
  add("mobile-bottom-nav", 787, 844);
  return page;
}

beforeEach(() => {
  frames = [];
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => frames.push(cb));
  vi.stubGlobal("cancelAnimationFrame", () => { frames = []; });
  vi.stubGlobal("innerHeight", 844);
});
afterEach(() => {
  vi.unstubAllGlobals();
  document.body.innerHTML = "";
  document.documentElement.scrollTop = 0;
  for (const key of ["getBoundingClientRect", "scrollHeight", "clientHeight"]) delete (document.documentElement as unknown as Record<string, unknown>)[key];
});

describe("edge auto-scroll of the note and tag lists on a phone (the page scrolls)", () => {
  function drag(y: number) {
    const onScrolled = vi.fn();
    const auto = createEdgeAutoScroll(() => true, onScrolled);
    auto.start(100, y);
    frame();
    return { auto, onScrolled };
  }

  it.each([
    ["just under the top bar", 60, -1],
    ["just above the bottom bar", 775, 1],
    ["in the middle", 420, 0],
  ])("a finger %s", (_name, y, direction) => {
    const page = phone();
    add("obsidian-page-list", -1380, 2420); // taller than the window, and does not scroll itself
    const { auto, onScrolled } = drag(y);
    expect(Math.sign(page.scrollTop - 1500)).toBe(direction);
    expect(onScrolled).toHaveBeenCalledTimes(direction === 0 ? 0 : 1);
    auto.stop();
    const at = page.scrollTop;
    frame();
    expect(page.scrollTop).toBe(at);
  });

  it("scrolls the page under a list that does not scroll itself, from halfway down", () => {
    const page = phone();
    const list = add("obsidian-page-list", -1380, 2420);
    drag(60).auto.stop();
    expect(page.scrollTop).toBeLessThan(1500);
    expect(list.scrollTop).toBe(0);
  });

  it("a list that scrolls itself (the wide sidebar) is still the one scrolled, at its own edges", () => {
    const page = phone();
    const list = add("obsidian-page-list", 100, 600, { scroll: 2000, client: 500, overflow: "auto" });
    list.scrollTop = 300;
    drag(110).auto.stop();
    expect(list.scrollTop).toBeLessThan(300);
    expect(page.scrollTop).toBe(1500);
  });
});

describe("the other users of the edge auto-scroll keep their own scroller", () => {
  it("a timeline drag with no scroller does not scroll the page", () => {
    const page = phone();
    add("obsidian-page-list", -1380, 2420);
    const onDrag = vi.fn();
    const down = { button: 0, isPrimary: true, pointerId: 1, pointerType: "mouse", clientX: 100, clientY: 400, currentTarget: document.body };
    trackPointerDrag(down as unknown as React.PointerEvent, { hold: false, scroller: () => null, onDrag, onEnd: vi.fn(), onCancel: vi.fn() });
    act(() => { window.dispatchEvent(new PointerEvent("pointermove", { pointerId: 1, clientX: 100, clientY: 60 })); });
    frame();
    expect(onDrag).toHaveBeenCalled();
    expect(page.scrollTop).toBe(1500);
    window.dispatchEvent(new PointerEvent("pointerup", { pointerId: 1 }));
  });

  it("a row of tabs scrolls sideways only", () => {
    const page = phone();
    const row = add("view-tabs-list", 100, 144);
    const auto = createEdgeAutoScroll(() => true, vi.fn(), { list: () => row, axis: "x" });
    auto.start(380, 60);
    frame();
    auto.stop();
    expect(row.scrollLeft).toBeGreaterThan(0);
    expect(page.scrollTop).toBe(1500);
  });
});

// The keyboard's bar (the formatting row on top of the on-screen keyboard) covers what is below its top: often half the
// window, so its top is where the edge is, for the page and for a scroller of its own alike.
describe("edge auto-scroll with the keyboard's bar over the foot of a 740 window", () => {
  beforeEach(() => { vi.stubGlobal("innerHeight", 740); });

  const bar = (top: number, bottom: number) => add("kb-bar", top, bottom).setAttribute("data-keyboard-bar", "");
  function scrolled(list: HTMLElement, y: number, findList?: () => HTMLElement) {
    const before = list.scrollTop;
    const auto = createEdgeAutoScroll(() => true, vi.fn(), findList && { list: findList });
    auto.start(100, y);
    frame();
    auto.stop();
    return Math.sign(list.scrollTop - before);
  }
  function thePage() {
    const page = document.documentElement;
    box(page, -1500, 2500, { scroll: 4000, client: 740 });
    page.scrollTop = 1500;
    return page;
  }
  function pane(top: number, bottom: number) {
    const el = add("pane", top, bottom, { scroll: 2000, client: bottom - top, overflow: "auto" });
    el.scrollTop = 300;
    return el;
  }

  it.each([["just above the bar", 360, 1], ["well above it", 200, 0]])("the page, a finger %s", (_name, y, direction) => {
    const page = thePage();
    bar(376, 420);
    expect(scrolled(page, y, () => page)).toBe(direction);
  });

  it("a scroller that runs under the bar ends at the bar's top", () => {
    bar(376, 420);
    const el = pane(100, 740);
    expect(scrolled(el, 360, () => el)).toBe(1);
  });

  it("a scroller that ends above the bar keeps its own foot", () => {
    bar(376, 420);
    const el = pane(100, 300);
    expect(scrolled(el, 200, () => el)).toBe(0);
    expect(scrolled(el, 270, () => el)).toBe(1);
  });

  it.each([["no bar", () => {}], ["a bar that is not drawn", () => bar(0, 0)]])("with %s the window's foot is the edge", (_name, put) => {
    put();
    const el = pane(100, 740);
    expect(scrolled(el, 360, () => el)).toBe(0);
    expect(scrolled(el, 710, () => el)).toBe(1);
  });
});
