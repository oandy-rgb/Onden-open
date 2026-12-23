// @vitest-environment jsdom
// A line ending in several `{…}`: the editor says only the last counts and offers one group (lib/tagGroupsHint).
import "./helpers/offlineNetwork";
import { describe, it, expect, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { EditorView } from "@codemirror/view";
import { undo } from "@codemirror/commands";
import MarkdownEditor from "../components/MarkdownEditor";
import { tagGroupsHintAt } from "../lib/tagGroupsHint";

const rect = { x: 0, y: 0, top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0, toJSON: () => ({}) };
Range.prototype.getClientRects = () => [rect] as unknown as DOMRectList;
Range.prototype.getBoundingClientRect = () => rect as DOMRect;

const MESSAGE = "Only the last group counts as tags";

function setup(value: string) {
  const onChange = vi.fn();
  const utils = render(<MarkdownEditor value={value} onChange={onChange} nodes={[]} onMediaInsert={async () => null} />);
  const view = EditorView.findFromDOM(utils.container.querySelector<HTMLElement>(".cm-editor")!)!;
  return { view, onChange };
}
const type = (view: EditorView, text: string, at = view.state.doc.length) => act(() => {
  view.dispatch({ changes: { from: at, insert: text }, selection: { anchor: at + text.length }, userEvent: "input.type" });
});
const shown = () => screen.queryByText(MESSAGE) !== null;
const merge = () => act(() => { fireEvent.click(screen.getByRole("button", { name: "Merge into one" })); });

describe("tagGroupsHintAt", () => {
  const at = (doc: string) => tagGroupsHintAt(doc, doc.length);

  it("merges the adjacent groups ending a line, keeping every entry in order", () => {
    expect(at("問題 {子標籤} {複習}")).toMatchObject({ written: "{子標籤} {複習}", merged: "{子標籤, 複習}" });
    expect(at("- 問題 {a, b}{c} {d}")?.merged).toBe("{a, b, c, d}");
    expect(at("## 標題 {a} {b}")?.merged).toBe("{a, b}");
  });

  it("says nothing for one group, groups apart, or braces the parser reads as words", () => {
    for (const doc of [
      "問題 {複習}", "問題 {a, b}", "{a} 中間有字 {b}", "{a} {b} 後面有字", "x {} {a}",
      "for (;;) { i++; } {a}", "a {x;} {b}", "`{a} {b}`", "```\n{a} {b}\n```", "$$\n{a} {b}\n$$", "[{a} {b}](u)",
      "| {a} {b} |\n| --- |", "上一行 {a}\n{b}", "{a} {b}\n段落還有下一行",
    ]) expect(at(doc), doc).toBeNull();
  });
});

describe("the editor's note for several groups", () => {
  it("shows once the second group is closed, and not for one group", () => {
    const { view } = setup("問題");
    type(view, " {子標籤}");
    expect(shown()).toBe(false);
    type(view, " {複習}");
    expect(shown()).toBe(true);
    expect(screen.getByText("For several tags, write one group: {子標籤, 複習}")).toBeTruthy();
  });

  it("is not shown in code, in math, or in a link", () => {
    for (const [before, after] of [["```\n", "\n```"], ["$$\n", "\n$$"], ["`", "`"], ["$", "$"], ["[", "](u)"]] as const) {
      const { view } = setup(before + after);
      type(view, "x {a} {b}", before.length);
      expect(shown(), before).toBe(false);
    }
  });

  it("is not shown while an IME composition is open, and is shown when it ends", () => {
    const { view } = setup("問題 {a}");
    act(() => { view.contentDOM.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true })); });
    type(view, " {b}");
    expect(shown()).toBe(false);
    act(() => { view.contentDOM.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true })); });
    expect(shown()).toBe(true);
  });

  it("appearing takes no focus, changes no text and writes no selection", () => {
    const { view, onChange } = setup("問題 {a}");
    act(() => view.focus());
    // Typed during a composition, so the hint's appearing (at its end) is a step of its own to watch.
    act(() => { view.contentDOM.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true })); });
    type(view, " {b}");
    onChange.mockClear();
    const writes = (["collapse", "extend", "addRange", "setBaseAndExtent", "removeAllRanges"] as const)
      .map((name) => vi.spyOn(Selection.prototype, name));
    const doc = view.state.doc, selection = view.state.selection;
    act(() => { view.contentDOM.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true })); });
    expect(shown()).toBe(true);
    expect(view.state.doc).toBe(doc);
    expect(view.state.selection).toBe(selection);
    expect(document.activeElement).toBe(view.contentDOM);
    for (const write of writes) expect(write).not.toHaveBeenCalled();
    expect(onChange).not.toHaveBeenCalled();
    for (const write of writes) write.mockRestore();
  });

  it("one press writes one group, sets no selection, and one undo brings the two back", () => {
    const { view, onChange } = setup("問題 {子標籤}\n\n其他段落");
    type(view, " {複習}", "問題 {子標籤}".length);
    const dispatch = vi.spyOn(view, "dispatch");
    merge();
    expect(view.state.doc.toString()).toBe("問題 {子標籤, 複習}\n\n其他段落");
    expect(dispatch.mock.calls.some(([spec]) => (spec as { selection?: unknown }).selection !== undefined)).toBe(false);
    expect(onChange).toHaveBeenLastCalledWith("問題 {子標籤, 複習}\n\n其他段落");
    expect(shown()).toBe(false);
    act(() => { undo(view); });
    expect(view.state.doc.toString()).toBe("問題 {子標籤} {複習}\n\n其他段落");
  });

  it("closed once, it stays closed for the same groups", () => {
    const { view } = setup("問題 {a}");
    type(view, " {b}");
    act(() => { fireEvent.click(screen.getByRole("button", { name: "Close" })); });
    act(() => { view.dispatch({ selection: { anchor: 0 } }); });
    act(() => { view.dispatch({ selection: { anchor: view.state.doc.length } }); });
    expect(shown()).toBe(false);
  });
});
