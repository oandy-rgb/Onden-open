// 放得下嗎：measured from where the boxes really are (happy-dom lays nothing out, so the tests say where they are), and
// asked the same way by the view and the export.
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { deckVars } from "@onden/site/look";
import SlideView from "./SlideView";
import { pagesOf } from "./pages";
import { placeBoxes } from "./exportPptx/testkit";

afterEach(() => { cleanup(); vi.restoreAllMocks(); });
const vars = deckVars({ preset: "quiet", accent: "#3f7d6e", scheme: "light", paper: "#f8f4ec", font: null });
const html = (md: string) => md.startsWith("```")
  ? <pre><code>{md}</code></pre>
  : <ul>{md.split("\n").map((line, i) => <li key={i}>{line}</li>)}</ul>;
const [page] = pagesOf("## T\n\n- a\n- b");
const draw = (onFit: (fit: unknown) => void, layout: "bullets" | "codeMath" | "section" = "bullets", p = page) =>
  render(<SlideView page={p} layout={layout} vars={vars} render={html} onFit={onFit} />);

describe("放得下嗎", () => {
  it("a last block's bottom margin past the area is not a slide that does not fit", () => {
    // The browser counts that margin in scrollHeight; every box is inside.
    vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockImplementation(function (this: HTMLElement) { return this.classList.contains("sv-fit") ? 160 : 0; });
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockImplementation(function (this: HTMLElement) { return this.classList.contains("sv-fit") ? 100 : 0; });
    const onFit = vi.fn();
    draw(onFit);
    expect(onFit).toHaveBeenLastCalledWith({ shrunk: false, overflow: false, left: [] });
  });

  it("a box that starts above its area (centred content) is cut", () => {
    placeBoxes((el) => (el.tagName === "LI" ? { top: -50, bottom: 40 } : { top: 0, bottom: 100 }));
    const onFit = vi.fn();
    draw(onFit);
    expect(onFit).toHaveBeenLastCalledWith({ shrunk: true, overflow: true, left: [] });
  });

  it("a code block whose line runs past its own box is cut", () => {
    vi.spyOn(HTMLElement.prototype, "scrollWidth", "get").mockImplementation(function (this: HTMLElement) { return this.tagName === "PRE" ? 2000 : 0; });
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(function (this: HTMLElement) { return this.tagName === "PRE" ? 100 : 0; });
    const onFit = vi.fn();
    draw(onFit, "codeMath", pagesOf("## T\n\n```\nlong\n```")[0]);
    expect(onFit).toHaveBeenLastCalledWith({ shrunk: true, overflow: true, left: [] });
  });

  it("a code block squeezed shorter than its lines is cut", () => {
    vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockImplementation(function (this: HTMLElement) { return this.tagName === "PRE" ? 900 : 0; });
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockImplementation(function (this: HTMLElement) { return this.tagName === "PRE" ? 100 : 0; });
    const onFit = vi.fn();
    draw(onFit, "codeMath", pagesOf("## T\n\n```\nlong\n```")[0]);
    expect(onFit).toHaveBeenLastCalledWith({ shrunk: true, overflow: true, left: [] });
  });

  it("draws a formula written on one line the way the fenced one is drawn", () => {
    const seen: string[] = [];
    const [p] = pagesOf("## T\n\n$$E = mc^2$$");
    render(<SlideView page={p!} layout="codeMath" vars={vars} render={(md) => { seen.push(md); return null; }} />);
    expect(seen).toContain("$$\nE = mc^2\n$$");
  });

  it("says what the layout has no place for", () => {
    const onFit = vi.fn();
    draw(onFit, "section");
    expect(onFit.mock.calls.at(-1)![0].left).toHaveLength(1);
  });

  it("measures again when a picture arrives late", async () => {
    let tall = false;
    placeBoxes((el) => (el.tagName === "LI" && tall ? { top: 0, bottom: 900 } : { top: 0, bottom: 100 }));
    const onFit = vi.fn();
    const { container } = draw(onFit);
    expect(onFit).toHaveBeenLastCalledWith({ shrunk: false, overflow: false, left: [] });
    tall = true;
    const img = document.createElement("img");
    await act(async () => { container.querySelector("li")!.append(img); fireEvent.load(img); await Promise.resolve(); });
    expect(onFit).toHaveBeenLastCalledWith({ shrunk: true, overflow: true, left: [] });
  });
});

describe("measuring does not rebuild the slide", () => {
  it("draws the content once while only the size ladder moves, and reports only a changed answer", () => {
    placeBoxes((el) => ({ top: 0, bottom: el.tagName === "LI" ? 900 : 100 }));
    let drawn = 0;
    const once = (md: string) => { drawn += 1; return html(md); };
    const onFit = vi.fn();
    const { rerender } = render(<SlideView page={page} layout="bullets" vars={vars} render={once} onFit={onFit} />);
    const calls = drawn;
    rerender(<SlideView page={page} layout="bullets" vars={{ ...vars }} render={once} onFit={onFit} />);
    expect(drawn).toBe(calls);
    expect(onFit).toHaveBeenCalledTimes(1);
  });
});
