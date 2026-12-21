// The 「劃線」 layer over a PDF page of a note (components/pdf/PdfMarkLayer): the page's highlights drawn where their passage
// is on the page's text, nothing where it cannot be found; with the tool on, a drag picks a passage and offers 「劃線」, a tap
// on a mark offers 「→ 卡片」 and 「移除」. And the toolbar: the tool is there for a member who may change the note, not for a
// read-only one.
import "./helpers/offlineNetwork";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import PdfMarkLayer from "../components/pdf/PdfMarkLayer";
import { MARK_TOOL } from "../components/pdf";
import type { LoadedPdf } from "../components/pdf";
import { stubPagesNearScreen } from "./helpers/nearScreen";
import { bindAccountStorage } from "../lib/accountStorage";

beforeAll(() => { bindAccountStorage("u", ""); });

// A 500 × 700 point page drawn 1000 units wide (2 units per point): one line, "Before it. The chosen words here.", 6 points per character.
const LINE = "Before it. The chosen words here.";
const fakePdf = (text: string | null) => ({
  doc: {
    getPage: async () => ({
      getViewport: () => ({ width: 500, height: 700, convertToViewportPoint: (x: number, y: number) => [x, 700 - y] }),
      getTextContent: async () => ({ items: text === null ? [] : [{ str: text, transform: [10, 0, 0, 10, 50, 650], width: text.length * 6, hasEOL: true }] }),
    }),
  },
}) as unknown as LoadedPdf;
const SIZE = { width: 1000, height: 1400 };
// Page units of character `n` of the line (x) on the line (y): x = (50 + 6n) · 2, the line around y = (700 − 650) · 2 = 100.
const at = (n: number) => ({ x: (50 + 6 * n) * 2, y: 98 });

/** jsdom has no layout: the layer's box is the page's units, one CSS pixel each. */
function sized(el: Element) {
  vi.spyOn(el, "getBoundingClientRect").mockReturnValue({ left: 0, top: 0, width: SIZE.width, height: SIZE.height, right: SIZE.width, bottom: SIZE.height, x: 0, y: 0, toJSON: () => ({}) } as DOMRect);
}
const press = (el: Element, type: "pointerDown" | "pointerMove" | "pointerUp", p: { x: number; y: number }) =>
  fireEvent[type](el, { pointerId: 1, pointerType: "mouse", button: 0, clientX: p.x, clientY: p.y });

