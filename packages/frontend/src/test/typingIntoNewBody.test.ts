// @vitest-environment jsdom
// Issue #3273: a note made with a title already (the palette's 「建立筆記：…」) or with a body already (a template) has
// no empty title to type into. What is typed before it opens is held and goes to the end of its body.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useNodeCreation as nodeCreation } from "../hooks/useNodeCreation";
import { resetAppState } from "../lib/appStore";
import type { Bootstrap, ContentNode } from "../lib/api";
import { ownerData } from "./ownerData";

const made = vi.hoisted(() => ({ answer: undefined as undefined | ((node: unknown) => void) }));
vi.mock("../lib/data", async (actual) => ({
  ...(await actual<typeof import("../lib/data")>()),
  noteWriter: { create: vi.fn(() => new Promise((resolve) => { made.answer = (node) => resolve({ node }); })), patch: vi.fn() },
  resolveTagPaths: vi.fn(async () => ({ resolved: [], unresolved: [] })),
}));

let oldNote: HTMLTextAreaElement;
const openNote = vi.fn();
function creation() {
  return nodeCreation({
    data: { nodes: [], tags: [] } as unknown as Bootstrap,
    createNodeRaw: vi.fn(() => new Promise<ContentNode | null>((resolve) => { made.answer = (node) => resolve(node as ContentNode); })),
    refresh: vi.fn(), draftTitle: "", setCreateOpen: vi.fn(), activeCanvas: null,
    addToActiveCanvas: vi.fn(), setSelectedId: vi.fn(), setMode: vi.fn(), openNote, openNewTag: vi.fn(),
  });
}
function type(text: string) {
  for (const key of text) {
    const target = document.activeElement;
    if (!(target instanceof HTMLTextAreaElement)) continue;
    target.value += key === "Enter" ? "\n" : key;
    target.dispatchEvent(new Event("input", { bubbles: true }));
  }
}
const held = () => document.querySelector<HTMLTextAreaElement>("[data-typing-hold]")?.value;

beforeEach(() => {
  resetAppState({ data: { ...ownerData, nodes: [] }, online: true });
  document.body.innerHTML = "";
  made.answer = undefined;
  oldNote = document.body.appendChild(document.createElement("textarea"));
  oldNote.value = "舊筆記";
  oldNote.focus();
});
afterEach(async () => {
  const { clearModuleState } = await import("../lib/moduleState");
  await clearModuleState("all");
  document.body.innerHTML = "";
});

describe("typing right after a note that opens with a title or a body", () => {
  it("the palette's named note: the keys are held, not written into the note on screen", async () => {
    const done = creation().createNamed("買菜");
    type("牛奶和蛋");
    expect(oldNote.value).toBe("舊筆記");
    expect(held()).toBe("牛奶和蛋");
    made.answer!({ id: "named" });
    expect(await done).toBe("named");
  });

  it("a meeting note from its template: the same", async () => {
    const done = creation().create("template", { templateId: "meeting" });
    type("今天討論");
    expect(oldNote.value).toBe("舊筆記");
    expect(held()).toBe("今天討論");
    await vi.waitFor(() => expect(made.answer).toBeTypeOf("function"));
    made.answer!({ id: "meeting" });
    expect(await done).toBe("meeting");
  });
});

describe("handing the words to the body", () => {
  /** The editor, as the hold sees it: takes focus and appends. */
  async function editorTakes(id: string) {
    const { claimNoteBodyFocus } = await import("../lib/cardTitleFocus");
    const { holdFor } = await import("../lib/typingHold");
    const got: string[] = [];
    let focused = false;
    expect(claimNoteBodyFocus(id)).toBe(true);
    holdFor(id)!.take({ shows: (shown) => shown === id, focus: () => (focused = true), put: (words) => got.push(words) }, () => {});
    await Promise.resolve();
    return { got, focused: () => focused };
  }

  it("all of it goes to the new note's body, line breaks kept, and the editor takes the keyboard", async () => {
    const done = creation().createNamed("買菜");
    type("牛奶\n蛋");
    made.answer!({ id: "named" });
    await done;
    const editor = await editorTakes("named");
    expect(editor.got).toEqual(["牛奶\n蛋"]);
    expect(editor.focused()).toBe(true);
    expect(held()).toBeUndefined();
  });

  it("nothing typed: the editor still takes the keyboard, and nothing is added", async () => {
    const done = creation().createNamed("買菜");
    made.answer!({ id: "named" });
    await done;
    const editor = await editorTakes("named");
    expect(editor.got).toEqual([]);
    expect(editor.focused()).toBe(true);
  });

  it("words start a paragraph of their own, and an empty task box stays one", async () => {
    const { afterText } = await import("../lib/typingHold");
    expect(afterText("", "a")).toBe("a");
    expect(afterText("- [ ] \n", "a")).toBe("\na");
    expect(afterText("內文", "a")).toBe("\n\na");
    expect(afterText("內文\n\n", "a")).toBe("a");
  });
});

describe("a new note that opens in the preview", () => {
  it("switches to editing, so the words typed after it opens are not lost either", async () => {
    const { renderHook } = await import("@testing-library/react");
    const { useBodyTyping } = await import("../components/EditorBodyTyping");
    const got: string[] = [];
    const editor = { current: null as null | { focusEnd: () => boolean; appendWords: (words: string) => void } };
    const done = creation().createNamed("買菜");
    type("前半");
    made.answer!({ id: "named" });
    await done;
    let editing = false;
    const edit = vi.fn(() => { editing = true; editor.current = { focusEnd: () => true, appendWords: (words) => got.push(words) }; });
    const view = renderHook(() => useBodyTyping(editor as never, "named", editing, edit));
    // The preview has no editor: the hold keeps the keys until the editor is there.
    expect(edit).toHaveBeenCalled();
    type("後半");
    view.rerender();
    await Promise.resolve();
    expect(got).toEqual(["前半後半"]);
    view.unmount();
  });
});

// The command palette closes only once the note is made: its dialog hands focus back to the row it was opened from,
// which can happen after the body editor has taken the keyboard.
describe("a closing dialog hands focus back after the editor took it", () => {
  async function handOver() {
    const { renderHook } = await import("@testing-library/react");
    const { useBodyTyping } = await import("../components/EditorBodyTyping");
    const opener = document.body.appendChild(document.createElement("button"));
    const bodyField = document.body.appendChild(document.createElement("textarea"));
    const editor = { current: {
      focusEnd: () => { bodyField.focus(); return true; },
      appendWords: (words: string) => { bodyField.value += words; },
    } };
    const done = creation().createNamed("買菜");
    type("前半");
    made.answer!({ id: "named" });
    await done;
    const view = renderHook(() => useBodyTyping(editor as never, "named", true, () => {}));
    await Promise.resolve();
    expect(document.activeElement).toBe(bodyField);
    return { opener, bodyField, view };
  }

  it("the editor takes it back at once: nothing typed next is lost", async () => {
    const { opener, bodyField, view } = await handOver();
    opener.focus();
    type("後半");
    expect(bodyField.value).toBe("前半後半");
    view.unmount();
  });

  it("not once the writer has tabbed out of the editor", async () => {
    const { opener, bodyField, view } = await handOver();
    bodyField.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true }));
    opener.focus();
    expect(document.activeElement).toBe(opener);
    view.unmount();
  });

  it("not once the writer has pressed somewhere", async () => {
    const { opener, view } = await handOver();
    opener.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    opener.focus();
    expect(document.activeElement).toBe(opener);
    view.unmount();
  });
});
