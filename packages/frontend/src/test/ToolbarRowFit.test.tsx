import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, render } from "@testing-library/react";
import ToolbarRow, { type ToolSpecs } from "../components/ToolbarRow";
import { BAR_TOOLS, DEFAULT_TOOLBAR_LAYOUT, fittingMoreCount, resolveToolbar, setToolShown, toolbarRows } from "../lib/toolbarLayout";
import { toolbarLayoutStore } from "../lib/toolbarLayoutStore";

const ICON = 44, LABELED = 120;

describe("fittingMoreCount", () => {
  const input = { gap: 4, moreGap: 4, shown: [44, 44], more: [44, 44, 44], moreWidth: 44 };
  it("takes everything that waits when it all fits, so there is no 更多", () => {
    expect(fittingMoreCount({ ...input, budget: 5 * 44 + 4 * 4 })).toBe(3);
  });
  it("takes a prefix and leaves room for 更多 when not all fit", () => {
    // 2 shown + 1 waiting + gap + 更多 = 4 * 44 + 3 * 4 + ... = 188
    expect(fittingMoreCount({ ...input, budget: 190 })).toBe(1);
  });
  it("takes none when the shown buttons already fill the bar (a phone)", () => {
    expect(fittingMoreCount({ ...input, budget: 100 })).toBe(0);
  });
});

// jsdom has no layout: the bar's room and each button's width are given.
let room = 0;
let notify: () => void = () => {};
const sizeOf = (el: HTMLElement) => (el.dataset.measure ? (el.classList.contains("md-mobile-tool--labeled") ? LABELED : ICON) : el.dataset.tool === "more" ? ICON : 0);

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", class { constructor(cb: () => void) { notify = cb; } observe() {} disconnect() {} });
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(function (this: HTMLElement) { return this.classList.contains("md-mobile-toolbar-scroll") ? room : 0; });
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(function (this: HTMLElement) { return sizeOf(this); });
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); toolbarLayoutStore.forget(); });

const tools: ToolSpecs = Object.fromEntries(BAR_TOOLS.map((tool) => [tool.id, { run: vi.fn() }]));
const HIDDEN = ["bold", "italic", "code", "bullet", "number"];
const drawn = () => [...document.querySelectorAll<HTMLElement>("[data-tool]")].map((el) => el.dataset.tool!);
const withHidden = () => HIDDEN.reduce((layout, id) => setToolShown(layout, "bar", id, false), DEFAULT_TOOLBAR_LAYOUT as ReturnType<typeof setToolShown>);

const mount = (width: number) => {
  room = width;
  toolbarLayoutStore.stage(withHidden());
  return render(<ToolbarRow surface="bar" variant="bar" tools={tools} />);
};
const resize = (width: number) => { room = width; act(() => notify()); };

describe("ToolbarRow on a bar: what waits in 更多 is drawn when there is room", () => {
  const { shown, more } = toolbarRows(withHidden(), "bar", new Set(Object.keys(tools)), true);
  const width = (defs: typeof shown) => defs.reduce((sum, def) => sum + (def.onden ? LABELED : ICON), 0) + 4 * (defs.length - 1);

  it("a phone: only the chosen buttons, the rest behind 更多", () => {
    mount(width(shown) - 50);
    expect(drawn()).toEqual([...shown.map((d) => d.id), "more"]);
  });

  it("a tablet: everything is drawn in the person's order and there is no 更多", () => {
    mount(width([...shown, ...more]) + 20);
    expect(drawn()).toEqual([...shown, ...more].map((d) => d.id));
    expect(drawn()).not.toContain("more");
  });

  it("in between: a prefix of what waits is drawn, 更多 keeps the rest", () => {
    mount(width([...shown, ...more.slice(0, 2)]) + 4 + ICON + 1);
    const ids = drawn();
    expect(ids.slice(0, shown.length + 2)).toEqual([...shown, ...more.slice(0, 2)].map((d) => d.id));
    expect(ids.at(-1)).toBe("more");
  });

  it("narrowing the bar again returns to the phone arrangement", () => {
    mount(width([...shown, ...more]) + 20);
    expect(drawn()).not.toContain("more");
    resize(width(shown) - 50);
    expect(drawn()).toEqual([...shown.map((d) => d.id), "more"]);
    resize(width([...shown, ...more]) + 20);
    expect(drawn()).not.toContain("more");
  });

  it("the buttons the person turned off come after every chosen one", () => {
    mount(2000);
    const ids = drawn();
    const chosen = resolveToolbar(withHidden(), "bar").shown.map((d) => d.id).filter((id) => ids.includes(id) && !more.some((d) => d.id === id));
    for (const id of HIDDEN) for (const kept of chosen) expect(ids.indexOf(id)).toBeGreaterThan(ids.indexOf(kept));
  });
});
