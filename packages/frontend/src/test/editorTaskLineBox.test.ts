import { afterEach, describe, expect, it, vi } from "vitest";
import { Compartment, EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { parsedTree } from "../lib/editorSyntax";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";

// A task line's box in the editor is its TASK's (docs/architecture/proposals/own-node-transport-2026-11-22.md §2.14, 甲): it shows the task's
// status whatever character the text holds, and a press writes the task (the queued task write), not the text.
const taskDone = vi.fn<(taskId: string, done: boolean) => void>();
vi.mock("../lib/embedTasks", () => ({ setEmbeddedTaskDone: (taskId: string, done: boolean) => taskDone(taskId, done) }));

const { editorCheckboxes, lineTasks } = await import("../lib/editorCheckboxes");
const { editorAnchorsField, setEditorAnchors } = await import("../lib/editorAnchors");

let views: EditorView[] = [];
afterEach(() => { views.forEach((v) => v.destroy()); views = []; document.body.innerHTML = ""; taskDone.mockReset(); });

/** An editor over `doc` whose anchor `ref` stands at offset 0 (the first line) and knows `tasks`. */
function viewOf(doc: string, tasks: Map<string, { taskId: string; status: string }>, ref = "aaaaaa") {
  const parent = document.createElement("div");
  document.body.append(parent);
  const tasksSlot = new Compartment();
  const view = new EditorView({
    parent,
    state: EditorState.create({ doc, extensions: [markdown({ base: markdownLanguage }), editorAnchorsField, tasksSlot.of(lineTasks.of(tasks)), editorCheckboxes] }),
  });
  parsedTree(view.state, doc.length, 5000); // the next dispatch hands the view the finished tree
  view.dispatch({ effects: setEditorAnchors.of([{ id: ref, from: 0, to: doc.indexOf("\n") === -1 ? doc.length : doc.indexOf("\n") }]) });
  views.push(view);
  return { view, setTasks: (next: Map<string, { taskId: string; status: string }>) => view.dispatch({ effects: tasksSlot.reconfigure(lineTasks.of(next)) }) };
}
const boxes = (view: EditorView) => [...view.dom.querySelectorAll(".cm-task-box")].map((b) => b.getAttribute("aria-checked"));

describe("a task line's box is its task's", () => {
  it("shows the task's status, not the character in the text; other boxes stay as written", () => {
    const { view } = viewOf("- [x] milk {task}\n- [x] plain box", new Map([["aaaaaa", { taskId: "t1", status: "todo" }]]));
    expect(boxes(view)).toEqual(["false", "true"]);
    expect(view.state.doc.toString()).toBe("- [x] milk {task}\n- [x] plain box"); // the text is never rewritten
  });

  it("follows the task when its status changes (another device, the Tasks page)", () => {
    const { view, setTasks } = viewOf("- [ ] milk {task}", new Map([["aaaaaa", { taskId: "t1", status: "todo" }]]));
    expect(boxes(view)).toEqual(["false"]);
    setTasks(new Map([["aaaaaa", { taskId: "t1", status: "done" }]]));
    expect(boxes(view)).toEqual(["true"]);
  });

  it("a press writes the task, as the Tasks page does, and leaves the text to the server", () => {
    const { view } = viewOf("- [x] milk {task}", new Map([["aaaaaa", { taskId: "t1", status: "todo" }]]));
    (view.dom.querySelector(".cm-task-box") as HTMLElement).click();
    expect(taskDone).toHaveBeenCalledWith("t1", true);
    expect(view.state.doc.toString()).toBe("- [x] milk {task}");
  });

  it("a cancelled task, or a line no task of this note is on, flips the written box as before", () => {
    const { view } = viewOf("- [ ] milk {task}", new Map([["aaaaaa", { taskId: "t1", status: "cancelled" }]]));
    (view.dom.querySelector(".cm-task-box") as HTMLElement).click();
    expect(view.state.doc.toString()).toBe("- [x] milk {task}");
    const other = viewOf("- [ ] milk {task}", new Map([["bbbbbb", { taskId: "t2", status: "done" }]])).view;
    expect(boxes(other)).toEqual(["false"]);
    expect(taskDone).not.toHaveBeenCalled();
  });
});
