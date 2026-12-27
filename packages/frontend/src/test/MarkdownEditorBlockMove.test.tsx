// The screens under test load data on mount; the network is down for the whole file (helpers/offlineNetwork.ts).
import "./helpers/offlineNetwork";
import { describe, it, expect, vi, afterEach } from "vitest";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { EditorView } from "@codemirror/view";
import { undo } from "@codemirror/commands";
import { foldedRanges } from "@codemirror/language";
import MarkdownEditor from "../components/MarkdownEditor";
import { editorAnchorsOf, setEditorAnchors } from "../lib/editorAnchors";
import { toggleHeadingFold } from "../lib/editorFold";
import { takeEditorChanges } from "../lib/editorChangeLog";
import { BLOCK_MOVE_KEYS } from "../lib/shortcuts";

// Moving a block in the note editor: the keys, the paragraph menu's two rows, and what travels with the block
// (anchors, folds, the caret, the change log). Where a block may go: @onden/markdown movableBlocks' own tests.

const rect = { x: 0, y: 0, top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0, toJSON: () => ({}) };
Range.prototype.getClientRects = () => [rect] as unknown as DOMRectList;
Range.prototype.getBoundingClientRect = () => rect as DOMRect;

const original = window.matchMedia;
afterEach(() => { window.matchMedia = original; });

function media(matching: string[]) {
  window.matchMedia = vi.fn((query: string) => ({
    matches: matching.includes(query), media: query, addEventListener: vi.fn(), removeEventListener: vi.fn(),
  })) as unknown as typeof window.matchMedia;
}

function setup(value: string, readOnly = false) {
  const utils = render(
    <MarkdownEditor nodeKey="n1" noteTitle="My note" value={value} onChange={vi.fn()} nodes={[]} workspaceTags={[]}
      onMediaInsert={vi.fn(async () => null)} readOnly={readOnly} />,
  );
  const view = EditorView.findFromDOM(utils.container.querySelector(".cm-editor") as HTMLElement)!;
  act(() => { view.contentDOM.focus(); });
  const caret = (word: string) => act(() => { view.dispatch({ selection: { anchor: view.state.doc.toString().indexOf(word) } }); });
  const press = (direction: "up" | "down") => act(() => {
    fireEvent.keyDown(view.contentDOM, { key: direction === "up" ? "PageUp" : "PageDown", altKey: true });
  });
  return { ...utils, view, caret, press, text: () => view.state.doc.toString() };
}
const caretLine = (view: EditorView) => view.state.doc.lineAt(view.state.selection.main.head).text;

describe("the keys", () => {
  it("leave Ctrl+Shift+arrows to selecting text", () => {
    const { view, caret, text } = setup("one\n\ntwo");
    caret("two");
    act(() => { fireEvent.keyDown(view.contentDOM, { key: "ArrowUp", ctrlKey: true, shiftKey: true }); });
    expect(text()).toBe("one\n\ntwo");
  });

  it("are Alt+PageUp/Down (⌃⌘ arrows on a Mac), not CodeMirror's Alt+arrows, which still move a line", () => {
    expect(BLOCK_MOVE_KEYS.up).toEqual({ key: "Alt-PageUp", mac: "Cmd-Ctrl-ArrowUp" });
    const { view, caret, text } = setup("one\nstill one\n\ntwo");
    caret("still");
    act(() => { fireEvent.keyDown(view.contentDOM, { key: "ArrowUp", altKey: true }); });
    expect(text()).toBe("still one\none\n\ntwo");
  });

  it("move the caret's block and take the caret along; one undo puts it back", () => {
    const { view, caret, press, text } = setup("first\n\nsecond line\nof it\n\nthird");
    caret("of it");
    press("up");
    expect(text()).toBe("second line\nof it\n\nfirst\n\nthird");
    expect(caretLine(view)).toBe("of it");
    press("down");
    press("down");
    expect(text()).toBe("first\n\nthird\n\nsecond line\nof it");
    act(() => { undo(view); });
    expect(text()).toBe("first\n\nsecond line\nof it\n\nthird");
  });

  it("do nothing in a read-only note", () => {
    const { caret, press, text } = setup("one\n\ntwo", true);
    caret("two");
    press("up");
    expect(text()).toBe("one\n\ntwo");
  });
});

