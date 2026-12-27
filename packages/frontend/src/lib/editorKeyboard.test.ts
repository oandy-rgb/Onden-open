import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { useEditorKeyboard } from "../hooks/useEditorKeyboard";
import { forgetOpenKeyboard } from "../hooks/useVirtualKeyboard";
import { barClearancePx, barClearance, baseRoomPx, editorKeyboard, roomSlot } from "./editorKeyboard";

// A fake visualViewport that pans and shrinks like a phone's does while the keyboard is up.
function installViewport(height: number) {
  Object.defineProperty(window, "innerHeight", { value: height, configurable: true });
  const listeners = new Set<() => void>();
  const vv = { height, offsetTop: 0, addEventListener: (_: string, fn: () => void) => listeners.add(fn), removeEventListener: (_: string, fn: () => void) => listeners.delete(fn) };
  Object.defineProperty(window, "visualViewport", { value: vv, configurable: true });
  return { move(next: { height?: number; offsetTop?: number; scale?: number }) { Object.assign(vv, next); act(() => listeners.forEach((fn) => fn())); } };
}

const views: EditorView[] = [];
function mount(doc = "one\ntwo") {
  const parent = document.body.appendChild(document.createElement("div"));
  const view = new EditorView({ parent, state: EditorState.create({ doc, extensions: [editorKeyboard()] }) });
  views.push(view);
  const bar = document.createElement("div");
  bar.getBoundingClientRect = () => ({ top: 716, height: 52 }) as DOMRect; // the window is 768 px high
  return { view, viewRef: { current: view }, barRef: { current: bar } };
}
/** A press into the editor, by "touch", "pen" or "mouse" (jsdom has no PointerEvent). */
const press = (view: EditorView, pointerType: string) => act(() => { view.dom.dispatchEvent(Object.assign(new Event("pointerdown", { bubbles: true }), { pointerType })); });
const bottomMargin = (view: EditorView) => Math.max(0, ...view.state.facet(EditorView.scrollMargins).map((f) => f(view)?.bottom ?? 0));

beforeEach(() => { forgetOpenKeyboard(); Object.defineProperty(document.documentElement, "clientHeight", { value: 768, configurable: true }); });
afterEach(() => {
  vi.useRealTimers();
  document.documentElement.removeAttribute("data-typing-short");
  Object.defineProperty(window, "innerHeight", { value: 768, configurable: true });
  vi.restoreAllMocks();
  Object.defineProperty(window, "visualViewport", { value: undefined, configurable: true });
  views.splice(0).forEach((v) => { v.destroy(); v.dom.parentElement?.remove(); });
});

