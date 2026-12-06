import { describe, expect, it } from "vitest";
import { EditorState, type Transaction } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { dispatchUserEdit, toggleWrap, insertLink } from "./editorFormat";

// A view that records the transactions dispatched to it.
function recordingView(doc: string) {
  const seen: Transaction[] = [];
  const view = new EditorView({
    state: EditorState.create({ doc }),
    dispatch: (tr, v) => { seen.push(tr); v.update([tr]); },
  });
  return { view, seen };
}

describe("dispatchUserEdit", () => {
  it("asks for the caret to be scrolled into view and names the user event", () => {
    const { view, seen } = recordingView("a");
    dispatchUserEdit(view, { changes: { from: 1, insert: "\n- [ ] " }, selection: { anchor: 7 } });
    expect(seen[0]!.scrollIntoView).toBe(true);
    expect(seen[0]!.isUserEvent("input")).toBe(true);
    expect(view.state.doc.toString()).toBe("a\n- [ ] ");
  });

  it("marks removals as delete", () => {
    const { view, seen } = recordingView("  x");
    dispatchUserEdit(view, { changes: { from: 0, to: 2, insert: "" } }, "delete");
    expect(seen[0]!.scrollIntoView).toBe(true);
    expect(seen[0]!.isUserEvent("delete")).toBe(true);
  });

  it("is what the formatting commands use", () => {
    const { view, seen } = recordingView("word");
    toggleWrap(view, 0, 4, "**", "**");
    insertLink(view, 0, view.state.doc.length, "https://example.com");
    expect(seen.map((tr) => tr.scrollIntoView)).toEqual([true, true]);
  });
});
