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
  input.focus(); // the person is typing in it; CodeMirror treats a focused search box differently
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

  it("Enter 跳下一個命中後接著打字，不會蓋掉已打的字", () => {
    const view = new EditorView({ state: EditorState.create({ doc: "ab abc ab", extensions: [editorFind] }), parent: document.body });
    views.push(view);
    openFind(view);
    const input = view.dom.querySelector<HTMLInputElement>(".note-find-input")!;
    for (const ch of "ab") typeKey(input, ch);
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    typeKey(input, "c");
    expect(input.value).toBe("abc");
  });

  it("關掉找字列後游標停在命中字尾，不留選取（也就沒有「相同的字」標示，接著打字不蓋掉字）", () => {
    const view = new EditorView({ state: EditorState.create({ doc: "abc abc", extensions: [editorFind] }), parent: document.body });
    views.push(view);
    openFind(view);
    const input = view.dom.querySelector<HTMLInputElement>(".note-find-input")!;
    for (const ch of "abc") typeKey(input, ch);
    view.dom.querySelector<HTMLButtonElement>("button[aria-label='Close find']")!.click();
    const { from, to } = view.state.selection.main;
    expect([from, to]).toEqual([3, 3]);
  });

  it("逐字打與 Backspace 時停在游標後的第一個命中，不會一個鍵往下跳一個", () => {
    const view = new EditorView({ state: EditorState.create({ doc: "清單項目 table\n".repeat(5), extensions: [editorFind] }), parent: document.body });
    views.push(view);
    openFind(view);
    const input = view.dom.querySelector<HTMLInputElement>(".note-find-input")!;
    const status = () => view.dom.querySelector(".note-find-status")!.textContent;
    const backspace = () => { input.value = input.value.slice(0, -1); input.dispatchEvent(new Event("input", { bubbles: true })); };
    for (const word of ["清單項目", "table"]) {
      for (const ch of word) { typeKey(input, ch); expect(status()).toBe("Match 1 of 5"); }
      backspace();
      expect(status()).toBe("Match 1 of 5");
      while (input.value) backspace();
    }
  });

  it("自己選好字再開找字列、直接按 Esc，選取留著", () => {
    const view = new EditorView({ state: EditorState.create({ doc: "abc abc", extensions: [editorFind] }), parent: document.body });
    views.push(view);
    view.dispatch({ selection: { anchor: 4, head: 7 } });
    openFind(view);
    view.dom.querySelector<HTMLInputElement>(".note-find-input")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect([view.state.selection.main.from, view.state.selection.main.to]).toEqual([4, 7]);
  });

  it("關掉找字列時，跟找的字無關的選取留著", () => {
    const view = new EditorView({ state: EditorState.create({ doc: "abc defg", extensions: [editorFind] }), parent: document.body });
    views.push(view);
    openFind(view);
    const input = view.dom.querySelector<HTMLInputElement>(".note-find-input")!;
    for (const ch of "abc") typeKey(input, ch);
    view.dispatch({ selection: { anchor: 4, head: 8 } }); // the person selected other words with the box open
    view.dom.querySelector<HTMLButtonElement>("button[aria-label='Close find']")!.click();
    expect([view.state.selection.main.from, view.state.selection.main.to]).toEqual([4, 8]);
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