describe("what travels with a moved block", () => {
  it("its paragraph anchors, and those of the pieces inside it; the others stay on their own; undo restores all", () => {
    const md = "other\n\n- item\n  - child\n- last";
    const { view, caret, press, text } = setup(md);
    const span = (id: string, words: string) => ({ id, from: text().indexOf(words), to: text().indexOf(words) + words.length });
    const before = [span("o", "other"), span("i", "- item\n  - child"), span("c", "- child"), span("l", "- last")];
    act(() => { view.dispatch({ effects: setEditorAnchors.of(before) }); });
    const words = () => Object.fromEntries(editorAnchorsOf(view.state).map((a) => [a.id, view.state.sliceDoc(a.from, a.to)]));
    const whole = words();
    caret("item");
    press("down");
    expect(text()).toBe("other\n\n- last\n- item\n  - child");
    expect(words()).toEqual(whole);
    press("up");
    press("up");
    expect(text()).toBe("- item\n  - child\n\nother\n- last");
    expect(words()).toEqual(whole);
    act(() => { undo(view); });
    expect(words()).toEqual(whole);
  });

  it("the change log hands the server the move and where the anchors are now", () => {
    const md = "alpha\n\nbeta";
    const { view, caret, press, text } = setup(md);
    act(() => { view.dispatch({ effects: setEditorAnchors.of([{ id: "a", from: 0, to: 5 }, { id: "b", from: 7, to: 11 }]) }); });
    caret("beta");
    press("up");
    const taken = takeEditorChanges("n1", md.length, text().length)!;
    expect(taken.body.carried_anchors).toEqual(expect.arrayContaining([{ id: "b", from: 0, to: 4 }, { id: "a", from: 6, to: 11 }]));
    expect(taken.taken.composed.apply(view.state.toText(md)).toString()).toBe("beta\n\nalpha");
  });

  it("a folded heading stays folded, also after undo, and nothing is put inside its section", () => {
    const md = "# A\na text\n\n# B\nb text\n\n# C\nc";
    const { view, caret, press, text } = setup(md);
    act(() => { toggleHeadingFold(view, text().indexOf("# B")); });
    const folded = () => { const out: string[] = []; foldedRanges(view.state).between(0, view.state.doc.length, (a, b) => { out.push(view.state.sliceDoc(a, b)); }); return out.map((s) => s.trim()); };
    expect(folded()).toEqual(["b text"]);
    caret("# B");
    press("up");
    expect(text()).toBe("# B\nb text\n\n# A\na text\n\n# C\nc");
    expect(folded()).toEqual(["b text"]);
    act(() => { undo(view); });
    expect(text()).toBe(md);
    expect(folded()).toEqual(["b text"]);
    // A paragraph passing a folded section goes past all of it.
    const two = setup("para\n\n# H\ninside\n\n# I\nx");
    act(() => { toggleHeadingFold(two.view, two.text().indexOf("# H")); });
    two.caret("para");
    two.press("down");
    expect(two.text()).toBe("# H\ninside\n\npara\n\n# I\nx");
  });
});

describe("the paragraph menu (the desktop handle, Alt+P)", () => {
  const openMenu = (view: EditorView) => act(async () => { fireEvent.keyDown(view.contentDOM, { key: "p", altKey: true }); });
  const items = () => within(screen.getByRole("menu", { name: "This paragraph" })).getAllByRole("menuitem");

  it("lists 上移 and 下移 with their keys, and does them", async () => {
    const { view, caret, text } = setup("one\n\ntwo");
    caret("two");
    await openMenu(view);
    const up = items().find((i) => i.textContent!.startsWith("Move up"))!;
    expect(up.textContent).toBe("Move upAlt+PageUp");
    await act(async () => { fireEvent.click(up); });
    expect(text()).toBe("two\n\none");
  });

  it("beside a table offers only the moves", async () => {
    const md = "one\n\n| a |\n| - |\n| 1 |";
    const { view, caret, text } = setup(md);
    caret("| 1");
    await openMenu(view);
    expect(items().map((i) => i.textContent!.replace(/Alt\+.*/, ""))).toEqual(["Move up", "Move down", "Edit the toolbar…"]);
    await act(async () => { fireEvent.click(items()[0]!); });
    expect(text()).toBe("| a |\n| - |\n| 1 |\n\none");
  });
});

describe("a phone", () => {
  it("redraws its bar when the resting caret reaches a block that can move and has no paragraph", async () => {
    media(["(pointer: coarse)", "(max-width: 900px)"]);
    const { view, text, container } = setup("---\ntitle: x\n---\n\n```\ncode\n```\n\nafter");
    const up = () => within(container.querySelector<HTMLElement>(".md-mobile-toolbar")!).queryByRole("button", { name: "Move up" });
    // In the front matter there is neither a paragraph nor a block; in the code there is only a block.
    const rest = async (word: string) => {
      await act(async () => { view.dispatch({ selection: { anchor: text().indexOf(word) } }); });
      // Past the pause after which the bar reads what the caret is on (CARET_OFFERS_PAUSE_MS).
      await act(async () => { await new Promise((done) => setTimeout(done, 600)); });
    };
    await rest("title");
    await rest("x\n---");
    expect(up()).toBeNull();
    await rest("code");
    expect(up()).not.toBeNull();
  });

  it("has the two buttons on its bar, for a table as for a paragraph", async () => {
    media(["(pointer: coarse)", "(max-width: 900px)"]);
    const { view, caret, text, container } = setup("one\n\n| a |\n| - |");
    caret("| a");
    await act(async () => { view.dispatch({ selection: { anchor: text().indexOf("| a") + 1 } }); });
    const up = within(container.querySelector<HTMLElement>(".md-mobile-toolbar")!).getByRole("button", { name: "Move up" });
    await act(async () => { fireEvent.click(up); });
    expect(text()).toBe("| a |\n| - |\n\none");
  });
});
