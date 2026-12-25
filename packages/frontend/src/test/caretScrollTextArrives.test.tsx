// A note's text arrives after the person began to move the page: the editor puts the last caret back and leaves the page
// where they are. The rule itself: pageScrollRestore.test.ts; the real page: e2e/browser-app/loadingScroll.mjs.
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import { EditorView } from "@codemirror/view";
import MarkdownEditor from "../components/MarkdownEditor";
import { arriveAtScreen, clearPageScrollMemory } from "../lib/pageScrollRestore";
import { SESSION_KEYS, writeSession } from "../lib/sessionPrefs";

const TEXT = "第一行\n\n中間\n\n目標段\n";
const AT = TEXT.indexOf("目標段");
const editor = (value: string) => <MarkdownEditor nodeKey="n1" value={value} onChange={() => {}} nodes={[]} onMediaInsert={async () => null} />;

/** Open the note with its last caret at AT; `meanwhile` happens while the text is on its way. The caret, and where the page was asked to scroll. */
function open(meanwhile: () => void): { caret: number; scrolledTo: unknown[] } {
  arriveAtScreen({ entry: "e1", screen: "notes|edit|n1", noteId: "n1", explicitTarget: false });
  const { container, rerender } = render(<div data-text-away="" />);
  act(meanwhile);
  const scroll = vi.spyOn(EditorView, "scrollIntoView");
  rerender(editor(TEXT));
  const view = EditorView.findFromDOM(container.querySelector(".cm-editor") as HTMLElement)!;
  return { caret: view.state.selection.main.head, scrolledTo: scroll.mock.calls.map(([to]) => to) };
}

beforeEach(() => { sessionStorage.clear(); clearPageScrollMemory(); writeSession(SESSION_KEYS.cursor("n1"), JSON.stringify({ anchor: AT, head: AT })); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); clearPageScrollMemory(); });

it("the page follows the last caret when nobody moved", () => {
  expect(open(() => {})).toEqual({ caret: AT, scrolledTo: [AT] });
});

it("a finger on the page before the text arrives: the caret comes back, the page stays", () => {
  expect(open(() => { window.dispatchEvent(new Event("touchstart")); })).toEqual({ caret: AT, scrolledTo: [] });
});
