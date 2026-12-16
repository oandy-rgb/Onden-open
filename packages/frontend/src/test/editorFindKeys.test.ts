// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { closeSearchPanel, getSearchQuery, openSearchPanel } from "@codemirror/search";
import { editorFind, openFind, revealRange } from "../lib/editorFind";
import { editorBlocks } from "../lib/editorBlocks";

const emptyRects = () => Object.assign([], { item: () => null }) as unknown as DOMRectList;
Range.prototype.getClientRects ??= emptyRects;
Range.prototype.getBoundingClientRect ??= () => new DOMRect();

const views: EditorView[] = [];
afterEach(() => { views.splice(0).forEach((v) => v.destroy()); document.body.innerHTML = ""; });

/** Types one key the way the browser does: the character lands at the caret
 *  (replacing the selection), then `input` fires. */
function typeKey(input: HTMLInputElement, ch: string) {
  const { selectionStart: s, selectionEnd: e } = input;
  const from = s ?? input.value.length, to = e ?? from;
  input.value = input.value.slice(0, from) + ch + input.value.slice(to);
  input.setSelectionRange(from + ch.length, from + ch.length);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

describe("找字框逐鍵輸入", () => {
  it("找字框在輸入途中被重建（沒經過 Ctrl+F）時，不會把已打的字全選", () => {
    let selects = 0;
    const orig = HTMLInputElement.prototype.select;
    HTMLInputElement.prototype.select = function () { selects++; return orig.call(this); };
    try {
      const view = new EditorView({ state: EditorState.create({ doc: "k7m2 here\nk7 there", extensions: [editorBlocks, editorFind] }), parent: document.body });
      views.push(view);
      openFind(view);
      let input = view.dom.querySelector<HTMLInputElement>(".note-find-input")!;
      for (const ch of "k7") typeKey(input, ch);
      const before = selects;
      closeSearchPanel(view);
      openSearchPanel(view); // a rebuilt panel, not the person pressing Ctrl+F
      input = view.dom.querySelector<HTMLInputElement>(".note-find-input")!;
      expect(input.value).toBe("k7");
      expect(selects).toBe(before);
    } finally { HTMLInputElement.prototype.select = orig; }
  });

  it("連打 k 7 m 2 留下 k7m2，輸入框沒有被重建或全選", () => {
    const view = new EditorView({ state: EditorState.create({ doc: "k7m2 here\nk7 there", extensions: [editorFind] }), parent: document.body });
    views.push(view);
    openFind(view);
    const input = view.dom.querySelector<HTMLInputElement>(".note-find-input")!;
    for (const ch of "k7m2") typeKey(input, ch);
    expect(input.value).toBe("k7m2");
    expect(view.dom.querySelector(".note-find-input")).toBe(input);
  });

  it("關掉找字列後，命中標示與剛跳到的閃爍標示都清掉", () => {
    const view = new EditorView({ state: EditorState.create({ doc: "abc abc", extensions: [editorFind] }), parent: document.body });
    views.push(view);
    openFind(view);
    const input = view.dom.querySelector<HTMLInputElement>(".note-find-input")!;
    for (const ch of "abc") typeKey(input, ch);
    revealRange(view, { from: 4, to: 7 });
    expect(view.dom.querySelectorAll(".cm-findFlash").length).toBe(1);
    view.dom.querySelector<HTMLButtonElement>("button[aria-label='Close find']")!.click();
    expect(view.dom.querySelectorAll(".cm-findFlash").length).toBe(0);
    expect(getSearchQuery(view.state).search).toBe("");
    // The next Ctrl+F still comes back pre-filled.
    openFind(view);
    expect(view.dom.querySelector<HTMLInputElement>(".note-find-input")!.value).toBe("abc");
  });
});
