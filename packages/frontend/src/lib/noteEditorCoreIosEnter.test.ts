// One Enter on an iPhone or iPad breaks the line once. CodeMirror there lets the system act on the key and runs the
// Enter keys itself a moment later (it decides so from the browser's name when it loads, hence the name set first and a
// file of its own); the core's own handling of the same Enter, made for Android, must stay out of it.
import { afterEach, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  Object.defineProperty(navigator, "userAgent", {
    configurable: true,
    value: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1",
  });
});

import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { noteEditorCore } from "./noteEditorCore";

let view: EditorView | undefined;
afterEach(() => { view?.destroy(); document.body.innerHTML = ""; vi.useRealTimers(); });

/** What iOS sends for one Enter: the key, then the wish to break the paragraph. */
function pressEnter(on: EditorView) {
  on.contentDOM.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", keyCode: 13, bubbles: true, cancelable: true }));
  on.contentDOM.dispatchEvent(new InputEvent("beforeinput", { inputType: "insertParagraph", bubbles: true, cancelable: true }));
  vi.advanceTimersByTime(200);
}

describe("Enter on an iPhone", () => {
  it.each([
    ["in plain text", "# title", "# title\n"],
    ["on a list item", "- one", "- one\n- "],
  ])("%s breaks the line once", (_where, doc, after) => {
    vi.useFakeTimers();
    view = new EditorView({
      parent: document.body.appendChild(document.createElement("div")),
      state: EditorState.create({ doc, selection: { anchor: doc.length }, extensions: [noteEditorCore({ embeds: () => ({ nodes: [], from: null }) })] }),
    });
    pressEnter(view);
    expect(view.state.doc.toString()).toBe(after);
  });
});