const finger = (el: Element, type: "pointerDown" | "pointerMove" | "pointerUp" | "pointerCancel", p: { x: number; y: number }) =>
  fireEvent[type](el, { pointerId: 2, pointerType: "touch", button: 0, clientX: p.x, clientY: p.y });

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe("PdfMarkLayer", () => {
  it("draws a highlight where its passage is, and none for a passage not on the page", async () => {
    const { container } = render(<PdfMarkLayer pdf={fakePdf(LINE)} pageNumber={1} pageSize={SIZE} near active={false} stylusOnly={false}
      marks={[{ key: "a", quote: { exact: "chosen words" } }, { key: "b", quote: { exact: "not on this page" } }]} />);
    await waitFor(() => expect(container.querySelectorAll("[data-pdf-mark]")).toHaveLength(1));
    const mark = container.querySelector<HTMLElement>("[data-pdf-mark]")!;
    expect(mark.style.getPropertyValue("--ml")).toBe(`${((50 + 6 * 15) * 2 / 1000) * 100}%`);
    // Tool off: the marks take no pointer (the pen draws over them).
    expect(container.querySelector("[data-pdf-mark-capture]")).toBeNull();
  });

  it("a page without a text layer has no marks (never a guessed one)", async () => {
    const { container } = render(<PdfMarkLayer pdf={fakePdf(null)} pageNumber={1} pageSize={SIZE} near active={false} stylusOnly={false} marks={[{ key: "a", quote: { exact: "chosen words" } }]} />);
    await new Promise((r) => setTimeout(r, 20));
    expect(container.querySelectorAll("[data-pdf-mark]")).toHaveLength(0);
  });

  it("a scanned page (no text layer) is marked and picked over its recognised lines, the same way", async () => {
    // The same line, recognised: one line box where the text layer's run would be ("Before it. ..." at x 100, 6 × 2 units a character).
    const scanLines = [{ text: LINE, box: [100, 88, LINE.length * 12, 22] as [number, number, number, number] }];
    const onHighlight = vi.fn();
    const { container } = render(<PdfMarkLayer pdf={fakePdf(null)} pageNumber={1} pageSize={SIZE} near active stylusOnly={false}
      marks={[{ key: "a", quote: { exact: "chosen words" } }]} onHighlight={onHighlight} scanLines={scanLines} />);
    sized(container.querySelector(".pdf-mark-layer")!);
    await waitFor(() => expect(container.querySelectorAll("[data-pdf-mark]")).toHaveLength(1));
    expect(container.querySelector<HTMLElement>("[data-pdf-mark]")!.style.getPropertyValue("--ml")).toBe(`${((50 + 6 * 15) * 2 / 1000) * 100}%`);
    const capture = container.querySelector("[data-pdf-mark-capture]")!;
    press(capture, "pointerDown", at(11));
    press(capture, "pointerMove", at(20));
    press(capture, "pointerUp", at(27));
    fireEvent.click(await screen.findByRole("button", { name: "Mark" }));
    expect(onHighlight).toHaveBeenCalledWith({ exact: "The chosen words", prefix: "Before it.", suffix: "here.", rects: expect.any(Array) });
  });

  it("negative control: a page WITH a text layer reads the file's own text, not lines given beside it", async () => {
    const scanLines = [{ text: "other words entirely", box: [100, 88, 240, 22] as [number, number, number, number] }];
    const { container } = render(<PdfMarkLayer pdf={fakePdf(LINE)} pageNumber={1} pageSize={SIZE} near active={false} stylusOnly={false}
      marks={[{ key: "a", quote: { exact: "chosen words" } }, { key: "b", quote: { exact: "other words" } }]} scanLines={scanLines} />);
    await waitFor(() => expect(container.querySelectorAll("[data-pdf-mark]")).toHaveLength(1));
  });

  it("with the tool on, a drag over the text picks the passage and 「劃線」 writes it with the words around it", async () => {
    const onHighlight = vi.fn();
    const { container } = render(<PdfMarkLayer pdf={fakePdf(LINE)} pageNumber={1} pageSize={SIZE} near active stylusOnly={false} marks={[]} onHighlight={onHighlight} />);
    sized(container.querySelector(".pdf-mark-layer")!);
    await waitFor(() => expect(container.querySelector("[data-pdf-mark-capture]")).not.toBeNull());
    await new Promise((r) => setTimeout(r, 10)); // the page's text is read
    const capture = container.querySelector("[data-pdf-mark-capture]")!;
    press(capture, "pointerDown", at(11));
    press(capture, "pointerMove", at(20));
    press(capture, "pointerUp", at(27));
    fireEvent.click(await screen.findByRole("button", { name: "Mark" }));
    expect(onHighlight).toHaveBeenCalledWith({ exact: "The chosen words", prefix: "Before it.", suffix: "here.", rects: expect.any(Array) });
  });

  it("a tap on a mark offers 「→ 卡片」 and 「移除」; one in a card only 「移除」", async () => {
    const toCard = vi.fn(), remove = vi.fn();
    const pdf = fakePdf(LINE);
    const { container, rerender } = render(<PdfMarkLayer pdf={pdf} pageNumber={1} pageSize={SIZE} near active stylusOnly={false}
      marks={[{ key: "a", quote: { exact: "chosen words" }, toCard, remove }]} onHighlight={() => {}} />);
    sized(container.querySelector(".pdf-mark-layer")!);
    await waitFor(() => expect(container.querySelectorAll("[data-pdf-mark]")).toHaveLength(1));
    const capture = container.querySelector("[data-pdf-mark-capture]")!;
    press(capture, "pointerDown", at(18));
    press(capture, "pointerUp", at(18));
    fireEvent.click(await screen.findByRole("button", { name: "→ Card" }));
    expect(toCard).toHaveBeenCalledTimes(1);
    press(capture, "pointerDown", at(18));
    press(capture, "pointerUp", at(18));
    fireEvent.click(await screen.findByRole("button", { name: "Remove" }));
    expect(remove).toHaveBeenCalledTimes(1);

    rerender(<PdfMarkLayer pdf={pdf} pageNumber={1} pageSize={SIZE} near active stylusOnly={false} marks={[{ key: "a", quote: { exact: "chosen words" }, remove }]} onHighlight={() => {}} />);
    press(capture, "pointerDown", at(18));
    press(capture, "pointerUp", at(18));
    await screen.findByRole("button", { name: "Remove" });
    expect(screen.queryByRole("button", { name: "→ Card" })).toBeNull();
  });

  it("fingers that only scroll do not pick text: the page still scrolls under them", async () => {
    const onHighlight = vi.fn();
    const { container } = render(<PdfMarkLayer pdf={fakePdf(LINE)} pageNumber={1} pageSize={SIZE} near active stylusOnly marks={[]} onHighlight={onHighlight} />);
    sized(container.querySelector(".pdf-mark-layer")!);
    await new Promise((r) => setTimeout(r, 10));
    const capture = container.querySelector("[data-pdf-mark-capture]")!;
    expect(capture.className).not.toContain("pdf-mark-capture--finger");
    fireEvent.pointerDown(capture, { pointerId: 2, pointerType: "touch", clientX: at(11).x, clientY: at(11).y });
    fireEvent.pointerMove(capture, { pointerId: 2, pointerType: "touch", clientX: at(27).x, clientY: at(27).y });
    fireEvent.pointerUp(capture, { pointerId: 2, pointerType: "touch", clientX: at(27).x, clientY: at(27).y });
    expect(screen.queryByRole("button", { name: "Mark" })).toBeNull();
  });
});

