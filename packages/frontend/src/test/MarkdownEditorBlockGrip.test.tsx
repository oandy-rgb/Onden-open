// @vitest-environment jsdom
// The screens under test load data on mount; the network is down for the whole file (helpers/offlineNetwork.ts).
import "./helpers/offlineNetwork";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, render } from "@testing-library/react";
import { EditorView } from "@codemirror/view";
import MarkdownEditor from "../components/MarkdownEditor";
import { blockSlot } from "../lib/editorBlockSlot";
import { HOLD_MS } from "../lib/touchHold";

// The handle for fingers and pens beside the caret's part (lib/editorBlockGrip). jsdom lays nothing out: the editor's
// own estimated line heights place the lines, which is all a drag reads.

const rect = { x: 0, y: 0, top: 0, left: 0, right: 800, bottom: 1_000_000, width: 800, height: 1_000_000, toJSON: () => ({}) };
const none = { ...rect, right: 0, bottom: 0, width: 0, height: 0 };
Range.prototype.getClientRects = () => [none] as unknown as DOMRectList;
Range.prototype.getBoundingClientRect = () => none as DOMRect;

const original = window.matchMedia;
function media(...matching: string[]) {
  window.matchMedia = vi.fn((query: string) => ({
    matches: matching.includes(query), media: query, addEventListener: vi.fn(), removeEventListener: vi.fn(),
  })) as unknown as typeof window.matchMedia;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  // jsdom lays nothing out: a measure would replace the editor's estimated line heights with zeros.
  vi.spyOn(EditorView.prototype as unknown as { measure(): void }, "measure").mockImplementation(() => {});
  vi.spyOn(document.documentElement, "getBoundingClientRect").mockReturnValue(rect as DOMRect);
  Object.defineProperty(document.documentElement, "clientHeight", { configurable: true, get: () => 1_000_000 });
  media("(pointer: coarse)", "(max-width: 900px)");
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  window.matchMedia = original;
  Reflect.deleteProperty(document.documentElement, "clientHeight");
});

const wait = (ms = 1_000) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const THREE = "alpha\n\nbravo\n\ncharlie";

async function setup(value = THREE, readOnly = false) {
  const utils = render(
    <MarkdownEditor nodeKey="n1" noteTitle="My note" value={value} onChange={vi.fn()} nodes={[]} workspaceTags={[]}
      onMediaInsert={vi.fn(async () => null)} readOnly={readOnly} />,
  );
  const view = EditorView.findFromDOM(utils.container.querySelector(".cm-editor") as HTMLElement)!;
  vi.spyOn(view.dom, "getBoundingClientRect").mockReturnValue(rect as DOMRect);
  const text = () => view.state.doc.toString();
  const grip = () => utils.container.querySelector<HTMLButtonElement>(".cm-block-grip")!;
  const shown = () => !grip().hidden;
  const caret = async (words: string, to = words) => {
    act(() => { view.contentDOM.focus(); view.dispatch({ selection: { anchor: text().indexOf(words), head: text().indexOf(to) } }); });
    await wait();
  };
  const topOf = (words: string) => view.documentTop + view.lineBlockAt(text().indexOf(words)).top;
  const end = () => view.documentTop + view.lineBlockAt(view.state.doc.length).bottom;
  // jsdom has no PointerEvent: a MouseEvent carries the coordinates.
  const pointer = (type: string, target: EventTarget, y: number, pointerType = "touch") => {
    const event = new MouseEvent(type, { clientX: 10, clientY: y, bubbles: true, cancelable: true });
    Object.assign(event, { pointerType, pointerId: 1, isPrimary: true });
    act(() => { target.dispatchEvent(event); });
    return event;
  };
  return {
    view, text, grip, shown, caret, topOf, end, pointer,
    slotAt: () => view.state.field(blockSlot)?.at ?? null,
  };
}

describe("when the grip is there", () => {
  it("beside the caret's part, once the editor has the caret", async () => {
    const s = await setup();
    await wait();
    expect(s.shown()).toBe(false);
    await s.caret("bravo");
    expect(s.shown()).toBe(true);
    act(() => { s.view.contentDOM.blur(); });
    await wait();
    expect(s.shown()).toBe(false);
  });

  it("not where the mouse's handle is, in a read-only note, on a blank line, or over selected text", async () => {
    const s = await setup();
    await s.caret("bravo", "charlie");
    expect(s.shown()).toBe(false);
    await s.caret("\n\nbravo");
    expect(s.shown()).toBe(true); // the end of alpha's own line
    act(() => { s.view.dispatch({ selection: { anchor: 6 } }); });
    await wait();
    expect(s.shown()).toBe(false);
    media();
    const desktop = await setup();
    await desktop.caret("charlie");
    expect(desktop.shown()).toBe(false);
    media("(pointer: coarse)", "(max-width: 900px)");
    const locked = await setup(THREE, true);
    await locked.caret("bravo");
    expect(locked.shown()).toBe(false);
  });

  it("goes while typing and comes back after", async () => {
    const s = await setup();
    await s.caret("bravo");
    act(() => { s.view.dispatch({ changes: { from: 0, insert: "x" } }); });
    expect(s.shown()).toBe(false);
    await wait();
    expect(s.shown()).toBe(true);
  });

  it("writes the page's selection not once by showing or hiding", async () => {
    const s = await setup();
    act(() => { s.view.contentDOM.focus(); s.view.dispatch({ selection: { anchor: 7 } }); });
    const writes = (["addRange", "removeAllRanges", "collapse", "extend", "setBaseAndExtent", "collapseToStart", "collapseToEnd"] as const)
      .filter((name) => name in Selection.prototype)
      .map((name) => vi.spyOn(Selection.prototype, name));
    await wait();
    expect(s.shown()).toBe(true);
    act(() => { s.view.contentDOM.blur(); });
    await wait();
    expect(s.shown()).toBe(false);
    for (const write of writes) expect(write).toHaveBeenCalledTimes(0);
  });
});

