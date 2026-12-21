import { createRef } from "react";
import { describe, it, expect, vi } from "vitest";
import { render } from "@testing-library/react";
import { EditorView } from "@codemirror/view";
import { undo, undoDepth } from "@codemirror/commands";
import MarkdownEditor, { type MarkdownEditorHandle } from "../components/MarkdownEditor";
import { aiAnswerForNote } from "../lib/aiAnswerForNote";
import { insertion } from "../lib/noteChat";

// 「放進筆記」 in the real editor: the tidied answer goes in as one edit at the caret, the text the note had after it stays where it was,
// and one undo takes the answer out and nothing else.

const rect = { x: 0, y: 0, top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0, toJSON: () => ({}) };
Range.prototype.getClientRects = () => [rect] as unknown as DOMRectList;
Range.prototype.getBoundingClientRect = () => rect as DOMRect;

const ANSWER = "推導如下：\n\n- 步驟\n\n  $$\\begin{aligned}\n  a &= b\n  \\end{aligned}$$ 所以\n\n結論 **x**";

describe("putting an answer with a formula into the note's editor", () => {
  it("is one undo step, and the text after the caret is untouched", () => {
    const ref = createRef<MarkdownEditorHandle>();
    const note = "前文一行\n使用者後文 **t**";
    const { container } = render(<MarkdownEditor ref={ref} nodeKey="note-a" value={note} onChange={vi.fn()} nodes={[]} onMediaInsert={vi.fn(async () => null)} />);
    const view = EditorView.findFromDOM(container.querySelector(".cm-editor") as HTMLElement)!;
    const caret = "前文一行".length;
    view.dispatch({ selection: { anchor: caret } });
    const depth = undoDepth(view.state);
    const added = insertion(aiAnswerForNote(ANSWER));
    ref.current!.insertText(added);
    const text = view.state.doc.toString();
    expect(text).toBe("前文一行" + added + "\n使用者後文 **t**");
    expect(added).toContain("$$\n  \\begin{aligned}");
    expect(text.endsWith("使用者後文 **t**")).toBe(true);
    expect(undoDepth(view.state)).toBe(depth + 1);
    expect(undo(view)).toBe(true);
    expect(view.state.doc.toString()).toBe(note);
  });
});
