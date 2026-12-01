// The network is down for the whole file (helpers/offlineNetwork.ts).
import "./helpers/offlineNetwork";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { EditorView } from "@codemirror/view";

const sendWrite = vi.hoisted(() => vi.fn());
vi.mock("../lib/data/onlineWrite", async (importOriginal) => ({ ...await importOriginal<typeof import("../lib/data/onlineWrite")>(), sendWrite }));
vi.mock("../lib/data/reads", async (importOriginal) => {
  const real = await importOriginal<typeof import("../lib/data/reads")>();
  return { ...real, reads: { ...real.reads, people: { ...real.reads.people, myPref: vi.fn(async () => ({ value: null })) } } };
});

import MarkdownEditor from "../components/MarkdownEditor";
import { caretPoint } from "../lib/popoverPoint";
import { bindAccountStorage } from "../lib/accountStorage";
import { resetAppState, setAppState } from "../lib/appStore";
import { noWorkspaceData } from "../lib/api";
import { hintsSeenStore } from "../lib/hintsSeenStore";

// Surfaces that follow the caret (the `#tag` hint, the field-value input) with the on-screen keyboard
// open and the typed line just above it: they go above that line, never over the text being typed.

const LINE = { left: 50, top: 330, bottom: 350 };
const SURFACE_HEIGHT = 120;
const rect = { x: 0, y: 0, top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0, toJSON: () => ({}) };
Range.prototype.getClientRects = () => [rect] as unknown as DOMRectList;
Range.prototype.getBoundingClientRect = () => rect as DOMRect;

const field = { name: "status", key: "status", type: "text", label: "Status" };
const classTag = { id: "t1", name: "project", schema_fields: [field] };

function setup(value: string) {
  const utils = render(<MarkdownEditor nodeKey="n1" noteTitle="Current" value={value} onChange={vi.fn()} nodes={[]}
    workspaceTags={[]} attrClassTags={[classTag as never]} onAttrSet={vi.fn()} onMediaInsert={vi.fn(async () => null)} />);
  const view = EditorView.findFromDOM(utils.container.querySelector(".cm-editor") as HTMLElement)!;
  const type = (text: string) => act(() => {
    const at = view.state.selection.main.head;
    view.dispatch({ changes: { from: at, insert: text }, selection: { anchor: at + text.length }, userEvent: "input.type" });
  });
  act(() => { view.contentDOM.focus(); view.dispatch({ selection: { anchor: view.state.doc.length } }); });
  return { view, type };
}

/** Where the surface's bottom edge lands, from the position the popover wrote on it. */
const bottomOf = (el: HTMLElement) => Number.parseFloat(el.style.getPropertyValue("--popover-y")) + SURFACE_HEIGHT;

beforeEach(async () => {
  sendWrite.mockImplementation(async (_m: string, _p: string, body: { value: unknown }) => ({ value: body.value }));
  bindAccountStorage("caret-popover-test", "");
  hintsSeenStore.save(null);
  await hintsSeenStore.sync();
  resetAppState();
  setAppState({ online: true, data: { ...noWorkspaceData, nodes: [] } });
  vi.spyOn(EditorView.prototype, "coordsAtPos").mockReturnValue({ ...LINE, right: 60 });
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    return (this.matches("[role=status], [role=group]") ? { width: 260, height: SURFACE_HEIGHT } : rect) as DOMRect;
  });
  // A 372px-high window: the keyboard takes the rest.
  Object.defineProperty(window, "visualViewport", { value: { offsetTop: 0, height: 372, addEventListener: () => {}, removeEventListener: () => {} }, configurable: true });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); Object.defineProperty(window, "visualViewport", { value: undefined, configurable: true }); });

describe("caretPoint", () => {
  it("is just under the line, and carries the line's top", () => {
    expect(caretPoint({ coordsAtPos: () => LINE }, 3)).toEqual({ x: 50, y: 356, lineTop: 330 });
    expect(caretPoint({ coordsAtPos: () => null }, 3)).toBeNull();
  });
});

describe("a surface opened at the caret near the keyboard", () => {
  it("the #tag hint ends above the line being typed", async () => {
    const s = setup("and ");
    s.type("#os ");
    const hint = await waitFor(() => { const el = document.querySelector<HTMLElement>(".hashtag-hint"); expect(el).toBeTruthy(); return el!; });
    expect(bottomOf(hint)).toBeLessThanOrEqual(LINE.top);
  });

  it("the field-value input ends above the line being typed", async () => {
    const s = setup("");
    s.type("/Status");
    const item = await waitFor(() => {
      const el = Array.from(document.querySelectorAll<HTMLElement>(".slash-menu-item")).find((b) => b.textContent?.includes("Set Status"));
      expect(el).toBeTruthy();
      return el!;
    });
    act(() => { fireEvent.mouseDown(item); });
    const input = await waitFor(() => { const el = document.querySelector<HTMLElement>("[role=group][aria-label='Set Status']"); expect(el).toBeTruthy(); return el!; });
    expect(bottomOf(input)).toBeLessThanOrEqual(LINE.top);
  });
});
