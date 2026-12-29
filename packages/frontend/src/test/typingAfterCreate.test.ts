// @vitest-environment jsdom
// Issue #2532: after 建立 and before the new note opens, focus could stay on (or go back to) the note on screen,
// and the first words were written there. What is typed in that moment is held for the new note's title
// (lib/typingHold, taken by the one create entry, hooks/useNodeCreation).
import { act, createElement, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useNodeCreation as nodeCreation } from "../hooks/useNodeCreation";
import { claimNoteTitleFocus, requestNoteTitleFocus } from "../lib/cardTitleFocus";
import { focusTitleField } from "../lib/titleFieldFocus";
import { holdTyping } from "../lib/typingHold";
import { resetAppState } from "../lib/appStore";
import type { Bootstrap, ContentNode } from "../lib/api";
import { ownerData } from "./ownerData";

let answer: (node: ContentNode | null) => void;
let oldNote: HTMLTextAreaElement;
let stops: Array<() => void> = [];
/** As the editor focuses its title: the retries end with the test, as they end when the editor closes. */
function focusTitle(field: () => HTMLTextAreaElement | null): () => void {
  const stop = focusTitleField(field);
  stops.push(stop);
  return stop;
}
function creation(activeCanvas: { id: string } | null = null) {
  return nodeCreation({
    data: { nodes: [] } as unknown as Bootstrap,
    createNodeRaw: vi.fn(() => new Promise<ContentNode | null>((resolve) => { answer = resolve; })),
    refresh: vi.fn(), draftTitle: "", setCreateOpen: vi.fn(), activeCanvas: activeCanvas as never,
    addToActiveCanvas: vi.fn(), setSelectedId: vi.fn(), setMode: vi.fn(), openNote: vi.fn(), openNewTag: vi.fn(),
  });
}
/** Keys as the browser writes them: into the field that has focus by then. */
function type(text: string) {
  for (const key of text) {
    const target = document.activeElement;
    if (!(target instanceof HTMLTextAreaElement)) continue;
    target.value += key === "Enter" ? "\n" : key;
    target.dispatchEvent(new Event("input", { bubbles: true }));
  }
}
/** The editor showing the new note: its title field claims the focus request. */
async function openTitle(id: string) {
  const title = document.body.appendChild(document.createElement("textarea"));
  title.dataset.noteId = id;
  const heard = vi.fn(() => title.value);
  title.addEventListener("input", heard);
  expect(claimNoteTitleFocus(id)).toBe(true);
  const stop = focusTitle(() => title);
  await Promise.resolve(); // handed over just after the editor's effect
  return { title, heard, stop };
}
const create = async (made = creation()) => { const done = made.create("note"); await vi.waitFor(() => expect(answer).toBeTypeOf("function")); return { done }; };
const node = { id: "new-note" } as ContentNode;

beforeEach(() => {
  resetAppState({ data: { ...ownerData, nodes: [] }, online: true });
  document.body.innerHTML = "";
  answer = undefined as never;
  oldNote = document.body.appendChild(document.createElement("textarea"));
  oldNote.value = "舊筆記";
  oldNote.focus();
});
afterEach(() => { stops.forEach((stop) => stop()); stops = []; document.body.innerHTML = ""; vi.useRealTimers(); });

