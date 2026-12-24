// @vitest-environment jsdom
// A control lying on a handwriting page belongs to whoever touches it, the pen included. The page's touch layer
// cancels the pen's touches so that a stroke never scrolls; a cancelled touchstart also means the browser never
// sends the click, so on a control it must leave the touch alone. jsdom makes no click out of a touch, so this
// checks what decides it: whether the pen's touchstart was cancelled (the real clicks: e2e/browser-app/penControls.mjs).

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { encodePageImages } from "@onden/markdown/page-images";
import { encodePageText } from "@onden/markdown/page-text";
import InkNodeView from "../components/InkNodeView";
import { InkEngine } from "../lib/ink";
import { stubPagesNearScreen } from "./helpers/nearScreen";

vi.mock("../lib/data/pageImagesWriter", () => ({ savePageImages: vi.fn() }));
vi.mock("../lib/data/pageTextWriter", () => ({ savePageText: vi.fn() }));
vi.mock("../lib/ink/store", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../lib/ink/store")>()),
  loadInkPage: vi.fn(async () => null),
}));

// 1 page unit = 0.5 css px: the page is 500 × 700 at the origin.
const rect = { left: 0, top: 0, width: 500, height: 700, right: 500, bottom: 700, x: 0, y: 0, toJSON: () => ({}) } as DOMRect;

beforeEach(() => {
  stubPagesNearScreen();
  vi.stubGlobal("requestAnimationFrame", () => 1);
  vi.stubGlobal("cancelAnimationFrame", () => {});
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(rect);
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const pointer = (el: Element, type: string, x: number, y: number, pointerType = "pen") =>
  fireEvent(el, Object.assign(new Event(type, { bubbles: true, cancelable: true }), { clientX: x, clientY: y, pointerId: 1, pointerType, button: 0, buttons: 1, isPrimary: true }));

/** What a browser sends when a contact lands on `el`; true when the page cancelled it (no click, no scroll). */
function touchCancelled(el: Element, touchType: "stylus" | "direct"): boolean {
  if (touchType === "stylus") pointer(el, "pointerdown", 10, 10);
  const touch = { identifier: 1, clientX: 10, clientY: 10, target: el, ...(touchType === "stylus" ? { touchType } : {}) };
  const e = Object.assign(new Event("touchstart", { bubbles: true, cancelable: true }), { touches: [touch], changedTouches: [touch] });
  el.dispatchEvent(e);
  const end = Object.assign(new Event("touchend", { bubbles: true }), { touches: [], changedTouches: [touch] });
  el.dispatchEvent(end);
  if (touchType === "stylus") pointer(el, "pointerup", 10, 10);
  return e.defaultPrevented;
}

const one = (selector: string) => {
  const found = document.querySelector(selector);
  expect(found, selector).not.toBeNull();
  return found!;
};
const all = (selector: string) => {
  const found = [...document.querySelectorAll(selector)];
  expect(found.length, selector).toBeGreaterThan(0);
  return found;
};
const tool = (id: string) => fireEvent.click(one(`[data-ink-tool="${id}"]`));
const dragFrame = () => {
  const capture = one(".ink-region-layer--active [data-ink-region-capture]");
  pointer(capture, "pointerdown", 20, 20, "mouse");
  pointer(capture, "pointermove", 300, 300, "mouse");
  pointer(capture, "pointerup", 300, 300, "mouse");
};

const PICTURE = { id: "i1", x: 100, y: 300, w: 300, h: 200, src: "/api/media/0123456789abcdef0123456789abcdef.png", alt: "example", updated_at: "2026-01-01T00:00:00Z" };
const BOX = { id: "t1", x: 100, y: 100, w: 300, text: "example", size: 24, color: "#15130d", align: "left" as const, updated_at: "2026-01-01T00:00:00Z" };
const renderPage = () => render(<InkNodeView
  nodeId="note-1"
  quoteAs={{ title: "Example", nodes: [] }}
  pageImages={{ nodeId: "note-1", initial: encodePageImages({ pages: { page: { images: [PICTURE] } } } as never) }}
  pageText={{ nodeId: "note-1", initial: encodePageText({ pages: { page: { boxes: [BOX] } } } as never) }}
/>);

describe("a pen on a control lying on the page", () => {
  it("is left to the browser under the selection frame and under the quote frame", () => {
    renderPage();
    for (const name of ["select", "quote"]) {
      tool(name);
      dragFrame();
      for (const button of all(".ink-region-layer--active .ink-region-bar button")) {
        expect(touchCancelled(button, "stylus"), `${name}: ${button.textContent}`).toBe(false);
      }
    }
  });

  it("is left to the browser on a picture's delete button, the text box bar, its typing area and 「Add page」", () => {
    renderPage();
    tool("hand");
    fireEvent.focus(one("[data-page-image-box]"));
    expect(touchCancelled(one(".page-image-delete"), "stylus")).toBe(false);
    tool("text");
    const box = one("[data-page-text-box]");
    fireEvent.doubleClick(box);
    expect(touchCancelled(one(".page-text-input"), "stylus")).toBe(false);
    for (const button of all(".page-text-bar button")) expect(touchCancelled(button, "stylus"), button.getAttribute("aria-label")!).toBe(false);
    expect(touchCancelled(one(".pagebook-add"), "stylus")).toBe(false);
  });

  it("everywhere else the pen still draws: the paper, the frame and the drag corners are kept from scrolling", () => {
    renderPage();
    expect(touchCancelled(one(".page-ink-surface"), "stylus")).toBe(true);
    tool("select");
    dragFrame();
    expect(touchCancelled(one(".ink-region-layer--active .ink-region-frame"), "stylus")).toBe(true);
    expect(touchCancelled(one(".ink-region-layer--active [data-ink-region-handle=se]"), "stylus")).toBe(true);
  });

  it("a finger on a control right after the pen wrote is not taken for a palm; on the paper it still is", () => {
    renderPage();
    tool("select");
    dragFrame();
    pointer(one(".page-ink-surface"), "pointerdown", 10, 10);
    pointer(one(".page-ink-surface"), "pointerup", 10, 10);
    expect(touchCancelled(one(".ink-region-layer--active .ink-region-bar button"), "direct")).toBe(false);
    expect(touchCancelled(one(".page-ink-surface"), "direct")).toBe(true);
  });
});

describe("the engine and a control inside its element", () => {
  it("takes no press from it: nothing cancelled, nothing captured", () => {
    const host = document.createElement("div");
    const button = document.createElement("button");
    const paper = document.createElement("canvas");
    host.append(paper, button);
    document.body.appendChild(host);
    const engine = new InkEngine({ committedCanvas: document.createElement("canvas"), wetCanvas: paper, penDraws: true });
    const dispose = engine.addPointerHandlers(host);
    const down = (el: Element) => {
      const e = Object.assign(new Event("pointerdown", { bubbles: true, cancelable: true }), { clientX: 10, clientY: 10, pointerId: 3, pointerType: "pen", button: 0, buttons: 1, pressure: 0.5 });
      el.dispatchEvent(e);
      el.dispatchEvent(Object.assign(new Event("pointerup", { bubbles: true }), { pointerId: 3, pointerType: "pen", clientX: 10, clientY: 10, button: 0 }));
      return e.defaultPrevented;
    };
    expect(down(button)).toBe(false);
    expect(down(paper)).toBe(true);
    dispose();
    engine.destroy();
    host.remove();
  });
});
