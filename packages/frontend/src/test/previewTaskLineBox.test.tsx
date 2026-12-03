// A task line's box (`- [ ] milk {task}`) shows its TASK's status on every surface that draws the note, not only in the editor
// (docs/architecture/proposals/own-node-transport-2026-11-22.md §2.14, 甲; lib/taskLineBoxes.ts): the preview (NotePreview →
// MarkdownRenderer) and a board card read the same task rows the editor does, so after two devices merge the text with an old box
// the editor, the preview and the card show the same box. A press on such a box writes the task, as the editor's does.
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render } from "@testing-library/react";

vi.mock("@xyflow/react", () => ({
  useUpdateNodeInternals: () => () => {},
  useStore: (sel: (s: { transform: [number, number, number] }) => unknown) => sel({ transform: [0, 0, 1] }),
  Handle: () => null,
  NodeResizer: () => null,
  Position: { Top: "top", Right: "right", Bottom: "bottom", Left: "left" },
}));
const taskDone = vi.fn<(taskId: string, done: boolean) => void>();
vi.mock("../lib/embedTasks", () => ({ setEmbeddedTaskDone: (taskId: string, done: boolean) => taskDone(taskId, done) }));

const { registerTaskRefs, taskRefsFrom } = await import("../lib/taskRefs");
const { replaceAllAnchors } = await import("../lib/blockAnchorStore");
const { taskBoxesShown, lineTasksOf } = await import("../lib/taskLineBoxes");
const { NotePreview } = await import("../components/markdownSurfaces");
const { CardNode } = await import("../components/CardNode");
const { GraphCallbacksContext } = await import("../components/graphCallbacks");

const NOTE = "n1";
/** The stored text still says done (an old box kept by a merge); the task itself is open again. */
const TEXT = "- [x] milk {task}\n- [x] plain box\n";

/** The app holds task t1, the line of NOTE whose anchor is `aaaaaa`, with `status`; the sync brought that anchor (on line 1). */
function hold(status: string) {
  const refs = taskRefsFrom([{ id: "t1", title: "milk", status, node_id: NOTE, block_ref: "aaaaaa" }], [{ id: NOTE, title: "Groceries" }], () => true);
  registerTaskRefs({ tasks: () => refs, subscribe: () => () => {} });
  replaceAllAnchors([{ anchor_id: "aaaaaa", note_id: NOTE, from: 0, to: 17, status: "valid", candidate_from: null, candidate_to: null, quote: "- [x] milk {task}" }]);
}
const boxes = (root: ParentNode) => [...root.querySelectorAll(".md-checkbox")].map((b) => b.getAttribute("aria-checked"));

afterEach(() => { registerTaskRefs(null); replaceAllAnchors([]); taskDone.mockReset(); });

describe("taskBoxesShown: the rule every app surface reads", () => {
  it("shows the task's box on its line, leaves other boxes and the length as written, and says which drawn box is the task's", () => {
    const shown = taskBoxesShown(TEXT, [{ id: "aaaaaa", from: 0 }], new Map([["aaaaaa", { taskId: "t1", status: "todo" }]]));
    expect(shown.markdown).toBe("- [ ] milk {task}\n- [x] plain box\n");
    expect(shown.taskIds).toEqual(["t1", null]);
    // a cancelled task, and a line no task is on, keep the written box
    expect(taskBoxesShown(TEXT, [{ id: "aaaaaa", from: 0 }], new Map([["aaaaaa", { taskId: "t1", status: "cancelled" }]])).markdown).toBe(TEXT);
    expect(taskBoxesShown(TEXT, [{ id: "bbbbbb", from: 0 }], new Map([["aaaaaa", { taskId: "t1", status: "todo" }]])).markdown).toBe(TEXT);
  });

  it("lineTasksOf takes only this note's lines", () => {
    const refs = taskRefsFrom([
      { id: "t1", title: "a", status: "done", node_id: NOTE, block_ref: "aaaaaa" },
      { id: "t2", title: "b", status: "todo", node_id: "other", block_ref: "bbbbbb" },
      { id: "t3", title: "c", status: "todo", node_id: NOTE },
    ], [], () => true);
    expect([...lineTasksOf(refs, NOTE)]).toEqual([["aaaaaa", { taskId: "t1", status: "done" }]]);
  });
});

describe("the preview shows and writes the task, as the editor does", () => {
  it("draws the task's box, not the text's, and follows the task", () => {
    hold("todo");
    const { container, rerender } = render(<NotePreview nodes={[]} from={{ id: NOTE }}>{TEXT}</NotePreview>);
    expect(boxes(container)).toEqual(["false", "true"]);
    hold("done");
    rerender(<NotePreview nodes={[]} from={{ id: NOTE }}>{TEXT + " "}</NotePreview>);
    expect(boxes(container)).toEqual(["true", "true"]);
  });

  it("a press on the task's box writes the task; on another box it flips the text as before", () => {
    hold("todo");
    const onToggleTask = vi.fn();
    const { container } = render(<NotePreview nodes={[]} from={{ id: NOTE }} onToggleTask={onToggleTask}>{TEXT}</NotePreview>);
    const [taskBox, plainBox] = [...container.querySelectorAll(".md-checkbox--interactive")];
    fireEvent.click(taskBox!);
    expect(taskDone).toHaveBeenCalledWith("t1", true);
    expect(onToggleTask).not.toHaveBeenCalled();
    fireEvent.click(plainBox!);
    expect(onToggleTask).toHaveBeenCalledWith(1);
  });
});

describe("a board card shows and writes the task", () => {
  it("draws the task's box and a press writes the task, not the card's text", async () => {
    hold("todo");
    const onNodeUpdate = vi.fn(async () => {});
    const callbacks = { onNodeEditStart: () => {}, onNodeResized: () => {}, onSectionResized: () => {}, onSectionRemove: () => {}, onSectionTitleChange: () => {},
      onNodeTitleChange: () => {}, onSetFolded: () => {}, onFocusCard: () => {}, onOpenCard: () => {}, onOpenSubCanvas: () => {}, onToggleBranch: () => {},
      onShowMoreChildren: () => {}, onClickWikilink: () => {}, onNodeUpdate };
    const props = { id: NOTE, type: "card", selected: false, data: { label: "Groceries", content: TEXT } } as unknown as Parameters<typeof CardNode>[0];
    const { container } = render(<GraphCallbacksContext.Provider value={callbacks as never}><CardNode {...props} /></GraphCallbacksContext.Provider>);
    expect(boxes(container)).toEqual(["false", "true"]);
    await act(async () => { fireEvent.click(container.querySelector(".md-checkbox--interactive")!); });
    expect(taskDone).toHaveBeenCalledWith("t1", true);
    expect(onNodeUpdate).not.toHaveBeenCalled();
  });
});
