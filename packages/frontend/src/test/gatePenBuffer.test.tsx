// Pen strokes made while the membership gate is still see-through are kept and drawn by the surface under it once the
// gate lifts; a refused or changed place drops them (lib/gateStrokes).
import { act, render, cleanup } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fc from "fast-check";
import GatePenBuffer from "../components/GatePenBuffer";
import { setOnline } from "../lib/appStore";
import { InkEngine, type InkEngineOptions } from "../lib/ink/engine";

type At = { x: number; y: number };
/** lib/gateStrokes' limit on kept points. */
const HELD_POINTS_LIMIT = 20_000;
const engines: Array<() => void> = [];

/** One pane with a page surface and its engine, and the gate as its sibling. */
function stage(options: Partial<InkEngineOptions> = {}) {
  const gate = document.createElement("div");
  gate.className = "membership-gate";
  const pane = document.createElement("div");
  pane.dataset.paneNote = "note-1";
  pane.innerHTML = '<div data-page-key="p1"></div>';
  document.body.append(gate, pane);
  const sheet = pane.firstElementChild as HTMLElement;
  let origin = { x: 0, y: 0 };
  const mount = (opts: Partial<InkEngineOptions> = {}) => {
    const host = document.createElement("div");
    sheet.append(host);
    host.getBoundingClientRect = () => ({ left: origin.x, top: origin.y, right: origin.x + 500, bottom: origin.y + 500, width: 500, height: 500, x: origin.x, y: origin.y, toJSON: () => ({}) });
    const engine = new InkEngine({
      committedCanvas: document.createElement("canvas"), wetCanvas: document.createElement("canvas"),
      manageCanvasSize: false, gestures: { pan: () => {}, zoom: () => {} }, ...options, ...opts,
    });
    const dispose = engine.addPointerHandlers(host);
    const unmount = () => { dispose(); engine.destroy(); host.remove(); };
    engines.push(unmount);
    return { host, engine, unmount, count: () => engine.serialize().strokes.length };
  };
  const first = mount();
  let top: Element | null = null;
  document.elementFromPoint = () => top ?? sheet.lastElementChild;
  const view = render(<GatePenBuffer active />);
  return {
    gate, pane, sheet, mount, view, ...first,
    move: (to: At) => { origin = to; },
    cover: (el: Element | null) => { top = el; },
    lift: () => view.rerender(<GatePenBuffer active={false} />),
    raise: () => view.rerender(<GatePenBuffer active />),
  };
}

function pointer(target: Element, type: string, at: At, extra: PointerEventInit = {}) {
  const event = new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 1, pointerType: "pen", button: type === "pointermove" ? -1 : 0, buttons: type === "pointerup" ? 0 : 1, clientX: at.x, clientY: at.y, pressure: 0.7, ...extra });
  act(() => { target.dispatchEvent(event); });
  return event;
}

function stroke(target: Element, y = 20, extra: PointerEventInit = {}) {
  pointer(target, "pointerdown", { x: 20, y }, extra);
  pointer(target, "pointermove", { x: 40, y: y + 5 }, extra);
  pointer(target, "pointerup", { x: 60, y: y + 10 }, extra);
}

