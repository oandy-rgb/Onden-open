// Typing while the membership gate is up is kept and delivered to the field
// it was meant for once the gate lifts (cold-start gate, Step D).
import { describe, it, expect, vi, afterEach } from "vitest";
import { useState } from "react";
import { render, screen, fireEvent, act, waitFor } from "@testing-library/react";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import GateTypingBuffer from "../components/GateTypingBuffer";
import { editorKeyboard } from "../lib/editorKeyboard";

function Harness({ gated, onSubmit = () => {} }: { gated: boolean; onSubmit?: (value: string) => void }) {
  const [value, setValue] = useState("");
  return (
    <>
      <div className="membership-gate" data-testid="scrim" />
      <GateTypingBuffer active={gated} />
      <div className="split-root">
        <div className="split-left">
          <section className="workspace-grid">
            <form onSubmit={(e) => { e.preventDefault(); onSubmit(value); }}>
              <input aria-label="quick add" value={value} onChange={(e) => setValue(e.target.value)} />
            </form>
            <p>not editable</p>
          </section>
        </div>
        <aside className="split-pane"><textarea aria-label="right note" /></aside>
      </div>
      <textarea aria-label="outside the panes" />
    </>
  );
}

const buffer = () => document.querySelector(".gate-typing-buffer") as HTMLTextAreaElement;
const typeIntoBuffer = (text: string) => fireEvent.change(buffer(), { target: { value: buffer().value + text } });

afterEach(() => { vi.restoreAllMocks(); });