describe("editor keyboard owner", () => {
  it("keeps the caret clear of the bar: the bottom margin is the bar's height plus a gap, and none without the bar", () => {
    const { view, viewRef, barRef } = mount();
    const { rerender } = renderHook((p) => useEditorKeyboard({ ...p, viewRef, barRef, onKeyboardClosed: () => {} }), { initialProps: { barUp: false, writing: false } });
    expect(bottomMargin(view)).toBe(0);
    rerender({ barUp: true, writing: false });
    expect(bottomMargin(view)).toBe(52 + 8);
    // (the bar covers the page's foot by its own height here: window 768, bar from 716)
    rerender({ barUp: false, writing: false });
    expect(bottomMargin(view)).toBe(0);
  });

  it("never scrolls because the visual viewport panned or the keyboard inset changed", () => {
    vi.useFakeTimers();
    const vv = installViewport(800);
    const { view, viewRef, barRef } = mount();
    const scroll = vi.spyOn(EditorView, "scrollIntoView");
    const dispatch = vi.spyOn(view, "dispatch");
    renderHook(() => useEditorKeyboard({ viewRef, barRef, barUp: true, writing: true, onKeyboardClosed: () => {} }));
    scroll.mockClear();
    dispatch.mockClear();
    // The keyboard rises and the browser pans while a hand scroll goes on (the real phone's offsetTop bounced 208…232).
    vv.move({ height: 500 });
    for (const top of [222, 214, 232, 212, 227, 210, 224, 208]) vv.move({ offsetTop: top });
    expect(scroll).not.toHaveBeenCalled();
    expect(dispatch.mock.calls.some(([spec]) => (spec as { scrollIntoView?: boolean })?.scrollIntoView)).toBe(false);
  });

  // The wait is frames of nothing changing (what scrolls the editor, the keyboard's size), not milliseconds: a frame is 16 ms here.
  const frames = (n: number) => act(() => { vi.advanceTimersByTime(16 * n); });
  // The "nearest" scroll follows the room's own measure (a frame, then a microtask).
  const settle = async (n: number) => { frames(n); await Promise.resolve(); await Promise.resolve(); };

  it("asks for one 'nearest' scroll once the keyboard has been still for a few frames, again only after its SIZE changes (never for a pan)", async () => {
    vi.useFakeTimers();
    const vv = installViewport(800);
    const { view, viewRef, barRef } = mount();
    view.focus();
    const scroll = vi.spyOn(EditorView, "scrollIntoView");
    renderHook(() => useEditorKeyboard({ viewRef, barRef, barUp: true, writing: true, onKeyboardClosed: () => {} }));
    vv.move({ height: 500 });
    frames(3);
    expect(scroll).not.toHaveBeenCalled(); // still rising
    await settle(5);
    expect(scroll).toHaveBeenCalledTimes(1);
    expect(scroll.mock.calls[0]![1]).toEqual({ y: "nearest" });
    vv.move({ offsetTop: 30 });
    await settle(30);
    expect(scroll).toHaveBeenCalledTimes(1); // a pan moves the viewport, not the keyboard
    vv.move({ height: 480 });
    await settle(30);
    expect(scroll).toHaveBeenCalledTimes(2); // a keyboard that grew: one more, once it is still
  });

  it("a keyboard that rises in steps is waited for: every size change restarts the wait, one scroll when it has been still", async () => {
    vi.useFakeTimers();
    const vv = installViewport(800);
    const { view, viewRef, barRef } = mount();
    view.focus();
    const scroll = vi.spyOn(EditorView, "scrollIntoView");
    renderHook(() => useEditorKeyboard({ viewRef, barRef, barUp: true, writing: true, onKeyboardClosed: () => {} }));
    for (const height of [650, 530, 450]) { vv.move({ height }); frames(4); } // steps closer than the wait
    expect(scroll).not.toHaveBeenCalled();
    await settle(4);
    expect(scroll).toHaveBeenCalledTimes(1);
  });

  const room = (view: EditorView) => view.dom.querySelector<HTMLElement>(".cm-end-room");

  it("without resizes-content (iOS) the room under the last line is put in ONCE when the keyboard has settled, never at the start of writing or while typing", async () => {
    vi.useFakeTimers();
    const vv = installViewport(800);
    const { view, viewRef, barRef } = mount();
    renderHook(() => useEditorKeyboard({ viewRef, barRef, barUp: true, writing: true, onKeyboardClosed: () => {} }));
    frames(3);
    expect(room(view)).toBeNull(); // writing started: no room yet
    vv.move({ height: 500 });
    frames(3);
    expect(room(view)).toBeNull(); // the keyboard is still rising
    frames(25);
    await Promise.resolve(); // the room is dispatched from a microtask after its measure
    await Promise.resolve();
    const height = room(view)?.style.height;
    expect(height).toBeTruthy();
    for (let typed = 0; typed < 10; typed++) { view.dispatch({ changes: { from: view.state.doc.length, insert: "\nx" } }); frames(10); await Promise.resolve(); expect(room(view)?.style.height).toBe(height); }
    // The room's size is not the caret's margin: the margin is the comfort room above what can be seen, plus the keyboard's part.
    expect(bottomMargin(view)).toBeLessThanOrEqual(baseRoomPx(500) + 300);
  });

  it("where the browser shrinks the layout for the keyboard (Android: the inset stays 0) there is no room under the last line at any time", () => {
    vi.useFakeTimers();
    const vv = installViewport(800);
    const { view, viewRef, barRef } = mount();
    renderHook(() => useEditorKeyboard({ viewRef, barRef, barUp: true, writing: true, onKeyboardClosed: () => {} }));
    for (const height of [800, 650, 500, 450]) {
      Object.defineProperty(window, "innerHeight", { value: height, configurable: true }); // the window shrinks with the keyboard
      vv.move({ height }); frames(30); expect(room(view), `${height}`).toBeNull();
    }
    for (let typed = 0; typed < 10; typed++) { view.dispatch({ changes: { from: view.state.doc.length, insert: "\nx" } }); frames(10); expect(room(view)).toBeNull(); }
  });

  it("a keyboard that closed while nobody was writing does not end the next writing session before its keyboard is up", () => {
    vi.useFakeTimers();
    const vv = installViewport(800);
    const { viewRef, barRef } = mount();
    const closed = vi.fn();
    const { rerender } = renderHook((p) => useEditorKeyboard({ viewRef, barRef, barUp: true, onKeyboardClosed: closed, ...p }), { initialProps: { writing: true } });
    vv.move({ height: 450 }); // up under the first session
    rerender({ writing: false }); // it ends (blur); the keyboard goes away with it
    vv.move({ height: 800 });
    act(() => { vi.advanceTimersByTime(1000); });
    closed.mockClear();
    rerender({ writing: true }); // a tap: the keyboard is still on its way up
    act(() => { vi.advanceTimersByTime(1000); });
    expect(closed).not.toHaveBeenCalled();
  });

  it("a touch screen whose primary pointer is not a finger gets the bar once its keyboard has risen, and keeps it until the editor is left", () => {
    vi.useFakeTimers();
    const vv = installViewport(800);
    const { view, viewRef, barRef } = mount();
    const { result, rerender } = renderHook((p) => useEditorKeyboard({ viewRef, barRef, barUp: false, writing: true, onKeyboardClosed: () => {}, ...p }), { initialProps: { watchScreenKeyboard: true } });
    press(view, "touch");
    expect(result.current.barUp).toBe(false); // focused, but no keyboard yet: no bar over the note
    vv.move({ height: 450 }); // the keyboard rises (only the visual viewport shrinks)
    expect(result.current.barUp).toBe(true);
    expect(result.current.barInset).toBe("350px");
    vv.move({ height: 800 }); // an IME panel switch drops it for a moment: the bar and the short layout do not come and go
    expect(result.current.barUp).toBe(true);
    rerender({ watchScreenKeyboard: false }); // the editor is left
    expect(result.current.barUp).toBe(false);
    rerender({ watchScreenKeyboard: true }); // the next time starts from "not seen"
    expect(result.current.barUp).toBe(false);
  });

  it("a touch-screen laptop clicked into with the mouse: a zoom that shrinks the view is not a keyboard (no bar, the editor is not left)", () => {
    vi.useFakeTimers();
    const vv = installViewport(800);
    const { view, viewRef, barRef } = mount();
    const closed = vi.fn();
    const { result } = renderHook(() => useEditorKeyboard({ viewRef, barRef, barUp: false, watchScreenKeyboard: true, writing: true, onKeyboardClosed: closed }));
    press(view, "mouse");
    vv.move({ height: 450 }); // pinch zoom, devtools below, a shorter window
    expect(result.current.barUp).toBe(false);
    vv.move({ height: 800 });
    act(() => { vi.advanceTimersByTime(1000); });
    expect(result.current.barUp).toBe(false);
    expect(closed).not.toHaveBeenCalled();
    press(view, "pen"); // an S Pen tap raises the on-screen keyboard like a finger
    vv.move({ height: 450 });
    expect(result.current.barUp).toBe(true);
  });

  it("a touch-screen laptop pressed by a finger: a window that shrinks long after the press, or a pinch zoom, is not a keyboard", () => {
    vi.useFakeTimers();
    const vv = installViewport(800);
    const { view, viewRef, barRef } = mount();
    const closed = vi.fn();
    const { result } = renderHook(() => useEditorKeyboard({ viewRef, barRef, barUp: false, watchScreenKeyboard: true, writing: true, onKeyboardClosed: closed }));
    press(view, "touch");
    act(() => { vi.advanceTimersByTime(4000); }); // the window is dragged shorter, a devtools panel is docked: nobody pressed lately
    vv.move({ height: 600 });
    expect(result.current.barUp).toBe(false);
    vv.move({ height: 440 });
    expect(result.current.barUp).toBe(false);
    vv.move({ height: 800 });
    act(() => { vi.advanceTimersByTime(1000); });
    expect(closed).not.toHaveBeenCalled();
    press(view, "touch"); // a pinch zoom right after a press: the view is small because it is magnified
    (window.visualViewport as unknown as { scale: number }).scale = 2;
    vv.move({ height: 400 });
    expect(result.current.barUp).toBe(false);
    (window.visualViewport as unknown as { scale: number }).scale = 1;
    vv.move({ height: 800 });
    act(() => { vi.advanceTimersByTime(1000); });
    expect(closed).not.toHaveBeenCalled();
    press(view, "touch"); // a press, then the keyboard: that still works after all of the above
    vv.move({ height: 450 });
    expect(result.current.barUp).toBe(true);
  });

  it("a finger tap, then a pinch zoom: no bar, and zooming back out does not leave the editor; the keyboard that really rises afterwards still counts", () => {
    vi.useFakeTimers();
    const vv = installViewport(800);
    const { view, viewRef, barRef } = mount();
    const closed = vi.fn();
    const { result } = renderHook(() => useEditorKeyboard({ viewRef, barRef, barUp: false, watchScreenKeyboard: true, writing: true, onKeyboardClosed: closed }));
    press(view, "touch");
    vv.move({ height: 400, scale: 2 }); // pinch zoom x2: the visual viewport is half as tall, no keyboard
    expect(result.current.barUp).toBe(false);
    vv.move({ height: 800, scale: 1 });
    act(() => { vi.advanceTimersByTime(1000); });
    expect(result.current.barUp).toBe(false);
    expect(closed).not.toHaveBeenCalled();
    vv.move({ height: 450 }); // then the keyboard really rises
    expect(result.current.barUp).toBe(true);
  });

  it("a keyboard that rose on a press is a keyboard: closing it later leaves the editor; a window that shrank in between does not matter", () => {
    vi.useFakeTimers();
    const vv = installViewport(800);
    const { view, viewRef, barRef } = mount();
    const closed = vi.fn();
    renderHook(() => useEditorKeyboard({ viewRef, barRef, barUp: false, watchScreenKeyboard: true, writing: true, onKeyboardClosed: closed }));
    press(view, "touch");
    vv.move({ height: 450 });
    act(() => { vi.advanceTimersByTime(5000); });
    vv.move({ height: 800 });
    act(() => { vi.advanceTimersByTime(1000); });
    expect(closed).toHaveBeenCalledTimes(1);
  });

  it("a window that was already shrunk before the finger or pen pressed in is the starting level: no bar, and the editor is not left when it grows back", () => {
    for (const pointer of ["touch", "pen"]) {
      vi.useFakeTimers();
      const vv = installViewport(800);
      const { view, viewRef, barRef } = mount();
      const closed = vi.fn();
      const { result, unmount } = renderHook(() => useEditorKeyboard({ viewRef, barRef, barUp: false, watchScreenKeyboard: true, writing: true, onKeyboardClosed: closed }));
      vv.move({ height: 600 }); // docked devtools, a dragged window edge, a split screen: before anyone pressed
      press(view, pointer);
      expect(result.current.barUp).toBe(false);
      vv.move({ height: 800 });
      act(() => { vi.advanceTimersByTime(1000); });
      expect(result.current.barUp).toBe(false);
      expect(closed).not.toHaveBeenCalled();
      vv.move({ height: 600 });
      press(view, pointer);
      vv.move({ height: 360 }); // a keyboard that does rise from there is one, and it is measured from the press's level
      expect(result.current.barUp).toBe(true);
      vv.move({ height: 600 }); // closed: back at the level it was pressed at, although the window is still shorter than it once was
      act(() => { vi.advanceTimersByTime(1000); });
      expect(closed).toHaveBeenCalledTimes(1);
      unmount();
      views.splice(0).forEach((v) => { v.destroy(); v.dom.parentElement?.remove(); });
      vi.useRealTimers();
    }
  });

  it("once the keyboard is recognised, a mouse click or a trackpad tap in the editor does not take the bar away or leave the editor", () => {
    vi.useFakeTimers();
    const vv = installViewport(800);
    const { view, viewRef, barRef } = mount();
    const closed = vi.fn();
    const { result } = renderHook(() => useEditorKeyboard({ viewRef, barRef, barUp: false, watchScreenKeyboard: true, writing: true, onKeyboardClosed: closed }));
    press(view, "touch");
    vv.move({ height: 364 });
    expect(result.current.barUp).toBe(true);
    press(view, "mouse"); // moving the caret with the pointer that is attached
    act(() => { vi.advanceTimersByTime(2000); });
    expect(result.current.barUp).toBe(true);
    expect(closed).not.toHaveBeenCalled();
    press(view, "touch");
    expect(result.current.barUp).toBe(true);
    vv.move({ height: 800 }); // the keyboard is really put away
    act(() => { vi.advanceTimersByTime(1000); });
    expect(closed).toHaveBeenCalledTimes(1);
  });

  it("a keyboard that rises late is followed inside the window and never after it; a first step too small to count extends the wait", () => {
    vi.useFakeTimers();
    const vv = installViewport(800);
    const { view, viewRef, barRef } = mount();
    const { result } = renderHook(() => useEditorKeyboard({ viewRef, barRef, barUp: false, watchScreenKeyboard: true, writing: true, onKeyboardClosed: () => {} }));
    press(view, "touch");
    act(() => { vi.advanceTimersByTime(2500); });
    vv.move({ height: 450 }); // a slow keyboard, 2.5 s after the press
    expect(result.current.barUp).toBe(true);
    vv.move({ height: 800 });
    // a new tap: its first step is under the threshold, the second comes after the plain window
    press(view, "touch");
    act(() => { vi.advanceTimersByTime(2900); });
    vv.move({ height: 700 });
    act(() => { vi.advanceTimersByTime(900); });
    vv.move({ height: 450 });
    expect(result.current.barUp).toBe(true);
  });

  it("a text field that already has the keyboard up: pressing into the editor from it gives the bar at once", () => {
    vi.useFakeTimers();
    const vv = installViewport(800);
    const { view, viewRef, barRef } = mount();
    const { result } = renderHook(() => useEditorKeyboard({ viewRef, barRef, barUp: false, watchScreenKeyboard: true, writing: true, onKeyboardClosed: () => {} }));
    const title = document.body.appendChild(document.createElement("input"));
    title.focus();
    vv.move({ height: 450 }); // the title's keyboard
    expect(result.current.barUp).toBe(false); // nobody pressed the editor: a keyboard for something else
    press(view, "touch");
    expect(result.current.barUp).toBe(true);
    title.remove();
  });

  it("the bar that comes up after the focus takes the computer's room under the last line away again", () => {
    vi.useFakeTimers();
    const vv = installViewport(800);
    const { view, viewRef, barRef } = mount();
    const { result } = renderHook(() => useEditorKeyboard({ viewRef, barRef, barUp: false, watchScreenKeyboard: true, writing: true, onKeyboardClosed: () => {} }));
    frames(30);
    const placed = () => (roomSlot.get(view.state) as unknown as unknown[]).length > 0;
    expect(placed()).toBe(true); // focused, no keyboard seen yet: a computer
    press(view, "touch");
    act(() => { document.dispatchEvent(new Event("pointerup", { bubbles: true })); }); // the press is over (the room waits for a pressed pointer)
    Object.defineProperty(window, "innerHeight", { value: 450, configurable: true });
    vv.move({ height: 450 }); // the window shrinks with the keyboard
    expect(result.current.barUp).toBe(true);
    frames(30);
    expect(placed()).toBe(false);
  });

  it("no bar for a computer whose window shrinks without a touch screen keyboard to watch", () => {
    vi.useFakeTimers();
    const vv = installViewport(800);
    const { viewRef, barRef } = mount();
    const { result } = renderHook(() => useEditorKeyboard({ viewRef, barRef, barUp: false, watchScreenKeyboard: false, writing: true, onKeyboardClosed: () => {} }));
    vv.move({ height: 450 });
    expect(result.current.barUp).toBe(false);
  });

  it("places the bar by the inset only, and reports a keyboard that stayed closed", () => {
    vi.useFakeTimers();
    const vv = installViewport(800);
    const { viewRef, barRef } = mount();
    const closed = vi.fn();
    const { result } = renderHook(() => useEditorKeyboard({ viewRef, barRef, barUp: true, writing: true, onKeyboardClosed: closed }));
    expect(result.current.barInset).toBe("0px");
    vv.move({ height: 500 });
    expect(result.current.barInset).toBe("300px");
    vv.move({ height: 800 });
    frames(25);
    expect(closed).toHaveBeenCalledTimes(1);
  });

  it("with a layout the browser already shrank (resizes-content) the inset is 0 and the bar stays at bottom 0", () => {
    vi.useFakeTimers();
    const vv = installViewport(800);
    const { viewRef, barRef } = mount();
    const { result } = renderHook(() => useEditorKeyboard({ viewRef, barRef, barUp: true, writing: true, onKeyboardClosed: () => {} }));
    Object.defineProperty(window, "innerHeight", { value: 500, configurable: true });
    vv.move({ height: 500 });
    expect(result.current.barInset).toBe("0px");
  });

  // CodeMirror 6.44 subtracts a margin from the window's bottom when the page scrolls, not from the visual viewport's (iOS, and
  // Chrome in desktop mode on a tablet, shrink only that one): a margin sized against what can be seen lands under the bar.
  it("when the page scrolls and only the visual viewport shrank for the keyboard, the margins are measured from the window's bottom", async () => {
    vi.useFakeTimers();
    const vv = installViewport(664);
    const { view, viewRef, barRef } = mount();
    barRef.current.getBoundingClientRect = () => ({ top: 303, height: 61 }) as DOMRect;
    const margin = () => Math.max(0, ...view.state.facet(EditorView.scrollMargins).map((of) => of(view)?.bottom ?? 0));
    renderHook(() => useEditorKeyboard({ viewRef, barRef, barUp: true, writing: true, onKeyboardClosed: () => {} }));
    vv.move({ height: 364 });
    await settle(30);
    expect(view.state.field(barClearance).px).toBe(664 - 303 + 8);
    // The room under the last line asks for a distance above what can be seen (a third of it, more than the bar takes):
    // the keyboard's part is added to it too.
    expect(margin()).toBe(Math.round(364 * 0.3) + 300);
  });

  it("an inner scroller (the note column) measures its margin from its own foot, so the keyboard's height is in it when the layout did not shrink", () => {
    const column = document.body.appendChild(document.createElement("div"));
    column.style.overflowY = "auto";
    Object.defineProperty(column, "scrollHeight", { value: 5000, configurable: true });
    Object.defineProperty(column, "clientHeight", { value: 768, configurable: true });
    column.getBoundingClientRect = () => ({ top: 0, bottom: 768, height: 768 }) as DOMRect;
    const view = new EditorView({ parent: column, state: EditorState.create({ doc: "one", extensions: [editorKeyboard()] }) });
    views.push(view);
    try {
      installViewport(768);
      // No keyboard: the bar sits on the foot (bottom 0).
      expect(barClearancePx(view, 716, 768, 0)).toBe(52 + 8);
      // Keyboard 350 px, only the visual viewport shrank: the visible foot is 418, the bar's top 305; the column's own foot is still 768.
      expect(barClearancePx(view, 305, 418, 350)).toBe(768 - 305 + 8);
      // A column the window shrank with the keyboard (resizes-content) ends at the bar.
      column.getBoundingClientRect = () => ({ top: 0, bottom: 418, height: 418 }) as DOMRect;
      expect(barClearancePx(view, 366, 418, 0)).toBe(52 + 8);
      // A scroller taller than the window counts up to the window's foot only.
      column.getBoundingClientRect = () => ({ top: 0, bottom: 9000, height: 9000 }) as DOMRect;
      expect(barClearancePx(view, 366, 418, 0)).toBe(418 - 366 + 8);
    } finally { column.remove(); }
  });

  it("a pan that answers the person's typing and leaves the caret under the bar gets ONE 'nearest' scroll; a pan on its own never does", async () => {
    vi.useFakeTimers();
    const vv = installViewport(800);
    const { view, viewRef, barRef } = mount();
    view.focus();
    vi.spyOn(view, "coordsAtPos").mockReturnValue({ left: 0, right: 0, top: 690, bottom: 720 }); // the bar's top is 716
    renderHook(() => useEditorKeyboard({ viewRef, barRef, barUp: true, writing: true, onKeyboardClosed: () => {} }));
    vv.move({ height: 500 });
    await settle(30);
    const scroll = vi.spyOn(EditorView, "scrollIntoView");
    vv.move({ offsetTop: 60 }); // a hand scroll's pan
    await settle(30);
    expect(scroll).not.toHaveBeenCalled();
    view.contentDOM.dispatchEvent(new Event("beforeinput")); // typed, then the browser pans
    vv.move({ offsetTop: 20 });
    await settle(30);
    expect(scroll).toHaveBeenCalledTimes(1);
    expect(scroll.mock.calls[0]![1]).toEqual({ y: "nearest" });
    vv.move({ offsetTop: 10 }); // the same input is not answered twice
    await settle(30);
    expect(scroll).toHaveBeenCalledTimes(1);
  });
});

