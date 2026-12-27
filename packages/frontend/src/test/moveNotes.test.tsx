// What a merge did not do as one side had it (components/moveNotes over lib/data moveNotes): nothing drawn without it; the two sentences, no key on screen;
// 「知道了」 takes one away for the account; the mark beside the paragraph opens the list.
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { beforeEach, describe, expect, it, vi } from "vitest";

let serverPrefs: Record<string, unknown> = {};
vi.mock("../lib/api", async (importOriginal) => ({ ...(await importOriginal<typeof import("../lib/api")>()), api: async (path: string) => ({ value: serverPrefs[path.split("/").pop()!] ?? null }) }));
vi.mock("../lib/data/onlineWrite", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../lib/data/onlineWrite")>()),
  sendWrite: async (_method: string, path: string, body: { value: unknown }) => { serverPrefs[path.split("/").pop()!] = body.value; return { value: body.value }; },
}));

import { MoveNotes } from "../components/moveNotes";
import { bindAccountStorage } from "../lib/accountStorage";
import { takeMoveNotes } from "../lib/data/moveNotes";
import { moveMarks, setMoveMarks } from "../lib/editorMoveMarks";
import { clearModuleState } from "../lib/moduleState";

const NOTE = "0b7e6a52-6f0e-4d6a-9c55-2f4e1c1a9b10";
const TWICE = { key: `${"a".repeat(64)}:0`, kind: "moved_twice" as const, preview: "## Alpha **talks**" };
const JOIN = { key: `${"b".repeat(64)}:0`, kind: "join_lost" as const, preview: "Bravo is about lunch." };

describe("the line above a note", () => {
  beforeEach(async () => {
    bindAccountStorage("unit-test-account", "");
    await clearModuleState("account");
    serverPrefs = {};
    takeMoveNotes([]);
  });

  it("draws nothing without one, and an older server's answer changes nothing", () => {
    const { container } = render(<MoveNotes nodeId={NOTE} />);
    expect(container.textContent).toBe("");
    act(() => takeMoveNotes([{ note_id: NOTE, notes: [TWICE] }]));
    act(() => takeMoveNotes(undefined));
    expect(screen.getByRole("button", { name: "1 move was settled by the later one" })).toBeTruthy();
    act(() => takeMoveNotes([]));
    expect(container.textContent).toBe("");
  });

  it("says each as a sentence with how the paragraph starts, and no key; one read is gone, the other stays", async () => {
    const user = userEvent.setup();
    takeMoveNotes([{ note_id: NOTE, notes: [TWICE, JOIN] }]);
    const { container } = render(<MoveNotes nodeId={NOTE} />);
    await user.click(screen.getByRole("button", { name: "2 moves were settled by the later one" }));
    expect(screen.getByText("Alpha talks")).toBeTruthy();
    expect(screen.getByText(/It is where the later move put it/)).toBeTruthy();
    expect(screen.getByText(/so they are not joined/)).toBeTruthy();
    expect(container.textContent).not.toMatch(/aaaa|bbbb|moved_twice|join_lost/);
    await user.click(screen.getAllByRole("button", { name: "Got it" })[0]!);
    await waitFor(() => expect(serverPrefs.moveNotesSeen).toEqual([TWICE.key]));
    expect(screen.queryByText("Alpha talks")).toBeNull();
    expect(screen.getByText("Bravo is about lunch.")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Got it" }));
    expect(container.textContent).toBe("");
  });

  it("read once stays read: opened again, by the copy here or by what the server holds", async () => {
    const user = userEvent.setup();
    const shown = () => { takeMoveNotes([{ note_id: NOTE, notes: [TWICE] }]); return render(<MoveNotes nodeId={NOTE} />); };
    const first = shown();
    await user.click(screen.getByRole("button", { name: /^1 move/ }));
    await user.click(screen.getByRole("button", { name: "Got it" }));
    await waitFor(() => expect(serverPrefs.moveNotesSeen).toEqual([TWICE.key]));
    first.unmount();
    for (const copyHere of [true, false]) {
      await clearModuleState("account");
      if (!copyHere) localStorage.clear();
      const again = shown();
      await waitFor(() => expect(again.container.textContent, `copy here: ${copyHere}`).toBe(""));
      again.unmount();
    }
  });

  it("losing the workspace takes the list with it", async () => {
    takeMoveNotes([{ note_id: NOTE, notes: [TWICE] }]);
    await clearModuleState("workspace");
    expect(render(<MoveNotes nodeId={NOTE} />).container.textContent).toBe("");
  });
});

describe("the mark beside a paragraph", () => {
  const editor = (doc: string, onOpen = vi.fn()) => ({ onOpen, view: new EditorView({ state: EditorState.create({ doc, extensions: [moveMarks(onOpen)] }), parent: document.body }) });
  const marked = (view: EditorView) => [...view.dom.querySelectorAll(".cm-move-mark-line")].map((l) => l.textContent.replace("↕", ""));

  it("stands at the paragraph that starts so, follows typing elsewhere, goes when the paragraph is reworded, and never writes", () => {
    const { view, onOpen } = editor("One.\n\nBravo is about lunch. And more.\n\nTwo.");
    view.dispatch({ effects: setMoveMarks.of([JOIN.preview]) });
    expect(marked(view)).toEqual(["Bravo is about lunch. And more."]);
    view.dom.querySelector<HTMLButtonElement>(".cm-move-mark")!.click();
    expect(onOpen).toHaveBeenCalledOnce();
    view.dispatch({ changes: { from: 0, insert: "Zero.\n\n" } });
    expect(marked(view)).toEqual(["Bravo is about lunch. And more."]);
    expect(view.state.doc.toString()).toBe("Zero.\n\nOne.\n\nBravo is about lunch. And more.\n\nTwo.");
    view.dispatch({ changes: { from: 13, insert: "x" } });
    expect(marked(view)).toEqual([]);
    view.destroy();
  });

  it("two marked paragraphs, one of them shorter than how the other starts", () => {
    const { view } = editor("Tiny.\n\nBravo is about lunch.");
    view.dispatch({ effects: setMoveMarks.of(["Tiny.", JOIN.preview]) });
    expect(marked(view)).toEqual(["Tiny.", "Bravo is about lunch."]);
    view.destroy();
  });

  it("two paragraphs that start the same: no mark, it would be a guess", () => {
    const { view } = editor("Same.\n\nSame.");
    view.dispatch({ effects: setMoveMarks.of(["Same."]) });
    expect(marked(view)).toEqual([]);
    view.destroy();
  });
});
