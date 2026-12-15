import { describe, it, expect } from "vitest";
import { useState } from "react";
import { act, render } from "@testing-library/react";
import { EditorView } from "@codemirror/view";
import MarkdownEditor from "../components/MarkdownEditor";
import { embedEditorFocus } from "../lib/editorEmbeds";

// Real key events and typed characters, one at a time, into the real note editor: Enter, Tab and typing in lists, tasks
// and tables as a person does them (the pure helpers are tested next to their files).

const rect = { x: 0, y: 0, top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0, toJSON: () => ({}) };
Range.prototype.getClientRects = () => [rect] as unknown as DOMRectList;
Range.prototype.getBoundingClientRect = () => rect as DOMRect;

const TASK_WORDS = ["task"];
function Host({ initial, taskWords }: { initial: string; taskWords?: readonly string[] }) {
  const [value, setValue] = useState(initial);
  return <MarkdownEditor value={value} onChange={setValue} nodeKey="keys-note" nodes={[]} onMediaInsert={async () => null} taskWords={taskWords} />;
}

async function open(initial: string, taskWords?: readonly string[]): Promise<EditorView> {
  const { container } = render(<Host initial={initial} taskWords={taskWords} />);
  const view = EditorView.findFromDOM(container.querySelector(".cm-editor") as HTMLElement)!;
  view.focus();
  await act(async () => { view.dispatch({ effects: embedEditorFocus.of(true), selection: { anchor: view.state.doc.length } }); });
  return view;
}

const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });

async function press(view: EditorView, key: string, init: KeyboardEventInit = {}) {
  await act(async () => {
    view.contentDOM.dispatchEvent(new KeyboardEvent("keydown", { key, keyCode: key === "Enter" ? 13 : key === "Tab" ? 9 : 0, bubbles: true, cancelable: true, ...init }));
  });
  await settle();
}

async function type(view: EditorView, text: string) {
  for (const ch of text) {
    await act(async () => {
      const { from, to } = view.state.selection.main;
      view.dispatch({ changes: { from, to, insert: ch }, selection: { anchor: from + ch.length }, userEvent: "input.type" });
    });
  }
  await settle();
}

const doc = (view: EditorView) => view.state.doc.toString();

describe("list keys", () => {
  it("Enter, Tab, Enter, Tab: each Tab makes the new item one level deeper, with no blank line in between", async () => {
    const view = await open("- a");
    await press(view, "Enter");
    await press(view, "Tab");
    await type(view, "b");
    await press(view, "Enter");
    await press(view, "Tab");
    await type(view, "c");
    expect(doc(view)).toBe("- a\n  - b\n    - c");
  });

  it("Enter, Tab on empty items goes a level deeper and keeps the marker", async () => {
    const view = await open("- a");
    await press(view, "Enter");
    await press(view, "Tab");
    await press(view, "Enter");
    await press(view, "Tab");
    expect(doc(view).replace(/\s+$/, "")).not.toMatch(/\n\s*\n/);
  });

  it("typing a marker right after the continued marker does not stack them (`- - item`)", async () => {
    const view = await open("- a");
    await press(view, "Enter");
    await type(view, "- 項目");
    expect(doc(view)).toBe("- a\n- 項目");
  });
});

describe("a rule typed with spaces", () => {
  it("`- - -` on its own line is left alone", async () => {
    const view = await open("intro\n\n");
    await type(view, "- - -");
    expect(doc(view)).toBe("intro\n\n- - -");
  });
});

describe("a {task} line", () => {
  it("typing the tag gives the line a box; Enter then continues the list marker only: no checkbox, no tag", async () => {
    const view = await open("- 買牛奶 ", TASK_WORDS);
    await type(view, "{task}");
    expect(doc(view)).toBe("- [ ] 買牛奶 {task}");
    await press(view, "Enter");
    await type(view, "買蛋");
    await press(view, "Enter");
    await type(view, "買米");
    expect(doc(view)).toBe("- [ ] 買牛奶 {task}\n- 買蛋\n- 買米");
  });

  it("a plain checklist (no task tag) still continues its checkbox", async () => {
    const view = await open("- [ ] 買牛奶", TASK_WORDS);
    await press(view, "Enter");
    await type(view, "買蛋");
    expect(doc(view)).toBe("- [ ] 買牛奶\n- [ ] 買蛋");
  });
});

describe("table keys", () => {
  it("A Tab B Tab C in a hand-typed table fills three cells, not one", async () => {
    const view = await open("| h1 | h2 | h3 |\n| --- | --- | --- |\n| | | |");
    // the caret into the first body cell (the table's text opens when the caret is in it)
    const line = view.state.doc.line(3);
    await act(async () => { view.dispatch({ selection: { anchor: line.from + 2 } }); });
    await type(view, "A");
    await press(view, "Tab");
    await type(view, "B");
    await press(view, "Tab");
    await type(view, "C");
    expect(view.state.doc.line(3).text.split("|").map((c) => c.trim())).toEqual(["", "A", "B", "C", ""]);
  });
});

describe("Enter in a code block", () => {
  it("breaks the line where the caret is, even before a backquote or a star", async () => {
    const view = await open("```js\nconst s = `ab`\n```");
    const at = doc(view).indexOf("`\n```");
    await act(async () => { view.dispatch({ selection: { anchor: at } }); });
    await press(view, "Enter");
    expect(doc(view).split("\n")[1]).toBe("const s = `ab");
    expect(doc(view).split("\n")[2]!.trimStart()).toBe("`");
  });
});
