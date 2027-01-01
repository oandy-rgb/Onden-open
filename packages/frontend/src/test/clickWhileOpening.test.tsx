// A click on a note's text while the notes are still opening (the editor is read-only only for that) is not lost:
// once the text can be edited the editor has focus, with the caret where the click was.
import "./helpers/offlineNetwork";
import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { act, fireEvent, render } from "@testing-library/react";
import { EditorView } from "@codemirror/view";
import MarkdownEditor from "../components/MarkdownEditor";
import { setLocalHostOpening } from "../lib/localOnlyStatus";

const rect = { x: 0, y: 0, top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0, toJSON: () => ({}) };
Range.prototype.getClientRects = () => [rect] as unknown as DOMRectList;
Range.prototype.getBoundingClientRect = () => rect as DOMRect;

const TEXT = "first line\nsecond line";
const CLICKED = TEXT.indexOf("second") + 3;

beforeEach(() => {
  vi.spyOn(EditorView.prototype, "posAtCoords").mockImplementation((() => CLICKED) as never);
  setLocalHostOpening(true);
});
afterEach(() => { vi.restoreAllMocks(); setLocalHostOpening(false); });

function setup() {
  const editor = (readOnly: boolean, nodeKey = "n1") => (
    <>
      <MarkdownEditor nodeKey={nodeKey} noteTitle="My note" value={TEXT} onChange={vi.fn()} nodes={[]} workspaceTags={[]}
        onMediaInsert={vi.fn(async () => null)} readOnly={readOnly} />
      <p data-testid="elsewhere">elsewhere</p>
      <input aria-label="another field" />
    </>
  );
  const utils = render(editor(true));
  const view = EditorView.findFromDOM(utils.container.querySelector(".cm-editor") as HTMLElement)!;
  return {
    ...utils,
    view,
    click: () => fireEvent.click(view.contentDOM),
    /** The backend has answered: the opening is over and the editor gets what this person may do. */
    opened: (canEdit = true, nodeKey = "n1") => act(() => { setLocalHostOpening(false); utils.rerender(editor(!canEdit, nodeKey)); }),
    focused: () => document.activeElement === view.contentDOM,
  };
}

describe("a click on the text while the notes are opening", () => {
  it("gets focus, with the caret where it was, as soon as the note can be edited", () => {
    const s = setup();
    s.click();
    expect(s.focused()).toBe(false);
    s.opened();
    expect(s.focused()).toBe(true);
    expect(s.view.state.selection.main.head).toBe(CLICKED);
  });

  it("is not taken up without a click", () => {
    const s = setup();
    s.opened();
    expect(s.focused()).toBe(false);
  });

  it("is dropped by a click somewhere else", () => {
    const s = setup();
    s.click();
    fireEvent.click(s.getByTestId("elsewhere"));
    s.opened();
    expect(s.focused()).toBe(false);
  });

  it("leaves focus that moved to another field", () => {
    const s = setup();
    s.click();
    act(() => s.getByLabelText("another field").focus());
    s.opened();
    expect(document.activeElement).toBe(s.getByLabelText("another field"));
  });

  it("is dropped when the editor shows another note", () => {
    const s = setup();
    s.click();
    s.opened(true, "n2");
    expect(s.focused()).toBe(false);
  });

  it("gives nothing to a person who may not edit the note, also if that changes later", () => {
    const s = setup();
    s.click();
    s.opened(false);
    expect(s.focused()).toBe(false);
    s.opened(true);
    expect(s.focused()).toBe(false);
  });
});