describe("short typing layout starts with the keyboard, not after it", () => {
  const SHORT = () => document.documentElement.hasAttribute("data-typing-short");
  type Props = { barUp: boolean; writing: boolean };
  function setup(height = 800) {
    vi.useFakeTimers();
    const vv = installViewport(height);
    const { viewRef, barRef } = mount();
    const hook = renderHook((p: Props) => useEditorKeyboard({ ...p, viewRef, barRef, onKeyboardClosed: () => {} }), { initialProps: { barUp: true, writing: true } });
    return { vv, ...hook };
  }
  // A first writing session that sees the keyboard up at 364 px visible (a tablet in landscape), then the person leaves the editor.
  function seenOnce(vv: ReturnType<typeof installViewport>, rerender: (p: Props) => void) {
    vv.move({ height: 364 });
    expect(SHORT()).toBe(true);
    rerender({ barUp: false, writing: false });
    vv.move({ height: 800 });
    expect(SHORT()).toBe(false);
  }

  it("with a keyboard seen at this width, the bars start to leave at the focus, before any resize", () => {
    const { vv, rerender } = setup();
    expect(SHORT()).toBe(false); // nothing seen yet: waits for the measured size (the old rule)
    seenOnce(vv, rerender);
    rerender({ barUp: true, writing: true });
    expect(SHORT()).toBe(true); // no resize has come
    vv.move({ height: 364 }); // the keyboard's size arrives: the measured rule holds it, no flicker
    expect(SHORT()).toBe(true);
    act(() => { vi.advanceTimersByTime(2000); });
    expect(SHORT()).toBe(true);
  });

  it("a keyboard that rises in steps (tall at its first step) keeps the bars away through the steps", () => {
    const { vv, rerender } = setup();
    seenOnce(vv, rerender);
    rerender({ barUp: true, writing: true });
    vv.move({ height: 640 }); // 160 px of keyboard: open, but still tall
    expect(SHORT()).toBe(true);
    act(() => { vi.advanceTimersByTime(300); });
    vv.move({ height: 364 });
    act(() => { vi.advanceTimersByTime(1500); });
    expect(SHORT()).toBe(true);
  });

  it("a keyboard that rises in steps with long pauses keeps the bars away: the wait restarts at every step", () => {
    const { vv, rerender } = setup();
    seenOnce(vv, rerender);
    rerender({ barUp: true, writing: true });
    act(() => { vi.advanceTimersByTime(600); });
    vv.move({ height: 640 }); // first step at 600 ms: 160 px of keyboard, still tall
    act(() => { vi.advanceTimersByTime(600); }); // 1200 ms after the focus: a fixed 700 ms wait would have given the bars back
    expect(SHORT()).toBe(true);
    vv.move({ height: 364 }); // second step
    act(() => { vi.advanceTimersByTime(2000); });
    expect(SHORT()).toBe(true);
  });

  it("a pinch-zoomed view is not learned as the keyboard's height: after zooming out, the next focus does not guess", () => {
    const { vv, rerender } = setup();
    vv.move({ height: 400, scale: 2 }); // zoomed x2, no keyboard: the view is half as tall
    rerender({ barUp: false, writing: false });
    vv.move({ height: 800, scale: 1 });
    rerender({ barUp: true, writing: true });
    expect(SHORT()).toBe(false); // nothing was learned from the zoom
    vv.move({ height: 364 }); // a real keyboard is learned as before
    rerender({ barUp: false, writing: false });
    vv.move({ height: 800 });
    rerender({ barUp: true, writing: true });
    expect(SHORT()).toBe(true);
  });

  it("no guess under reduce motion (the layout switch a keyboard's time early would only move the caret's line)", () => {
    const { vv, rerender } = setup();
    seenOnce(vv, rerender);
    document.documentElement.setAttribute("data-reduce-motion", "true");
    try {
      rerender({ barUp: true, writing: true });
      expect(SHORT()).toBe(false);
      vv.move({ height: 364 }); // the measured rule is the same as ever
      expect(SHORT()).toBe(true);
    } finally { document.documentElement.removeAttribute("data-reduce-motion"); }
  });

  it("a size that keeps changing cannot keep the bars away for ever: the wait has a longest total", () => {
    const { vv, rerender } = setup();
    seenOnce(vv, rerender);
    rerender({ barUp: true, writing: true });
    let sizes = 0;
    const wobble = () => { vv.move({ height: sizes++ % 2 ? 610 : 640 }); act(() => { vi.advanceTimersByTime(300); }); }; // 160 / 190 px: open, still tall
    for (let i = 0; i < 6; i++) wobble(); // 1.8 s: each change restarts the 700 ms wait
    expect(SHORT()).toBe(true);
    for (let i = 0; i < 6; i++) wobble(); // 3.6 s in all
    expect(SHORT()).toBe(false);
  });

  it("a keyboard whose first step is below the open threshold still restarts the wait, and is not forgotten", () => {
    const { vv, rerender } = setup();
    seenOnce(vv, rerender);
    rerender({ barUp: true, writing: true });
    act(() => { vi.advanceTimersByTime(600); });
    vv.move({ height: 650 }); // first step at 600 ms: 150 px, not yet "open"
    act(() => { vi.advanceTimersByTime(600); });
    expect(SHORT()).toBe(true);
    act(() => { vi.advanceTimersByTime(200); }); // the step stalls past the wait: the bars come back once
    expect(SHORT()).toBe(false);
    vv.move({ height: 800 });
    rerender({ barUp: false, writing: false });
    rerender({ barUp: true, writing: true });
    expect(SHORT()).toBe(true); // something did rise: the keyboard is still remembered, the next focus guesses again
  });

  it("a guess no keyboard answers is withdrawn after a short wait, and not made again until a keyboard is seen up", () => {
    const { vv, rerender } = setup();
    seenOnce(vv, rerender);
    rerender({ barUp: true, writing: true });
    expect(SHORT()).toBe(true);
    act(() => { vi.advanceTimersByTime(600); });
    expect(SHORT()).toBe(true);
    act(() => { vi.advanceTimersByTime(200); });
    expect(SHORT()).toBe(false); // a hardware keyboard: the bars are back
    rerender({ barUp: false, writing: false });
    rerender({ barUp: true, writing: true });
    expect(SHORT()).toBe(false); // no second flash on the next focus
    vv.move({ height: 364 });
    expect(SHORT()).toBe(true); // the measured rule still works
  });

  it("a screen already a little short without any keyboard (browser chrome back) still forgets a keyboard that never rose", () => {
    const { vv, rerender } = setup();
    seenOnce(vv, rerender);
    vv.move({ height: 744 }); // the address bar came back: 56 px less, no keyboard
    rerender({ barUp: true, writing: true });
    expect(SHORT()).toBe(true);
    act(() => { vi.advanceTimersByTime(800); });
    expect(SHORT()).toBe(false); // a hardware keyboard: the bars are back
    rerender({ barUp: false, writing: false });
    rerender({ barUp: true, writing: true });
    expect(SHORT()).toBe(false); // nothing rose during the wait: no second flash
  });

  it("a keyboard that turns out taller than guessed hands the bars back once the wait is over", () => {
    const { vv, rerender } = setup();
    seenOnce(vv, rerender);
    rerender({ barUp: true, writing: true });
    vv.move({ height: 560 });
    act(() => { vi.advanceTimersByTime(800); });
    expect(SHORT()).toBe(false);
  });

  it("no guess without focus, without the bar, or while the keyboard is already up", () => {
    const { vv, rerender } = setup();
    seenOnce(vv, rerender);
    rerender({ barUp: true, writing: false });
    expect(SHORT()).toBe(false);
    rerender({ barUp: false, writing: true });
    expect(SHORT()).toBe(false);
  });

  it("losing focus brings the bars back at once, guess or not", () => {
    const { vv, rerender } = setup();
    seenOnce(vv, rerender);
    rerender({ barUp: true, writing: true });
    expect(SHORT()).toBe(true);
    rerender({ barUp: true, writing: false });
    expect(SHORT()).toBe(false);
  });
});
