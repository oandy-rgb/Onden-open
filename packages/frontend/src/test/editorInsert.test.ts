import { afterEach, describe, it, expect, vi } from "vitest";
import { registerNoteEditor as register, insertIntoNoteEditor } from "../lib/editorInsert";

// Every registration a test makes ends with it: the registry is module state, and tests run in any order.
const open: Array<() => void> = [];
const registerNoteEditor: typeof register = (...args) => { const off = register(...args); open.push(off); return off; };
afterEach(() => { open.splice(0).forEach((off) => off()); });

const takes = () => vi.fn((_text: string, _options?: unknown) => true);
const refuses = () => vi.fn((_text: string, _options?: unknown) => false);

describe("insert at the open editor's caret", () => {
  it("reaches only the open note's editor, and stops after it closes", () => {
    const insert = takes();
    const unregister = registerNoteEditor("note-a", insert, true);
    expect(insertIntoNoteEditor("note-b", "[@x]")).toBe(false);
    expect(insertIntoNoteEditor("note-a", "[@x]")).toBe(true);
    expect(insert).toHaveBeenCalledWith("[@x]", undefined);
    unregister();
    expect(insertIntoNoteEditor("note-a", "[@y]")).toBe(false);
  });

  it("a stale unregister does not remove the editor that replaced it", () => {
    const first = registerNoteEditor("note-a", takes(), true);
    const second = takes();
    registerNoteEditor("note-b", second, true);
    first();
    expect(insertIntoNoteEditor("note-b", "t")).toBe(true);
    expect(second).toHaveBeenCalledWith("t", undefined);
  });

  it("passes on that the text goes at the end when the writer never put the caret in the text", () => {
    const insert = takes();
    const off = registerNoteEditor("note-a", insert, true);
    insertIntoNoteEditor("note-a", "答案", { endIfNoCaret: true });
    expect(insert).toHaveBeenCalledWith("答案", { endIfNoCaret: true });
    off();
  });

  // Side by side: each side's editor keeps its own registration, and the same note on both sides goes to the side in use.
  it("the left editor still receives while the right side in use has its own editor, and after it closes", () => {
    const left = takes();
    const offLeft = registerNoteEditor("note-a", left, false);
    const offRight = registerNoteEditor("note-b", takes(), true);
    expect(insertIntoNoteEditor("note-a", "l")).toBe(true);
    offRight();
    expect(insertIntoNoteEditor("note-a", "m")).toBe(true);
    expect(left.mock.calls.map(([text]) => text)).toEqual(["l", "m"]);
    offLeft();
  });

  it("the same note on both sides inserts on the side in use", () => {
    const left = takes();
    const right = takes();
    const offLeft = registerNoteEditor("note-a", left, true);
    const offRight = registerNoteEditor("note-a", right, false);
    insertIntoNoteEditor("note-a", "1");
    offLeft(); offRight();
    const offLeft2 = registerNoteEditor("note-a", left, false);
    const offRight2 = registerNoteEditor("note-a", right, true);
    insertIntoNoteEditor("note-a", "2");
    expect(left.mock.calls.map(([text]) => text)).toEqual(["1"]);
    expect(right.mock.calls.map(([text]) => text)).toEqual(["2"]);
    offLeft2(); offRight2();
  });

  it("a side without a caret (reading the note) does not take the text; the other side's editor does", () => {
    const reading = refuses();
    const writing = takes();
    const offReading = registerNoteEditor("note-a", reading, true);
    const offWriting = registerNoteEditor("note-a", writing, false);
    expect(insertIntoNoteEditor("note-a", "t")).toBe(true);
    expect(reading).toHaveBeenCalledOnce();
    expect(writing).toHaveBeenCalledWith("t", undefined);
    offWriting();
    expect(insertIntoNoteEditor("note-a", "u")).toBe(false);
    offReading();
  });
});
