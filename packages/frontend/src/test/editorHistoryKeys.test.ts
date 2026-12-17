// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { EditorState } from "@codemirror/state";
import { EditorView, keymap, runScopeHandlers } from "@codemirror/view";
import { history, defaultKeymap, undo } from "@codemirror/commands";
import { historyKeys } from "../lib/editorFormat";

const emptyRects = () => Object.assign([], { item: () => null }) as unknown as DOMRectList;
Range.prototype.getClientRects ??= emptyRects;
Range.prototype.getBoundingClientRect ??= () => new DOMRect();

const views: EditorView[] = [];
afterEach(() => { views.splice(0).forEach((v) => v.destroy()); document.body.innerHTML = ""; });

function press(view: EditorView, init: KeyboardEventInit) {
  const e = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init });
  return runScopeHandlers(view, e, "editor");
}

describe("復原與取消復原的按鍵（Windows／Linux 的 Ctrl）", () => {
  it("Ctrl+Z 復原，Ctrl+Shift+Z 取消復原（不是再復原一次），Ctrl+Y 也是", () => {
    const view = new EditorView({
      state: EditorState.create({ doc: "", extensions: [history(), keymap.of([...defaultKeymap, ...historyKeys])] }),
      parent: document.body,
    });
    views.push(view);
    for (const ch of "ab") view.dispatch({ changes: { from: view.state.doc.length, insert: ch }, userEvent: "input.type" });
    undo(view); // history groups fast typing: "ab" is one step
    expect(view.state.doc.toString()).toBe("");
    const redoKey = press(view, { key: "Z", code: "KeyZ", keyCode: 90, ctrlKey: true, shiftKey: true });
    expect(view.state.doc.toString()).toBe("ab");
    expect(redoKey).toBe(true);
    press(view, { key: "z", code: "KeyZ", keyCode: 90, ctrlKey: true });
    expect(view.state.doc.toString()).toBe("");
    press(view, { key: "y", code: "KeyY", keyCode: 89, ctrlKey: true });
    expect(view.state.doc.toString()).toBe("ab");
    // Shift+Z again with nothing left to redo must not undo.
    press(view, { key: "Z", code: "KeyZ", keyCode: 90, ctrlKey: true, shiftKey: true });
    expect(view.state.doc.toString()).toBe("ab");
  });
});
