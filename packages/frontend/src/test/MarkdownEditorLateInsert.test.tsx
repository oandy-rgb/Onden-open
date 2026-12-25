import { describe, it, expect, vi } from "vitest";
import { createRef } from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { EditorView } from "@codemirror/view";
import MarkdownEditor, { type MarkdownEditorHandle } from "../components/MarkdownEditor";

// What is inserted after waiting (media, a new page, a tag name once its function
// is on) goes where it was asked for, however the text changed meanwhile, and
// never takes away what was typed during the wait.

const rect = { x: 0, y: 0, top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0, toJSON: () => ({}) };
Range.prototype.getClientRects = () => [rect] as unknown as DOMRectList;
Range.prototype.getBoundingClientRect = () => rect as DOMRect;

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
}
const file = () => new File(["x"], "a.png", { type: "image/png" });

function setup(extra: Partial<React.ComponentProps<typeof MarkdownEditor>>) {
  const ref = createRef<MarkdownEditorHandle>();
  const editLeftNote = vi.fn();
  const editor = (nodeKey: string, value: string) => (
    <MarkdownEditor ref={ref} nodeKey={nodeKey} value={value} onChange={vi.fn()} nodes={[]}
      onMediaInsert={vi.fn(async () => null)} editLeftNote={editLeftNote} {...extra} />
  );
  const utils = render(editor("note-a", "text of a"));
  const view = EditorView.findFromDOM(utils.container.querySelector(".cm-editor") as HTMLElement)!;
  const type = (from: number, text: string) => act(() => {
    view.dispatch({ changes: { from, insert: text }, selection: { anchor: from + text.length }, userEvent: "input.type" });
  });
  const text = () => view.state.doc.toString();
  const switchTo = (nodeKey: string, value: string) => utils.rerender(editor(nodeKey, value));
  return { ...utils, ref, view, type, text, switchTo, editLeftNote };
}