beforeEach(() => {
  setOnline(true);
  vi.stubGlobal("requestAnimationFrame", () => 1);
  vi.stubGlobal("cancelAnimationFrame", () => {});
});
afterEach(() => {
  cleanup();
  engines.splice(0).forEach((stop) => stop());
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

describe("pen strokes behind the see-through gate", () => {
  it("are drawn once, with their points and pressure, when the gate lifts", () => {
    const s = stage();
    stroke(s.gate);
    expect(s.count()).toBe(0);
    s.lift();
    expect(s.count()).toBe(1);
    expect(s.engine.serialize().strokes[0]!.points).toEqual([[20, 20, 0.7], [40, 25, 0.7], [60, 30, 0.7]]);
    s.raise(); s.lift();
    expect(s.count()).toBe(1);
  });

  it("continue as one stroke when the pen is still down as the gate lifts", () => {
    const s = stage();
    pointer(s.gate, "pointerdown", { x: 20, y: 20 });
    pointer(s.gate, "pointermove", { x: 30, y: 30 });
    s.lift();
    pointer(s.host, "pointermove", { x: 40, y: 40 });
    pointer(s.host, "pointerup", { x: 50, y: 50 });
    expect(s.count()).toBe(1);
    expect(s.engine.serialize().strokes[0]!.points.map((p) => p[0])).toEqual([20, 30, 40, 50]);
  });

  it("stay on the drawing when the view moved meanwhile", () => {
    const s = stage();
    stroke(s.gate);
    s.move({ x: 7, y: 9 });
    s.lift();
    expect(s.engine.serialize().strokes[0]!.points[0]!.slice(0, 2)).toEqual([20, 20]);
  });

  it("go to the rebuilt surface of the same page", () => {
    const s = stage();
    stroke(s.gate);
    s.unmount();
    const next = s.mount();
    s.lift();
    expect(next.count()).toBe(1);
  });

  it.each<[string, (s: ReturnType<typeof stage>) => void]>([
    ["the pane shows another note", (s) => { s.pane.dataset.paneNote = "note-2"; }],
    ["the page changed", (s) => { s.sheet.dataset.pageKey = "p2"; }],
    ["the surface is gone", (s) => { s.pane.remove(); }],
    ["the drawing became read-only", (s) => { s.engine.load({ version: 1, requires: ["from-a-newer-version"], strokes: [], erased: {}, page: { width: 1000 } } as never); }],
    ["something else is on top", (s) => { s.cover(document.body); }],
    ["the gate lifted because the server cannot be reached", () => { setOnline(false); }],
    ["access was refused (the buffer is unmounted)", (s) => { s.view.unmount(); }],
  ])("are dropped when %s", (_name, change) => {
    const s = stage();
    stroke(s.gate);
    change(s);
    if (!_name.startsWith("access")) s.lift();
    expect(s.count()).toBe(0);
  });

  it("are not kept once the gate is visible", () => {
    const s = stage();
    s.gate.style.backgroundColor = "rgba(255, 255, 255, 0.4)";
    stroke(s.gate);
    s.lift();
    expect(s.count()).toBe(0);
  });

  it("are not kept when the system takes the pointer away", () => {
    const s = stage();
    pointer(s.gate, "pointerdown", { x: 20, y: 20 });
    pointer(s.gate, "pointermove", { x: 30, y: 30 });
    pointer(s.gate, "pointercancel", { x: 30, y: 30 });
    s.lift();
    expect(s.count()).toBe(0);
  });

  it("are not kept for a finger that scrolls, nor for the gate's own button", () => {
    const s = stage({ stylusOnly: true });
    stroke(s.gate, 20, { pointerType: "touch" });
    const button = document.createElement("button");
    s.gate.append(button);
    stroke(button);
    s.lift();
    expect(s.count()).toBe(0);
  });

  it("are kept for a finger that draws, and dropped when a second finger makes it a gesture", () => {
    const s = stage();
    stroke(s.gate, 20, { pointerType: "touch" });
    pointer(s.gate, "pointerdown", { x: 20, y: 90 }, { pointerType: "touch", pointerId: 2 });
    pointer(s.gate, "pointerdown", { x: 80, y: 90 }, { pointerType: "touch", pointerId: 3 });
    pointer(s.gate, "pointerup", { x: 20, y: 90 }, { pointerType: "touch", pointerId: 2 });
    pointer(s.gate, "pointerup", { x: 80, y: 90 }, { pointerType: "touch", pointerId: 3 });
    s.lift();
    expect(s.count()).toBe(1);
  });

  it("are not kept while the surface is hidden", () => {
    const s = stage();
    s.host.style.visibility = "hidden";
    stroke(s.gate);
    s.host.style.visibility = "";
    s.lift();
    expect(s.count()).toBe(0);
  });

  it("keep a finger stroke made well after a pen stroke (palm rejection reads the original times)", () => {
    const s = stage();
    const at = (type: string, y: number, t: number, pointerType: string) => {
      const event = new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: pointerType === "pen" ? 1 : 2, pointerType, button: 0, clientX: type === "pointerup" ? 60 : 20, clientY: y });
      Object.defineProperty(event, "timeStamp", { value: t });
      act(() => { s.gate.dispatchEvent(event); });
    };
    at("pointerdown", 20, 1000, "pen"); at("pointerup", 20, 1100, "pen");
    at("pointerdown", 90, 5000, "touch"); at("pointerup", 90, 5100, "touch");
    at("pointerdown", 150, 5200, "pen"); at("pointerup", 150, 5300, "pen");
    at("pointerdown", 200, 5400, "touch"); at("pointerup", 200, 5500, "touch"); // a palm, right after the pen
    s.lift();
    expect(s.count()).toBe(3);
  });

  it("go to the surface on top when two lie under the point", () => {
    const s = stage();
    const second = s.mount();
    second.host.dataset.second = "";
    s.cover(second.host);
    stroke(s.gate);
    s.lift();
    expect([s.count(), second.count()]).toEqual([0, 1]);
  });

  it("show the gate at the point limit instead of losing any silently", () => {
    const s = stage();
    pointer(s.gate, "pointerdown", { x: 1, y: 1 });
    for (let i = 0; i < HELD_POINTS_LIMIT; i++) s.gate.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, pointerId: 1, pointerType: "pen", clientX: i % 400, clientY: 50 }));
    expect(s.gate.classList.contains("membership-gate--shown")).toBe(true);
    pointer(s.gate, "pointerup", { x: 2, y: 2 });
    stroke(s.gate, 100);
    s.lift();
    expect(s.count()).toBe(1);
    expect(s.engine.serialize().strokes[0]!.points).toHaveLength(HELD_POINTS_LIMIT + 2);
  }, 30_000);

  it("in any order of gate, strokes, refusal and page change: none after a refusal, otherwise each exactly once", () => {
    const op = fc.constantFrom("raise", "lift", "stroke", "page", "refuse");
    fc.assert(fc.property(fc.array(op, { maxLength: 14 }), (ops) => {
      const s = stage();
      let gated = true, refused = false, page = 1, drawn = 0, held = 0;
      try {
        for (const next of ops) {
          if (refused) break;
          if (next === "stroke") { stroke(gated ? s.gate : s.host); if (gated) held++; else drawn++; }
          else if (next === "raise") { s.raise(); gated = true; }
          else if (next === "lift") { s.lift(); gated = false; drawn += held; held = 0; }
          else if (next === "page") { s.sheet.dataset.pageKey = `p${++page}`; held = 0; }
          else if (gated) { s.view.unmount(); refused = true; held = 0; }
          expect(s.count()).toBe(drawn);
        }
      } finally { cleanup(); s.unmount(); s.gate.remove(); s.pane.remove(); }
    }), { numRuns: 60 });
  });
});