describe("the 「劃線」 tool on the toolbar", () => {
  beforeEach(() => {
    localStorage.clear();
    stubPagesNearScreen();
    vi.stubGlobal("requestAnimationFrame", () => 1);
    vi.stubGlobal("cancelAnimationFrame", () => {});
  });
  afterEach(() => { vi.unstubAllGlobals(); });

  async function renderInk(readOnly: boolean) {
    const { default: InkNodeView } = await import("../components/InkNodeView");
    const layer = vi.fn(() => null);
    render(<InkNodeView nodeId="n1" readOnly={readOnly} pageTool={{ entry: MARK_TOOL, layer }} />);
    return layer;
  }

  it("is offered where the note can be changed, and its layer is told when it is on", async () => {
    const layer = await renderInk(false);
    const tool = await screen.findByRole("button", { name: /Mark/ });
    act(() => { fireEvent.click(tool); });
    await waitFor(() => expect(layer).toHaveBeenLastCalledWith(expect.anything(), expect.anything(), expect.objectContaining({ active: true })));
  });

  it("is not offered to a member who may only read the note", async () => {
    const layer = await renderInk(true);
    expect(screen.queryByRole("button", { name: /Mark/ })).toBeNull();
    expect(layer.mock.calls.every((c) => (c as unknown[])[2] && !((c as unknown as [unknown, unknown, { active: boolean }])[2].active))).toBe(true);
  });
});

describe("PdfMarkLayer with fingers only scrolling", () => {
  async function setup() {
    const { container } = render(<PdfMarkLayer pdf={fakePdf(LINE)} pageNumber={1} pageSize={SIZE} near active stylusOnly
      marks={[{ key: "a", quote: { exact: "chosen words" }, remove: () => {} }]} onHighlight={() => {}} />);
    sized(container.querySelector(".pdf-mark-layer")!);
    await waitFor(() => expect(container.querySelectorAll("[data-pdf-mark]")).toHaveLength(1));
    await new Promise((r) => setTimeout(r, 10));
    return container.querySelector("[data-pdf-mark-capture]")!;
  }
  it("a still finger tap on a mark opens its menu; on the blank page, none", async () => {
    const capture = await setup();
    finger(capture, "pointerDown", at(18)); finger(capture, "pointerUp", at(18));
    await screen.findByRole("button", { name: "Remove" });
    finger(capture, "pointerDown", { x: 900, y: 900 }); finger(capture, "pointerUp", { x: 900, y: 900 });
    await waitFor(() => expect(screen.queryByRole("button", { name: "Remove" })).toBeNull());
  });
  it("a finger that moves past the slop picks no text and opens no menu", async () => {
    const capture = await setup();
    finger(capture, "pointerDown", at(11)); finger(capture, "pointerMove", at(20)); finger(capture, "pointerUp", at(20));
    await new Promise((r) => setTimeout(r, 10));
    expect(screen.queryByRole("button", { name: "Mark" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Remove" })).toBeNull();
  });
  it("a finger press the browser cancels (it began to scroll) does nothing", async () => {
    const capture = await setup();
    finger(capture, "pointerDown", at(18)); finger(capture, "pointerCancel", at(18)); finger(capture, "pointerUp", at(18));
    await new Promise((r) => setTimeout(r, 10));
    expect(screen.queryByRole("button", { name: "Remove" })).toBeNull();
  });
});