describe("an insert that waited", { timeout: 30_000 }, () => {
  it("an image stays where it was dropped when text is typed above it", async () => {
    const upload = deferred<string | null>();
    const s = setup({ onMediaInsert: () => upload.promise });
    // jsdom has no layout: with the rects above, a drop lands at offset 4.
    fireEvent.drop(s.view.contentDOM, { dataTransfer: { files: [file()], types: ["Files"] } });
    s.type(0, "0123456789 ");
    await act(async () => { upload.resolve("![a](u)"); });
    await waitFor(() => expect(s.text()).toBe("0123456789 text![a](u) of a"));
    // The caret stays with what is being typed.
    expect(s.view.state.selection.main.head).toBe(11);
  });

  it("a picked image goes where it was asked for, not to where the caret went", async () => {
    const upload = deferred<string | null>();
    const s = setup({ onMediaInsert: () => upload.promise });
    act(() => { s.view.dispatch({ selection: { anchor: 4 } }); });
    const inserting = s.ref.current!.insertMediaFile(file());
    s.type(9, " and more");
    await act(async () => { upload.resolve("![a](u)"); await inserting; });
    expect(s.text()).toBe("text![a](u) of a and more");
    expect(s.view.state.selection.main.head).toBe(s.text().length);
  });

  it("files dropped together stay together and in order", async () => {
    const uploads = [deferred<string | null>(), deferred<string | null>()];
    let n = 0;
    const s = setup({ onMediaInsert: () => uploads[n++]!.promise });
    fireEvent.drop(s.view.contentDOM, { dataTransfer: { files: [file(), file()], types: ["Files"] } });
    await act(async () => { uploads[0]!.resolve("[1]"); });
    s.type(0, "> ");
    await act(async () => { uploads[1]!.resolve("[2]"); });
    await waitFor(() => expect(s.text()).toBe("> text[1][2] of a"));
  });

  it("a page from the slash menu is linked where `/` was typed", async () => {
    const page = deferred<string | null>();
    const onInsertPage = vi.fn(() => page.promise);
    const s = setup({ onInsertPage });
    act(() => { s.view.dispatch({ changes: { from: 9, insert: "\n/hand" }, selection: { anchor: 15 }, userEvent: "input.type" }); });
    fireEvent.mouseDown(await screen.findByRole("button", { name: /Handwriting page/ }, { timeout: 5000 }));
    await waitFor(() => expect(onInsertPage).toHaveBeenCalled());
    s.type(0, "title\n");
    await act(async () => { page.resolve("Sketch"); });
    await waitFor(() => expect(s.text()).toBe("title\ntext of a\n[[Sketch]]"));
  });

  it("an upload that outlives the editor is handed to the note", async () => {
    const upload = deferred<string | null>();
    const s = setup({ onMediaInsert: () => upload.promise });
    const inserting = s.ref.current!.insertMediaFile(file());
    s.unmount();
    await act(async () => { upload.resolve("![a](u)"); await inserting; });
    expect(s.editLeftNote).toHaveBeenCalledWith("note-a", expect.any(Function));
  });

  it("after leaving the note and coming back, the image is added at its end", async () => {
    const upload = deferred<string | null>();
    const s = setup({ onMediaInsert: () => upload.promise });
    act(() => { s.view.dispatch({ selection: { anchor: 4 } }); });
    const inserting = s.ref.current!.insertMediaFile(file());
    s.switchTo("note-b", "another note");
    s.switchTo("note-a", "text of a");
    await act(async () => { upload.resolve("![a](u)"); await inserting; });
    expect(s.text()).toBe("text of a\n\n![a](u)");
  });

  async function chooseTagNeedingItsFunction() {
    const enabled = deferred<string | null>();
    const onImportModuleTag = vi.fn(() => enabled.promise);
    const s = setup({
      onImportModuleTag,
      workspaceTags: [{ id: "module:card", name: "card", kind: "function", virtual: true, module: { id: "card", title: "Card", state: "needs-import" } }] as never,
    });
    act(() => { s.view.dispatch({ changes: { from: 9, insert: " {ca" }, selection: { anchor: 13 }, userEvent: "input.type" }); });
    fireEvent.mouseDown(await screen.findByRole("button", { name: /card/ }, { timeout: 5000 }));
    await waitFor(() => expect(onImportModuleTag).toHaveBeenCalled());
    return { ...s, enabled };
  }

  it("turning a function on writes the tag without taking what was typed meanwhile", async () => {
    const s = await chooseTagNeedingItsFunction();
    s.type(13, " typed meanwhile");
    await act(async () => { s.enabled.resolve("card"); });
    await waitFor(() => expect(s.text()).toBe("text of a {card} typed meanwhile"));
  });

  it("a tag query edited while the function was turned on is left as it is", async () => {
    const s = await chooseTagNeedingItsFunction();
    act(() => { s.view.dispatch({ changes: { from: 11, to: 13, insert: "xx" }, userEvent: "input.type" }); });
    await act(async () => { s.enabled.resolve("card"); });
    expect(s.text()).toBe("text of a {xx");
  });

  // An upload that ends takes the focus only when it was written into the note now shown.
  const ways = {
    "a picked image": (s: ReturnType<typeof setup>) => act(() => { void s.ref.current!.insertMediaFile(file()); }),
    "a pasted image": (s: ReturnType<typeof setup>) => {
      fireEvent.paste(s.view.contentDOM, { clipboardData: { items: [{ kind: "file", getAsFile: file }], getData: () => "" } });
    },
  };

  describe.each(Object.entries(ways))("%s and the focus", (_name, start) => {
    async function uploading() {
      const upload = deferred<string | null>();
      const onMediaInsert = vi.fn(() => upload.promise);
      const s = setup({ onMediaInsert });
      const focus = vi.spyOn(s.view, "focus");
      start(s);
      expect(onMediaInsert).toHaveBeenCalled();
      const end = (snippet: string | null) => act(async () => { upload.resolve(snippet); await upload.promise; });
      return { ...s, focus, end };
    }

    it("takes it once the image is in the shown note", async () => {
      const s = await uploading();
      await s.end("![a](u)");
      expect(s.text()).toContain("![a](u)");
      expect(s.focus).toHaveBeenCalled();
    });

    it("leaves it alone when another note was opened meanwhile", async () => {
      const s = await uploading();
      s.switchTo("note-b", "another note");
      await s.end("![a](u)");
      expect(s.editLeftNote).toHaveBeenCalledWith("note-a", expect.any(Function));
      expect(s.focus).not.toHaveBeenCalled();
    });

    it("leaves it alone when the upload failed", async () => {
      const s = await uploading();
      await s.end(null);
      expect(s.focus).not.toHaveBeenCalled();
    });
  });
});