describe("coming back", () => {
  it("after a composition that ends on the same words", async () => {
    const s = await setup();
    await s.caret("bravo");
    const composing = vi.spyOn(s.view, "composing", "get").mockReturnValue(true);
    // What the input method writes while composing: the pause ends with the composition still open.
    act(() => { s.view.dispatch({ changes: { from: s.text().indexOf("bravo") + 5, insert: "x" } }); });
    await wait();
    expect(s.shown()).toBe(false);
    // Over, with no change and no event: where input comes through EditContext the page hears neither.
    composing.mockReturnValue(false);
    await wait();
    expect(s.shown()).toBe(true);
  });

  it("asks again which screen this is when the window changes width, and leaves a wide mouse screen to the mouse", async () => {
    const listeners = new Set<(e: { type: string; matches: boolean }) => void>();
    const narrow = ["(pointer: coarse)", "(max-width: 900px)"];
    let matching = narrow;
    window.matchMedia = vi.fn((query: string) => ({
      get matches() { return matching.includes(query); }, media: query,
      addEventListener: (_type: string, listener: Parameters<typeof listeners.add>[0]) => listeners.add(listener),
      removeEventListener: (_type: string, listener: Parameters<typeof listeners.add>[0]) => listeners.delete(listener),
    })) as unknown as typeof window.matchMedia;
    const s = await setup();
    await s.caret("bravo");
    expect(s.shown()).toBe(true);
    const resizeTo = async (next: string[]) => {
      matching = next;
      act(() => { listeners.forEach((listener) => listener({ type: "change", matches: false })); window.dispatchEvent(new Event("resize")); });
      await wait();
    };
    await resizeTo([]);
    expect(s.shown()).toBe(false);
    await resizeTo(narrow);
    expect(s.shown()).toBe(true);
  });
});

describe("holding it", () => {
  it("lifts the caret's part, opens the room under the finger, and drops it there", async () => {
    const s = await setup();
    await s.caret("alpha");
    const from = s.topOf("alpha") + 1;
    const press = s.pointer("pointerdown", s.grip(), from);
    expect(press.defaultPrevented).toBe(true); // the focus, and so the keyboard, stays
    await wait(HOLD_MS + 10);
    s.pointer("pointermove", window, s.end() + 40);
    expect(s.slotAt()).toBe(THREE.length);
    expect(s.text()).toBe(THREE);
    s.pointer("pointerup", window, s.end() + 40);
    expect(s.text()).toBe("bravo\n\ncharlie\n\nalpha");
    expect(s.slotAt()).toBeNull();
    expect(document.body.classList.contains("cm-block-dragging")).toBe(false);
  });

  it("with a pen too", async () => {
    const s = await setup();
    await s.caret("charlie");
    s.pointer("pointerdown", s.grip(), s.topOf("charlie") + 1, "pen");
    await wait(HOLD_MS + 10);
    s.pointer("pointermove", window, s.topOf("alpha"), "pen");
    s.pointer("pointerup", window, s.topOf("alpha"), "pen");
    expect(s.text()).toBe("charlie\n\nalpha\n\nbravo");
  });

  it("a swipe from it is a scroll: nothing lifts and nothing moves", async () => {
    const s = await setup();
    await s.caret("alpha");
    s.pointer("pointerdown", s.grip(), 0);
    s.pointer("pointermove", window, 60);
    await wait(HOLD_MS + 10);
    s.pointer("pointermove", window, s.end() + 40);
    s.pointer("pointerup", window, s.end() + 40);
    expect(s.text()).toBe(THREE);
    expect(s.slotAt()).toBeNull();
  });

  it("let go where it was held, or cancelled by the system, moves nothing and leaves nothing behind", async () => {
    const s = await setup();
    await s.caret("alpha");
    for (const over of ["pointerup", "pointercancel"]) {
      s.pointer("pointerdown", s.grip(), 1);
      await wait(HOLD_MS + 10);
      expect(document.body.classList.contains("cm-block-dragging")).toBe(true);
      s.pointer(over, window, 1);
      expect(document.body.classList.contains("cm-block-dragging")).toBe(false);
      expect(s.text()).toBe(THREE);
    }
  });
});