describe("typing between 建立 and the new note", () => {
  it("none of it goes to the note on screen, and all of it reaches the new title", async () => {
    const done = creation().create("note");
    type("打字很快");
    await vi.waitFor(() => expect(answer).toBeTypeOf("function"));
    answer(node);
    await done;
    type("的人");
    const { title, heard } = await openTitle(node.id);
    type("。");
    expect(oldNote.value).toBe("舊筆記");
    expect(title.value).toBe("打字很快的人。");
    expect(heard).toHaveBeenCalled();
    expect(document.activeElement).toBe(title);
    expect(document.querySelector("[data-typing-hold]")).toBeNull();
  });

  it("a title field React controls keeps the held text", async () => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    const hold = holdTyping({ save: vi.fn(), keep: vi.fn(() => vi.fn()) });
    type("abc");
    hold.created("react-note");
    requestNoteTitleFocus("react-note");
    function Title() {
      const ref = useRef<HTMLTextAreaElement>(null);
      const [value, setValue] = useState("");
      useEffect(() => { if (claimNoteTitleFocus("react-note")) focusTitle(() => ref.current); }, []);
      return createElement("textarea", { ref, value, "data-note-id": "react-note", onChange: (e: { target: HTMLTextAreaElement }) => setValue(e.target.value) });
    }
    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    await act(async () => { root.render(createElement(Title)); });
    expect(host.querySelector("textarea")!.value).toBe("abc");
    expect(document.activeElement).toBe(host.querySelector("textarea"));
    act(() => root.unmount());
  });

  it("a title still behind a closing sheet: the typing is held until it can take focus", async () => {
    const { done } = await create();
    answer(node);
    await done;
    type("ab");
    const title = document.body.appendChild(document.createElement("textarea"));
    title.dataset.noteId = node.id;
    const focus = title.focus.bind(title);
    let inert = true;
    title.focus = () => { if (!inert) focus(); };
    expect(claimNoteTitleFocus(node.id)).toBe(true);
    const stop = focusTitle(() => title);
    await Promise.resolve();
    type("cd");
    expect(title.value).toBe("");
    inert = false;
    await vi.waitFor(() => expect(title.value).toBe("abcd"));
    expect(document.activeElement).toBe(title);
    stop();
  });

  it("focus dropped to the page is taken back", async () => {
    const { done } = await create();
    (document.activeElement as HTMLElement).blur();
    await vi.waitFor(() => expect(document.activeElement).toHaveProperty("tagName", "TEXTAREA"));
    type("ab");
    answer(node);
    await done;
    expect((await openTitle(node.id)).title.value).toBe("ab");
  });

  it("a closing menu or dialog handing focus back to the old note does not get the typing", async () => {
    const { done } = await create();
    oldNote.focus();
    type("abc");
    answer(node);
    await done;
    expect((await openTitle(node.id)).title.value).toBe("abc");
    expect(oldNote.value).toBe("舊筆記");
  });

  it("the hold inside a dialog that closes keeps what was typed", async () => {
    const dialog = document.body.appendChild(document.createElement("dialog"));
    dialog.setAttribute("open", "");
    const { done } = await create();
    type("ab");
    dialog.remove();
    await Promise.resolve();
    type("cd");
    answer(node);
    await done;
    expect((await openTitle(node.id)).title.value).toBe("abcd");
  });

  it("Enter in that moment keeps both sides, as one title line", async () => {
    const { done } = await create();
    type("標題");
    type(["Enter"] as unknown as string);
    type("內文");
    answer(node);
    await done;
    expect((await openTitle(node.id)).title.value).toBe("標題 內文");
  });

  it("a word still being composed is finished before the focus moves", async () => {
    const { done } = await create();
    const box = document.activeElement as HTMLTextAreaElement;
    box.dispatchEvent(new CompositionEvent("compositionstart"));
    box.value = "ㄓ";
    answer(node);
    await done;
    const { title } = await openTitle(node.id);
    expect(document.activeElement).toBe(box);
    box.value = "中";
    box.dispatchEvent(new CompositionEvent("compositionend"));
    await Promise.resolve();
    expect(title.value).toBe("中");
    expect(document.activeElement).toBe(title);
  });

  it("with nothing typed, the title is selected, ready to be named", async () => {
    const { done } = await create();
    answer(node);
    await done;
    const { title } = await openTitle(node.id);
    expect(document.activeElement).toBe(title);
    expect(title.value).toBe("");
  });

  it("a press elsewhere is the person's choice: focus is not pulled back", async () => {
    const { done } = await create();
    oldNote.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    oldNote.focus();
    type("x");
    expect(oldNote.value).toBe("舊筆記x");
    answer(node);
    await done;
    (await openTitle(node.id)).stop();
  });

  it("a note that is not made keeps the keys until a press elsewhere", async () => {
    const { done } = await create();
    answer(null);
    expect(await done).toBeNull();
    expect(document.activeElement).toHaveProperty("dataset.typingHold", "");
    oldNote.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    expect(document.querySelector("[data-typing-hold]")).toBeNull();
  });

  it("a note that stays on the open board takes no hold", async () => {
    await create(creation({ id: "board" }));
    expect(document.activeElement).toBe(oldNote);
    answer(null);
  });
});

describe("held words never go to another note", () => {
  const ends = () => ({ save: vi.fn(), keep: vi.fn(() => vi.fn()) });
  /** The editor's one title field, showing `shows`. */
  const field = (shows: string) => {
    const title = document.body.appendChild(document.createElement("textarea"));
    title.dataset.noteId = shows;
    title.value = "重要的舊筆記";
    return title;
  };

  it("the title field already shows another note: nothing goes into it, and the words end in the new note's title", () => {
    vi.useFakeTimers();
    const end = ends();
    const hold = holdTyping(end);
    type("abc");
    hold.created("new");
    requestNoteTitleFocus("new");
    expect(claimNoteTitleFocus("new")).toBe(true);
    const title = field("other");
    focusTitle(() => title);
    expect(title.value).toBe("重要的舊筆記");
    expect(document.activeElement).not.toBe(title); // the keys stay in the hold
    vi.advanceTimersByTime(10_100); // that field never shows the new note
    expect(title.value).toBe("重要的舊筆記");
    expect(end.save).toHaveBeenCalledWith("new", "abc");
  });

  it("the editor moves on before the field could take the words: they go to the new note's title", async () => {
    const end = ends();
    const hold = holdTyping(end);
    type("abc");
    hold.created("new");
    requestNoteTitleFocus("new");
    expect(claimNoteTitleFocus("new")).toBe(true);
    const title = field("new");
    title.focus = () => {}; // behind the palette: cannot take focus yet
    const stop = focusTitle(() => title);
    await Promise.resolve();
    title.dataset.noteId = "other"; // the palette's pick is on screen; the editor's effect ends
    stop();
    await new Promise((r) => setTimeout(r, 120));
    expect(title.value).toBe("重要的舊筆記");
    expect(end.save).toHaveBeenCalledWith("new", "abc");
  });

  it("typing on after the create is refused: the whole sentence is kept, and the keys stay until a press elsewhere", () => {
    vi.useFakeTimers();
    const end = ends();
    const hold = holdTyping(end);
    type("前半句");
    hold.notCreated();
    type("後半句");
    vi.advanceTimersByTime(5_000);
    type("還在打");
    vi.advanceTimersByTime(500);
    expect(end.keep).toHaveBeenLastCalledWith("前半句後半句還在打", "refused");
    expect(document.activeElement).not.toBe(oldNote);
    oldNote.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    expect(document.querySelector("[data-typing-hold]")).toBeNull();
  });

  it("leaving the page while holding keeps a copy in recovery; it is taken back when the words reach the title", async () => {
    const drop = vi.fn();
    const end = { save: vi.fn(), keep: vi.fn(() => drop) };
    const hold = holdTyping(end);
    type("abc");
    window.dispatchEvent(new Event("pagehide"));
    expect(end.keep).toHaveBeenCalledWith("abc", "left");
    hold.created(node.id);
    requestNoteTitleFocus(node.id);
    const { title } = await openTitle(node.id);
    expect(title.value).toBe("abc");
    expect(drop).toHaveBeenCalled();
  });
});