describe("GateTypingBuffer", () => {
  it("keeps typing for the field that had focus when the gate rose", () => {
    const view = render(<Harness gated={false} />);
    const input = screen.getByLabelText("quick add") as HTMLInputElement;
    input.focus();
    view.rerender(<Harness gated />);
    expect(document.activeElement).toBe(buffer());
    typeIntoBuffer("Call the dentist");
    view.rerender(<Harness gated={false} />);
    expect(input.value).toBe("Call the dentist");
    expect(document.activeElement).toBe(input);
  });

  it("keeps typing for a field in the second pane, which sits beside the workspace grid", () => {
    const view = render(<Harness gated={false} />);
    const right = screen.getByLabelText("right note") as HTMLTextAreaElement;
    right.focus();
    view.rerender(<Harness gated />);
    typeIntoBuffer("beside it");
    view.rerender(<Harness gated={false} />);
    expect(right.value).toBe("beside it");
  });

  it("does not take a field outside the panes as a target", () => {
    const view = render(<Harness gated={false} />);
    const outside = screen.getByLabelText("outside the panes") as HTMLTextAreaElement;
    outside.focus();
    view.rerender(<Harness gated />);
    typeIntoBuffer("stray");
    view.rerender(<Harness gated={false} />);
    expect(outside.value).toBe("");
  });

  it("a click on the scrim targets the field under it", () => {
    const view = render(<Harness gated />);
    const input = screen.getByLabelText("quick add") as HTMLInputElement;
    fireEvent.mouseDown(screen.getByTestId("scrim"), { clientX: 40, clientY: 20 });
    expect(document.activeElement).toBe(buffer());
    typeIntoBuffer("buy milk");
    document.elementFromPoint = vi.fn(() => input);
    view.rerender(<Harness gated={false} />);
    expect(document.elementFromPoint).toHaveBeenCalledWith(40, 20);
    expect(input.value).toBe("buy milk");
  });

  // Not split, the pane's wrapper makes no box of its own (SplitView.css) and measures 0×0: the note under the click was
  // not found, and everything typed while the workspace was still being checked was dropped.
  it("a click in the only pane keeps the typing for the note it shows", () => {
    const view = render(<Harness gated />);
    const pane = document.querySelector<HTMLElement>(".split-left")!;
    pane.dataset.paneNote = "note-1";
    pane.style.display = "contents";
    vi.spyOn(document.querySelector(".workspace-grid")!, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 800, 600));
    const input = screen.getByLabelText("quick add") as HTMLInputElement;
    fireEvent.mouseDown(screen.getByTestId("scrim"), { clientX: 40, clientY: 20 });
    typeIntoBuffer("buy milk");
    document.elementFromPoint = vi.fn(() => input);
    view.rerender(<Harness gated={false} />);
    expect(input.value).toBe("buy milk");
  });

  it("the typing is not put in another note the pane shows by then", () => {
    const view = render(<Harness gated />);
    const pane = document.querySelector<HTMLElement>(".split-left")!;
    pane.dataset.paneNote = "note-1";
    pane.style.display = "contents";
    vi.spyOn(document.querySelector(".workspace-grid")!, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 800, 600));
    const input = screen.getByLabelText("quick add") as HTMLInputElement;
    fireEvent.mouseDown(screen.getByTestId("scrim"), { clientX: 40, clientY: 20 });
    typeIntoBuffer("buy milk");
    pane.dataset.paneNote = "note-2";
    document.elementFromPoint = vi.fn(() => input);
    view.rerender(<Harness gated={false} />);
    expect(input.value).toBe("");
  });

  it("Enter in a one-line field submits its form after the text is in", async () => {
    const onSubmit = vi.fn();
    const view = render(<Harness gated={false} onSubmit={onSubmit} />);
    (screen.getByLabelText("quick add") as HTMLInputElement).focus();
    view.rerender(<Harness gated onSubmit={onSubmit} />);
    typeIntoBuffer("Water the plants");
    fireEvent.keyDown(buffer(), { key: "Enter" });
    expect(onSubmit).not.toHaveBeenCalled();
    view.rerender(<Harness gated={false} onSubmit={onSubmit} />);
    await waitFor(() => expect(onSubmit).toHaveBeenCalledWith("Water the plants"));
  });

  it("drops typing that had no target", () => {
    const view = render(<Harness gated />);
    typeIntoBuffer("stray");
    view.rerender(<Harness gated={false} />);
    expect((screen.getByLabelText("quick add") as HTMLInputElement).value).toBe("");
    expect(buffer().value).toBe("");
  });

  it("a click that lands on nothing editable inserts nothing", () => {
    const view = render(<Harness gated />);
    fireEvent.mouseDown(screen.getByTestId("scrim"), { clientX: 5, clientY: 5 });
    typeIntoBuffer("lost");
    document.elementFromPoint = vi.fn(() => screen.getByText("not editable"));
    view.rerender(<Harness gated={false} />);
    expect((screen.getByLabelText("quick add") as HTMLInputElement).value).toBe("");
  });

  it("waits for an open IME composition before delivering", () => {
    const view = render(<Harness gated={false} />);
    const input = screen.getByLabelText("quick add") as HTMLInputElement;
    input.focus();
    view.rerender(<Harness gated />);
    fireEvent.compositionStart(buffer());
    typeIntoBuffer("打電話");
    view.rerender(<Harness gated={false} />);
    expect(input.value).toBe("");
    act(() => { fireEvent.compositionEnd(buffer()); });
    expect(input.value).toBe("打電話");
  });

  it("gives the note editor its focus back through the editor, which writes no selection of its own for it", () => {
    const view = render(<Harness gated={false} />);
    let selections = 0;
    const editor = new EditorView({ parent: view.container.querySelector(".workspace-grid")!, state: EditorState.create({ doc: "some text", selection: { anchor: 9 },
      extensions: [editorKeyboard(), EditorView.updateListener.of((u) => { if (u.transactions.some((tr) => tr.selection)) selections++; })] }) });
    const through = vi.spyOn(editor, "focus");
    editor.contentDOM.focus();
    view.rerender(<Harness gated />);
    view.rerender(<Harness gated={false} />);
    expect(through).toHaveBeenCalledTimes(1);
    expect(selections).toBe(0);
    expect(editor.state.selection.main.head).toBe(9);
    editor.destroy();
  });
});
