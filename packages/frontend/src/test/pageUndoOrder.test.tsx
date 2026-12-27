// @vitest-environment jsdom
// Undo and redo on a handwriting page walk strokes, text boxes and pictures (placed stickers among them) in the order they were
// done (lib/editOrder), whatever was pressed in between.
import "./helpers/offlineNetwork";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { Sticker } from "@onden/contract";
import InkNodeView from "../components/InkNodeView";
import { InkNotebook, placeableSticker, type PlaceableSticker } from "../lib/ink";
import { PageImagesController } from "../lib/pageImages/controller";
import { scrollNear, stubPagesNearScreen } from "./helpers/nearScreen";

const content = { v: 1, box: { w: 200, h: 100 }, ink: { strokes: [{ id: "s1", points: [[0, 0], [200, 100]], color: "#15130d", size: 4, toolId: "pen" }], shapes: [] }, texts: [], images: [] };
const sticker = { id: "k", name: "貓", set_name: "", content } as unknown as Sticker;
// The panel has its own tests: here it is one button that places a sticker.
vi.mock("../components/stickers", () => ({
  SaveStickerButton: () => null,
  StickerPanelButton: ({ onPlace }: { onPlace: (build: () => null, at: undefined, s: PlaceableSticker) => unknown }) => <button type="button" onClick={() => void onPlace(() => null, undefined, placeableSticker(sticker))}>place sticker</button>,
}));

beforeEach(() => {
  localStorage.clear();
  stubPagesNearScreen();
  vi.stubGlobal("requestAnimationFrame", () => 1);
  vi.stubGlobal("cancelAnimationFrame", () => {});
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(function (this: HTMLElement) { return this.classList.contains("pagebook-scroll") ? 624 : 0; });
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(() => ({ top: 0, bottom: 800, left: 0, right: 600, width: 600, height: 800, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect);
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (this: HTMLCanvasElement) {
    return (this.classList.contains("page-ink-canvas") ? null : {}) as unknown as CanvasRenderingContext2D;
  });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

let clock = 0;
function draw() {
  const surface = document.querySelector('[data-page-key="page"] .page-ink-surface') as HTMLElement;
  Object.assign(surface, { setPointerCapture: () => {}, releasePointerCapture: () => {} });
  clock += 2000;
  act(() => {
    [["pointerdown", 20], ["pointermove", 60], ["pointerup", 90]].forEach(([type, at], i) => {
      const e = new Event(type as string, { bubbles: true, cancelable: true });
      Object.assign(e, { pointerId: 1, pointerType: "pen", button: 0, clientX: at, clientY: at, pressure: 0.5, getCoalescedEvents: () => [] });
      Object.defineProperty(e, "timeStamp", { value: clock + 20 * i });
      surface.dispatchEvent(e);
    });
  });
}

async function open() {
  const book = new InkNotebook();
  render(<InkNodeView notebook={book} pageImages={{ nodeId: "n1", initial: null }} />);
  await act(async () => {});
  const shown = () => [book.session.engineOf("page")!.serialize().strokes.length, document.querySelectorAll('[data-page-key="page"] .page-image-art[data-page-image], [data-page-key="page"] [data-page-image]').length ? 1 : 0] as const;
  return { book, shown };
}
const undo = () => screen.getByRole("button", { name: /^Undo/ }) as HTMLButtonElement;
const redo = () => screen.getByRole("button", { name: /^Redo/ }) as HTMLButtonElement;
const press = (button: HTMLButtonElement) => { expect(button.disabled).toBe(false); act(() => { fireEvent.click(button); }); };
const place = async () => { await act(async () => { fireEvent.click(screen.getByRole("button", { name: "place sticker" })); }); };

describe("undo and redo on a handwriting page", () => {
  it("a sticker, then a stroke: both come back off and on, newest first", async () => {
    const { shown } = await open();
    await place();
    draw();
    expect(shown()).toEqual([1, 1]);
    press(undo());
    expect(shown()).toEqual([0, 1]);
    press(undo());
    expect(shown()).toEqual([0, 0]);
    expect(undo().disabled).toBe(true);
    press(redo());
    expect(shown()).toEqual([0, 1]);
    press(redo());
    expect(shown()).toEqual([1, 1]);
    expect(redo().disabled).toBe(true);
  });

  it("a press elsewhere (closing the panel) changes neither undo nor redo", async () => {
    const { shown } = await open();
    await place();
    fireEvent.pointerDown(document.querySelector(".ink-note")!);
    press(undo());
    expect(shown()).toEqual([0, 0]);
    fireEvent.pointerDown(document.querySelector(".ink-note")!);
    press(redo());
    expect(shown()).toEqual([0, 1]);
  });

  it("a stroke before and after: one order for all; a new edit drops what was undone", async () => {
    const { shown } = await open();
    draw();
    await place();
    draw();
    press(undo());
    press(undo());
    expect(shown()).toEqual([1, 0]);
    draw();
    expect(redo().disabled).toBe(true);
    press(undo());
    press(undo());
    expect(shown()).toEqual([0, 0]);
    expect(undo().disabled).toBe(true);
  });

  // The page's engine is torn down while it is far from the screen; its history stays with the notebook.
  const away = () => { const box = document.querySelector('[data-page-key="page"]')!; act(() => { scrollNear(box, false); }); return box; };
  const back = (box: Element) => act(() => { scrollNear(box, true); });
  const strokes = (book: InkNotebook) => book.session.engineOf("page")?.serialize().strokes.length ?? book.snapshot().pages.page!.doc.strokes.length;

  it("a page scrolled away and back: the newest step still comes off first, and comes back", async () => {
    const { book, shown } = await open();
    draw();
    await place();
    draw();
    const box = away();
    expect(book.session.engineOf("page")).toBeUndefined();
    back(box);
    press(undo());
    expect(shown()).toEqual([1, 1]);
    press(undo());
    expect(shown()).toEqual([1, 0]);
    press(undo());
    expect(shown()).toEqual([0, 0]);
    press(redo());
    press(redo());
    press(redo());
    expect(shown()).toEqual([2, 1]);
  });

  it("undo and redo while the page is away change what the notebook holds", async () => {
    const { book } = await open();
    draw();
    draw();
    const box = away();
    press(undo());
    expect(strokes(book)).toBe(1);
    press(redo());
    expect(strokes(book)).toBe(2);
    press(undo());
    back(box);
    expect(strokes(book)).toBe(1);
    press(undo());
    expect(strokes(book)).toBe(0);
  });

  it("a drawing that changed while away gives its history up, with everything older", async () => {
    const { book } = await open();
    await place();
    draw();
    const box = away();
    act(() => { book.edit((pages) => ({ ...pages, pages: { ...pages.pages, page: { ...pages.pages.page!, doc: { ...pages.pages.page!.doc, strokes: [] } } } })); });
    back(box);
    expect(undo().disabled).toBe(true);
  });

  it("a drag called off leaves what was undone able to come back", async () => {
    const { book, shown } = await open();
    await place();
    draw();
    press(undo());
    const layer = book.imageLayer.current!;
    const controller = new PageImagesController({ initial: null, save: () => {}, layer: book.imageLayer });
    const id = layer.doc.pages.page!.images[0]!.id;
    act(() => { controller.preview("page", id, { x: 5 }); controller.cancelPreview(); });
    press(redo());
    expect(shown()).toEqual([1, 1]);
  });
});
